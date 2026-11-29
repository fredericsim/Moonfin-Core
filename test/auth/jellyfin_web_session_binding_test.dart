import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:moonfin/auth/models/user.dart';
import 'package:moonfin/auth/models/login_state.dart';
import 'package:moonfin/auth/repositories/auth_repository.dart';
import 'package:moonfin/auth/repositories/session_repository.dart';
import 'package:moonfin/auth/repositories/user_repository.dart';
import 'package:moonfin/auth/services/jellyfin_web_session_binding.dart';
import 'package:moonfin/auth/store/authentication_preferences.dart';
import 'package:moonfin/auth/store/authentication_store.dart';
import 'package:server_core/server_core.dart';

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
  final calls = <String>[];
  bool approved = true;
  Object? failure;
  Completer<Map<String, dynamic>>? initiating;
  Map<String, dynamic> result = _result();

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
    return approved;
  }

  @override
  Future<Map<String, dynamic>> authenticateWithQuickConnect(
    String secret,
  ) async {
    calls.add('collect:$secret');
    return result;
  }
}

class _Client extends Fake implements MediaServerClient {
  @override
  ServerType get serverType => ServerType.jellyfin;
  @override
  String? accessToken = 'imported-jellyfin-token';
  @override
  String? userId = 'viewer';
  @override
  DeviceInfo get deviceInfo => _device;
  @override
  final _Auth authApi = _Auth();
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

PrivateUser _user() => PrivateUser(
  id: 'viewer',
  name: 'Viewer',
  serverId: 'server',
  accessToken: 'imported-jellyfin-token',
  lastUsed: DateTime.utc(2026),
  canDownload: true,
);

void main() {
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
      user: _user(),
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
    expect(bound.jellyfinSessionDeviceId, _device.id);
    expect(bound.jellyfinSessionClient, _device.appName);

    // Restoring the saved record never repeats the exchange or rotates tokens.
    final restored = PrivateUser.fromJson('viewer', 'server', bound.toJson());
    client.authApi.calls.clear();
    final reused = await bindJellyfinWebSession(
      client: client,
      user: restored,
      saveUser: (_) async => fail('A bound login must not be saved again'),
    );
    expect(reused, same(restored));
    expect(client.authApi.calls, isEmpty);
  });

  test('a denied exchange preserves the imported login', () async {
    final client = _Client();
    client.authApi.approved = false;
    await expectLater(
      bindJellyfinWebSession(
        client: client,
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
          user: _user(),
          saveUser: (_) async => fail('A failed exchange must not be saved'),
        ),
        throwsA(isA<QuickConnectUnavailableError>()),
      );
      expect(client.accessToken, 'imported-jellyfin-token');
      expect(client.authApi.calls, ['initiate']);
    },
  );

  for (final result in [
    _result(userId: 'another-user'),
    _result(deviceId: 'jellyfin-web-device'),
    _result(client: 'Jellyfin Web'),
    {'AccessToken': 'new-token', 'UserId': 'viewer'},
  ]) {
    test(
      'an unverified account/device response never replaces the login $result',
      () async {
        final client = _Client();
        client.authApi.result = result;
        await expectLater(
          bindJellyfinWebSession(
            client: client,
            user: _user(),
            saveUser: (_) async =>
                fail('An unverified login must not be saved'),
          ),
          throwsStateError,
        );
        expect(client.accessToken, 'imported-jellyfin-token');
      },
    );
  }

  test(
    'changing accounts during exchange cannot replace the active login',
    () async {
      final client = _Client();
      final initiating = client.authApi.initiating = Completer();
      final binding = bindJellyfinWebSession(
        client: client,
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
