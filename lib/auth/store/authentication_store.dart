import 'dart:convert';

import 'package:logger/logger.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/server.dart';
import '../models/user.dart';

class AuthenticationStore {
  static const _storeKey = 'authentication_store_json';
  static const _currentVersion = 2;

  final _logger = Logger();
  SharedPreferences? _prefs;
  Map<String, dynamic> _data = {'version': _currentVersion, 'servers': {}};
  Future<void> _pendingWrite = Future<void>.value();
  final _siloLoginIdentities = <(String, String), Object>{};

  Future<void> init() async {
    _prefs = await SharedPreferences.getInstance();

    final raw = _prefs!.getString(_storeKey);
    if (raw != null && raw.trim().isNotEmpty) {
      try {
        _data = jsonDecode(raw) as Map<String, dynamic>;
        if (_data['version'] != _currentVersion) {
          _data = {'version': _currentVersion, 'servers': {}};
        }
      } catch (e) {
        _logger.e('Failed to load authentication store', error: e);
        _data = {'version': _currentVersion, 'servers': {}};
      }
    }
  }

  Future<void> _save(Map<String, dynamic> data) async {
    final prefs = _prefs;
    if (prefs == null) return;
    final previous = prefs.getString(_storeKey);
    try {
      if (!await prefs.setString(_storeKey, jsonEncode(data))) {
        throw StateError('Failed to persist authentication store');
      }
    } catch (_) {
      // SharedPreferences changes its cache before the platform write finishes.
      // Restore that cache too, so reopening this store cannot read a failed
      // credential update. These setters restore the cache even if disk still
      // cannot be written; preserve the original failure for the caller.
      try {
        if (previous == null) {
          await prefs.remove(_storeKey);
        } else {
          await prefs.setString(_storeKey, previous);
        }
      } catch (_) {}
      rethrow;
    }
  }

  Future<void> _update(
    bool Function(Map<String, dynamic>) updateServers, {
    void Function()? onCommitted,
    bool recordAccountSelection = false,
  }) {
    final write = _pendingWrite.then((_) async {
      final servers = _servers;
      if (!updateServers(servers)) return;
      final nextData = {
        ..._data,
        'servers': servers,
        if (recordAccountSelection)
          'accountSelectionRevision': accountSelectionRevision + 1,
      };
      await _save(nextData);
      // Readers, including library aggregation, see only committed credentials.
      _data = nextData;
      onCommitted?.call();
    });
    // Serialize snapshots and cache restoration without blocking later updates
    // when a write fails. The original future still reports the caller's error.
    _pendingWrite = write.catchError((Object _) {});
    return write;
  }

  Map<String, dynamic> get _servers {
    final servers = _data['servers'];
    if (servers is Map) return Map<String, dynamic>.from(servers);
    return {};
  }

  List<Server> getServers() {
    return _servers.entries.map((entry) {
      return Server.fromJson(
        entry.key,
        Map<String, dynamic>.from(entry.value as Map),
      );
    }).toList();
  }

  /// Advances only when a session switch commits, independently of the two
  /// last-account preference fields that an interrupted import can leave mixed.
  int get accountSelectionRevision =>
      _data['accountSelectionRevision'] as int? ?? 0;

  Future<void> recordAccountSelection() =>
      _update((_) => true, recordAccountSelection: true);

  Server? getServer(String serverId) {
    final raw = _servers[serverId];
    if (raw == null) return null;
    final serverData = Map<String, dynamic>.from(raw as Map);
    return Server.fromJson(serverId, serverData);
  }

  Future<void> putServer(Server server) => _update((servers) {
    final serverJson = Map<String, dynamic>.from(server.toJson());
    final existing = servers[server.id];
    if (existing is Map) {
      final existingMap = Map<String, dynamic>.from(existing);
      final existingUsers = existingMap['users'];
      if (existingUsers != null) {
        serverJson['users'] = existingUsers;
      }
      // Editing a server (name, address) must not sign its Silo accounts out.
      final existingSiloAccounts = existingMap[_siloAccountsKey];
      if (existingSiloAccounts != null) {
        serverJson[_siloAccountsKey] = existingSiloAccounts;
      }
    }
    servers[server.id] = serverJson;
    return true;
  });

  Future<void> removeServer(String serverId) => _update(
    (servers) {
      servers.remove(serverId);
      return true;
    },
    onCommitted: () =>
        _siloLoginIdentities.removeWhere((key, _) => key.$1 == serverId),
  );

  List<PrivateUser> getUsers(String serverId) {
    final raw = _servers[serverId];
    if (raw == null) return [];
    final serverData = Map<String, dynamic>.from(raw as Map);

    final usersRaw = serverData['users'];
    final users = usersRaw is Map
        ? Map<String, dynamic>.from(usersRaw)
        : <String, dynamic>{};
    return users.entries.map((entry) {
      return PrivateUser.fromJson(
        entry.key,
        serverId,
        Map<String, dynamic>.from(entry.value as Map),
      );
    }).toList();
  }

  PrivateUser? getUser(String serverId, String userId) {
    final raw = _servers[serverId];
    if (raw == null) return null;
    final serverData = Map<String, dynamic>.from(raw as Map);

    final usersRaw = serverData['users'];
    final users = usersRaw is Map
        ? Map<String, dynamic>.from(usersRaw)
        : <String, dynamic>{};
    final userRaw = users[userId];
    if (userRaw == null) return null;
    final userData = Map<String, dynamic>.from(userRaw as Map);

    return PrivateUser.fromJson(userId, serverId, userData);
  }

  Future<void> putUser(PrivateUser user) => _putUser(user);

  /// Rollback rechecks both the token and uncommitted ownership in the queue.
  Future<void> putUserIfTokenMatches(PrivateUser user, String expectedToken) =>
      _putUser(user, expectedToken: expectedToken);

  Future<void> _putUser(PrivateUser user, {String? expectedToken}) => _update((
    servers,
  ) {
    final serverData = Map<String, dynamic>.from(
      servers[user.serverId] as Map? ?? {},
    );
    final users = Map<String, dynamic>.from(serverData['users'] as Map? ?? {});

    final previous = users[user.id];
    if (expectedToken != null &&
        (previous is! Map ||
            previous['accessToken'] != expectedToken ||
            previous['sessionCommitted'] == true)) {
      return false;
    }
    users[user.id] = {
      ...user.toJson(),
      if (previous is Map &&
          previous['accessToken'] == user.accessToken &&
          previous['sessionCommitted'] == true)
        'sessionCommitted': true,
    };
    serverData['users'] = users;
    servers[user.serverId] = serverData;
    return true;
  });

  /// Persist ownership inside the same serialized update as its token check.
  Future<bool> markSessionCommitted(
    String serverId,
    String userId,
    String token,
  ) async {
    var marked = false;
    await _update((servers) {
      final raw = servers[serverId];
      if (raw is! Map || token.isEmpty) return false;
      final serverData = Map<String, dynamic>.from(raw);
      final users = Map<String, dynamic>.from(
        serverData['users'] as Map? ?? {},
      );
      final record = users[userId];
      if (record is! Map) return false;
      final user = PrivateUser.fromJson(
        userId,
        serverId,
        Map<String, dynamic>.from(record),
      );
      if (user.accessToken.isNotEmpty && user.accessToken != token) {
        return false;
      }
      users[userId] = user
          .copyWith(accessToken: token, sessionCommitted: true)
          .toJson();
      serverData['users'] = users;
      servers[serverId] = serverData;
      marked = true;
      return true;
    }, recordAccountSelection: true);
    return marked;
  }

  Future<void> removeUser(String serverId, String userId) =>
      _removeUser(serverId, userId);

  Future<void> removeUserIfTokenMatches(
    String serverId,
    String userId,
    String token, {
    bool preserveCommitted = false,
  }) => _removeUser(
    serverId,
    userId,
    expectedToken: token,
    preserveCommitted: preserveCommitted,
  );

  Future<void> _removeUser(
    String serverId,
    String userId, {
    String? expectedToken,
    bool preserveCommitted = false,
  }) {
    String? removedAccount;
    return _update(
      (servers) {
        final serverData = servers[serverId] as Map<String, dynamic>?;
        if (serverData == null) return false;

        final mutableServerData = Map<String, dynamic>.from(serverData);
        final users = Map<String, dynamic>.from(
          mutableServerData['users'] as Map? ?? {},
        );
        final previous = users[userId];
        if (expectedToken != null &&
            (previous is! Map || previous['accessToken'] != expectedToken)) {
          return false;
        }
        if (preserveCommitted &&
            previous is Map &&
            previous['sessionCommitted'] == true) {
          return false;
        }
        final removed = users.remove(userId);
        mutableServerData['users'] = users;
        // A Silo account's tokens go with its last user on this server, so a
        // signed-out login leaves no refresh token behind.
        final accountId = removed is Map ? removed['siloAccountId'] : null;
        if (accountId is String &&
            !users.values.any(
              (u) => u is Map && u['siloAccountId'] == accountId,
            )) {
          final accounts = Map<String, dynamic>.from(
            mutableServerData[_siloAccountsKey] as Map? ?? {},
          );
          accounts.remove(accountId);
          removedAccount = accountId;
          mutableServerData[_siloAccountsKey] = accounts;
        }
        servers[serverId] = mutableServerData;
        return true;
      },
      onCommitted: () {
        if (removedAccount != null) {
          _siloLoginIdentities.remove((serverId, removedAccount));
        }
      },
    );
  }

  // Silo accounts. A Silo login belongs to an account, and the Moonfin user is
  // one of its profiles. The account's token pair is stored once per
  // (server, account), so its profiles share it and a refresh replaces it in
  // one place. Stored like every other Moonfin access token, in this store's
  // shared preferences.

  static const _siloAccountsKey = 'siloAccounts';

  /// Runtime identity of a login, shared by its profiles and refreshed pairs.
  /// Replacing or removing the login invalidates any unsaved token fallback.
  Object siloLoginIdentity(String serverId, String accountId) =>
      _siloLoginIdentities.putIfAbsent((serverId, accountId), Object.new);

  Map<String, dynamic> _siloAccounts(String serverId) {
    final raw = _servers[serverId];
    if (raw is! Map) return {};
    final accounts = Map<String, dynamic>.from(raw)[_siloAccountsKey];
    return accounts is Map ? Map<String, dynamic>.from(accounts) : {};
  }

  /// The stored token pair of a Silo account (the JSON from
  /// `SiloTokens.toJson`), or null when that account isn't signed in here.
  Map<String, dynamic>? getSiloTokens(String serverId, String accountId) {
    final record = _siloAccounts(serverId)[accountId];
    if (record is! Map) return null;
    final tokens = record['tokens'];
    return tokens is Map ? Map<String, dynamic>.from(tokens) : null;
  }

  /// The Silo accounts with stored tokens on [serverId].
  List<String> getSiloAccountIds(String serverId) =>
      _siloAccounts(serverId).keys.toList();

  /// Stores (or replaces) a Silo account's token pair.
  ///
  /// A refresh renews the same login, so the profiles' PIN proofs, which are
  /// bound to that login, are kept. A new login ([newLogin], at sign-in)
  /// drops them because Silo no longer accepts them, keeping only which
  /// profiles ask for their PIN every time.
  Future<void> putSiloTokens(
    String serverId,
    String accountId,
    Map<String, dynamic> tokens, {
    bool newLogin = false,
  }) => _update(
    (servers) {
      final serverData = Map<String, dynamic>.from(
        servers[serverId] as Map? ?? {},
      );
      final accounts = Map<String, dynamic>.from(
        serverData[_siloAccountsKey] as Map? ?? {},
      );
      final previous = accounts[accountId];
      final kept = previous is Map ? previous[_profileTokensKey] : null;
      final proofs = !newLogin
          ? kept
          : kept is Map
          ? {
              for (final entry in kept.entries)
                if (entry.value is Map && entry.value['remember'] == false)
                  entry.key: {'remember': false},
            }
          : null;
      accounts[accountId] = {
        'tokens': tokens,
        if (proofs is Map && proofs.isNotEmpty) _profileTokensKey: proofs,
      };
      serverData[_siloAccountsKey] = accounts;
      servers[serverId] = serverData;
      return true;
    },
    onCommitted: newLogin
        ? () => _siloLoginIdentities.remove((serverId, accountId))
        : null,
  );

  static const _profileTokensKey = 'profileTokens';

  /// The stored PIN proof of a Silo profile (`{"token": …, "expiresAt": …}`),
  /// or null. It belongs to the account's current login.
  Map<String, dynamic>? getSiloProfileToken(
    String serverId,
    String accountId,
    String profileId,
  ) {
    final record = _siloAccounts(serverId)[accountId];
    if (record is! Map) return null;
    final proofs = record[_profileTokensKey];
    if (proofs is! Map) return null;
    final proof = proofs[profileId];
    return proof is Map ? Map<String, dynamic>.from(proof) : null;
  }

  /// Stores (or, with null, forgets) a Silo profile's PIN proof under its
  /// account. Does nothing when the account has no stored login.
  Future<void> putSiloProfileToken(
    String serverId,
    String accountId,
    String profileId,
    Map<String, dynamic>? proof,
  ) => _update((servers) {
    final raw = servers[serverId];
    if (raw is! Map) return false;
    final serverData = Map<String, dynamic>.from(raw);
    final accounts = Map<String, dynamic>.from(
      serverData[_siloAccountsKey] as Map? ?? {},
    );
    final record = accounts[accountId];
    if (record is! Map) return false;
    final updated = Map<String, dynamic>.from(record);
    final proofs = Map<String, dynamic>.from(
      updated[_profileTokensKey] as Map? ?? {},
    );
    if (proof == null) {
      if (proofs.remove(profileId) == null) return false;
    } else {
      proofs[profileId] = proof;
    }
    if (proofs.isEmpty) {
      updated.remove(_profileTokensKey);
    } else {
      updated[_profileTokensKey] = proofs;
    }
    accounts[accountId] = updated;
    serverData[_siloAccountsKey] = accounts;
    servers[serverId] = serverData;
    return true;
  });

  /// Forgets a Silo account's tokens (its users stay until removed).
  Future<void> removeSiloAccount(String serverId, String accountId) =>
      _update((servers) {
        final raw = servers[serverId];
        if (raw is! Map) return false;
        final serverData = Map<String, dynamic>.from(raw);
        final accounts = Map<String, dynamic>.from(
          serverData[_siloAccountsKey] as Map? ?? {},
        );
        if (accounts.remove(accountId) == null) return false;
        serverData[_siloAccountsKey] = accounts;
        servers[serverId] = serverData;
        return true;
      }, onCommitted: () => _siloLoginIdentities.remove((serverId, accountId)));
}
