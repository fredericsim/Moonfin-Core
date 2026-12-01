import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get_it/get_it.dart';
import 'package:jellyfin_preference/jellyfin_preference.dart';
import 'package:server_core/server_core.dart';
import 'package:server_jellyfin/server_jellyfin.dart';
import 'package:moonfin/auth/services/oidc_provider_service.dart';
import 'package:moonfin/auth/services/oidc_pwa_handoff_service.dart';
import 'package:moonfin/auth/models/server.dart';
import 'package:moonfin/auth/models/user.dart';
import 'package:moonfin/auth/repositories/user_repository.dart';
import 'package:moonfin/auth/repositories/session_repository.dart';
import 'package:moonfin/auth/repositories/auth_repository.dart';
import 'package:moonfin/auth/services/jellyfin_web_session_binding.dart';
import 'package:moonfin/util/server_url.dart';
import 'package:moonfin/auth/store/authentication_store.dart';
import 'package:moonfin/auth/store/authentication_preferences.dart';
import 'package:moonfin/data/offline/connectivity_aware_media_server_client.dart';
import 'package:moonfin/data/offline/offline_catalog.dart';
import 'package:moonfin/data/repositories/offline_repository.dart';
import 'package:moonfin/data/services/pending_rating_store.dart';
import 'package:moonfin/data/services/storage_path_service.dart';
import 'package:moonfin/data/services/media_server_client_factory.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Adapter implements HttpClientAdapter {
  final requests = <RequestOptions>[];
  final FutureOr<Map<String, dynamic>> Function(RequestOptions) answer;
  _Adapter(this.answer);
  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    return ResponseBody.fromString(
      jsonEncode(await answer(options)),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class _ActiveClient extends Fake implements MediaServerClient {
  _ActiveClient(this.baseUrl, this.accessToken);
  @override
  final String baseUrl;
  @override
  final String? accessToken;
}

class _Catalog extends Fake implements OfflineCatalog {}

class _Storage extends Fake implements StoragePathService {}

class _Ratings extends Fake implements PendingRatingStore {}

class _Offline extends Fake implements OfflineRepository {}

ConnectivityAwareMediaServerClient _wrapClient(MediaServerClient client) =>
    ConnectivityAwareMediaServerClient(
      client,
      useOffline: () => false,
      catalog: _Catalog(),
      storagePath: _Storage(),
      pendingRatings: _Ratings(),
      offlineRepo: _Offline(),
    );

const _bindingDevice = DeviceInfo(
  id: 'installation',
  name: 'Test',
  appName: 'Moonfin',
  appVersion: 'test',
);

JellyfinMediaServerClient _bindingClient(String baseUrl) {
  late final JellyfinMediaServerClient client;
  client = JellyfinMediaServerClient(
    baseUrl: baseUrl,
    deviceInfo: _bindingDevice,
    interceptors: [
      InterceptorsWrapper(
        onRequest: (options, handler) {
          final dynamic data;
          if (options.path.endsWith('/QuickConnect/Initiate')) {
            data = {'Code': '123456', 'Secret': 'binding-secret'};
          } else if (options.path.endsWith('/QuickConnect/Authorize')) {
            data = true;
          } else if (options.path.endsWith(
            '/Users/AuthenticateWithQuickConnect',
          )) {
            data = {
              'AccessToken': 'bound-token',
              'User': {'Id': 'alice'},
              'SessionInfo': {
                'DeviceId': client.deviceInfo.id,
                'Client': client.deviceInfo.appName,
              },
            };
          } else {
            handler.reject(
              DioException(
                requestOptions: options,
                error: 'Unexpected network request',
              ),
            );
            return;
          }
          handler.resolve(
            Response(requestOptions: options, statusCode: 200, data: data),
          );
        },
      ),
    ],
  );
  return client;
}

class _TargetFactory extends Fake implements MediaServerClientFactory {
  _TargetFactory(this.client, this.serverId);
  final MediaServerClient client;
  final String serverId;
  @override
  DeviceInfo get deviceInfo => _bindingDevice;
  @override
  MediaServerClient? getClientIfExists(String id) =>
      id == serverId ? client : null;
}

class _CommittedSession extends Fake implements SessionRepository {
  _CommittedSession(this.committedAuthentication);
  @override
  final ({String serverBaseUrl, String accessToken})? committedAuthentication;
}

class _ControlledStore extends AuthenticationStore {
  Completer<void>? releaseWrite;
  Completer<void>? releaseRestore;
  final restoreStarted = Completer<void>();
  Completer<void>? releaseRemoval;
  final removalStarted = Completer<void>();
  bool failRemoval = false;
  final writeBlocked = Completer<void>();
  @override
  Future<void> putUser(PrivateUser user) async {
    await super.putUser(user);
    await _waitForWrite();
  }

  @override
  Future<void> putUserIfTokenMatches(
    PrivateUser user,
    String expectedToken,
  ) async {
    if (releaseRestore case final release?) {
      if (!restoreStarted.isCompleted) restoreStarted.complete();
      await release.future;
    }
    await super.putUserIfTokenMatches(user, expectedToken);
    await _waitForWrite();
  }

  Future<void> _waitForWrite() async {
    final release = releaseWrite;
    if (release != null) {
      if (!writeBlocked.isCompleted) writeBlocked.complete();
      await release.future;
    }
  }

  @override
  Future<void> removeUserIfTokenMatches(
    String serverId,
    String userId,
    String token, {
    bool preserveCommitted = false,
  }) async {
    if (!removalStarted.isCompleted) removalStarted.complete();
    if (releaseRemoval case final release?) await release.future;
    if (failRemoval) throw StateError('Profile removal failed');
    await super.removeUserIfTokenMatches(
      serverId,
      userId,
      token,
      preserveCommitted: preserveCommitted,
    );
  }
}

class _InterruptedPreferences extends AuthenticationPreferences {
  _InterruptedPreferences(super.store);
  bool interruptUserWrite = false;

  @override
  Future<void> setLastUserId(String id) async {
    if (interruptUserWrite) throw StateError('User selector write interrupted');
    await super.setLastUserId(id);
  }
}

class _ExpiringHandoff extends OidcPwaHandoff {
  _ExpiringHandoff(OidcPwaHandoff source)
    : super(
        serverBaseUrl: source.serverBaseUrl,
        providerId: source.providerId,
        id: source.id,
        secret: source.secret,
        browserUri: source.browserUri,
        expiresAt: source.expiresAt,
      );
  bool forceExpired = false;
  @override
  bool get expired => forceExpired || super.expired;
}

void _registerActive(_ActiveClient client) {
  GetIt.instance.registerSingleton<MediaServerClient>(client);
  GetIt.instance.registerSingleton<SessionRepository>(
    _CommittedSession((
      serverBaseUrl: normalizeServerBaseUrl(client.baseUrl),
      accessToken: client.accessToken!,
    )),
  );
}

void main() {
  final id = 'i' * 43;
  final secret = 's' * 43;
  final launch = 'l' * 43;
  final session = 't' * 43;
  final provider = OidcProvider(
    id: 'google',
    displayName: 'Google',
    buttonColor: '',
    buttonIcon: '',
    startUri: Uri.parse('https://media.test/jellyfin/sso/OIDC/Start/google'),
    supportsPwaHandoff: true,
  );

  test('prepares and redeems under the server base path without putting secrets in URLs', () async {
    final adapter = _Adapter((options) {
      if (options.path.contains('/Initiate/')) {
        return {
          'id': id,
          'secret': secret,
          'launch': launch,
          'expiresAt': DateTime.now()
              .add(const Duration(minutes: 5))
              .toIso8601String(),
        };
      }
      if (options.path.contains('/Poll/')) {
        return {'Status': 'complete', 'Token': session};
      }
      return {
        'User': {'Id': 'alice'},
        'AccessToken': 'jellyfin-token',
      };
    });
    final service = OidcPwaHandoffService(
      dio: Dio()..httpClientAdapter = adapter,
      exchangeStore: OidcPwaHandoffExchangeStore(),
      deviceInfo: const DeviceInfo(
        id: 'pwa-device',
        name: 'My iPhone',
        appName: 'Moonfin',
        appVersion: 'test-version',
      ),
    );
    final attempt = await service.prepare(
      'https://media.test/jellyfin/',
      provider,
    );
    expect(attempt.browserUri.path, '/jellyfin/sso/OIDC/Pwa/Start/google');
    expect(attempt.browserUri.queryParameters, {'id': id, 'launch': launch});
    expect(attempt.browserUri.toString(), isNot(contains(secret)));
    final auth = await service.poll(attempt);
    expect(auth!['AccessToken'], 'jellyfin-token');
    expect(adapter.requests[1].data, {'Secret': secret});
    expect(adapter.requests[2].uri.path, contains('/Pwa/Redeem/'));
    expect(adapter.requests[2].data['Secret'], secret);
    expect(adapter.requests[2].data['DeviceId'], 'pwa-device');
    expect(adapter.requests[2].data['AppVersion'], 'test-version');
    expect(
      adapter.requests.every(
        (r) =>
            !r.uri.toString().contains(secret) &&
            !r.uri.toString().contains(session),
      ),
      isTrue,
    );
    expect(
      adapter.requests.every((r) => r.method == 'POST' && !r.followRedirects),
      isTrue,
    );
  });

  test('pending response does not authenticate or reuse existing Safari credentials', () async {
    final adapter = _Adapter(
      (options) => options.path.contains('/Initiate/')
          ? {
              'Id': id,
              'Secret': secret,
              'Launch': launch,
              'ExpiresAt': DateTime.now()
                  .add(const Duration(minutes: 5))
                  .toIso8601String(),
            }
          : {'Status': 'pending', 'Token': null},
    );
    final service = OidcPwaHandoffService(
      dio: Dio()..httpClientAdapter = adapter,
      exchangeStore: OidcPwaHandoffExchangeStore(),
    );
    final attempt = await service.prepare(
      'https://media.test/jellyfin',
      provider,
    );
    expect(await service.poll(attempt), isNull);
    expect(adapter.requests, hasLength(2));
    await service.cancel(attempt);
    expect(adapter.requests.last.data, {'Secret': secret, 'Cancel': true});
    await service.discardAuthentication(attempt, {
      'AccessToken': 'cancelled-token',
    });
    expect(adapter.requests.last.uri.path, '/jellyfin/Sessions/Logout');
    expect(
      adapter.requests.last.headers['Authorization'],
      contains('cancelled-token'),
    );
    expect(
      adapter.requests.last.uri.toString(),
      isNot(contains('cancelled-token')),
    );
  });

  test(
    'rejects malformed tickets and completed responses without a session',
    () async {
      final adapter = _Adapter(
        (_) => {'Id': '../escape', 'Secret': secret, 'Launch': launch},
      );
      final service = OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
      );
      await expectLater(
        service.prepare('https://media.test', provider),
        throwsFormatException,
      );
    },
  );
  test(
    'navigation shares an in-flight one-use exchange across service instances',
    () async {
      final authResponse = Completer<Map<String, dynamic>>();
      final adapter = _Adapter((request) {
        if (request.path.contains('/Poll/')) {
          return {'Status': 'complete', 'Token': session};
        }
        return authResponse.future;
      });
      final store = OidcPwaHandoffExchangeStore();
      String? stored;
      OidcPwaHandoffService service() => OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: store,
        readPending: () => stored,
        writePending: (value) => stored = value,
      );
      final first = service();
      final second = service();
      final attempt = OidcPwaHandoff(
        serverBaseUrl: 'https://media.test/jellyfin',
        providerId: 'google',
        id: id,
        secret: secret,
        browserUri: Uri.parse('https://media.test/start'),
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      first.remember(attempt);
      final original = first.poll(attempt);
      await Future<void>.delayed(Duration.zero);
      final restored = second.restore(attempt.serverBaseUrl, [provider])!;
      final resumed = second.poll(restored);
      authResponse.complete({
        'AccessToken': 'approved-token',
        'User': {'Id': 'alice'},
      });
      final results = await Future.wait([original, resumed]);
      expect(results[0], same(results[1]));
      expect(
        adapter.requests.where((r) => r.path.contains('/Poll/')),
        hasLength(1),
      );
      expect(
        adapter.requests.where((r) => r.path.contains('/Redeem/')),
        hasLength(1),
      );
      expect(jsonDecode(stored!)['auth']['AccessToken'], 'approved-token');
      second.acknowledge(restored);
      expect(stored, isNull);
    },
  );

  test(
    'a completed result survives a fresh exchange store until acknowledged',
    () async {
      final adapter = _Adapter(
        (request) => request.path.contains('/Poll/')
            ? {'Status': 'complete', 'Token': session}
            : {
                'AccessToken': 'approved-token',
                'User': {'Id': 'alice'},
              },
      );
      String? stored;
      OidcPwaHandoffService service() => OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
        readPending: () => stored,
        writePending: (value) => stored = value,
      );
      final first = service();
      final attempt = OidcPwaHandoff(
        serverBaseUrl: 'https://media.test/jellyfin',
        providerId: 'google',
        id: id,
        secret: secret,
        browserUri: Uri.parse('https://media.test/start'),
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      first.remember(attempt);
      await first.poll(attempt);
      final requests = adapter.requests.length;
      final replacement = service();
      final restored = replacement.restore(attempt.serverBaseUrl, [provider])!;
      expect(
        (await replacement.poll(restored))!['AccessToken'],
        'approved-token',
      );
      expect(adapter.requests.length, requests);
      replacement.acknowledge(restored);
      expect(stored, isNull);
    },
  );

  test('acknowledging an old request does not erase a newer request', () async {
    String? stored;
    final service = OidcPwaHandoffService(
      exchangeStore: OidcPwaHandoffExchangeStore(),
      readPending: () => stored,
      writePending: (value) => stored = value,
    );
    OidcPwaHandoff attempt(String id) => OidcPwaHandoff(
      serverBaseUrl: 'https://media.test',
      providerId: 'google',
      id: id,
      secret: secret,
      browserUri: Uri.parse('https://media.test/start'),
      expiresAt: DateTime.now().add(const Duration(minutes: 5)),
    );
    final old = attempt(id);
    final newer = attempt('n' * 43);
    service.remember(newer);
    service.acknowledge(old);
    expect(jsonDecode(stored!)['id'], newer.id);
    service.acknowledge(newer);
    expect(stored, isNull);
  });
  test(
    'cancelling a persisted completion revokes it even with a fresh store',
    () async {
      final adapter = _Adapter(
        (request) => request.path.contains('/Poll/')
            ? {'Status': 'complete', 'Token': session}
            : {
                'AccessToken': 'approved-token',
                'User': {'Id': 'alice'},
              },
      );
      String? stored;
      OidcPwaHandoffService service() => OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
        readPending: () => stored,
        writePending: (value) => stored = value,
      );
      final first = service();
      final attempt = OidcPwaHandoff(
        serverBaseUrl: 'https://media.test/jellyfin',
        providerId: 'google',
        id: id,
        secret: secret,
        browserUri: Uri.parse('https://media.test/start'),
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      first.remember(attempt);
      await first.poll(attempt);
      await service().cancel(attempt);
      expect(stored, isNull);
      expect(
        adapter.requests.where(
          (request) => request.path.endsWith('/Sessions/Logout'),
        ),
        hasLength(1),
      );
      expect(adapter.requests.last.data, {'Secret': secret, 'Cancel': true});
    },
  );
  for (final remount in [false, true]) {
    test(
      'a transient redemption failure retries approval without polling again (new service: $remount)',
      () async {
        var redemptions = 0;
        final adapter = _Adapter((request) {
          if (request.path.contains('/Poll/')) return {'Status': 'complete'};
          redemptions++;
          if (redemptions == 1) {
            throw DioException(
              requestOptions: request,
              type: DioExceptionType.connectionError,
            );
          }
          return {
            'AccessToken': 'approved-token',
            'User': {'Id': 'alice'},
          };
        });
        String? stored;
        OidcPwaHandoffService service() => OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => stored,
          writePending: (value) => stored = value,
        );
        final first = service();
        final attempt = OidcPwaHandoff(
          serverBaseUrl: 'https://media.test/jellyfin',
          providerId: 'google',
          id: id,
          secret: secret,
          browserUri: Uri.parse('https://media.test/start'),
          expiresAt: DateTime.now().add(const Duration(minutes: 5)),
        );
        first.remember(attempt);
        await expectLater(first.poll(attempt), throwsA(isA<DioException>()));
        expect(jsonDecode(stored!)['approved'], true);
        final retry = remount ? service() : first;
        final resumed = retry.restore(attempt.serverBaseUrl, [provider])!;
        expect((await retry.poll(resumed))!['AccessToken'], 'approved-token');
        expect(
          adapter.requests.where((request) => request.path.contains('/Poll/')),
          hasLength(1),
        );
        expect(redemptions, 2);
        expect(
          adapter.requests
              .where((request) => request.path.contains('/Redeem/'))
              .map((request) => request.data['Secret']),
          [secret, secret],
        );
        retry.acknowledge(resumed);
      },
    );
  }
  test('completion ownership blocks revocation and transfers after an unfinished screen', () async {
    final adapter = _Adapter(
      (request) => request.path.contains('/Poll/')
          ? {'Status': 'complete'}
          : {
              'AccessToken': 'approved-token',
              'User': {'Id': 'alice'},
            },
    );
    final store = OidcPwaHandoffExchangeStore();
    String? stored;
    OidcPwaHandoffService service() => OidcPwaHandoffService(
      dio: Dio()..httpClientAdapter = adapter,
      exchangeStore: store,
      readPending: () => stored,
      writePending: (value) => stored = value,
    );
    final original = service();
    final replacement = service();
    final attempt = OidcPwaHandoff(
      serverBaseUrl: 'https://media.test/jellyfin',
      providerId: 'google',
      id: id,
      secret: secret,
      browserUri: Uri.parse('https://media.test/start'),
      expiresAt: DateTime.now().add(const Duration(minutes: 5)),
    );
    original.remember(attempt);
    final auth = (await original.poll(attempt))!;
    final completion = Completer<bool>();
    final processing = original.processCompletion(
      attempt,
      () => completion.future,
    );
    expect(replacement.isCompleting(attempt), true);
    var replaced = false;
    expect(
      await replacement.processCompletion(attempt, () async {
        replaced = true;
        return true;
      }),
      false,
    );
    expect(replaced, false);
    final requests = adapter.requests.length;
    await replacement.cancel(attempt);
    await replacement.discardAuthentication(attempt, auth);
    replacement.acknowledge(attempt);
    expect(
      adapter.requests.length,
      requests,
      reason: 'No cancel/logout request may race credential application',
    );
    expect(stored, isNotNull);
    completion.complete(false);
    expect(await processing, false);
    expect(stored, isNotNull);
    expect(replacement.isCompleting(attempt), false);
    expect(
      await replacement.processCompletion(attempt, () async {
        replaced = true;
        return true;
      }),
      true,
    );
    expect(replaced, true);
    expect(stored, isNull);
  });
  for (final stage in ['cached', 'in flight', 'deferred completion']) {
    test('a competing sign-in retires a $stage handoff', () async {
      final redeem = Completer<Map<String, dynamic>>();
      final loggedOut = Completer<void>();
      final adapter = _Adapter((options) {
        if (options.path.endsWith('/Sessions/Logout')) loggedOut.complete();
        if (options.path.contains('/Redeem/')) return redeem.future;
        return {'Status': 'complete'};
      });
      String? stored;
      final exchanges = OidcPwaHandoffExchangeStore();
      OidcPwaHandoffService service() => OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: exchanges,
        readPending: () => stored,
        writePending: (value) => stored = value,
      );
      final original = service();
      final replacement = service();
      final attempt = OidcPwaHandoff(
        serverBaseUrl: 'https://media.test/jellyfin',
        providerId: 'google',
        id: id,
        secret: secret,
        browserUri: Uri.parse('https://media.test/start'),
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      original.remember(attempt);
      final polling = original.poll(attempt);
      await Future<void>.delayed(Duration.zero);
      const auth = {'AccessToken': 'older-google-token'};
      final completion = Completer<bool>();
      Future<bool>? processing;
      if (stage != 'in flight') {
        redeem.complete(auth);
        await polling;
        if (stage == 'deferred completion') {
          processing = original.processCompletion(
            attempt,
            () => completion.future,
          );
        }
      }
      replacement.supersedePending();
      if (stage == 'in flight') {
        expect(stored, isNull);
      } else {
        expect((jsonDecode(stored!) as Map)['cancelled'], true);
      }
      expect(replacement.pendingHandoff(), isNull);
      if (stage == 'in flight') {
        redeem.complete(auth);
        expect(await polling, isNull);
      }
      if (processing != null) {
        expect(
          adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
          isEmpty,
        );
        completion.complete(false);
        expect(await processing, false);
      }
      await loggedOut.future.timeout(const Duration(seconds: 1));
      expect(stored, isNull);
      expect(
        adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
        hasLength(1),
      );
      expect(await original.poll(attempt), isNull);
      var applied = false;
      expect(
        await original.processCompletion(attempt, () async {
          applied = true;
          return true;
        }),
        false,
      );
      expect(applied, false);
      expect(replacement.restore(attempt.serverBaseUrl, [provider]), isNull);
      expect(stored, isNull);
    });
  }

  test(
    'superseding a cold cached handoff revokes its unused credentials',
    () async {
      final loggedOut = Completer<void>();
      final adapter = _Adapter((options) {
        if (options.path.endsWith('/Sessions/Logout')) loggedOut.complete();
        return {};
      });
      final attempt = OidcPwaHandoff(
        serverBaseUrl: 'https://media.test/jellyfin',
        providerId: 'google',
        id: id,
        secret: secret,
        browserUri: Uri.parse('https://media.test/start'),
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      String? stored = jsonEncode({
        ...attempt.toJson(),
        'auth': {'AccessToken': 'unused-token'},
      });
      final service = OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
        readPending: () => stored,
        writePending: (value) => stored = value,
      );
      service.supersedePending();
      expect((jsonDecode(stored!) as Map)['cancelled'], true);
      await loggedOut.future.timeout(const Duration(seconds: 1));
      expect(stored, isNull);
      final logout = adapter.requests.singleWhere(
        (r) => r.path.endsWith('/Sessions/Logout'),
      );
      expect(logout.headers['Authorization'], contains('unused-token'));
      expect(await service.poll(attempt), isNull);
    },
  );
  for (final stage in ['cached', 'cold', 'expired']) {
    test(
      'profile adoption preserves a $stage handoff token through cleanup',
      () async {
        final adapter = _Adapter(
          (options) => options.path.contains('/Poll/')
              ? {'Status': 'complete'}
              : {
                  'AccessToken': 'selected-token',
                  'User': {'Id': 'alice'},
                },
        );
        String? stored;
        OidcPwaHandoffService service() => OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => stored,
          writePending: (value) => stored = value,
        );
        var handoff = service();
        final attempt = OidcPwaHandoff(
          serverBaseUrl: 'https://media.test/jellyfin',
          providerId: 'google',
          id: id,
          secret: secret,
          browserUri: Uri.parse('https://media.test/start'),
          expiresAt: DateTime.now().add(
            Duration(minutes: stage == 'expired' ? -1 : 5),
          ),
        );
        handoff.remember(attempt);
        final auth = (await handoff.poll(attempt))!;
        if (stage == 'cold') handoff = service();
        _registerActive(
          _ActiveClient('https://media.test/jellyfin/', 'selected-token'),
        );
        addTearDown(() => GetIt.instance.reset());
        final requests = adapter.requests.length;
        handoff.supersedePending();
        expect(stored, isNull);
        expect(await handoff.poll(attempt), isNull);
        // Stale cleanup handlers must also respect the transferred ownership,
        // even after the active client is no longer registered.
        await GetIt.instance.unregister<MediaServerClient>();
        await handoff.cancel(attempt);
        await handoff.discardAuthentication(attempt, auth);
        expect(
          adapter.requests.length,
          requests,
          reason: 'Neither logout nor server cancellation may revoke the selected token',
        );
      },
    );
  }
  for (final mismatch in ['token', 'server']) {
    test(
      'profile adoption still revokes a handoff with a different $mismatch',
      () async {
        final adapter = _Adapter((_) => {});
        String? stored;
        final handoff = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => stored,
          writePending: (value) => stored = value,
        );
        final attempt = OidcPwaHandoff(
          serverBaseUrl: 'https://media.test/jellyfin',
          providerId: 'google',
          id: id,
          secret: secret,
          browserUri: Uri.parse('https://media.test/start'),
          expiresAt: DateTime.now().add(const Duration(minutes: 5)),
        );
        stored = jsonEncode({
          ...attempt.toJson(),
          'auth': {'AccessToken': 'unused-token'},
        });
        _registerActive(
          _ActiveClient(
            mismatch == 'server' ? 'https://other.test' : attempt.serverBaseUrl,
            mismatch == 'token' ? 'selected-token' : 'unused-token',
          ),
        );
        addTearDown(() => GetIt.instance.reset());
        await handoff.cancel(attempt);
        expect(stored, isNull);
        expect(
          adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
          hasLength(1),
        );
        expect(
          adapter.requests.where((r) => (r.data as Map?)?['Cancel'] == true),
          hasLength(1),
        );
      },
    );
  }
  test(
    'acknowledged credentials cannot be redeemed or processed by a replacement',
    () async {
      final adapter = _Adapter(
        (options) => options.path.contains('/Poll/')
            ? {'Status': 'complete'}
            : {
                'AccessToken': 'token',
                'User': {'Id': 'alice'},
              },
      );
      String? stored;
      final exchanges = OidcPwaHandoffExchangeStore();
      OidcPwaHandoffService service() => OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: exchanges,
        readPending: () => stored,
        writePending: (value) => stored = value,
      );
      final original = service();
      final replacement = service();
      final attempt = OidcPwaHandoff(
        serverBaseUrl: 'https://media.test/jellyfin',
        providerId: 'google',
        id: id,
        secret: secret,
        browserUri: Uri.parse('https://media.test/start'),
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      original.remember(attempt);
      await original.poll(attempt);
      // The replacement has already read the same result while a PIN dialog
      // belongs to the first screen.
      await replacement.poll(attempt);
      expect(await original.processCompletion(attempt, () async => true), true);
      final requests = adapter.requests.length;
      expect(stored, isNull);
      expect(replacement.isRetired(attempt), true);
      expect(await replacement.poll(attempt), isNull);
      expect(
        await replacement.processCompletion(attempt, () async {
          fail('An acknowledged PIN outcome must not be delivered again');
        }),
        false,
      );
      replacement.remember(attempt);
      expect(replacement.restore(attempt.serverBaseUrl, [provider]), isNull);
      expect(adapter.requests.length, requests);
    },
  );

  test(
    'staged identity parsing validates credentials without importing them',
    () {
      expect(
        parseOidcHandoffCredentials({
          'UserId': 'alice',
          'AccessToken': 'token',
        }),
        (userId: 'alice', accessToken: 'token'),
      );
      for (final invalid in <Map<String, dynamic>>[
        {},
        {
          'User': {'Id': 'alice'},
        },
        {'AccessToken': 'token'},
        {
          'User': {'Id': ''},
          'AccessToken': 'token',
        },
        {'UserId': 'alice', 'AccessToken': ''},
      ]) {
        expect(
          () => parseOidcHandoffCredentials(invalid),
          throwsFormatException,
        );
      }
    },
  );

  test(
    'rejected completion revokes credentials only after releasing its lease',
    () async {
      final adapter = _Adapter(
        (options) => options.path.contains('/Poll/')
            ? {'Status': 'complete'}
            : {'AccessToken': 'rejected-token'},
      );
      String? pending;
      final service = OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
        readPending: () => pending,
        writePending: (value) => pending = value,
      );
      final attempt = OidcPwaHandoff(
        serverBaseUrl: 'https://media.test/jellyfin',
        providerId: 'google',
        id: id,
        secret: secret,
        browserUri: Uri.parse('https://media.test/start'),
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      service.remember(attempt);
      final auth = (await service.poll(attempt))!;
      final handled = Completer<bool>();
      final processing = service.processCompletion(attempt, () {
        service.rejectCompletion(auth);
        return handled.future;
      });
      expect(service.isCompleting(attempt), true);
      expect(adapter.requests, hasLength(2));
      expect(pending, isNotNull);
      handled.complete(true);
      expect(await processing, true);
      expect(pending, isNull);
      expect(service.isCompleting(attempt), false);
      expect(service.isRetired(attempt), true);
      expect(
        adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
        hasLength(1),
      );
      expect(
        adapter.requests.where((r) => (r.data as Map?)?['Cancel'] == true),
        hasLength(1),
      );
      expect(await service.poll(attempt), isNull);
    },
  );

  group('saved handoff credential cleanup', () {
    late _ControlledStore saved;
    late UserRepository users;
    late AuthenticationPreferences preferences;
    final server = Server(
      id: 'local-server',
      name: 'Jellyfin',
      address: 'https://media.test/jellyfin/',
      version: '12',
      serverType: ServerType.jellyfin,
      dateAdded: DateTime(2026),
    );
    PrivateUser user(
      String id,
      String token, {
      String serverId = 'local-server',
    }) => PrivateUser(
      id: id,
      name: id,
      serverId: serverId,
      accessToken: token,
      lastUsed: DateTime(2026),
    );
    final attempt = OidcPwaHandoff(
      serverBaseUrl: 'https://media.test/jellyfin',
      providerId: 'google',
      id: id,
      secret: secret,
      browserUri: Uri.parse('https://media.test/start'),
      expiresAt: DateTime.now().add(const Duration(minutes: 5)),
    );
    const revoked = {
      'AccessToken': 'revoked-token',
      'User': {'Id': 'alice'},
    };
    setUp(() async {
      SharedPreferences.setMockInitialValues({});
      saved = _ControlledStore();
      await saved.init();
      final preferenceStore = PreferenceStore();
      await preferenceStore.init();
      preferences = AuthenticationPreferences(preferenceStore);
      await saved.putServer(server);
      // Use a distinct server ID for the same token on an unrelated server.
      await saved.putServer(
        Server(
          id: 'other-server',
          name: 'Other',
          address: 'https://other.test',
          version: '12',
          serverType: ServerType.jellyfin,
          dateAdded: DateTime(2026),
        ),
      );
      await saved.putUser(user('alice', 'revoked-token'));
      await saved.putUser(user('bob', 'other-token'));
      await saved.putUser(
        user('alice', 'revoked-token', serverId: 'other-server'),
      );
      users = UserRepository()..setCurrentUser(user('alice', 'revoked-token'));
      GetIt.instance
        ..registerSingleton<AuthenticationStore>(saved)
        ..registerSingleton<AuthenticationPreferences>(preferences)
        ..registerSingleton<UserRepository>(users);
    });
    tearDown(() async {
      users.dispose();
      await GetIt.instance.reset();
    });

    for (final action in ['cancel', 'discard', 'supersede', 'offline']) {
      test(
        '$action removes only matching saved credentials before revocation',
        () async {
          final loggedOut = Completer<void>();
          final adapter = _Adapter((options) {
            if (options.path.endsWith('/Sessions/Logout')) {
              expect(saved.getUser(server.id, 'alice'), isNull);
              expect(users.currentUser, isNull);
              loggedOut.complete();
              if (action == 'offline') {
                throw DioException(requestOptions: options);
              }
            }
            return {};
          });
          String? pending = jsonEncode({...attempt.toJson(), 'auth': revoked});
          final service = OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          switch (action) {
            case 'cancel':
              await service.cancel(attempt);
            case 'discard' || 'offline':
              await service.discardAuthentication(attempt, revoked);
            case 'supersede':
              service.supersedePending();
          }
          await loggedOut.future.timeout(const Duration(seconds: 1));
          expect(pending, isNull);
          expect(saved.getUser(server.id, 'alice'), isNull);
          expect(saved.getUser(server.id, 'bob')!.accessToken, 'other-token');
          expect(
            saved.getUser('other-server', 'alice')!.accessToken,
            'revoked-token',
          );
          final coldStore = AuthenticationStore();
          await coldStore.init();
          expect(coldStore.getUser(server.id, 'alice'), isNull);
        },
      );
    }

    for (final state in ['unused', 'newer', 'adopted']) {
      test('cold-start expiry cleans $state credentials safely', () async {
        final expired = OidcPwaHandoff(
          serverBaseUrl: attempt.serverBaseUrl,
          providerId: attempt.providerId,
          id: attempt.id,
          secret: attempt.secret,
          browserUri: attempt.browserUri,
          expiresAt: DateTime.now().subtract(const Duration(minutes: 1)),
        );
        if (state == 'newer') {
          final newer = user('alice', 'newer-token');
          await saved.putUser(newer);
          users.setCurrentUser(newer);
        } else if (state == 'adopted') {
          _registerActive(_ActiveClient(server.address, 'revoked-token'));
        }
        final loggedOut = Completer<void>();
        final adapter = _Adapter((options) {
          if (options.path.endsWith('/Sessions/Logout')) loggedOut.complete();
          return {};
        });
        String? pending = jsonEncode({...expired.toJson(), 'auth': revoked});
        final service = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => pending,
          writePending: (value) => pending = value,
        );
        expect(service.pendingHandoff(), isNull);
        if (state == 'adopted') {
          expect(pending, isNull);
          expect(adapter.requests, isEmpty);
          expect(
            saved.getUser(server.id, 'alice')!.accessToken,
            'revoked-token',
          );
        } else {
          expect((jsonDecode(pending!) as Map)['cancelled'], true);
          await loggedOut.future.timeout(const Duration(seconds: 1));
          expect(pending, isNull);
          expect(
            saved.getUser(server.id, 'alice')?.accessToken,
            state == 'newer' ? 'newer-token' : null,
          );
          expect(
            adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
            hasLength(1),
          );
          final coldStore = AuthenticationStore();
          await coldStore.init();
          expect(
            coldStore.getUser(server.id, 'alice')?.accessToken,
            state == 'newer' ? 'newer-token' : null,
          );
        }
        expect(saved.getUser(server.id, 'bob')!.accessToken, 'other-token');
        expect(
          saved.getUser('other-server', 'alice')!.accessToken,
          'revoked-token',
        );
        expect(service.isRetired(expired), true);
        expect(await service.poll(expired), isNull);
      });
    }

    test('cold expiry without cached credentials cancels the server request without redeeming it', () async {
      final cancelled = Completer<void>();
      final adapter = _Adapter((options) {
        if ((options.data as Map?)?['Cancel'] == true) cancelled.complete();
        return {};
      });
      String? pending = jsonEncode({
        ...attempt.toJson(),
        'expiresAt': DateTime.now()
            .subtract(const Duration(minutes: 1))
            .toIso8601String(),
      });
      final service = OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
        readPending: () => pending,
        writePending: (value) => pending = value,
      );
      expect(service.pendingHandoff(), isNull);
      await cancelled.future.timeout(const Duration(seconds: 1));
      expect(pending, isNull);
      expect(adapter.requests, hasLength(1));
      expect(saved.getUser(server.id, 'alice'), isNotNull);
    });

    test('an older handoff cannot delete newer saved credentials for the same user', () async {
      final newer = user('alice', 'newer-token');
      await saved.putUser(newer);
      users.setCurrentUser(newer);
      final adapter = _Adapter((_) => {});
      final service = OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
      );
      await service.discardAuthentication(attempt, revoked);
      expect(saved.getUser(server.id, 'alice')!.accessToken, 'newer-token');
      expect(users.currentUser, same(newer));
      expect(
        adapter.requests.single.headers['Authorization'],
        contains('revoked-token'),
      );
    });

    for (final context in [
      'first login',
      'first login before activation',
      'other server',
      'other server before activation',
      'same server',
    ]) {
      for (final rotate in [false, true]) {
        test(
          'failed $context restores clients and profiles (rotated: $rotate)',
          () async {
            final before = user('alice', 'original-profile-token').copyWith(
              jellyfinSessionDeviceId: 'saved-device',
              jellyfinSessionClient: 'Moonfin',
            );
            if (context.startsWith('first login')) {
              await saved.removeUser(server.id, 'alice');
              users.setCurrentUser(null);
            } else {
              await saved.putUser(before);
            }
            final online = _bindingClient(server.address);
            addTearDown(online.dispose);
            GetIt.instance.registerSingleton<MediaServerClientFactory>(
              _TargetFactory(online, server.id),
            );
            MediaServerClient? previousActive;
            if (context == 'same server') {
              online.accessToken = 'other-token';
              online.userId = 'bob';
              previousActive = _wrapClient(online);
              users.setCurrentUser(saved.getUser(server.id, 'bob'));
            } else if (context.startsWith('other server')) {
              final previous = _bindingClient('https://other.test')
                ..accessToken = 'previous-server-token'
                ..userId = 'bob';
              addTearDown(previous.dispose);
              previousActive = _wrapClient(previous);
              final previousUser = user(
                'bob',
                'previous-server-token',
                serverId: 'other-server',
              );
              await saved.putUser(previousUser);
              users.setCurrentUser(previousUser);
            }
            if (previousActive != null) {
              GetIt.instance.registerSingleton<MediaServerClient>(
                previousActive,
              );
            }
            String? pending;
            final tokensAtLogout = <String?>[];
            final adapter = _Adapter((options) {
              if (options.path.endsWith('/Sessions/Logout')) {
                tokensAtLogout.add(online.accessToken);
              }
              return options.path.contains('/Poll/')
                  ? {'Status': 'complete'}
                  : revoked;
            });
            final service = OidcPwaHandoffService(
              dio: Dio()..httpClientAdapter = adapter,
              exchangeStore: OidcPwaHandoffExchangeStore(),
              readPending: () => pending,
              writePending: (value) => pending = value,
            );
            final repository = AuthRepository(
              saved,
              preferences,
              _CommittedSession(null),
              users,
            );
            addTearDown(repository.dispose);
            service.remember(attempt);
            final auth = (await service.poll(attempt))!;
            expect(
              await service.processCompletion(attempt, () async {
                await repository.authenticateWith(
                  client: online,
                  serverId: server.id,
                  request: () async => auth,
                  oidcHandoffToken: 'revoked-token',
                );
                if (rotate) {
                  final bound = await bindJellyfinWebSession(
                    client: online,
                    user: saved.getUser(server.id, 'alice')!,
                    saveUser: saved.putUser,
                    updateDeviceInfo: (device) => online.deviceInfo = device,
                  );
                  users.setCurrentUser(bound);
                }
                if (!context.endsWith('before activation')) {
                  if (GetIt.instance.isRegistered<MediaServerClient>()) {
                    await GetIt.instance.unregister<MediaServerClient>();
                  }
                  GetIt.instance.registerSingleton<MediaServerClient>(
                    _wrapClient(online),
                  );
                }
                service.rejectCompletion(auth);
                return true;
              }),
              true,
            );
            final expectedToken = context == 'same server'
                ? 'other-token'
                : context.startsWith('first login')
                ? null
                : before.accessToken;
            expect(online.accessToken, expectedToken);
            expect(
              online.userId,
              context == 'same server'
                  ? 'bob'
                  : context.startsWith('first login')
                  ? null
                  : 'alice',
            );
            expect(tokensAtLogout, everyElement(expectedToken));
            expect(tokensAtLogout, hasLength(rotate ? 2 : 1));
            if (context.startsWith('other server')) {
              expect(GetIt.instance<MediaServerClient>(), same(previousActive));
            }
            expect(
              saved.getUser(server.id, 'alice')?.toJson(),
              context.startsWith('first login') ? null : before.toJson(),
            );
            expect(pending, isNull);
          },
        );
      }
    }

    for (final terminal in ['reject', 'cancel', 'expire', 'adopt', 'newer']) {
      test(
        'rotated handoff credentials survive restart ownership checks on $terminal',
        () async {
          final before = user('alice', 'original-profile-token');
          await saved.putUser(before);
          final online = _bindingClient(server.address);
          addTearDown(online.dispose);
          String? pending;
          final adapter = _Adapter(
            (options) => options.path.contains('/Poll/')
                ? {'Status': 'complete'}
                : revoked,
          );
          OidcPwaHandoffService service() => OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          final original = service();
          final repository = AuthRepository(
            saved,
            preferences,
            _CommittedSession(null),
            users,
          );
          addTearDown(repository.dispose);
          original.remember(attempt);
          final auth = (await original.poll(attempt))!;
          await original.processCompletion(attempt, () async {
            await repository.authenticateWith(
              client: online,
              serverId: server.id,
              request: () async => auth,
              oidcHandoffToken: 'revoked-token',
            );
            await bindJellyfinWebSession(
              client: online,
              user: saved.getUser(server.id, 'alice')!,
              saveUser: saved.putUser,
              updateDeviceInfo: (device) => online.deviceInfo = device,
            );
            return false;
          });
          expect(
            (jsonDecode(pending!) as Map)['issuedTokens'],
            containsAll(['revoked-token', 'bound-token']),
          );
          if (terminal == 'adopt') {
            expect(
              await saved.markSessionCommitted(
                server.id,
                'alice',
                'bound-token',
              ),
              true,
            );
          } else if (terminal == 'newer') {
            await saved.putUser(user('alice', 'newer-token'));
            await saved.markSessionCommitted(server.id, 'alice', 'newer-token');
          }
          final cold = AuthenticationStore();
          await cold.init();
          await GetIt.instance.unregister<AuthenticationStore>();
          GetIt.instance.registerSingleton<AuthenticationStore>(cold);
          users.setCurrentUser(null);
          final restarted = service();
          if (terminal == 'reject') {
            final replayed = (await restarted.poll(attempt))!;
            final replayRepository = AuthRepository(
              cold,
              preferences,
              _CommittedSession(null),
              users,
            );
            addTearDown(replayRepository.dispose);
            await restarted.processCompletion(attempt, () async {
              await replayRepository.authenticateWith(
                client: online,
                serverId: server.id,
                request: () async => replayed,
                oidcHandoffToken: 'revoked-token',
              );
              restarted.rejectCompletion(replayed);
              return true;
            });
          } else if (terminal == 'expire') {
            final data = jsonDecode(pending!) as Map<String, dynamic>;
            data['expiresAt'] = DateTime.now()
                .subtract(const Duration(minutes: 1))
                .toIso8601String();
            pending = jsonEncode(data);
            expect(await restarted.resumePendingHandoff(), isNull);
          } else if (terminal == 'adopt') {
            expect(await restarted.resumePendingHandoff(), isNull);
          } else {
            await restarted.cancel(attempt);
          }
          expect(
            cold.getUser(server.id, 'alice')!.accessToken,
            terminal == 'adopt'
                ? 'bound-token'
                : terminal == 'newer'
                ? 'newer-token'
                : before.accessToken,
          );
          final loggedOut = adapter.requests
              .where((r) => r.path.endsWith('/Sessions/Logout'))
              .toList();
          expect(loggedOut, hasLength(terminal == 'adopt' ? 0 : 2));
          if (terminal != 'adopt') {
            expect(
              loggedOut.map((r) => r.headers['Authorization']),
              containsAll([contains('revoked-token'), contains('bound-token')]),
            );
          }
          expect(pending, isNull);
        },
      );
    }

    test(
      'failed token-lineage journaling keeps a rotated profile recoverable',
      () async {
        final before = user('alice', 'original-profile-token');
        await saved.putUser(before);
        final online = _bindingClient(server.address);
        addTearDown(online.dispose);
        final adapter = _Adapter(
          (options) => options.path.contains('/Poll/')
              ? {'Status': 'complete'}
              : revoked,
        );
        String? pending;
        var allowReplacementJournal = false;
        OidcPwaHandoffService service() => OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => pending,
          writePending: (value) {
            final tokens = value == null
                ? null
                : (jsonDecode(value) as Map)['issuedTokens'] as List?;
            if (allowReplacementJournal ||
                tokens?.contains('bound-token') != true) {
              pending = value;
            }
          },
        );
        final original = service();
        final repository = AuthRepository(
          saved,
          preferences,
          _CommittedSession(null),
          users,
        );
        addTearDown(repository.dispose);
        original.remember(attempt);
        final auth = (await original.poll(attempt))!;
        await expectLater(
          original.processCompletion(attempt, () async {
            await repository.authenticateWith(
              client: online,
              serverId: server.id,
              request: () async => auth,
              oidcHandoffToken: 'revoked-token',
            );
            await bindJellyfinWebSession(
              client: online,
              user: saved.getUser(server.id, 'alice')!,
              saveUser: saved.putUser,
              updateDeviceInfo: (device) => online.deviceInfo = device,
            );
            return false;
          }),
          throwsStateError,
        );
        expect(original.isCompleting(attempt), false);
        expect(saved.getUser(server.id, 'alice')!.accessToken, 'bound-token');
        expect(
          saved.getUser(server.id, 'alice')!.oidcHandoffToken,
          'revoked-token',
        );
        allowReplacementJournal = true;
        final cold = AuthenticationStore();
        await cold.init();
        await GetIt.instance.unregister<AuthenticationStore>();
        GetIt.instance.registerSingleton<AuthenticationStore>(cold);
        users.setCurrentUser(null);
        await service().cancel(attempt);
        expect(cold.getUser(server.id, 'alice')!.toJson(), before.toJson());
        expect(
          adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
          hasLength(2),
        );
        expect(pending, isNull);
      },
    );

    for (final wrappedSnapshot in [false, true]) {
      for (final outcome in ['rejected', 'newer', 'adopted']) {
        test(
          'rewrapping preserves $outcome client ownership (wrapped snapshot: $wrappedSnapshot)',
          () async {
            final originalProfile = user('alice', 'original-profile-token');
            await saved.putUser(originalProfile);
            final previous = saved.getUser(server.id, 'bob')!;
            users.setCurrentUser(previous);
            final online =
                JellyfinMediaServerClient(
                    baseUrl: server.address,
                    deviceInfo: const DeviceInfo(
                      id: 'test-device',
                      name: 'Test',
                      appName: 'Moonfin',
                      appVersion: 'test',
                    ),
                  )
                  ..accessToken = previous.accessToken
                  ..userId = previous.id;
            addTearDown(online.dispose);
            final MediaServerClient captured = wrappedSnapshot
                ? _wrapClient(online)
                : online;
            GetIt.instance.registerSingleton<MediaServerClient>(captured);
            String? tokenAtRevocation;
            final adapter = _Adapter((options) {
              if (options.path.endsWith('/Sessions/Logout')) {
                tokenAtRevocation =
                    GetIt.instance<MediaServerClient>().accessToken;
              }
              return options.path.contains('/Poll/')
                  ? {'Status': 'complete'}
                  : revoked;
            });
            String? pending;
            final service = OidcPwaHandoffService(
              dio: Dio()..httpClientAdapter = adapter,
              exchangeStore: OidcPwaHandoffExchangeStore(),
              readPending: () => pending,
              writePending: (value) => pending = value,
            );
            service.remember(attempt);
            final auth = (await service.poll(attempt))!;
            expect(
              await service.processCompletion(attempt, () async {
                captured.accessToken = 'revoked-token';
                captured.userId = 'alice';
                final imported = user('alice', 'revoked-token');
                await saved.putUser(imported);
                users.setCurrentUser(imported);
                // Session switching replaces the registered wrapper but continues
                // to use the factory's same cached online client.
                await GetIt.instance.unregister<MediaServerClient>();
                GetIt.instance.registerSingleton<MediaServerClient>(
                  _wrapClient(online),
                );
                if (outcome == 'newer') {
                  online.accessToken = 'newer-token';
                  online.userId = 'bob';
                  final newer = user('bob', 'newer-token');
                  await saved.putUser(newer);
                  users.setCurrentUser(newer);
                } else if (outcome == 'adopted') {
                  expect(
                    await saved.markSessionCommitted(
                      server.id,
                      'alice',
                      'revoked-token',
                    ),
                    true,
                  );
                }
                service.rejectCompletion(auth);
                return true;
              }),
              true,
            );
            final active = GetIt.instance<MediaServerClient>();
            expect(active, isNot(same(captured)));
            expect(onlineClientOf(active), same(online));
            final expectedToken = switch (outcome) {
              'rejected' => previous.accessToken,
              'newer' => 'newer-token',
              _ => 'revoked-token',
            };
            final expectedUser = outcome == 'adopted' ? 'alice' : 'bob';
            for (final client in [online, captured, active]) {
              expect(client.accessToken, expectedToken);
              expect(client.userId, expectedUser);
            }
            expect(users.currentUser?.id, expectedUser);
            expect(
              saved.getUser(server.id, 'alice')!.accessToken,
              outcome == 'adopted'
                  ? 'revoked-token'
                  : originalProfile.accessToken,
            );
            expect(
              tokenAtRevocation,
              outcome == 'adopted' ? null : expectedToken,
            );
            expect(
              adapter.requests.where(
                (r) => r.path.endsWith('/Sessions/Logout'),
              ),
              hasLength(outcome == 'adopted' ? 0 : 1),
            );
            expect(pending, isNull);
          },
        );
      }
    }

    for (final committedToken in <String?>[null, 'previous-token']) {
      test(
        'a mutated client is not proof of adoption (committed: $committedToken)',
        () async {
          GetIt.instance.registerSingleton<MediaServerClient>(
            _ActiveClient(server.address, 'revoked-token'),
          );
          GetIt.instance.registerSingleton<SessionRepository>(
            _CommittedSession(
              committedToken == null
                  ? null
                  : (
                      serverBaseUrl: attempt.serverBaseUrl,
                      accessToken: committedToken,
                    ),
            ),
          );
          final adapter = _Adapter((_) => {});
          String? pending = jsonEncode({...attempt.toJson(), 'auth': revoked});
          final service = OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          await service.cancel(attempt);
          expect(saved.getUser(server.id, 'alice'), isNull);
          expect(
            adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
            hasLength(1),
          );
          expect(pending, isNull);
        },
      );
    }

    test(
      'inactive profile rollback retires the request before yielding',
      () async {
        final before = user(
          'alice',
          'old-profile-token',
        ).copyWith(name: 'Saved Alice', isAdministrator: true);
        await saved.putUser(before);
        final active = saved.getUser(server.id, 'bob')!;
        users.setCurrentUser(active);
        String? pending;
        final adapter = _Adapter(
          (options) => options.path.contains('/Poll/')
              ? {'Status': 'complete'}
              : revoked,
        );
        final exchanges = OidcPwaHandoffExchangeStore();
        OidcPwaHandoffService service() => OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: exchanges,
          readPending: () => pending,
          writePending: (value) => pending = value,
        );
        final original = service();
        final replacement = service();
        original.remember(attempt);
        final auth = (await original.poll(attempt))!;
        final processing = original.processCompletion(attempt, () async {
          final imported = user('alice', 'revoked-token');
          await saved.putUser(imported);
          users.setCurrentUser(imported);
          original.rejectCompletion(auth);
          saved.releaseWrite = Completer<void>();
          return true;
        });
        await saved.writeBlocked.future.timeout(const Duration(seconds: 1));
        expect(original.isCompleting(attempt), true);
        expect(replacement.isRetired(attempt), true);
        expect(await replacement.poll(attempt), isNull);
        expect(
          await replacement.processCompletion(attempt, () async {
            fail(
              'A replacement must not run while rejection rollback is in progress',
            );
          }),
          false,
        );
        expect(adapter.requests, hasLength(2));
        expect(saved.getUser(server.id, 'alice')!.toJson(), before.toJson());
        expect(users.currentUser, same(active));
        saved.releaseWrite!.complete();
        expect(await processing, true);
        expect(original.isCompleting(attempt), false);
        expect(pending, isNull);
        expect(
          adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
          hasLength(1),
        );
        final coldStore = AuthenticationStore();
        await coldStore.init();
        expect(
          coldStore.getUser(server.id, 'alice')!.toJson(),
          before.toJson(),
        );
      },
    );

    test(
      'rollback does not overwrite a newer token saved for the inactive target',
      () async {
        await saved.putUser(user('alice', 'old-profile-token'));
        final active = saved.getUser(server.id, 'bob')!;
        users.setCurrentUser(active);
        final adapter = _Adapter(
          (options) => options.path.contains('/Poll/')
              ? {'Status': 'complete'}
              : revoked,
        );
        final service = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
        );
        final auth = (await service.poll(attempt))!;
        final newer = user('alice', 'newer-token');
        expect(
          await service.processCompletion(attempt, () async {
            await saved.putUser(user('alice', 'revoked-token'));
            await saved.putUser(newer);
            users.setCurrentUser(newer);
            service.rejectCompletion(auth);
            return true;
          }),
          true,
        );
        expect(saved.getUser(server.id, 'alice')!.accessToken, 'newer-token');
        expect(users.currentUser, same(newer));
        expect(
          adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
          hasLength(1),
        );
      },
    );

    for (final expired in [false, true]) {
      test(
        'cold restart preserves a completed session (expired: $expired)',
        () async {
          final pendingAttempt = OidcPwaHandoff(
            serverBaseUrl: attempt.serverBaseUrl,
            providerId: attempt.providerId,
            id: attempt.id,
            secret: attempt.secret,
            browserUri: attempt.browserUri,
            expiresAt: DateTime.now().add(Duration(minutes: expired ? -1 : 5)),
          );
          final pendingSnapshot = jsonEncode({
            ...pendingAttempt.toJson(),
            'auth': revoked,
          });
          expect(
            await saved.markSessionCommitted(
              server.id,
              'alice',
              'revoked-token',
            ),
            true,
          );
          final coldStore = AuthenticationStore();
          await coldStore.init();
          await GetIt.instance.unregister<AuthenticationStore>();
          GetIt.instance.registerSingleton<AuthenticationStore>(coldStore);
          users.setCurrentUser(null);
          expect(GetIt.instance.isRegistered<SessionRepository>(), false);
          final adapter = _Adapter((_) => {});
          String? pending = pendingSnapshot;
          final service = OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          expect(service.pendingHandoff(), isNull);
          expect(pending, isNull);
          expect(service.isRetired(pendingAttempt), true);
          await service.cancel(pendingAttempt);
          await service.discardAuthentication(pendingAttempt, revoked);
          expect(adapter.requests, isEmpty);
          final profile = coldStore.getUser(server.id, 'alice')!;
          expect(profile.accessToken, 'revoked-token');
          expect(profile.sessionCommitted, true);
        },
      );
    }

    test(
      'commit ownership is token-specific and survives profile updates',
      () async {
        expect(
          await saved.markSessionCommitted(
            server.id,
            'alice',
            'different-token',
          ),
          false,
        );
        expect(saved.getUser(server.id, 'alice')!.sessionCommitted, false);
        expect(
          await saved.markSessionCommitted(server.id, 'alice', 'revoked-token'),
          true,
        );
        await saved.putUser(
          user('alice', 'revoked-token').copyWith(name: 'Updated'),
        );
        expect(saved.getUser(server.id, 'alice')!.sessionCommitted, true);
        final committed = saved.getUser(server.id, 'alice')!;
        expect(
          committed.copyWith(accessToken: 'new-import').sessionCommitted,
          false,
        );
        await saved.putUser(user('alice', 'new-import'));
        final coldStore = AuthenticationStore();
        await coldStore.init();
        expect(coldStore.getUser(server.id, 'alice')!.sessionCommitted, false);
      },
    );

    test('commit persists the resolved token for a legacy profile', () async {
      await saved.putUser(user('legacy', ''));
      expect(
        await saved.markSessionCommitted(server.id, 'legacy', 'resolved-token'),
        true,
      );
      final coldStore = AuthenticationStore();
      await coldStore.init();
      expect(
        coldStore.getUser(server.id, 'legacy')!.accessToken,
        'resolved-token',
      );
      expect(coldStore.getUser(server.id, 'legacy')!.sessionCommitted, true);
    });

    for (final terminal in ['reject', 'cancel', 'expire']) {
      test(
        'an interrupted import retains the original snapshot through $terminal',
        () async {
          final request = _ExpiringHandoff(attempt);
          final loggedOut = Completer<void>();
          final before = user('alice', 'original-profile-token').copyWith(
            name: 'Original Alice',
            isAdministrator: true,
            sessionCommitted: true,
          );
          await saved.putUser(before);
          final active = saved.getUser(server.id, 'bob')!;
          users.setCurrentUser(active);
          final adapter = _Adapter((options) {
            if (options.path.endsWith('/Sessions/Logout')) loggedOut.complete();
            return options.path.contains('/Poll/')
                ? {'Status': 'complete'}
                : revoked;
          });
          final exchanges = OidcPwaHandoffExchangeStore();
          String? pending;
          OidcPwaHandoffService service() => OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: exchanges,
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          final original = service();
          original.remember(request);
          await original.poll(request);
          expect(
            await original.processCompletion(request, () async {
              final imported = user('alice', 'revoked-token');
              await saved.putUser(imported);
              users.setCurrentUser(imported);
              return false; // The originating screen was disposed after import.
            }),
            false,
          );
          expect(
            saved.getUser(server.id, 'alice')!.accessToken,
            'revoked-token',
          );
          expect(pending, isNotNull);
          final replacement = service();
          if (terminal == 'reject') {
            final resumed = (await replacement.poll(request))!;
            expect(
              await replacement.processCompletion(request, () async {
                // Another screen imported the cached result before rejecting it.
                await saved.putUser(user('alice', 'revoked-token'));
                replacement.rejectCompletion(resumed);
                return true;
              }),
              true,
            );
          } else if (terminal == 'cancel') {
            await replacement.cancel(request);
          } else {
            request.forceExpired = true;
            expect(replacement.pendingHandoff(), isNull);
          }
          await loggedOut.future.timeout(const Duration(seconds: 1));
          final coldStore = AuthenticationStore();
          await coldStore.init();
          expect(
            coldStore.getUser(server.id, 'alice')!.toJson(),
            before.toJson(),
          );
          expect(users.currentUser, same(active));
          expect(pending, isNull);
          expect(
            adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
            hasLength(1),
          );
          expect(await original.poll(request), isNull);
        },
      );
    }

    for (final terminal in ['reject', 'cancel', 'expire']) {
      test(
        'cold restart restores the original saved profile and last account on $terminal',
        () async {
          final before = user('alice', 'original-profile-token').copyWith(
            name: 'Saved Alice',
            sessionCommitted: true,
            jellyfinSessionDeviceId: 'original-device',
            jellyfinSessionClient: 'Moonfin',
          );
          await saved.putUser(before);
          await preferences.setLastServerId('other-server');
          await preferences.setLastUserId('previous-user');
          await preferences.setAutoLogin('other-server', 'pinned-user');
          String? pending;
          final loggedOut = Completer<void>();
          final adapter = _Adapter((options) {
            if (options.path.endsWith('/Sessions/Logout')) loggedOut.complete();
            return options.path.contains('/Poll/')
                ? {'Status': 'complete'}
                : revoked;
          });
          OidcPwaHandoffService service() => OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          final original = service();
          original.remember(attempt);
          await original.poll(attempt);
          expect(
            await original.processCompletion(attempt, () async {
              await saved.putUser(user('alice', 'revoked-token'));
              await preferences.setLastServerId(server.id);
              await preferences.setLastUserId('alice');
              return false;
            }),
            false,
          );

          // Reload every persisted store and discard the exchange's runtime state.
          final coldStore = AuthenticationStore();
          await coldStore.init();
          final coldPreferences = PreferenceStore();
          await coldPreferences.init();
          await GetIt.instance.unregister<AuthenticationStore>();
          await GetIt.instance.unregister<AuthenticationPreferences>();
          GetIt.instance
            ..registerSingleton<AuthenticationStore>(coldStore)
            ..registerSingleton<AuthenticationPreferences>(
              AuthenticationPreferences(coldPreferences),
            );
          users.setCurrentUser(null);
          final replacement = service();
          if (terminal == 'reject') {
            final restored = replacement.restore(server.address, [provider])!;
            final auth = (await replacement.poll(restored))!;
            await replacement.processCompletion(restored, () async {
              replacement.rejectCompletion(auth);
              return true;
            });
          } else if (terminal == 'cancel') {
            await replacement.cancel(replacement.pendingHandoff()!);
          } else {
            final stored = jsonDecode(pending!) as Map<String, dynamic>;
            stored['expiresAt'] = DateTime.now()
                .subtract(const Duration(minutes: 1))
                .toIso8601String();
            pending = jsonEncode(stored);
            expect(replacement.pendingHandoff(), isNull);
          }
          await loggedOut.future.timeout(const Duration(seconds: 1));
          final persisted = AuthenticationStore();
          await persisted.init();
          expect(
            persisted.getUser(server.id, 'alice')?.toJson(),
            before.toJson(),
          );
          final selectors = GetIt.instance<AuthenticationPreferences>();
          expect(selectors.savedLastServerId, 'other-server');
          expect(selectors.savedLastUserId, 'previous-user');
          expect(selectors.savedAutoLoginServerId, 'other-server');
          expect(selectors.savedAutoLoginUserId, 'pinned-user');
          expect(pending, isNull);
          expect(users.currentUser, isNull);
          expect(
            adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
            hasLength(1),
          );
        },
      );
    }

    for (final selection in ['same profile', 'another account']) {
      test(
        'persisted rollback preserves a newer selection of $selection',
        () async {
          final before = user('alice', 'original-token');
          await saved.putUser(before);
          await preferences.setLastServerId('other-server');
          await preferences.setLastUserId('previous-user');
          String? pending;
          final adapter = _Adapter(
            (options) => options.path.contains('/Poll/')
                ? {'Status': 'complete'}
                : revoked,
          );
          OidcPwaHandoffService service() => OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          final original = service();
          original.remember(attempt);
          await original.poll(attempt);
          await original.processCompletion(attempt, () async {
            await saved.putUser(user('alice', 'revoked-token'));
            await preferences.setLastServerId(server.id);
            await preferences.setLastUserId('alice');
            return false;
          });
          final sameProfile = selection == 'same profile';
          final selected = user(
            sameProfile ? 'alice' : 'bob',
            'newer-token',
          ).copyWith(sessionCommitted: true);
          await saved.putUser(selected);
          await preferences.setLastUserId(selected.id);
          users.setCurrentUser(selected);
          await service().cancel(attempt);
          expect(preferences.savedLastServerId, server.id);
          expect(preferences.savedLastUserId, selected.id);
          expect(users.currentUser, same(selected));
          expect(
            saved.getUser(server.id, selected.id)!.accessToken,
            'newer-token',
          );
          expect(
            saved.getUser(server.id, 'alice')!.accessToken,
            sameProfile ? 'newer-token' : 'original-token',
          );
          expect(pending, isNull);
          expect(
            adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
            hasLength(1),
          );
        },
      );
    }

    test(
      'snapshot write failure prevents import and leaves completion retryable',
      () async {
        final before = user('alice', 'original-token');
        await saved.putUser(before);
        await preferences.setLastServerId(server.id);
        await preferences.setLastUserId('bob');
        var acceptSnapshot = false;
        String? pending;
        final adapter = _Adapter(
          (options) => options.path.contains('/Poll/')
              ? {'Status': 'complete'}
              : revoked,
        );
        final service = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => pending,
          writePending: (value) {
            if (acceptSnapshot ||
                value == null ||
                !(jsonDecode(value) as Map).containsKey('rollback')) {
              pending = value;
            }
          },
        );
        service.remember(attempt);
        await service.poll(attempt);
        await expectLater(
          service.processCompletion(attempt, () async {
            fail('Credentials must not be imported without a durable snapshot');
          }),
          throwsStateError,
        );
        expect(service.isCompleting(attempt), false);
        expect(
          saved.getUser(server.id, 'alice')!.accessToken,
          'original-token',
        );
        expect(preferences.savedLastUserId, 'bob');
        expect(service.pendingHandoff(), isNotNull);
        acceptSnapshot = true;
        expect(
          await service.processCompletion(attempt, () async {
            await saved.putUser(user('alice', 'revoked-token'));
            await preferences.setLastUserId('alice');
            return false;
          }),
          false,
        );
        await service.cancel(attempt);
        expect(
          saved.getUser(server.id, 'alice')!.accessToken,
          'original-token',
        );
        expect(preferences.savedLastUserId, 'bob');
        expect(pending, isNull);
      },
    );

    for (final terminal in ['reject', 'cancel', 'expire', 'supersede']) {
      test(
        'restart during $terminal keeps the rollback journal until restoration finishes',
        () async {
          final request = _ExpiringHandoff(attempt);
          final before = user('alice', 'original-token');
          await saved.putUser(before);
          await preferences.setLastServerId(server.id);
          await preferences.setLastUserId('bob');
          String? pending;
          final loggedOut = Completer<void>();
          final adapter = _Adapter((options) {
            if (options.path.endsWith('/Sessions/Logout') &&
                !loggedOut.isCompleted) {
              loggedOut.complete();
            }
            return options.path.contains('/Poll/')
                ? {'Status': 'complete'}
                : revoked;
          });
          OidcPwaHandoffService service() => OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          final original = service();
          original.remember(request);
          final auth = (await original.poll(request))!;
          await original.processCompletion(request, () async {
            await saved.putUser(user('alice', 'revoked-token'));
            await preferences.setLastUserId('alice');
            return false;
          });
          final release = saved.releaseRestore = Completer<void>();
          addTearDown(() {
            if (!release.isCompleted) release.complete();
          });
          Future<Object?>? finishing;
          switch (terminal) {
            case 'reject':
              finishing = original.processCompletion(request, () async {
                original.rejectCompletion(auth);
                return true;
              });
            case 'cancel':
              finishing = original.cancel(request);
            case 'expire':
              request.forceExpired = true;
              expect(original.pendingHandoff(), isNull);
            case 'supersede':
              original.supersedePending();
          }
          await saved.restoreStarted.future.timeout(const Duration(seconds: 1));
          expect((jsonDecode(pending!) as Map)['cancelled'], true);
          final coldStore = AuthenticationStore();
          await coldStore.init();
          await GetIt.instance.unregister<AuthenticationStore>();
          GetIt.instance.registerSingleton<AuthenticationStore>(coldStore);
          users.setCurrentUser(null);
          final replacement = service();
          expect(replacement.pendingHandoff(), isNull);
          await loggedOut.future.timeout(const Duration(seconds: 1));
          expect(
            coldStore.getUser(server.id, 'alice')!.toJson(),
            before.toJson(),
          );
          expect(preferences.savedLastUserId, 'bob');
          expect(pending, isNull);
          expect(await replacement.poll(request), isNull);
          release.complete();
          if (finishing != null) await finishing;
          // Let the original process's background expiry/supersession settle.
          await Future<void>.delayed(Duration.zero);
        },
      );
    }

    for (final phase in ['import', 'rollback']) {
      test('cold cleanup repairs a partial $phase account selector', () async {
        final before = user('alice', 'original-token');
        await saved.putUser(before);
        final preferenceStore = PreferenceStore();
        await preferenceStore.init();
        final interrupted = _InterruptedPreferences(preferenceStore);
        await interrupted.setLastServerId('other-server');
        await interrupted.setLastUserId('bob');
        await GetIt.instance.unregister<AuthenticationPreferences>();
        GetIt.instance.registerSingleton<AuthenticationPreferences>(
          interrupted,
        );
        String? pending;
        final adapter = _Adapter(
          (options) => options.path.contains('/Poll/')
              ? {'Status': 'complete'}
              : revoked,
        );
        OidcPwaHandoffService service() => OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => pending,
          writePending: (value) => pending = value,
        );
        final original = service();
        original.remember(attempt);
        await original.poll(attempt);
        await original.processCompletion(attempt, () async {
          await saved.putUser(user('alice', 'revoked-token'));
          await interrupted.setLastServerId(server.id);
          if (phase == 'rollback') await interrupted.setLastUserId('alice');
          return false;
        });
        if (phase == 'rollback') {
          interrupted.interruptUserWrite = true;
          await expectLater(original.cancel(attempt), throwsStateError);
          expect(interrupted.savedLastServerId, 'other-server');
          expect(interrupted.savedLastUserId, 'alice');
        } else {
          expect(interrupted.savedLastServerId, server.id);
          expect(interrupted.savedLastUserId, 'bob');
        }
        final coldStore = AuthenticationStore();
        await coldStore.init();
        final coldPreferences = PreferenceStore();
        await coldPreferences.init();
        await GetIt.instance.unregister<AuthenticationStore>();
        await GetIt.instance.unregister<AuthenticationPreferences>();
        GetIt.instance
          ..registerSingleton<AuthenticationStore>(coldStore)
          ..registerSingleton<AuthenticationPreferences>(
            AuthenticationPreferences(coldPreferences),
          );
        users.setCurrentUser(null);
        await service().cancel(attempt);
        final selectors = GetIt.instance<AuthenticationPreferences>();
        expect(selectors.savedLastServerId, 'other-server');
        expect(selectors.savedLastUserId, 'bob');
        expect(
          coldStore.getUser(server.id, 'alice')!.toJson(),
          before.toJson(),
        );
        expect(pending, isNull);
      });
    }

    for (final cold in [false, true]) {
      test(
        'a newer committed selection wins over a matching partial selector (cold: $cold)',
        () async {
          final before = user('alice', 'original-token');
          await saved.putUser(before);
          await preferences.setLastServerId('other-server');
          await preferences.setLastUserId('bob');
          String? pending;
          final adapter = _Adapter(
            (options) => options.path.contains('/Poll/')
                ? {'Status': 'complete'}
                : revoked,
          );
          OidcPwaHandoffService service() => OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          final original = service();
          original.remember(attempt);
          await original.poll(attempt);
          await original.processCompletion(attempt, () async {
            await saved.putUser(user('alice', 'revoked-token'));
            await preferences.setLastServerId(server.id);
            return false;
          });
          // Selecting the saved Bob profile commits the same pair that the
          // interrupted import left behind, without issuing a different token.
          expect(
            await saved.markSessionCommitted(server.id, 'bob', 'other-token'),
            true,
          );
          if (cold) {
            final reopened = AuthenticationStore();
            await reopened.init();
            await GetIt.instance.unregister<AuthenticationStore>();
            GetIt.instance.registerSingleton<AuthenticationStore>(reopened);
            users.setCurrentUser(null);
          }
          await service().cancel(attempt);
          expect(preferences.savedLastServerId, server.id);
          expect(preferences.savedLastUserId, 'bob');
          final persisted = AuthenticationStore();
          await persisted.init();
          expect(
            persisted.getUser(server.id, 'alice')!.toJson(),
            before.toJson(),
          );
          expect(
            persisted.getUser(server.id, 'bob')!.accessToken,
            'other-token',
          );
          expect(pending, isNull);
        },
      );
    }

    for (final action in ['cancel', 'discard']) {
      for (final failure in [false, true]) {
        test(
          '$action retains its journal through ${failure ? 'failed' : 'interrupted'} profile removal',
          () async {
            await saved.removeUser(server.id, 'alice');
            String? pending;
            final adapter = _Adapter(
              (options) => options.path.contains('/Poll/')
                  ? {'Status': 'complete'}
                  : revoked,
            );
            OidcPwaHandoffService service() => OidcPwaHandoffService(
              dio: Dio()..httpClientAdapter = adapter,
              exchangeStore: OidcPwaHandoffExchangeStore(),
              readPending: () => pending,
              writePending: (value) => pending = value,
            );
            final original = service();
            original.remember(attempt);
            final auth = (await original.poll(attempt))!;
            await original.processCompletion(attempt, () async {
              await saved.putUser(user('alice', 'revoked-token'));
              return false;
            });
            final release = saved.releaseRemoval = Completer<void>();
            saved.failRemoval = failure;
            addTearDown(() {
              if (!release.isCompleted) release.complete();
            });
            final cleanup = action == 'cancel'
                ? original.cancel(attempt)
                : original.discardAuthentication(attempt, auth);
            final result = failure
                ? expectLater(cleanup, throwsStateError)
                : cleanup;
            addTearDown(() async {
              if (!release.isCompleted) release.complete();
              await result;
            });
            await saved.removalStarted.future.timeout(
              const Duration(seconds: 1),
            );
            expect(pending, isNotNull);
            expect((jsonDecode(pending!) as Map)['cancelled'], true);
            expect(original.isCompleting(attempt), true);
            expect(
              saved.getUser(server.id, 'alice')!.accessToken,
              'revoked-token',
            );
            if (failure) {
              release.complete();
              await result;
              expect(pending, isNotNull);
            }
            final coldStore = AuthenticationStore();
            await coldStore.init();
            await GetIt.instance.unregister<AuthenticationStore>();
            GetIt.instance.registerSingleton<AuthenticationStore>(coldStore);
            users.setCurrentUser(null);
            final replacement = service();
            expect(await replacement.resumePendingHandoff(), isNull);
            expect(coldStore.getUser(server.id, 'alice'), isNull);
            expect(
              coldStore.getUser(server.id, 'bob')!.accessToken,
              'other-token',
            );
            expect(pending, isNull);
            expect(await replacement.poll(attempt), isNull);
            if (!failure) {
              release.complete();
              await result;
            }
          },
        );
      }
    }

    test('profile adoption while rollback is waiting preserves the committed profile', () async {
      await saved.putUser(user('alice', 'original-token'));
      String? pending;
      final adapter = _Adapter(
        (options) =>
            options.path.contains('/Poll/') ? {'Status': 'complete'} : revoked,
      );
      final service = OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
        readPending: () => pending,
        writePending: (value) => pending = value,
      );
      service.remember(attempt);
      await service.poll(attempt);
      await service.processCompletion(attempt, () async {
        await saved.putUser(user('alice', 'revoked-token'));
        return false;
      });
      final release = saved.releaseRestore = Completer<void>();
      final cleanup = service.cancel(attempt);
      addTearDown(() async {
        if (!release.isCompleted) release.complete();
        await cleanup;
      });
      await saved.restoreStarted.future;
      expect(
        await saved.markSessionCommitted(server.id, 'alice', 'revoked-token'),
        true,
      );
      release.complete();
      await cleanup;
      final reopened = AuthenticationStore();
      await reopened.init();
      expect(
        reopened.getUser(server.id, 'alice')!.accessToken,
        'revoked-token',
      );
      expect(reopened.getUser(server.id, 'alice')!.sessionCommitted, true);
      expect(
        adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
        isEmpty,
      );
      expect(pending, isNull);
    });

    for (final failed in [false, true]) {
      test(
        'a new handoff waits for ${failed ? 'failed' : 'unfinished'} cleanup without replacing its journal',
        () async {
          final before = user('alice', 'original-token');
          if (failed) {
            await saved.removeUser(server.id, 'alice');
          } else {
            await saved.putUser(before);
          }
          String? pending;
          final adapter = _Adapter(
            (options) => options.path.contains('/Poll/')
                ? {'Status': 'complete'}
                : revoked,
          );
          OidcPwaHandoffService service() => OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => pending,
            writePending: (value) => pending = value,
          );
          final original = service();
          original.remember(attempt);
          await original.poll(attempt);
          await original.processCompletion(attempt, () async {
            await saved.putUser(user('alice', 'revoked-token'));
            return false;
          });
          final release = saved.releaseRestore = failed
              ? null
              : Completer<void>();
          saved.failRemoval = failed;
          final cleanup = original.cancel(attempt);
          if (failed) {
            await expectLater(cleanup, throwsStateError);
          } else {
            addTearDown(() async {
              if (!release!.isCompleted) release.complete();
              await cleanup;
            });
            await saved.restoreStarted.future;
          }
          final newer = OidcPwaHandoff(
            serverBaseUrl: attempt.serverBaseUrl,
            providerId: attempt.providerId,
            id: 'n' * 43,
            secret: secret,
            browserUri: attempt.browserUri,
            expiresAt: attempt.expiresAt,
          );
          expect(() => original.remember(newer), throwsStateError);
          expect((jsonDecode(pending!) as Map)['id'], attempt.id);
          expect((jsonDecode(pending!) as Map)['cancelled'], true);
          final coldStore = AuthenticationStore();
          await coldStore.init();
          await GetIt.instance.unregister<AuthenticationStore>();
          GetIt.instance.registerSingleton<AuthenticationStore>(coldStore);
          users.setCurrentUser(null);
          final restarted = service();
          expect(await restarted.resumePendingHandoff(), isNull);
          expect(
            coldStore.getUser(server.id, 'alice')?.accessToken,
            failed ? null : 'original-token',
          );
          restarted.remember(newer);
          expect(restarted.pendingHandoff()?.id, newer.id);
          if (!failed) {
            release!.complete();
            await cleanup;
          }
          expect((jsonDecode(pending!) as Map)['id'], newer.id);
        },
      );
    }

    test(
      'remembering the same attempt retains its rollback snapshot',
      () async {
        await saved.putUser(user('alice', 'original-token'));
        String? pending;
        final adapter = _Adapter(
          (options) => options.path.contains('/Poll/')
              ? {'Status': 'complete'}
              : revoked,
        );
        final original = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => pending,
          writePending: (value) => pending = value,
        );
        original.remember(attempt);
        await original.poll(attempt);
        await original.processCompletion(attempt, () async {
          await saved.putUser(user('alice', 'revoked-token'));
          return false;
        });
        final snapshot = pending;
        original.remember(attempt);
        expect(pending, snapshot);
        final restarted = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => pending,
          writePending: (value) => pending = value,
        );
        await restarted.cancel(attempt);
        expect(
          saved.getUser(server.id, 'alice')!.accessToken,
          'original-token',
        );
      },
    );

    test(
      'profile adoption while removal is waiting preserves the token',
      () async {
        String? pending = jsonEncode({...attempt.toJson(), 'auth': revoked});
        final adapter = _Adapter((_) => {});
        final service = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => pending,
          writePending: (value) => pending = value,
        );
        final release = saved.releaseRemoval = Completer<void>();
        final cleanup = service.cancel(attempt);
        addTearDown(() async {
          if (!release.isCompleted) release.complete();
          await cleanup;
        });
        await saved.removalStarted.future;
        expect(
          await saved.markSessionCommitted(server.id, 'alice', 'revoked-token'),
          true,
        );
        release.complete();
        await cleanup;
        expect(saved.getUser(server.id, 'alice')!.accessToken, 'revoked-token');
        expect(saved.getUser(server.id, 'alice')!.sessionCommitted, true);
        expect(users.currentUser?.id, 'alice');
        expect(adapter.requests, isEmpty);
        expect(pending, isNull);
      },
    );

    test('credentials adopted by the active profile remain saved', () async {
      _registerActive(_ActiveClient(server.address, 'revoked-token'));
      final adapter = _Adapter((_) => {});
      String? pending = jsonEncode({...attempt.toJson(), 'auth': revoked});
      final service = OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
        readPending: () => pending,
        writePending: (value) => pending = value,
      );
      await service.cancel(attempt);
      expect(saved.getUser(server.id, 'alice')!.accessToken, 'revoked-token');
      expect((users.currentUser as PrivateUser).accessToken, 'revoked-token');
      expect(adapter.requests, isEmpty);
      expect(pending, isNull);
    });

    test('a new token saved during revocation survives cleanup', () async {
      final newer = user('alice', 'newer-token');
      final adapter = _Adapter((_) async {
        expect(saved.getUser(server.id, 'alice'), isNull);
        await saved.putUser(newer);
        users.setCurrentUser(newer);
        return {};
      });
      final service = OidcPwaHandoffService(
        dio: Dio()..httpClientAdapter = adapter,
        exchangeStore: OidcPwaHandoffExchangeStore(),
      );
      await service.discardAuthentication(attempt, revoked);
      expect(saved.getUser(server.id, 'alice')!.accessToken, 'newer-token');
      expect(users.currentUser, same(newer));
    });
  });
}
