import 'package:server_core/server_core.dart';
import 'package:server_silo/server_silo.dart';

import '../../data/offline/connectivity_aware_media_server_client.dart';
import '../models/user.dart';
import '../store/authentication_store.dart';

typedef _LiveSiloChange = ({Object loginIdentity, SiloTokens? tokens});

/// The Silo client behind [client], or null for a Jellyfin or Emby client.
///
/// The client factory wraps every client in the offline-aware
/// [ConnectivityAwareMediaServerClient], so the Silo client is looked for
/// inside it too.
SiloMediaServerClient? siloClientOf(MediaServerClient client) {
  final online = client is ConnectivityAwareMediaServerClient
      ? client.onlineClient
      : client;
  return online is SiloMediaServerClient ? online : null;
}

/// Keeps a Silo account's stored token pair in step with its session.
///
/// Silo rotates the refresh token on every refresh and the old one stops
/// working, so each new pair must replace the stored one, or the next app
/// start would present a dead refresh token. [bind] saves every pair the
/// session refreshes into [AuthenticationStore] under (server, account).
class SiloTokenStorage {
  SiloTokenStorage(this._store);

  final AuthenticationStore _store;

  /// Proofs for PINs asked every time, kept per store under [_proofKey].
  /// They are never written to disk, so any later start (the app opened
  /// again, or a background job or the car starting it headless) asks for
  /// the PIN again. Only the choice to be asked is stored.
  static final _unremembered = Expando<Map<String, Map<String, dynamic>>>(
    'unremembered Silo PIN proofs',
  );

  Map<String, Map<String, dynamic>> get _inMemory =>
      _unremembered[_store] ??= {};

  static String _proofKey(String serverId, String accountId, String id) =>
      '$serverId\u0000$accountId\u0000$id';

  // Unsaved rotations belong to the login, rather than whichever account a
  // cached client currently holds. Every storage facade for this store shares
  // them, so switching accounts or recreating a client cannot restore a revoked
  // pair. A null pair blocks token fallback from stale, refused profile records.
  static final _liveChanges = Expando<Map<(String, String), _LiveSiloChange>>(
    'live Silo changes',
  );

  Map<(String, String), _LiveSiloChange> get _accountChanges =>
      _liveChanges[_store] ??= {};

  _LiveSiloChange? _liveChange(String serverId, String accountId) {
    final key = (serverId, accountId);
    final change = _accountChanges[key];
    if (change != null &&
        !identical(
          change.loginIdentity,
          _store.siloLoginIdentity(serverId, accountId),
        )) {
      _accountChanges.remove(key);
      return null;
    }
    return change;
  }

  /// The latest live pair for this login, falling back to its committed pair.
  SiloTokens? read(String serverId, String accountId) {
    final change = _liveChange(serverId, accountId);
    return change != null
        ? change.tokens
        : SiloTokens.fromJson(_store.getSiloTokens(serverId, accountId));
  }

  /// Stores [tokens] for [accountId] on [serverId]. At sign-in
  /// ([newLogin]) the profiles' PIN proofs of the earlier login go, and a
  /// refresh keeps them.
  Future<void> save(
    String serverId,
    String accountId,
    SiloTokens tokens, {
    bool newLogin = false,
  }) {
    if (newLogin) {
      final prefix = _proofKey(serverId, accountId, '');
      _inMemory.removeWhere((key, _) => key.startsWith(prefix));
    }
    return _store.putSiloTokens(
      serverId,
      accountId,
      tokens.toJson(),
      newLogin: newLogin,
    );
  }

  /// The PIN proof of Silo profile [user], unless it has expired.
  /// Null for a profile without one and for Jellyfin and Emby users. [now]
  /// is for tests.
  String? profileToken(PrivateUser user, {DateTime? now}) {
    final accountId = user.siloAccountId;
    if (accountId == null) return null;
    final stored = _store.getSiloProfileToken(
      user.serverId,
      accountId,
      user.id,
    );
    // A PIN asked every time keeps its proof in memory only, and only while
    // that choice is still stored (signing the account out forgets both).
    final proof = stored?['remember'] == false
        ? _inMemory[_proofKey(user.serverId, accountId, user.id)]
        : stored;
    final token = proof?['token'];
    if (token is! String || token.isEmpty) return null;
    final expires = DateTime.tryParse(proof?['expiresAt'] as String? ?? '');
    if (expires != null && !expires.isAfter(now ?? DateTime.now())) {
      return null;
    }
    return token;
  }

  /// Whether switching to Silo profile [user] needs its PIN first: it's
  /// locked and holds no live proof.
  bool needsPin(PrivateUser user, {DateTime? now}) =>
      user.siloHasPin && profileToken(user, now: now) == null;

  /// Keeps the proof Silo gave for [user]'s PIN, under its account. Without
  /// [remember] the proof only lasts while the profile is in use: it stays
  /// in memory, [forgetUnrememberedPin] drops it when the profile is left,
  /// and only the choice is stored, for the next PIN dialog.
  Future<void> saveProfileToken(
    PrivateUser user,
    String token, {
    DateTime? expiresAt,
    bool remember = true,
  }) async {
    final accountId = user.siloAccountId;
    if (accountId == null) return;
    final proof = {
      'token': token,
      if (expiresAt != null) 'expiresAt': expiresAt.toUtc().toIso8601String(),
    };
    final key = _proofKey(user.serverId, accountId, user.id);
    if (remember) {
      _inMemory.remove(key);
    } else {
      _inMemory[key] = proof;
    }
    await _store.putSiloProfileToken(
      user.serverId,
      accountId,
      user.id,
      remember ? proof : {'remember': false},
    );
  }

  /// Whether [user]'s PIN is kept on this device once entered, as last
  /// chosen in the PIN dialog. True until the person asks to be asked
  /// every time.
  bool remembersPin(PrivateUser user) {
    final accountId = user.siloAccountId;
    if (accountId == null) return true;
    final proof = _store.getSiloProfileToken(user.serverId, accountId, user.id);
    return proof?['remember'] != false;
  }

  /// Drops [user]'s PIN proof, which Silo no longer takes, keeping whether
  /// its PIN is asked for every time.
  Future<void> forgetProfileToken(PrivateUser user) async {
    final accountId = user.siloAccountId;
    if (accountId == null) return;
    _inMemory.remove(_proofKey(user.serverId, accountId, user.id));
    await _store.putSiloProfileToken(
      user.serverId,
      accountId,
      user.id,
      remembersPin(user) ? null : {'remember': false},
    );
  }

  /// Drops [user]'s PIN proof when the person chose to be asked for the PIN
  /// every time, keeping that choice. A remembered proof stays.
  void forgetUnrememberedPin(PrivateUser user) {
    final accountId = user.siloAccountId;
    if (accountId == null) return;
    _inMemory.remove(_proofKey(user.serverId, accountId, user.id));
  }

  /// Saves every pair [client]'s session refreshes from now on, for
  /// [accountId] on [serverId]. Rebinding (another account on the same
  /// client) replaces the earlier binding.
  ///
  /// A failed save is swallowed: the session in memory is already renewed,
  /// and the worst case is a sign-in on the next start.
  ///
  /// When Silo refuses the refresh token (the login was revoked or has
  /// expired), the dead pair is forgotten so nothing restores it again, and
  /// [onEnded] runs: the session repository uses it to send the person back
  /// to sign-in.
  void bind({
    required SiloMediaServerClient client,
    required String serverId,
    required String accountId,
    void Function()? onEnded,
  }) {
    final accountKey = '$serverId\u0000$accountId';
    final key = (serverId, accountId);
    final loginIdentity = _store.siloLoginIdentity(serverId, accountId);
    bool isCurrentLogin() =>
        identical(loginIdentity, _store.siloLoginIdentity(serverId, accountId));
    Future<void> persistChange(SiloTokens? tokens, Future<void> saving) async {
      final change = (loginIdentity: loginIdentity, tokens: tokens);
      _accountChanges[key] = change;
      try {
        await saving;
        if (_accountChanges[key] == change) {
          if (tokens == null &&
              _store.getSiloTokens(serverId, accountId) == null) {
            // Removal advances the login identity too. Keep the refusal for
            // stale profile records, without masking a subsequent new login.
            _accountChanges[key] = (
              loginIdentity: _store.siloLoginIdentity(serverId, accountId),
              tokens: null,
            );
          } else {
            _accountChanges.remove(key);
          }
        }
      } catch (_) {
        // A rotated pair is already authoritative in this live session even
        // when persistence fails. An ended session must stay ended too.
      }
    }

    client.session.onTokensChanged = (tokens) {
      // A refresh that lands after the server was removed must not write
      // it back as an entry of its own. Ignore earlier logins too.
      if (_store.getServer(serverId) == null || !isCurrentLogin()) return;
      persistChange(tokens, save(serverId, accountId, tokens)).ignore();
    };
    client.session.onSessionEnded = (_) {
      if (!isCurrentLogin()) return;
      persistChange(
        null,
        _store.removeSiloAccount(serverId, accountId),
      ).ignore();
      onEnded?.call();
    };
    _bindings[client.session] = (
      accountKey: accountKey,
      loginIdentity: loginIdentity,
    );
  }

  /// Which (server, account) each session is bound to, so a repeated
  /// [restore] can keep an existing binding and its [bind] `onEnded`.
  static final _bindings = Expando<({String accountKey, Object loginIdentity})>(
    'silo binding',
  );

  /// Stops saving refreshes from [client]. Removing the login from the store
  /// also invalidates its unsaved pair.
  void unbind(SiloMediaServerClient client) {
    client.session.onTokensChanged = null;
    client.session.onSessionEnded = null;
    _bindings[client.session] = null;
  }

  /// Puts a stored Silo [user]'s login on [client]: the account's token pair
  /// (so the session can refresh), the user's profile as `X-Profile-Id`
  /// with its stored PIN proof if it has one, and the binding that
  /// saves later refreshes. Returns false for a Jellyfin or
  /// Emby user or client, which the caller sets up as before.
  ///
  /// Every place that hands a stored user's login to a client goes through
  /// here instead of `client.accessToken = user.accessToken`. That setter
  /// with the stored access token would replace a live pair with a bare,
  /// possibly expired token and drop the refresh token.
  ///
  /// A client already holding this account's current pair is left alone, so
  /// calling this again (multi-server rows reuse the active client) doesn't
  /// count as a new login. An unsaved rotation is kept per account until it
  /// commits, even after switching away and back. With no live or stored pair,
  /// it falls back to the stored access token.
  ///
  /// An expired access token is fine: the session interceptor refreshes it
  /// before the first request.
  ///
  /// [onEnded] is passed to [bind]. Without it, a client already bound to
  /// this account keeps its binding, so the multi-server rows restoring the
  /// active client don't drop the session repository's sign-out handling.
  bool restore({
    required MediaServerClient client,
    required PrivateUser user,
    void Function()? onEnded,
  }) {
    final silo = siloClientOf(client);
    final accountId = user.siloAccountId;
    if (silo == null || accountId == null) return false;

    final change = _liveChange(user.serverId, accountId);
    final stored = read(user.serverId, accountId);
    final current = silo.session.tokens;
    final accountKey = '${user.serverId}\u0000$accountId';
    if (change != null && stored == null) {
      if (current != null) silo.session.setTokens(null);
    } else if (stored != null) {
      if (current?.refreshToken != stored.refreshToken) {
        silo.session.setTokens(stored);
      }
    } else if (current == null && user.accessToken.isNotEmpty) {
      silo.accessToken = user.accessToken;
    }
    // The stored user is one of the account's profiles, and a locked one
    // sends its PIN proof.
    silo.profileId = user.id;
    silo.profileToken = profileToken(user);
    silo.userId = user.id;
    final alreadyBound =
        _bindings[silo.session] ==
        (
          accountKey: accountKey,
          loginIdentity: _store.siloLoginIdentity(user.serverId, accountId),
        );
    if (onEnded != null || !alreadyBound) {
      bind(
        client: silo,
        serverId: user.serverId,
        accountId: accountId,
        onEnded: onEnded,
      );
    }
    return true;
  }

  /// Puts [user]'s login on [client]: [restore] for a Silo profile, and for
  /// a Jellyfin or Emby user, or a Silo one with nothing stored, the bare
  /// [accessToken].
  void putLogin({
    required MediaServerClient client,
    required PrivateUser user,
    required String accessToken,
    void Function()? onEnded,
  }) {
    if (!restore(client: client, user: user, onEnded: onEnded)) {
      client.accessToken = accessToken;
    }
  }
}
