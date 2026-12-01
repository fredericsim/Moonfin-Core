import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:moonfin/auth/models/server.dart';
import 'package:moonfin/auth/models/user.dart';
import 'package:moonfin/auth/store/authentication_store.dart';
import 'package:server_core/server_core.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:shared_preferences_platform_interface/shared_preferences_platform_interface.dart';

import '../support/controlled_preferences_store.dart';

PrivateUser _user(String id) => PrivateUser(
  id: id,
  name: id,
  serverId: 'server',
  accessToken: 'old-token',
  lastUsed: DateTime.utc(2026),
);

PrivateUser _replacement() => _user('viewer').copyWith(
  accessToken: 'new-token',
  jellyfinSessionDeviceId: 'new-device',
  jellyfinSessionClient: 'Moonfin for Web',
);

Future<AuthenticationStore> _openStore() async {
  final store = AuthenticationStore();
  await store.init();
  return store;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late ControlledPreferencesStore platform;
  late AuthenticationStore store;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    platform = ControlledPreferencesStore();
    SharedPreferencesStorePlatform.instance = platform;
    store = await _openStore();
    await store.putUser(_user('viewer'));
  });

  for (final throwsOnWrite in [true, false]) {
    final failure = throwsOnWrite ? 'throws' : 'returns false';
    test('keeps committed credentials when the platform $failure', () async {
      platform.onWrite = () async {
        if (throwsOnWrite) throw StateError('storage unavailable');
        return false;
      };

      await expectLater(store.putUser(_replacement()), throwsStateError);

      // The rollback's write also fails. Both the auth store and the actual
      // SharedPreferences singleton must still expose the original credential.
      for (final source in [store, await _openStore()]) {
        final saved = source.getUser('server', 'viewer')!;
        expect(saved.accessToken, 'old-token');
        expect(saved.jellyfinSessionDeviceId, isNull);
        expect(saved.jellyfinSessionClient, isNull);
      }
      platform.onWrite = null;
      await (await SharedPreferences.getInstance()).reload();
      expect(
        (await _openStore()).getUser('server', 'viewer')!.accessToken,
        'old-token',
      );
    });
  }

  test(
    'publishes token and device together after persistence succeeds',
    () async {
      final writing = Completer<void>();
      final persist = Completer<bool>();
      platform.onWrite = () {
        writing.complete();
        return persist.future;
      };

      final saving = store.putUser(_replacement());
      await writing.future;
      expect(store.getUser('server', 'viewer')!.accessToken, 'old-token');
      expect(store.getUsers('server').single.jellyfinSessionDeviceId, isNull);

      persist.complete(true);
      await saving;
      for (final source in [store, await _openStore()]) {
        final saved = source.getUser('server', 'viewer')!;
        expect(saved.accessToken, 'new-token');
        expect(saved.jellyfinSessionDeviceId, 'new-device');
        expect(saved.jellyfinSessionClient, 'Moonfin for Web');
      }
    },
  );

  test(
    'queued mutations retain successful credentials and each other',
    () async {
      final writing = Completer<void>();
      final persist = Completer<bool>();
      platform.onWrite = () {
        writing.complete();
        return persist.future;
      };
      final saving = store.putUser(_replacement());
      await writing.future;
      final edits = [
        store.putServer(
          Server(
            id: 'server',
            name: 'Renamed',
            address: 'https://example.test',
            version: 'test',
            serverType: ServerType.jellyfin,
            dateAdded: DateTime.utc(2026),
          ),
        ),
        store.putUser(_user('other')),
        store.putSiloTokens('server', 'account', {
          'access_token': 'silo-token',
        }),
        store.putSiloProfileToken('server', 'account', 'profile', {
          'token': 'pin',
        }),
      ];
      platform.onWrite = null;
      persist.complete(true);
      await Future.wait([saving, ...edits]);

      final reopened = await _openStore();
      expect(reopened.getServer('server')!.name, 'Renamed');
      expect(reopened.getUser('server', 'viewer')!.accessToken, 'new-token');
      expect(
        reopened.getUser('server', 'viewer')!.jellyfinSessionDeviceId,
        'new-device',
      );
      expect(reopened.getUser('server', 'other'), isNotNull);
      expect(
        reopened.getSiloTokens('server', 'account')!['access_token'],
        'silo-token',
      );
      expect(
        reopened.getSiloProfileToken('server', 'account', 'profile')!['token'],
        'pin',
      );
    },
  );

  test(
    'a failed write does not poison or leak into the next queued write',
    () async {
      final writing = Completer<void>();
      final persist = Completer<bool>();
      platform.onWrite = () {
        writing.complete();
        return persist.future;
      };
      final rejected = expectLater(
        store.putUser(_replacement()),
        throwsStateError,
      );
      await writing.future;
      final next = store.putUser(_user('other'));
      platform.onWrite = null;
      persist.completeError(StateError('storage unavailable'));
      await rejected;
      await next;

      for (final source in [store, await _openStore()]) {
        expect(source.getUser('server', 'viewer')!.accessToken, 'old-token');
        expect(
          source.getUser('server', 'viewer')!.jellyfinSessionDeviceId,
          isNull,
        );
        expect(source.getUser('server', 'other'), isNotNull);
      }
    },
  );

  test('a failed first write leaves no cached credential on reopen', () async {
    SharedPreferences.setMockInitialValues({});
    platform = ControlledPreferencesStore();
    SharedPreferencesStorePlatform.instance = platform;
    final emptyStore = await _openStore();
    platform.onWrite = () async => throw StateError('storage unavailable');

    await expectLater(emptyStore.putUser(_replacement()), throwsStateError);

    expect(emptyStore.getUsers('server'), isEmpty);
    expect((await _openStore()).getUsers('server'), isEmpty);
  });
  test(
    'account selection revisions persist only after successful commits',
    () async {
      expect(store.accountSelectionRevision, 0);
      expect(
        await store.markSessionCommitted('server', 'viewer', 'wrong-token'),
        false,
      );
      expect(store.accountSelectionRevision, 0);
      expect(
        await store.markSessionCommitted('server', 'viewer', 'old-token'),
        true,
      );
      expect((await _openStore()).accountSelectionRevision, 1);
      await store.recordAccountSelection();
      expect((await _openStore()).accountSelectionRevision, 2);
      platform.onWrite = () async => false;
      await expectLater(store.recordAccountSelection(), throwsStateError);
      await expectLater(
        store.markSessionCommitted('server', 'viewer', 'old-token'),
        throwsStateError,
      );
      expect(store.accountSelectionRevision, 2);
      expect((await _openStore()).accountSelectionRevision, 2);
    },
  );

  test(
    'queued rollback preserves a profile committed with the same token',
    () async {
      final imported = _replacement();
      await store.putUser(imported);
      final writing = Completer<void>();
      final persist = Completer<bool>();
      platform.onWrite = () {
        writing.complete();
        return persist.future;
      };
      final committing = store.markSessionCommitted(
        'server',
        'viewer',
        'new-token',
      );
      await writing.future;
      final rollback = store.putUserIfTokenMatches(
        _user('viewer'),
        'new-token',
      );
      platform.onWrite = null;
      persist.complete(true);
      expect(await committing, true);
      await rollback;
      for (final source in [store, await _openStore()]) {
        final profile = source.getUser('server', 'viewer')!;
        expect(profile.accessToken, 'new-token');
        expect(profile.sessionCommitted, true);
        expect(profile.jellyfinSessionDeviceId, 'new-device');
        expect(profile.jellyfinSessionClient, 'Moonfin for Web');
      }
    },
  );

  for (final action in ['remove', 'restore', 'commit']) {
    test(
      'queued handoff $action rechecks the token after a newer write',
      () async {
        final writing = Completer<void>();
        final persist = Completer<bool>();
        platform.onWrite = () {
          writing.complete();
          return persist.future;
        };
        final saving = store.putUser(_replacement());
        await writing.future;
        Future<void>? cleanup;
        Future<bool>? committing;
        switch (action) {
          case 'remove':
            cleanup = store.removeUserIfTokenMatches(
              'server',
              'viewer',
              'old-token',
            );
          case 'restore':
            cleanup = store.putUserIfTokenMatches(_user('viewer'), 'old-token');
          case 'commit':
            committing = store.markSessionCommitted(
              'server',
              'viewer',
              'old-token',
            );
        }
        platform.onWrite = null;
        persist.complete(true);
        await saving;
        if (committing != null) {
          expect(await committing, false);
        } else {
          await cleanup;
        }
        final current = (await _openStore()).getUser('server', 'viewer')!;
        expect(current.accessToken, 'new-token');
        expect(current.jellyfinSessionDeviceId, 'new-device');
        expect(current.sessionCommitted, false);
      },
    );
    test(
      'failed handoff $action does not publish credential changes',
      () async {
        platform.onWrite = () async => false;
        switch (action) {
          case 'remove':
            await expectLater(
              store.removeUserIfTokenMatches('server', 'viewer', 'old-token'),
              throwsStateError,
            );
          case 'restore':
            await expectLater(
              store.putUserIfTokenMatches(_replacement(), 'old-token'),
              throwsStateError,
            );
          case 'commit':
            await expectLater(
              store.markSessionCommitted('server', 'viewer', 'old-token'),
              throwsStateError,
            );
        }
        for (final source in [store, await _openStore()]) {
          final current = source.getUser('server', 'viewer')!;
          expect(current.accessToken, 'old-token');
          expect(current.jellyfinSessionDeviceId, isNull);
          expect(current.sessionCommitted, false);
        }
      },
    );
  }
}
