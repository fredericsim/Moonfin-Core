import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:get_it/get_it.dart';
import 'package:server_core/server_core.dart';
import 'package:server_jellyfin/server_jellyfin.dart';

import '../../data/offline/connectivity_aware_media_server_client.dart';
import '../../data/services/media_server_client_factory.dart';
import '../../util/server_url.dart';
import '../models/user.dart';
import '../repositories/user_repository.dart';
import '../repositories/session_repository.dart';
import '../store/authentication_preferences.dart';
import '../store/authentication_store.dart';
import 'oidc_browser_navigation.dart';
import 'oidc_provider_service.dart';
import 'jellyfin_web_session_binding.dart';

/// Inspect staged credentials without importing them into the cached client,
/// saved profiles, or current-user state before PIN verification succeeds.
({String userId, String accessToken}) parseOidcHandoffCredentials(
  Map<String, dynamic> result,
) {
  final user = result['User'];
  final userId =
      (user is Map ? user['Id'] : null)?.toString() ??
      result['UserId']?.toString();
  final token = result['AccessToken'];
  if (userId == null || userId.isEmpty || token is! String || token.isEmpty) {
    throw const FormatException('Invalid handoff credentials');
  }
  return (userId: userId, accessToken: token);
}

class OidcPwaHandoff {
  final String serverBaseUrl;
  final String providerId;
  final String id;
  final String secret;
  final Uri browserUri;
  final DateTime expiresAt;

  const OidcPwaHandoff({
    required this.serverBaseUrl,
    required this.providerId,
    required this.id,
    required this.secret,
    required this.browserUri,
    required this.expiresAt,
  });

  bool get expired => !expiresAt.isAfter(DateTime.now());

  Map<String, Object> toJson() => {
    'server': serverBaseUrl,
    'provider': providerId,
    'id': id,
    'secret': secret,
    'browserUri': browserUri.toString(),
    'expiresAt': expiresAt.toIso8601String(),
  };
}

/// Shared by the sign-in screens so navigation cannot race a one-use exchange.
/// Tests can supply an isolated store instead of the application-wide instance.
class OidcPwaHandoffExchangeStore {
  final _entries = <String, _HandoffExchange>{};
  final _retired = <String>{};
  final _adopted = <String>{};
}

class _HandoffExchange {
  _HandoffExchange(this.handoff);
  final OidcPwaHandoff handoff;
  Future<Map<String, dynamic>?>? pending;
  Map<String, dynamic>? auth;
  bool approved = false;
  bool rejected = false;
  Object? completionOwner;
  Future<void>? cleanup;
  _AuthenticationSnapshot? previous;
  bool rollbackApplied = false;
  final issuedTokens = <String>{};
}

class _AuthenticationSnapshot {
  factory _AuthenticationSnapshot(
    OidcPwaHandoff handoff,
    Map<String, dynamic>? auth,
  ) {
    final profiles = <PrivateUser>[];
    final target = auth?['User'];
    final targetId =
        (target is Map ? target['Id'] : null)?.toString() ??
        auth?['UserId']?.toString();
    if (targetId != null &&
        GetIt.instance.isRegistered<AuthenticationStore>()) {
      final store = GetIt.instance<AuthenticationStore>();
      for (final server in store.getServers()) {
        if (normalizeServerBaseUrl(server.address) != handoff.serverBaseUrl) {
          continue;
        }
        final profile = store.getUser(server.id, targetId);
        if (profile != null) profiles.add(profile);
      }
    }
    final preferences = _authenticationPreferences;
    return _AuthenticationSnapshot._(
      profiles,
      preferences == null
          ? null
          : (
              serverId: preferences.savedLastServerId,
              userId: preferences.savedLastUserId,
            ),
      GetIt.instance.isRegistered<AuthenticationStore>()
          ? GetIt.instance<AuthenticationStore>().accountSelectionRevision
          : 0,
    );
  }

  _AuthenticationSnapshot._(
    this.profiles,
    this.lastAccount,
    this.selectionRevision,
  ) : registeredClient = GetIt.instance.isRegistered<MediaServerClient>()
          ? GetIt.instance<MediaServerClient>()
          : null,
      user = GetIt.instance.isRegistered<UserRepository>()
          ? GetIt.instance<UserRepository>().currentUser
          : null {
    client = registeredClient == null
        ? null
        : onlineClientOf(registeredClient!);
    token = client?.accessToken;
    userId = client?.userId;
    final online = client;
    device = online is JellyfinMediaServerClient ? online.deviceInfo : null;
  }

  factory _AuthenticationSnapshot.fromJson(Map<String, dynamic> json) {
    final last = json['lastAccount'] as Map<String, dynamic>?;
    return _AuthenticationSnapshot._(
      [
        for (final profile in json['profiles'] as List)
          PrivateUser.fromJson(
            profile['id'] as String,
            profile['serverId'] as String,
            profile['user'] as Map<String, dynamic>,
          ),
      ],
      last == null
          ? null
          : (
              serverId: last['serverId'] as String,
              userId: last['userId'] as String,
            ),
      json['selectionRevision'] as int? ?? 0,
    );
  }

  Map<String, dynamic> toJson() => {
    'selectionRevision': selectionRevision,
    'profiles': [
      for (final profile in profiles)
        {
          'id': profile.id,
          'serverId': profile.serverId,
          'user': profile.toJson(),
        },
    ],
    if (lastAccount case final last?)
      'lastAccount': {'serverId': last.serverId, 'userId': last.userId},
  };

  final MediaServerClient? registeredClient;
  late final MediaServerClient? client;
  final User? user;
  late final String? token;
  late final String? userId;
  late final DeviceInfo? device;
  final List<PrivateUser> profiles;
  final ({String serverId, String userId})? lastAccount;
  final int selectionRevision;
}

AuthenticationPreferences? get _authenticationPreferences =>
    GetIt.instance.isRegistered<AuthenticationPreferences>()
    ? GetIt.instance<AuthenticationPreferences>()
    : null;

/// A short-lived request secret stays in the PWA. Safari gets a separate,
/// single-use launch nonce; the Jellyfin token never travels in a URL.
class OidcPwaHandoffService {
  final Dio _dio;
  final DeviceInfo? deviceInfo;
  static final _sharedExchanges = OidcPwaHandoffExchangeStore();
  final OidcPwaHandoffExchangeStore _exchanges;
  final String? Function() _readPending;
  final void Function(String?) _writePending;
  Future<void> _backgroundCleanup = Future<void>.value();

  OidcPwaHandoffService({
    Dio? dio,
    this.deviceInfo,
    OidcPwaHandoffExchangeStore? exchangeStore,
    String? Function()? readPending,
    void Function(String?)? writePending,
  }) : _dio = dio ?? Dio(),
       _exchanges = exchangeStore ?? _sharedExchanges,
       _readPending = readPending ?? readOidcPendingHandoff,
       _writePending = writePending ?? writeOidcPendingHandoff {
    if (dio == null) configureServerDio(_dio);
  }

  Future<OidcPwaHandoff> prepare(String baseUrl, OidcProvider provider) async {
    _pruneExchanges();
    final base = normalizeServerBaseUrl(baseUrl);
    final response = await _dio.post<Map<String, dynamic>>(
      '$base/sso/OIDC/Pwa/Initiate/${Uri.encodeComponent(provider.id)}',
      options: _options,
    );
    final data = response.data!;
    // Accept both ASP.NET serializer casing conventions.
    String read(String key) =>
        (data[key] ?? data['${key[0].toLowerCase()}${key.substring(1)}'])
            as String;
    final id = read('Id');
    final secret = read('Secret');
    final launch = read('Launch');
    if (![id, secret, launch].every(_validToken)) {
      throw const FormatException('Invalid handoff response');
    }
    return OidcPwaHandoff(
      serverBaseUrl: base,
      providerId: provider.id,
      id: id,
      secret: secret,
      browserUri: Uri.parse(
        '$base/sso/OIDC/Pwa/Start/${Uri.encodeComponent(provider.id)}',
      ).replace(queryParameters: {'id': id, 'launch': launch}),
      expiresAt: DateTime.parse(read('ExpiresAt')),
    );
  }

  String _key(OidcPwaHandoff handoff) => jsonEncode([
    handoff.serverBaseUrl,
    handoff.providerId,
    handoff.id,
    handoff.secret,
  ]);

  bool _matches(Map<String, dynamic> value, OidcPwaHandoff handoff) =>
      value['server'] == handoff.serverBaseUrl &&
      value['provider'] == handoff.providerId &&
      value['id'] == handoff.id &&
      value['secret'] == handoff.secret;

  Map<String, dynamic>? _pendingJson() {
    try {
      final raw = _readPending();
      return raw == null ? null : jsonDecode(raw) as Map<String, dynamic>;
    } catch (_) {
      return null;
    }
  }

  OidcPwaHandoff _handoffFromJson(Map<String, dynamic> data) => OidcPwaHandoff(
    serverBaseUrl: data['server'] as String,
    providerId: data['provider'] as String,
    id: data['id'] as String,
    secret: data['secret'] as String,
    browserUri: Uri.parse(data['browserUri'] as String),
    expiresAt: DateTime.parse(data['expiresAt'] as String),
  );

  void _pruneExchanges() {
    for (final item in _exchanges._entries.entries.toList()) {
      if (!item.value.handoff.expired || item.value.completionOwner != null) {
        continue;
      }
      _cancelInBackground(item.value.handoff);
    }
  }

  /// Retired identities cannot be redeemed or delivered by a stale widget.
  bool isRetired(OidcPwaHandoff handoff) =>
      _exchanges._retired.contains(_key(handoff)) ||
      _exchanges._adopted.contains(_key(handoff));

  /// Share the exchange and retain its result until a screen acknowledges it.
  Future<Map<String, dynamic>?> poll(OidcPwaHandoff handoff) {
    _pruneExchanges();
    final key = _key(handoff);
    if (isRetired(handoff)) {
      return Future.value(null);
    }
    final exchange = _exchangeFor(handoff);
    if (isRetired(handoff)) {
      unawaited(cancel(handoff));
      return Future.value(null);
    }
    if (exchange.auth != null) return Future.value(exchange.auth);
    if (exchange.pending != null) return exchange.pending!;
    late final Future<Map<String, dynamic>?> pending;
    pending = pollOnce(handoff)
        .then((auth) {
          if (auth != null && _exchanges._retired.contains(key)) {
            unawaited(discardAuthentication(handoff, auth));
            return null;
          }
          if (auth != null && identical(_exchanges._entries[key], exchange)) {
            exchange.auth = auth;
            final stored = _pendingJson();
            if (stored != null && _matches(stored, handoff)) {
              _writePending(jsonEncode({...stored, 'auth': auth}));
            }
          }
          return auth;
        })
        .whenComplete(() {
          if (identical(exchange.pending, pending)) exchange.pending = null;
        });
    exchange.pending = pending;
    return pending;
  }

  _HandoffExchange _exchangeFor(OidcPwaHandoff handoff) {
    final exchange = _exchanges._entries.putIfAbsent(
      _key(handoff),
      () => _HandoffExchange(handoff),
    );
    final stored = _pendingJson();
    if (stored != null && _matches(stored, handoff)) {
      exchange.auth ??= stored['auth'] as Map<String, dynamic>?;
      exchange.approved = stored['approved'] == true;
      final rollback = stored['rollback'];
      if (rollback is Map<String, dynamic>) {
        exchange.previous ??= _AuthenticationSnapshot.fromJson(rollback);
      }
      if (stored['cancelled'] == true) {
        _exchanges._retired.add(_key(handoff));
      }
    }
    return exchange;
  }

  Set<String> _issuedTokens(OidcPwaHandoff handoff, Map<String, dynamic> auth) {
    final original = auth['AccessToken'];
    final stored = _pendingJson();
    final tokens = <String>{
      if (original is String && original.isNotEmpty) original,
      ...?_exchanges._entries[_key(handoff)]?.issuedTokens,
      if (stored != null && _matches(stored, handoff))
        ...((stored['issuedTokens'] as List?)?.whereType<String>() ??
            <String>[]),
    };
    if (original is String &&
        GetIt.instance.isRegistered<AuthenticationStore>()) {
      final store = GetIt.instance<AuthenticationStore>();
      for (final server in store.getServers()) {
        if (normalizeServerBaseUrl(server.address) != handoff.serverBaseUrl) {
          continue;
        }
        for (final user in store.getUsers(server.id)) {
          if (user.oidcHandoffToken == original &&
              user.accessToken.isNotEmpty) {
            tokens.add(user.accessToken);
          }
        }
      }
    }
    return tokens;
  }

  void _recordIssuedTokens(_HandoffExchange exchange) {
    final auth = exchange.auth;
    if (auth == null) return;
    exchange.issuedTokens.addAll(_issuedTokens(exchange.handoff, auth));
    final stored = _pendingJson();
    if (stored == null || !_matches(stored, exchange.handoff)) return;
    _writePending(
      jsonEncode({...stored, 'issuedTokens': exchange.issuedTokens.toList()}),
    );
    final saved = _pendingJson();
    final recorded = (saved?['issuedTokens'] as List?)
        ?.whereType<String>()
        .toSet();
    if (saved == null ||
        !_matches(saved, exchange.handoff) ||
        recorded == null ||
        !recorded.containsAll(exchange.issuedTokens)) {
      throw StateError('Cannot preserve handoff token replacements');
    }
  }

  void _persistSnapshot(
    OidcPwaHandoff handoff,
    _AuthenticationSnapshot previous,
  ) {
    final stored = _pendingJson();
    if (stored == null || !_matches(stored, handoff)) return;
    final rollback = previous.toJson();
    _writePending(jsonEncode({...stored, 'rollback': rollback}));
    final saved = _pendingJson();
    if (saved == null ||
        !_matches(saved, handoff) ||
        jsonEncode(saved['rollback']) != jsonEncode(rollback)) {
      throw StateError('Cannot preserve credentials before handoff import');
    }
  }

  void _markCancelled(OidcPwaHandoff handoff, {Map<String, dynamic>? auth}) {
    _exchanges._retired.add(_key(handoff));
    final stored = _pendingJson();
    if (stored != null && _matches(stored, handoff)) {
      _writePending(jsonEncode({...stored, 'auth': ?auth, 'cancelled': true}));
    }
  }

  void _cancelInBackground(OidcPwaHandoff handoff) {
    _backgroundCleanup = Future.wait<void>([
      _backgroundCleanup,
      cancel(handoff),
    ]).then((_) {});
    // Startup awaits the original future and handles failures before login.
    // Other callers leave the journal intact for another cleanup attempt.
    unawaited(_backgroundCleanup.catchError((Object _) {}));
  }

  /// Performs one network poll/exchange. Ownership and result retention are
  /// handled by [poll], independently of the lifetime of the calling widget.
  @protected
  Future<Map<String, dynamic>?> pollOnce(OidcPwaHandoff handoff) async {
    final exchange = _exchanges._entries[_key(handoff)]!;
    if (!exchange.approved) {
      final response = await _dio.post<Map<String, dynamic>>(
        '${handoff.serverBaseUrl}/sso/OIDC/Pwa/Poll/${handoff.id}',
        data: {'Secret': handoff.secret},
        options: _options,
      );
      final data = response.data!;
      if ((data['Status'] ?? data['status']) != 'complete') return null;
      exchange.approved = true;
      final stored = _pendingJson();
      if (stored != null && _matches(stored, handoff)) {
        _writePending(jsonEncode({...stored, 'approved': true}));
      }
    }
    final result = await _dio.post<Map<String, dynamic>>(
      '${handoff.serverBaseUrl}/sso/OIDC/Pwa/Redeem/${handoff.id}',
      data: {
        'Secret': handoff.secret,
        'App': deviceInfo?.appName ?? 'Moonfin',
        'DeviceName': deviceInfo?.name ?? 'Moonfin PWA',
        if (deviceInfo != null) 'DeviceId': deviceInfo!.id,
        if (deviceInfo != null) 'AppVersion': deviceInfo!.appVersion,
      },
      options: _options,
    );
    return result.data!;
  }

  /// Applying credentials is a commit phase: it cannot race cancellation or
  /// another screen applying the same result. Navigation does not own this
  /// lease; the processing callback releases it when it actually finishes.
  bool isCompleting(OidcPwaHandoff handoff) =>
      _exchanges._entries[_key(handoff)]?.completionOwner != null;

  /// A handled failure must revoke the staged session after the callback
  /// releases its completion lease. Match only the delivered result it owns.
  void rejectCompletion(Map<String, dynamic> auth) {
    for (final exchange in _exchanges._entries.values) {
      if (exchange.completionOwner != null && identical(exchange.auth, auth)) {
        exchange.rejected = true;
      }
    }
  }

  Future<bool> processCompletion(
    OidcPwaHandoff handoff,
    Future<bool> Function() process,
  ) async {
    final exchange = _exchanges._entries[_key(handoff)];
    if (exchange == null ||
        exchange.completionOwner != null ||
        _exchanges._retired.contains(_key(handoff))) {
      return false;
    }
    final owner = Object();
    final previous = exchange.previous ??= _AuthenticationSnapshot(
      handoff,
      exchange.auth,
    );
    exchange.completionOwner = owner;
    exchange.rejected = false;
    var processed = false;
    try {
      // Journal the original profile and last-account selector before the
      // callback can overwrite either, including on a cold-start retry.
      _persistSnapshot(handoff, previous);
      _recordIssuedTokens(exchange);
      processed = await process();
      // A disposed widget may report interruption after its switch committed.
      // The committed credentials, rather than widget lifetime, decide whether
      // this attempt has completed and its persisted request can be removed.
      if (!processed &&
          exchange.auth != null &&
          _authenticationInUse(handoff, exchange.auth!)) {
        processed = true;
      }
      return processed;
    } finally {
      try {
        // Binding can replace the token before a disposed screen defers its
        // result. Journal that lineage before another callback can import again.
        _recordIssuedTokens(exchange);
      } catch (_) {
        if (identical(exchange.completionOwner, owner)) {
          exchange.completionOwner = null;
        }
        rethrow;
      }
      if (identical(exchange.completionOwner, owner)) {
        if (processed && exchange.rejected) {
          // Retire before handing the lease to the shared cleanup path, which
          // keeps the journal through both restoration and profile removal.
          _markCancelled(handoff);
          exchange.completionOwner = null;
          await cancel(handoff);
        } else {
          exchange.completionOwner = null;
          if (processed) {
            acknowledge(handoff);
          } else if (_exchanges._retired.contains(_key(handoff))) {
            unawaited(cancel(handoff));
          }
        }
      }
    }
  }

  /// Profile selection may adopt credentials saved by an interrupted handoff.
  /// Once adopted, their lifetime belongs to the normal session repository.
  bool _authenticationInUse(OidcPwaHandoff handoff, Map<String, dynamic> auth) {
    final key = _key(handoff);
    if (_exchanges._adopted.contains(key)) return true;
    final token = auth['AccessToken'];
    if (token is! String || token.isEmpty) return false;
    final tokens = _issuedTokens(handoff, auth);
    final committed = GetIt.instance.isRegistered<SessionRepository>()
        ? GetIt.instance<SessionRepository>().committedAuthentication
        : null;
    var inUse =
        tokens.contains(committed?.accessToken) &&
        committed?.serverBaseUrl == handoff.serverBaseUrl;
    if (!inUse && GetIt.instance.isRegistered<AuthenticationStore>()) {
      final store = GetIt.instance<AuthenticationStore>();
      inUse = store.getServers().any(
        (server) =>
            normalizeServerBaseUrl(server.address) == handoff.serverBaseUrl &&
            store
                .getUsers(server.id)
                .any(
                  (user) =>
                      tokens.contains(user.accessToken) &&
                      user.sessionCommitted,
                ),
      );
    }
    if (inUse) _exchanges._adopted.add(key);
    return inUse;
  }

  Future<void> _restoreClients(
    OidcPwaHandoff handoff,
    Set<String> tokens,
    _AuthenticationSnapshot previous,
  ) async {
    final registered = GetIt.instance.isRegistered<MediaServerClient>()
        ? GetIt.instance<MediaServerClient>()
        : null;
    final active = registered == null ? null : onlineClientOf(registered);
    bool belongsToAttempt(MediaServerClient client) =>
        normalizeServerBaseUrl(client.baseUrl) == handoff.serverBaseUrl &&
        tokens.contains(client.accessToken);
    final replaceActive = active != null && belongsToAttempt(active);
    final clients = <MediaServerClient>{?previous.client, ?active};
    final factory = GetIt.instance.isRegistered<MediaServerClientFactory>()
        ? GetIt.instance<MediaServerClientFactory>()
        : null;
    if (factory != null && GetIt.instance.isRegistered<AuthenticationStore>()) {
      for (final server in GetIt.instance<AuthenticationStore>().getServers()) {
        if (normalizeServerBaseUrl(server.address) != handoff.serverBaseUrl) {
          continue;
        }
        final cached = factory.getClientIfExists(server.id);
        if (cached != null) clients.add(onlineClientOf(cached));
      }
    }
    for (final client in clients) {
      if (!belongsToAttempt(client)) continue;
      final samePreviousServer =
          previous.client != null &&
          normalizeServerBaseUrl(previous.client!.baseUrl) ==
              handoff.serverBaseUrl &&
          !tokens.contains(previous.token);
      final profile = previous.profiles
          .where(
            (user) =>
                user.id == client.userId && !tokens.contains(user.accessToken),
          )
          .firstOrNull;
      client.accessToken = samePreviousServer
          ? previous.token
          : profile?.accessToken;
      client.userId = samePreviousServer ? previous.userId : profile?.id;
      if (client is JellyfinMediaServerClient) {
        if (samePreviousServer && previous.device != null) {
          client.deviceInfo = previous.device!;
        } else if (profile != null) {
          client.deviceInfo = restoreJellyfinWebSessionDevice(
            factory?.deviceInfo ?? client.deviceInfo,
            profile,
          );
        }
      }
    }
    // A failed cross-server switch may already have registered its target.
    // Restore the previous active connection after clearing the rejected one.
    final before = previous.registeredClient;
    if (replaceActive &&
        before != null &&
        previous.client != null &&
        normalizeServerBaseUrl(previous.client!.baseUrl) !=
            handoff.serverBaseUrl &&
        previous.client!.accessToken == previous.token &&
        GetIt.instance.isRegistered<MediaServerClient>() &&
        identical(GetIt.instance<MediaServerClient>(), registered)) {
      await GetIt.instance.unregister<MediaServerClient>();
      if (!GetIt.instance.isRegistered<MediaServerClient>()) {
        GetIt.instance.registerSingleton<MediaServerClient>(before);
      }
    }
  }

  Future<void> _restoreRejectedAuthentication(
    OidcPwaHandoff handoff,
    Map<String, dynamic>? auth,
    _AuthenticationSnapshot previous,
  ) async {
    if (auth == null || _authenticationInUse(handoff, auth)) return;
    final token = auth['AccessToken'];
    if (token is! String || token.isEmpty) return;
    final tokens = _issuedTokens(handoff, auth);
    await _restoreClients(handoff, tokens, previous);
    if (!GetIt.instance.isRegistered<AuthenticationStore>()) {
      return;
    }
    final store = GetIt.instance<AuthenticationStore>();
    if (GetIt.instance.isRegistered<UserRepository>()) {
      final users = GetIt.instance<UserRepository>();
      final current = users.currentUser;
      if (current is PrivateUser &&
          tokens.contains(current.accessToken) &&
          normalizeServerBaseUrl(
                store.getServer(current.serverId)?.address ?? '',
              ) ==
              handoff.serverBaseUrl) {
        users.setCurrentUser(previous.user);
      }
    }
    final preferences = _authenticationPreferences;
    final last = previous.lastAccount;
    if (preferences != null &&
        last != null &&
        store.accountSelectionRevision == previous.selectionRevision) {
      final lastServer = preferences.savedLastServerId;
      final lastUser = preferences.savedLastUserId;
      final target = auth['User'];
      final targetId =
          (target is Map ? target['Id'] : null)?.toString() ??
          auth['UserId']?.toString();
      final targetServers = store.getServers().where(
        (server) =>
            normalizeServerBaseUrl(server.address) == handoff.serverBaseUrl &&
            tokens.contains(
              store.getUser(server.id, targetId ?? '')?.accessToken,
            ),
      );
      // Each field may still be its original value or the handoff's value.
      // Check ownership on the actual target profile, not the mixed pair left
      // between writes; a newer target token or unrelated selection wins.
      if (targetServers.isNotEmpty &&
          (lastServer == last.serverId ||
              targetServers.any((server) => server.id == lastServer)) &&
          (lastUser == last.userId || lastUser == targetId)) {
        // Start both writes without yielding between the selector's fields.
        await Future.wait([
          preferences.setLastServerId(last.serverId),
          preferences.setLastUserId(last.userId),
        ]);
      }
    }
    // Keep the rejected target token until selector restoration has finished.
    // A restart after a partial selector write can still prove its ownership.
    final restorations = <Future<void>>[];
    for (final before in previous.profiles) {
      final importedToken = store
          .getUser(before.serverId, before.id)
          ?.accessToken;
      if (!tokens.contains(before.accessToken) &&
          tokens.contains(importedToken) &&
          normalizeServerBaseUrl(
                store.getServer(before.serverId)?.address ?? '',
              ) ==
              handoff.serverBaseUrl) {
        restorations.add(store.putUserIfTokenMatches(before, importedToken!));
      }
    }
    await Future.wait(restorations);
  }

  /// A cancelled screen can race the final exchange. Revoke any unused session
  /// instead of leaving it live, but preserve credentials adopted by a profile.
  Future<void> discardAuthentication(
    OidcPwaHandoff handoff,
    Map<String, dynamic> auth,
  ) => _cleanupHandoff(handoff, authentication: auth, cancelRequest: false);

  Future<void> _forgetSavedAuthentication(
    OidcPwaHandoff handoff,
    String token,
  ) async {
    if (!GetIt.instance.isRegistered<AuthenticationStore>()) return;
    final store = GetIt.instance<AuthenticationStore>();
    final serverIds = store
        .getServers()
        .where(
          (server) =>
              normalizeServerBaseUrl(server.address) == handoff.serverBaseUrl,
        )
        .map((server) => server.id)
        .toSet();
    // Conditional writes recheck the token inside the store's serialized queue
    // so cleanup cannot remove credentials saved by a newer sign-in.
    final removals = <Future<void>>[];
    for (final serverId in serverIds) {
      for (final user in store.getUsers(serverId)) {
        if (user.accessToken == token) {
          removals.add(
            store.removeUserIfTokenMatches(
              serverId,
              user.id,
              token,
              preserveCommitted: true,
            ),
          );
        }
      }
    }
    await Future.wait(removals);
    if (GetIt.instance.isRegistered<UserRepository>()) {
      final users = GetIt.instance<UserRepository>();
      final current = users.currentUser;
      if (current is PrivateUser &&
          serverIds.contains(current.serverId) &&
          current.accessToken == token &&
          !_authenticationInUse(handoff, {'AccessToken': token})) {
        users.setCurrentUser(null);
      }
    }
  }

  Future<void> cancel(OidcPwaHandoff handoff) =>
      _cleanupHandoff(handoff, cancelRequest: true);

  Future<void> _cleanupHandoff(
    OidcPwaHandoff handoff, {
    Map<String, dynamic>? authentication,
    required bool cancelRequest,
  }) async {
    final running = _exchanges._entries[_key(handoff)]?.cleanup;
    if (running != null) {
      await running;
      return;
    }
    if (isCompleting(handoff)) return;
    if (_exchanges._adopted.contains(_key(handoff))) {
      acknowledge(handoff);
      return;
    }
    // Cancellation and expiry can be the first operation after a restart.
    final exchange = _exchangeFor(handoff);
    final cleanup = _performCleanup(
      handoff,
      exchange,
      authentication: authentication,
      cancelRequest: cancelRequest,
    );
    exchange.cleanup = cleanup;
    try {
      await cleanup;
    } finally {
      if (identical(exchange.cleanup, cleanup)) exchange.cleanup = null;
    }
  }

  Future<void> _performCleanup(
    OidcPwaHandoff handoff,
    _HandoffExchange exchange, {
    Map<String, dynamic>? authentication,
    required bool cancelRequest,
  }) async {
    final auth = exchange.auth = authentication ?? exchange.auth;
    _markCancelled(handoff, auth: auth);
    final owner = Object();
    exchange.completionOwner = owner;
    var localCleanupFinished = false;
    var adopted = false;
    final tokens = auth == null ? <String>{} : _issuedTokens(handoff, auth);
    try {
      _recordIssuedTokens(exchange);
      if (auth != null &&
          exchange.previous != null &&
          !exchange.rollbackApplied) {
        await _restoreRejectedAuthentication(handoff, auth, exchange.previous!);
        exchange.rollbackApplied = true;
      }
      adopted = auth != null && _authenticationInUse(handoff, auth);
      if (!adopted) {
        for (final token in tokens) {
          await _forgetSavedAuthentication(handoff, token);
          adopted = _authenticationInUse(handoff, auth!);
          if (adopted) break;
        }
      }
      localCleanupFinished = true;
    } finally {
      if (identical(exchange.completionOwner, owner)) {
        exchange.completionOwner = null;
      }
      // A failed/interrupted local write leaves its cancelled journal intact.
      if (localCleanupFinished) acknowledge(handoff);
    }
    // A saved profile can adopt credentials staged by an interrupted handoff.
    // Clearing the old request must not log out that selected session, either
    // directly or through the server's handoff cancellation endpoint.
    if (adopted) return;
    for (final token in tokens) {
      try {
        await _dio.post<Object?>(
          '${handoff.serverBaseUrl}/Sessions/Logout',
          options: _options
            ..headers = {'Authorization': 'MediaBrowser Token="$token"'},
        );
      } catch (_) {
        /* Best effort; matching local credentials were already removed. */
      }
    }
    if (!cancelRequest) return;
    try {
      await _dio.post<Object?>(
        '${handoff.serverBaseUrl}/sso/OIDC/Pwa/Poll/${handoff.id}',
        data: {'Secret': handoff.secret, 'Cancel': true},
        options: _options,
      );
    } catch (_) {
      /* The server expires abandoned attempts after five minutes. */
    }
  }

  /// Retire the identity as well as removing its result. Stale widgets cannot
  /// exchange it again, and acknowledging it cannot erase a newer request.
  void acknowledge(OidcPwaHandoff handoff) {
    if (isCompleting(handoff)) return;
    _exchanges._retired.add(_key(handoff));
    _exchanges._entries.remove(_key(handoff));
    final stored = _pendingJson();
    if (stored != null && _matches(stored, handoff)) _writePending(null);
  }

  void remember(OidcPwaHandoff? handoff) {
    final stored = _pendingJson();
    if (handoff != null && stored != null) {
      // Reattaching the same attempt must retain its credentials and snapshot.
      if (_matches(stored, handoff)) return;
      final previous = _handoffFromJson(stored);
      _markCancelled(previous);
      _cancelInBackground(previous);
      final remaining = _pendingJson();
      if (remaining != null && _matches(remaining, previous)) {
        throw StateError('Previous sign-in cleanup has not finished');
      }
    }
    _writePending(handoff == null ? null : jsonEncode(handoff.toJson()));
  }

  /// A successful alternative sign-in wins over an older browser attempt.
  /// Retire it synchronously, including polls still in flight, before routing
  /// away. A credential application already in progress keeps its lease.
  void supersedePending() {
    final pending = pendingHandoff();
    final attempts = {
      for (final entry in _exchanges._entries.values)
        _key(entry.handoff): entry.handoff,
    };
    if (pending != null) {
      attempts[_key(pending)] = pending;
    }
    for (final attempt in attempts.values) {
      _markCancelled(attempt);
    }
    for (final attempt in attempts.values) {
      unawaited(cancel(attempt));
    }
  }

  /// Read a pending attempt without requiring provider discovery, so startup
  /// can resume the requested sign-in before restoring a previous account.
  Future<OidcPwaHandoff?> resumePendingHandoff() async {
    final pending = pendingHandoff();
    await _backgroundCleanup;
    return pending;
  }

  OidcPwaHandoff? pendingHandoff() {
    // A failed cleanup can be retried on the next read. Join the current lease,
    // without carrying an earlier failed attempt into this recovery batch.
    _backgroundCleanup = Future<void>.value();
    _pruneExchanges();
    try {
      final raw = _readPending();
      if (raw == null) return null;
      final data = jsonDecode(raw) as Map<String, dynamic>;
      final handoff = _handoffFromJson(data);
      if (!_validToken(handoff.id) || !_validToken(handoff.secret)) {
        remember(null);
        return null;
      }
      if (data['cancelled'] == true) {
        _cancelInBackground(handoff);
        return null;
      }
      if (isRetired(handoff)) {
        if (!isCompleting(handoff)) remember(null);
        return null;
      }
      final auth = data['auth'];
      if (auth is Map<String, dynamic> && _authenticationInUse(handoff, auth)) {
        acknowledge(handoff);
        return null;
      }
      if (handoff.expired) {
        // cancel captures persisted credentials before acknowledgement clears
        // them, even after a cold start with an empty exchange store.
        _cancelInBackground(handoff);
        return null;
      }
      return handoff;
    } catch (_) {
      remember(null);
      return null;
    }
  }

  OidcPwaHandoff? restore(String baseUrl, List<OidcProvider> providers) {
    final handoff = pendingHandoff();
    if (handoff == null ||
        handoff.serverBaseUrl != normalizeServerBaseUrl(baseUrl) ||
        !providers.any(
          (p) => p.id == handoff.providerId && p.supportsPwaHandoff,
        )) {
      return null;
    }
    return handoff;
  }

  static bool _validToken(String token) =>
      RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(token);
  static Options get _options => Options(
    responseType: ResponseType.json,
    sendTimeout: const Duration(seconds: 10),
    receiveTimeout: const Duration(seconds: 10),
    followRedirects: false,
  );
}
