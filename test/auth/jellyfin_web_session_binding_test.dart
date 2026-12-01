import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:moonfin/auth/models/server.dart';
import 'package:moonfin/auth/models/user.dart';
import 'package:moonfin/auth/models/login_state.dart';
import 'package:moonfin/auth/repositories/auth_repository.dart';
import 'package:moonfin/auth/repositories/session_repository.dart';
import 'package:moonfin/auth/repositories/user_repository.dart';
import 'package:moonfin/auth/services/jellyfin_web_session_binding.dart';
import 'package:moonfin/auth/store/authentication_preferences.dart';
import 'package:moonfin/auth/store/authentication_store.dart';
import 'package:moonfin/auth/store/credential_store.dart';
import 'package:moonfin/data/repositories/multi_server_repository.dart';
import 'package:moonfin/data/services/media_server_client_factory.dart';
import 'package:server_core/server_core.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:shared_preferences_platform_interface/shared_preferences_platform_interface.dart';

import '../support/controlled_preferences_store.dart';

const _device = DeviceInfo(
  id: 'moonfin-desktop',
  name: 'Desktop',
  appName: 'Moonfin for Web',
  appVersion: 'test',
);

Map<String, dynamic> _result({
  String userId = 'viewer',
  String deviceId = 'moonfin-desktop',
  String client = 'Moonfin for Web',
}) => {
  'AccessToken': 'moonfin-token',
  'User': {'Id': userId},
  'SessionInfo': {'DeviceId': deviceId, 'Client': client},
};

class _Auth extends Fake implements AuthApi {
  _Auth(this.client);
  final _Client client;
  final calls = <String>[];
  final validTokens = {'imported-jellyfin-token'};
  String originalTokenDeviceId = 'jellyfin-web-device';
  bool approved = true;
  Object? failure;
  Object? collectionFailure;
  Object? authorizationFailure;
  final issuedDeviceIds = <String>[];
  Completer<Map<String, dynamic>>? initiating;
  Map<String, dynamic> Function(DeviceInfo)? result;

  @override
  Future<Map<String, dynamic>> initiateQuickConnect() async {
    calls.add('initiate');
    if (failure case final error?) throw error;
    return initiating?.future ?? {'Code': '123456', 'Secret': 'private-secret'};
  }

  @override
  Future<bool> authorizeQuickConnect(String code, {String? userId}) async {
    calls.add('authorize:$code');
    // Authorization uses the existing login; it never selects another user.
    expect(userId, isNull);
    if (approved) {
      // Jellyfin issues the token during authorization, revoking any prior
      // login for that user/device before the result is collected.
      if (client.deviceInfo.id == originalTokenDeviceId) {
        validTokens.remove('imported-jellyfin-token');
      }
      validTokens.add('moonfin-token');
      issuedDeviceIds.add(client.deviceInfo.id);
      if (authorizationFailure case final error?) throw error;
    }
    return approved;
  }

  @override
  Future<Map<String, dynamic>> authenticateWithQuickConnect(
    String secret,
  ) async {
    calls.add('collect:$secret');
    if (collectionFailure case final error?) throw error;
    return result?.call(client.deviceInfo) ??
        _result(deviceId: client.deviceInfo.id);
  }
}

class _Client extends Fake implements MediaServerClient {
  _Client() {
    authApi = _Auth(this);
  }
  @override
  ServerType get serverType => ServerType.jellyfin;
  @override
  String? accessToken = 'imported-jellyfin-token';
  @override
  String? userId = 'viewer';
  @override
  DeviceInfo deviceInfo = _device;
  @override
  late final _Auth authApi;
}

class _Store extends Fake implements AuthenticationStore {
  PrivateUser? saved;
  @override
  Future<void> putUser(PrivateUser user) async => saved = user;
}

class _Prefs extends Fake implements AuthenticationPreferences {
  @override
  Future<void> setLastServerId(String id) async {}
  @override
  Future<void> setLastUserId(String id) async {}
}

class _Sessions extends Fake implements SessionRepository {}

class _LibrarySessions extends _Sessions {
  @override
  int get accountSelectionGeneration => 0;
  @override
  String get activeServerId => 'server';
  @override
  String get activeUserId => 'viewer';
}

class _Credentials extends Fake implements CredentialStore {}

class _Factory extends Fake implements MediaServerClientFactory {
  _Factory(this.client);
  final MediaServerClient client;

  @override
  MediaServerClient getClient({
    required String serverId,
    required ServerType serverType,
    required String baseUrl,
  }) => client;
}

PrivateUser _user() => PrivateUser(
  id: 'viewer',
  name: 'Viewer',
  serverId: 'server',
  accessToken: 'imported-jellyfin-token',
  lastUsed: DateTime.utc(2026),
  canDownload: true,
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  for (final throwsOnWrite in [true, false]) {
    test('library aggregation keeps the original identity after persistence '
        '${throwsOnWrite ? 'throws' : 'returns false'}', () async {
      SharedPreferences.setMockInitialValues({});
      final platform = ControlledPreferencesStore();
      SharedPreferencesStorePlatform.instance = platform;
      final store = AuthenticationStore();
      await store.init();
      await store.putServer(
        Server(
          id: 'server',
          name: 'Jellyfin',
          address: 'https://example.test',
          version: 'test',
          serverType: ServerType.jellyfin,
          dateAdded: DateTime.utc(2026),
        ),
      );
      await store.putUser(_user());
      final client = _Client();
      client.authApi.originalTokenDeviceId = _device.id;
      platform.onWrite = () async {
        if (throwsOnWrite) throw StateError('storage unavailable');
        return false;
      };

      await expectLater(
        bindJellyfinWebSession(
          client: client,
          user: store.getUser('server', 'viewer')!,
          saveUser: store.putUser,
          updateDeviceInfo: (device) => client.deviceInfo = device,
        ),
        throwsStateError,
      );
      // Exercise the exact later consumer that used to re-adopt the failed
      // replacement token after the binding restored the old device ID.
      final libraries = MultiServerRepository(
        store,
        _Credentials(),
        _Factory(client),
        _LibrarySessions(),
      );
      expect(
        (await libraries.getLoggedInServers()).single.client,
        same(client),
      );
      expect(client.accessToken, 'imported-jellyfin-token');
      expect(client.deviceInfo.id, _device.id);
      expect(client.authApi.validTokens, contains(client.accessToken));
      expect(
        store.getUser('server', 'viewer')!.jellyfinSessionDeviceId,
        isNull,
      );
    });
  }

  test(
    'an overlapping identity change cannot commit the outdated exchange',
    () async {
      final client = _Client();
      final initiating = client.authApi.initiating = Completer();
      final binding = bindJellyfinWebSession(
        client: client,
        user: _user(),
        updateDeviceInfo: (device) => client.deviceInfo = device,
        saveUser: (_) async => fail('An outdated identity must not be saved'),
      );
      final rejected = expectLater(binding, throwsStateError);
      const nextIdentity = DeviceInfo(
        id: 'next-selection-device',
        name: 'Desktop',
        appName: 'Moonfin for Web',
        appVersion: 'test',
      );
      client.deviceInfo = nextIdentity;
      initiating.complete({'Code': '123456', 'Secret': 'private-secret'});
      await rejected;
      expect(client.deviceInfo, same(nextIdentity));
      expect(client.authApi.calls, ['initiate']);
      expect(client.authApi.validTokens, contains(client.accessToken));
    },
  );

  test(
    'retrying a failed collection uses another fresh device identity',
    () async {
      final client = _Client();
      client.authApi.originalTokenDeviceId = _device.id;
      client.authApi.collectionFailure = StateError('response lost');
      for (var attempt = 0; attempt < 2; attempt++) {
        await expectLater(
          bindJellyfinWebSession(
            client: client,
            user: _user(),
            updateDeviceInfo: (device) => client.deviceInfo = device,
            saveUser: (_) async => fail('No result was collected'),
          ),
          throwsStateError,
        );
        expect(client.deviceInfo.id, _device.id);
        expect(client.authApi.validTokens, contains(client.accessToken));
      }
      expect(client.authApi.issuedDeviceIds.toSet(), hasLength(2));
      expect(client.authApi.issuedDeviceIds, isNot(contains(_device.id)));
    },
  );

  test('saved bindings restore without an online login exchange', () {
    final user = _user().copyWith(
      accessToken: 'moonfin-token',
      jellyfinSessionDeviceId: 'persisted-migration-device',
      jellyfinSessionClient: _device.appName,
    );
    final restored = restoreJellyfinWebSessionDevice(_device, user);
    expect(restored.id, 'persisted-migration-device');
    expect(restored.name, _device.name);
    expect(restored.appVersion, _device.appVersion);
    expect(restoreJellyfinWebSessionDevice(_device, _user()), same(_device));
  });

  for (final failure in ['authorize', 'collect', 'save']) {
    test('a legacy Moonfin token remains valid when $failure fails', () async {
      final client = _Client();
      client.authApi.originalTokenDeviceId = _device.id;
      if (failure == 'authorize') {
        client.authApi.authorizationFailure = StateError('response lost');
      }
      if (failure == 'collect') {
        client.authApi.collectionFailure = StateError('response lost');
      }
      await expectLater(
        bindJellyfinWebSession(
          client: client,
          updateDeviceInfo: (device) => client.deviceInfo = device,
          user: _user(),
          saveUser: (_) async => throw StateError('storage unavailable'),
        ),
        throwsStateError,
      );
      expect(client.accessToken, 'imported-jellyfin-token');
      expect(client.authApi.validTokens, contains(client.accessToken));
      expect(client.deviceInfo.id, _device.id);
      expect(client.authApi.issuedDeviceIds.single, isNot(_device.id));
    });
  }

  test('normal Moonfin sign-in stores its verified device binding', () async {
    final store = _Store();
    final users = UserRepository();
    addTearDown(users.dispose);
    final repository = AuthRepository(store, _Prefs(), _Sessions(), users);
    final client = _Client();
    final state = await repository.authenticateWith(
      client: client,
      serverId: 'server',
      request: () async => _result(),
    );
    expect(state, isA<Authenticated>());
    expect(store.saved!.jellyfinSessionDeviceId, _device.id);
    expect(store.saved!.jellyfinSessionClient, _device.appName);
    expect(client.authApi.calls, isEmpty);
  });

  test('an imported login becomes a persisted Moonfin device login', () async {
    final client = _Client();
    PrivateUser? saved;
    final bound = await bindJellyfinWebSession(
      client: client,
      updateDeviceInfo: (device) => client.deviceInfo = device,
      user: _user().copyWith(oidcHandoffToken: 'imported-jellyfin-token'),
      saveUser: (user) async {
        expect(client.accessToken, 'imported-jellyfin-token');
        saved = user;
      },
    );

    expect(client.authApi.calls, [
      'initiate',
      'authorize:123456',
      'collect:private-secret',
    ]);
    expect(client.accessToken, 'moonfin-token');
    expect(saved, same(bound));
    expect(bound.id, 'viewer');
    expect(bound.canDownload, isTrue);
    expect(bound.oidcHandoffToken, 'imported-jellyfin-token');
    expect(
      PrivateUser.fromJson(
        bound.id,
        bound.serverId,
        bound.toJson(),
      ).oidcHandoffToken,
      'imported-jellyfin-token',
    );
    expect(
      bound.copyWith(accessToken: 'unrelated-token').oidcHandoffToken,
      isNull,
    );
    expect(bound.jellyfinSessionDeviceId, client.deviceInfo.id);
    expect(bound.jellyfinSessionDeviceId, isNot(_device.id));
    expect(client.authApi.validTokens, contains('imported-jellyfin-token'));
    expect(bound.jellyfinSessionClient, _device.appName);

    // Restoring the saved record never repeats the exchange or rotates tokens.
    final restored = PrivateUser.fromJson('viewer', 'server', bound.toJson());
    client.authApi.calls.clear();
    client.deviceInfo =
        _device; // A new launch starts with the installation ID.
    final reused = await bindJellyfinWebSession(
      client: client,
      updateDeviceInfo: (device) => client.deviceInfo = device,
      user: restored,
      saveUser: (_) async => fail('A bound login must not be saved again'),
    );
    expect(reused, same(restored));
    expect(client.deviceInfo.id, restored.jellyfinSessionDeviceId);
    expect(client.authApi.calls, isEmpty);
  });

  test('a denied exchange preserves the imported login', () async {
    final client = _Client();
    client.authApi.approved = false;
    await expectLater(
      bindJellyfinWebSession(
        client: client,
        updateDeviceInfo: (device) => client.deviceInfo = device,
        user: _user(),
        saveUser: (_) async => fail('A denied exchange must not be saved'),
      ),
      throwsStateError,
    );
    expect(client.accessToken, 'imported-jellyfin-token');
    expect(client.authApi.calls, ['initiate', 'authorize:123456']);
  });

  test(
    'disabled Quick Connect leaves the valid saved login available',
    () async {
      final client = _Client();
      client.authApi.failure = const QuickConnectUnavailableError();
      await expectLater(
        bindJellyfinWebSession(
          client: client,
          updateDeviceInfo: (device) => client.deviceInfo = device,
          user: _user(),
          saveUser: (_) async => fail('A failed exchange must not be saved'),
        ),
        throwsA(isA<QuickConnectUnavailableError>()),
      );
      expect(client.accessToken, 'imported-jellyfin-token');
      expect(client.authApi.calls, ['initiate']);
    },
  );

  for (final invalid in ['user', 'device', 'client', 'missing-session']) {
    test('an unverified $invalid response never replaces the login', () async {
      final client = _Client();
      client.authApi.result = (device) {
        final result = _result(deviceId: device.id);
        final session = result['SessionInfo'] as Map<String, dynamic>;
        switch (invalid) {
          case 'user':
            result['User'] = {'Id': 'another-user'};
          case 'device':
            session['DeviceId'] = 'jellyfin-web-device';
          case 'client':
            session['Client'] = 'Jellyfin Web';
          case 'missing-session':
            result.remove('SessionInfo');
        }
        return result;
      };
      await expectLater(
        bindJellyfinWebSession(
          client: client,
          updateDeviceInfo: (device) => client.deviceInfo = device,
          user: _user(),
          saveUser: (_) async => fail('An unverified login must not be saved'),
        ),
        throwsStateError,
      );
      expect(client.accessToken, 'imported-jellyfin-token');
    });
  }

  test(
    'changing accounts during exchange cannot replace the active login',
    () async {
      final client = _Client();
      final initiating = client.authApi.initiating = Completer();
      final binding = bindJellyfinWebSession(
        client: client,
        updateDeviceInfo: (device) => client.deviceInfo = device,
        user: _user(),
        saveUser: (_) async => fail('An outdated exchange must not be saved'),
      );
      final rejected = expectLater(binding, throwsStateError);
      client.userId = 'next-user';
      client.accessToken = 'next-token';
      initiating.complete({'Code': '123456', 'Secret': 'private-secret'});
      await rejected;
      expect(client.accessToken, 'next-token');
      expect(client.authApi.calls, ['initiate']);
    },
  );

  test('the binding follows its token when profile metadata changes', () {
    final user = _user().copyWith(
      accessToken: 'moonfin-token',
      jellyfinSessionDeviceId: _device.id,
      jellyfinSessionClient: _device.appName,
    );
    expect(user.copyWith(name: 'New name').jellyfinSessionDeviceId, _device.id);
    expect(
      user.copyWith(accessToken: 'moonfin-token').jellyfinSessionClient,
      _device.appName,
    );
    final changed = user.copyWith(accessToken: 'another-imported-token');
    expect(changed.jellyfinSessionDeviceId, isNull);
    expect(changed.jellyfinSessionClient, isNull);
  });
}
