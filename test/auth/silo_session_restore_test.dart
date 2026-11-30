import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:moonfin/auth/models/user.dart';
import 'package:moonfin/auth/services/silo_token_storage.dart';
import 'package:moonfin/auth/store/authentication_store.dart';
import 'package:server_core/server_core.dart';
import 'package:server_jellyfin/server_jellyfin.dart';
import 'package:server_silo/server_silo.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:shared_preferences_platform_interface/shared_preferences_platform_interface.dart';

import '../support/controlled_preferences_store.dart';

const _device = DeviceInfo(
  id: 'device',
  name: 'Device',
  appName: 'Moonfin',
  appVersion: '1.0.0',
);

final _now = DateTime.utc(2026, 10, 13, 12);

SiloTokens _pair(String n, {Duration left = const Duration(hours: 1)}) =>
    SiloTokens(
      accessToken: 'access-$n',
      refreshToken: 'refresh-$n',
      expiresAt: _now.add(left),
      lifetime: const Duration(hours: 1),
    );

PrivateUser _user({String? account = '9', String token = 'access-old'}) =>
    PrivateUser(
      id: 'main',
      name: 'Brady',
      serverId: 's1',
      accessToken: token,
      lastUsed: _now,
      siloAccountId: account,
    );

/// Refresh hands out pair "new", and `/account/me` answers any bearer token.
class _Silo implements HttpClientAdapter {
  final requests = <RequestOptions>[];
  bool refuseRefresh = false;
  final revokedRefreshTokens = <String>{};
  String nextPair = 'new';

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    if (options.uri.path == '/api/v2/auth/refresh' &&
        (refuseRefresh ||
            revokedRefreshTokens.contains(
              (options.data as Map)['refresh_token'],
            ))) {
      return ResponseBody.fromString(
        jsonEncode({
          'type': 'https://siloserver.org/docs/api/v2/problems/invalid_token',
          'status': 401,
          'detail': 'The refresh token is no longer valid.',
        }),
        401,
        headers: {
          Headers.contentTypeHeader: ['application/problem+json'],
        },
      );
    }
    final body = switch (options.uri.path) {
      '/api/v2/auth/refresh' => {
        'access_token': 'access-$nextPair',
        'refresh_token': 'refresh-$nextPair',
        'expires_in': 3600,
      },
      _ => {'id': '9', 'username': 'brady'},
    };
    return ResponseBody.fromString(
      jsonEncode(body),
      200,
      headers: {
        Headers.contentTypeHeader: ['application/json'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late AuthenticationStore store;
  late SiloTokenStorage storage;
  late _Silo server;
  late SiloMediaServerClient client;
  late ControlledPreferencesStore platform;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    platform = ControlledPreferencesStore();
    SharedPreferencesStorePlatform.instance = platform;
    store = AuthenticationStore();
    await store.init();
    storage = SiloTokenStorage(store);
    server = _Silo();
    client = SiloMediaServerClient(
      baseUrl: 'https://silo.example',
      deviceInfo: _device,
      httpClientAdapter: server,
      clock: () => _now,
    );
  });

  Future<void> rotateWithoutSaving() async {
    await store.putUser(_user());
    await storage.save('s1', '9', _pair('1'));
    storage.restore(client: client, user: _user());
    platform.onWrite = () async => false;
    await client.refreshSession();
    await pumpEventQueue();
    platform.onWrite = null;
    expect(store.getSiloTokens('s1', '9')!['refreshToken'], 'refresh-1');
    expect(client.session.tokens?.refreshToken, 'refresh-new');
  }

  for (final succeeds in [true, false]) {
    test(
      'a live refresh survives a ${succeeds ? 'pending' : 'failed'} save',
      () async {
        await storage.save('s1', '9', _pair('1'));
        storage.restore(client: client, user: _user());
        final writing = Completer<void>();
        final persist = Completer<bool>();
        platform.onWrite = () {
          if (!writing.isCompleted) writing.complete();
          return persist.future;
        };

        await client.refreshSession();
        await writing.future;
        if (!succeeds) {
          persist.complete(false);
          await pumpEventQueue();
        }
        try {
          storage.restore(client: client, user: _user());
          expect(client.session.tokens?.refreshToken, 'refresh-new');
          expect(client.accessToken, 'access-new');
        } finally {
          platform.onWrite = null;
          if (!persist.isCompleted) persist.complete(true);
          await pumpEventQueue();
        }
      },
    );
  }

  for (final fails in [true, false]) {
    test(
      'account switching keeps a ${fails ? 'failed' : 'pending'} refresh save',
      () async {
        await storage.save('s1', '9', _pair('1'));
        await storage.save('s1', '10', _pair('other'));
        storage.restore(client: client, user: _user());
        final writing = Completer<void>();
        final persist = Completer<bool>();
        platform.onWrite = () {
          if (!writing.isCompleted) writing.complete();
          return persist.future;
        };
        await client.refreshSession();
        await writing.future;
        if (fails) {
          persist.complete(false);
          await pumpEventQueue();
        }
        try {
          final otherStorage = SiloTokenStorage(store);
          otherStorage.restore(
            client: client,
            user: _user(account: '10'),
          );
          expect(client.session.tokens?.refreshToken, 'refresh-other');
          otherStorage.restore(client: client, user: _user());
          expect(client.session.tokens?.refreshToken, 'refresh-new');
          expect(client.accessToken, 'access-new');
          server.revokedRefreshTokens.add('refresh-1');
          expect(await client.refreshSession(), isTrue);
          expect(
            (server.requests.last.data as Map)['refresh_token'],
            'refresh-new',
          );
        } finally {
          platform.onWrite = null;
          if (!persist.isCompleted) persist.complete(true);
          await pumpEventQueue();
        }
      },
    );
  }

  test(
    'an unsaved rotation survives client replacement and unbinding',
    () async {
      await rotateWithoutSaving();
      storage.unbind(client);
      final replacement = SiloMediaServerClient(
        baseUrl: 'https://silo.example',
        deviceInfo: _device,
        httpClientAdapter: server,
        clock: () => _now,
      );
      SiloTokenStorage(store).restore(client: replacement, user: _user());

      expect(replacement.session.tokens?.refreshToken, 'refresh-new');
      expect(
        SiloTokenStorage(store).read('s1', '9')?.refreshToken,
        'refresh-new',
      );
      await storage.save('s2', '9', _pair('other-server'));
      storage.restore(
        client: replacement,
        user: _user().copyWith(serverId: 's2'),
      );
      expect(replacement.session.tokens?.refreshToken, 'refresh-other-server');
      storage.restore(client: replacement, user: _user());
      expect(replacement.session.tokens?.refreshToken, 'refresh-new');
    },
  );

  test('two accounts retain their own unsaved rotations', () async {
    await rotateWithoutSaving();
    await storage.save('s1', '10', _pair('other'));
    storage.restore(
      client: client,
      user: _user(account: '10'),
    );
    server.nextPair = 'other-new';
    platform.onWrite = () async => false;
    await client.refreshSession();
    await pumpEventQueue();
    platform.onWrite = null;

    storage.restore(client: client, user: _user());
    expect(client.session.tokens?.refreshToken, 'refresh-new');
    storage.restore(
      client: client,
      user: _user(account: '10'),
    );
    expect(client.session.tokens?.refreshToken, 'refresh-other-new');
  });

  test(
    'an earlier successful save cannot discard a newer failed rotation',
    () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.save('s1', '10', _pair('other'));
      storage.restore(client: client, user: _user());
      final writing = Completer<void>();
      final firstWrite = Completer<bool>();
      platform.onWrite = () {
        if (!writing.isCompleted) {
          writing.complete();
          return firstWrite.future;
        }
        return Future.value(false);
      };
      await client.refreshSession();
      await writing.future;
      server.nextPair = 'newer';
      await client.refreshSession();
      storage.restore(
        client: client,
        user: _user(account: '10'),
      );
      firstWrite.complete(true);
      await pumpEventQueue();
      platform.onWrite = null;

      expect(store.getSiloTokens('s1', '9')!['refreshToken'], 'refresh-new');
      storage.restore(client: client, user: _user());
      expect(client.session.tokens?.refreshToken, 'refresh-newer');
    },
  );

  test('a new login supersedes an unsaved rotation', () async {
    await rotateWithoutSaving();
    await storage.save('s1', '9', _pair('new-login'), newLogin: true);

    storage.restore(client: client, user: _user());

    expect(client.session.tokens?.refreshToken, 'refresh-new-login');
    expect(storage.read('s1', '9')?.refreshToken, 'refresh-new-login');
    expect(await client.refreshSession(), isTrue);
    await pumpEventQueue();
    expect(store.getSiloTokens('s1', '9')!['refreshToken'], 'refresh-new');
  });

  test(
    'callbacks from an older login cannot replace or end a new login',
    () async {
      await rotateWithoutSaving();
      final oldRotation = client.session.onTokensChanged!;
      final oldRefusal = client.session.onSessionEnded!;
      await storage.save('s1', '9', _pair('new-login'), newLogin: true);

      oldRotation(_pair('late-old-login'));
      oldRefusal(SiloSessionEnd.expired);
      await pumpEventQueue();
      expect(storage.read('s1', '9')?.refreshToken, 'refresh-new-login');
      expect(
        store.getSiloTokens('s1', '9')!['refreshToken'],
        'refresh-new-login',
      );
    },
  );

  test(
    'a failed new login save preserves the earlier unsaved rotation',
    () async {
      await rotateWithoutSaving();
      platform.onWrite = () async => false;
      await expectLater(
        storage.save('s1', '9', _pair('failed-login'), newLogin: true),
        throwsStateError,
      );
      platform.onWrite = null;
      client.session.clear();
      storage.restore(client: client, user: _user());

      expect(client.session.tokens?.refreshToken, 'refresh-new');
    },
  );

  for (final removal in ['account', 'last profile', 'server']) {
    test('removing the $removal invalidates its unsaved rotation', () async {
      await rotateWithoutSaving();
      switch (removal) {
        case 'account':
          await store.removeSiloAccount('s1', '9');
        case 'last profile':
          await store.removeUser('s1', 'main');
        case 'server':
          await store.removeServer('s1');
      }
      expect(SiloTokenStorage(store).read('s1', '9'), isNull);

      await storage.save('s1', '9', _pair('re-added'));
      storage.restore(client: client, user: _user());
      expect(client.session.tokens?.refreshToken, 'refresh-re-added');
    });
  }

  test('a refused login stays ended while its removal is pending', () async {
    await storage.save('s1', '9', _pair('1'));
    storage.restore(client: client, user: _user());
    server.refuseRefresh = true;
    final writing = Completer<void>();
    final persist = Completer<bool>();
    platform.onWrite = () {
      writing.complete();
      return persist.future;
    };

    await client.refreshSession();
    await writing.future;
    try {
      storage.restore(client: client, user: _user());
      expect(client.session.tokens, isNull);
      expect(client.accessToken, isNull);
    } finally {
      platform.onWrite = null;
      persist.complete(true);
      await pumpEventQueue();
    }
    storage.restore(client: client, user: _user());
    expect(client.session.tokens, isNull);
    expect(client.accessToken, isNull);
  });

  test('restores the stored pair, the main profile and the binding', () async {
    await storage.save('s1', '9', _pair('1'));

    final handled = storage.restore(client: client, user: _user());

    expect(handled, isTrue);
    expect(client.session.tokens?.refreshToken, 'refresh-1');
    expect(client.accessToken, 'access-1');
    expect(client.profileId, 'main');
    expect(client.userId, 'main');
    expect(client.session.onTokensChanged, isNotNull);
  });

  test(
    'an expired pair is refreshed before the first request and saved',
    () async {
      await storage.save(
        's1',
        '9',
        _pair('1', left: const Duration(minutes: -5)),
      );
      storage.restore(client: client, user: _user());

      await client.systemApi.getSystemInfo().catchError(
        (_) => <String, dynamic>{},
      );
      await pumpEventQueue();

      expect(server.requests.first.uri.path, '/api/v2/auth/refresh');
      expect(storage.read('s1', '9')?.refreshToken, 'refresh-new');
      expect(client.profileId, 'main', reason: 'a refresh keeps the profile');
    },
  );

  test('a client already holding the current pair is left alone', () async {
    await storage.save('s1', '9', _pair('1'));
    storage.restore(client: client, user: _user());
    final identity = client.session.identity;

    // The multi-server rows hand the same user to the same client again.
    storage.restore(client: client, user: _user());

    expect(client.session.identity, identity);
    expect(client.session.tokens?.refreshToken, 'refresh-1');
    expect(client.profileId, 'main');
  });

  test(
    'a refreshed session is never replaced by the stale user token',
    () async {
      await storage.save('s1', '9', _pair('1'));
      storage.restore(
        client: client,
        user: _user(token: 'access-1'),
      );
      await client.refreshSession();
      await pumpEventQueue();

      // The stored user still carries the sign-in token. Restoring again must
      // keep the refreshed pair rather than fall back to it.
      storage.restore(
        client: client,
        user: _user(token: 'access-1'),
      );

      expect(client.session.tokens?.refreshToken, 'refresh-new');
      expect(client.accessToken, 'access-new');
    },
  );

  test(
    'another login on the client is replaced by this account\'s pair',
    () async {
      await storage.save('s1', '9', _pair('1'));
      client.session.setTokens(_pair('other'));

      storage.restore(client: client, user: _user());

      expect(client.session.tokens?.refreshToken, 'refresh-1');
    },
  );

  test('no stored pair falls back to the stored access token', () async {
    storage.restore(
      client: client,
      user: _user(token: 'access-old'),
    );

    expect(client.accessToken, 'access-old');
    expect(client.session.canRefresh, isFalse);
    expect(client.profileId, 'main');
  });

  test('Jellyfin users and clients are not handled', () async {
    final jellyfin = JellyfinMediaServerClient(
      baseUrl: 'https://jf.example',
      deviceInfo: _device,
    );

    expect(storage.restore(client: jellyfin, user: _user()), isFalse);
    expect(
      storage.restore(client: client, user: _user(account: null)),
      isFalse,
    );
    expect(client.accessToken, isNull);
  });

  group('a refused refresh', () {
    test('forgets the dead pair and reports the end', () async {
      await storage.save('s1', '9', _pair('1'));
      var ended = 0;
      storage.restore(client: client, user: _user(), onEnded: () => ended++);
      server.refuseRefresh = true;

      await client.refreshSession();
      await pumpEventQueue();

      expect(ended, 1);
      expect(storage.read('s1', '9'), isNull);
      expect(client.session.tokens, isNull);
    });

    test('a later restore without onEnded keeps the handler', () async {
      await storage.save('s1', '9', _pair('1'));
      var ended = 0;
      storage.restore(client: client, user: _user(), onEnded: () => ended++);
      // The multi-server rows hand the active client its user again.
      storage.restore(client: client, user: _user());
      server.refuseRefresh = true;

      await client.refreshSession();
      await pumpEventQueue();

      expect(ended, 1);
    });

    test('a restore with a new onEnded replaces the old one', () async {
      await storage.save('s1', '9', _pair('1'));
      final calls = <String>[];
      storage.restore(
        client: client,
        user: _user(),
        onEnded: () => calls.add('a'),
      );
      storage.restore(
        client: client,
        user: _user(),
        onEnded: () => calls.add('b'),
      );
      server.refuseRefresh = true;

      await client.refreshSession();
      await pumpEventQueue();

      expect(calls, ['b']);
    });

    test('a refresh that fails with 503 ends nothing', () async {
      await storage.save('s1', '9', _pair('1'));
      var ended = 0;
      storage.restore(client: client, user: _user(), onEnded: () => ended++);
      final unavailable = _Unavailable();
      client = SiloMediaServerClient(
        baseUrl: 'https://silo.example',
        deviceInfo: _device,
        httpClientAdapter: unavailable,
        clock: () => _now,
      );
      storage.restore(client: client, user: _user(), onEnded: () => ended++);

      await client.refreshSession();
      await pumpEventQueue();

      expect(ended, 0);
      expect(storage.read('s1', '9')?.refreshToken, 'refresh-1');
    });

    test('unbind stops reporting', () async {
      await storage.save('s1', '9', _pair('1'));
      var ended = 0;
      storage.restore(client: client, user: _user(), onEnded: () => ended++);
      storage.unbind(client);
      server.refuseRefresh = true;

      await client.refreshSession();
      await pumpEventQueue();

      expect(ended, 0);
    });
  });

  group('PIN-locked profiles', () {
    PrivateUser teen() => _user().copyWith(id: 'teen', siloHasPin: true);

    test('a locked profile needs its PIN until a proof is kept', () async {
      await storage.save('s1', '9', _pair('1'));
      expect(storage.needsPin(teen()), isTrue);
      expect(storage.needsPin(_user()), isFalse);

      await storage.saveProfileToken(teen(), 'pvt_1');

      expect(storage.needsPin(teen()), isFalse);
      expect(storage.profileToken(teen()), 'pvt_1');
    });

    test('an expired proof counts as none', () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(
        teen(),
        'pvt_1',
        expiresAt: _now.add(const Duration(minutes: 1)),
      );

      expect(storage.profileToken(teen(), now: _now), 'pvt_1');
      expect(
        storage.needsPin(teen(), now: _now.add(const Duration(minutes: 2))),
        isTrue,
      );
    });

    test('restore sends the profile and its proof', () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1');

      storage.restore(client: client, user: teen());

      expect(client.profileId, 'teen');
      expect(client.profileToken, 'pvt_1');
      expect(client.requestHeaders['X-Profile-Token'], 'pvt_1');
    });

    test('switching to a profile without a PIN drops the proof', () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1');
      storage.restore(client: client, user: teen());

      storage.restore(client: client, user: _user());

      expect(client.profileId, 'main');
      expect(client.profileToken, isNull);
    });

    test('a remembered PIN keeps its proof', () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1');

      storage.forgetUnrememberedPin(teen());

      expect(storage.remembersPin(teen()), isTrue);
      expect(storage.needsPin(teen()), isFalse);
    });

    test('a PIN asked every time loses its proof and keeps the choice',
        () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1', remember: false);
      expect(storage.needsPin(teen()), isFalse);

      storage.forgetUnrememberedPin(teen());

      expect(storage.needsPin(teen()), isTrue);
      expect(storage.remembersPin(teen()), isFalse);
    });

    test('a PIN asked every time keeps its proof off the disk', () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1', remember: false);

      expect(store.getSiloProfileToken('s1', '9', 'teen'), {'remember': false});
      expect(storage.profileToken(teen()), 'pvt_1');

      // The next start reads the same preferences into a new store.
      final nextStart = AuthenticationStore();
      await nextStart.init();
      final nextStorage = SiloTokenStorage(nextStart);
      expect(nextStorage.needsPin(teen()), isTrue);
      expect(nextStorage.remembersPin(teen()), isFalse);
    });

    test('remembering a PIN again stores its proof', () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1', remember: false);
      await storage.saveProfileToken(teen(), 'pvt_2');

      storage.forgetUnrememberedPin(teen());

      expect(storage.remembersPin(teen()), isTrue);
      expect(storage.profileToken(teen()), 'pvt_2');
    });

    test('a refused proof of a PIN asked every time goes, keeping the choice',
        () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1', remember: false);

      await storage.forgetProfileToken(teen());

      expect(storage.needsPin(teen()), isTrue);
      expect(storage.remembersPin(teen()), isFalse);
    });

    test('a new sign-in keeps which PINs are asked every time', () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1', remember: false);

      await storage.save('s1', '9', _pair('2'), newLogin: true);

      expect(storage.needsPin(teen()), isTrue);
      expect(storage.remembersPin(teen()), isFalse);
    });

    test('a new sign-in drops the proofs of the old login', () async {
      await storage.save('s1', '9', _pair('1'));
      await storage.saveProfileToken(teen(), 'pvt_1');

      await storage.save('s1', '9', _pair('2'), newLogin: true);

      expect(storage.needsPin(teen()), isTrue);
    });
  });
}

/// Answers everything with a 503.
class _Unavailable implements HttpClientAdapter {
  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async => ResponseBody.fromString('', 503);

  @override
  void close({bool force = false}) {}
}
