import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get_it/get_it.dart';
import 'package:go_router/go_router.dart';
import 'package:jellyfin_preference/jellyfin_preference.dart';
import 'package:moonfin/auth/models/server.dart';
import 'package:moonfin/auth/repositories/server_repository.dart';
import 'package:moonfin/auth/repositories/session_repository.dart';
import 'package:moonfin/auth/services/oidc_pwa_handoff_service.dart';
import 'package:moonfin/auth/store/authentication_preferences.dart';
import 'package:moonfin/auth/store/credential_store.dart';
import 'package:moonfin/data/services/connectivity_service.dart';
import 'package:moonfin/ui/screens/auth/startup_screen.dart';
import 'package:server_core/server_core.dart';
import 'package:shared_preferences/shared_preferences.dart';

final _server = Server(
  id: 'google-server',
  name: 'Jellyfin',
  address: 'https://jellyfin.test/base/',
  version: '12',
  serverType: ServerType.jellyfin,
  dateAdded: DateTime(2026),
);

class _Servers extends Fake implements ServerRepository {
  @override
  Future<void> loadStoredServers() async {}
  @override
  List<Server> get servers => [_server];
}

class _Session extends Fake implements SessionRepository {
  int restores = 0;
  @override
  SessionState get state => SessionState.ready;
  @override
  String? get activeUserId => 'previous-account';
  @override
  Future<bool> restoreSession() async {
    restores++;
    return true;
  }
}

class _Credentials extends Fake implements CredentialStore {
  @override
  bool consumeSecureStorageUnavailable() => false;
}

class _Connectivity extends Fake implements ConnectivityService {
  @override
  bool get isOnline => true;
}

class _StartupHandoff extends OidcPwaHandoffService {
  final Future<void>? cleanupGate;
  int cancellations = 0;
  _StartupHandoff({
    required String? Function() read,
    required void Function(String?) write,
    this.cleanupGate,
  }) : super(
         exchangeStore: OidcPwaHandoffExchangeStore(),
         readPending: read,
         writePending: write,
       );
  @override
  Future<void> cancel(OidcPwaHandoff handoff) async {
    cancellations++;
    await cleanupGate;
    acknowledge(handoff);
  }
}

void main() {
  late _Session session;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    final store = PreferenceStore();
    await store.init();
    final preferences = AuthenticationPreferences(store);
    await preferences.setLastServerId('previous-server');
    await preferences.setLastUserId('previous-account');
    session = _Session();
    GetIt.instance
      ..registerSingleton<SessionRepository>(session)
      ..registerSingleton<ServerRepository>(_Servers())
      ..registerSingleton<CredentialStore>(_Credentials())
      ..registerSingleton<AuthenticationPreferences>(preferences)
      ..registerSingleton<PreferenceStore>(store)
      ..registerSingleton<ConnectivityService>(_Connectivity());
  });
  tearDown(() => GetIt.instance.reset());

  for (final outcome in ['restore', 'bootstrap', 'failure']) {
    testWidgets('startup waits for rollback before $outcome', (tester) async {
      String? stored;
      final cleanup = Completer<void>();
      final handoff = _StartupHandoff(
        read: () => stored,
        write: (value) => stored = value,
        cleanupGate: cleanup.future,
      );
      handoff.remember(
        OidcPwaHandoff(
          serverBaseUrl: 'https://jellyfin.test/base',
          providerId: 'google',
          id: 'i' * 43,
          secret: 's' * 43,
          browserUri: Uri.parse('https://jellyfin.test/start'),
          expiresAt: DateTime.now().subtract(const Duration(minutes: 1)),
        ),
      );
      final router = GoRouter(
        initialLocation: '/start',
        routes: [
          GoRoute(
            path: '/start',
            builder: (_, _) => StartupScreen(
              bootstrapActiveSession: outcome == 'bootstrap',
              handoffService: handoff,
            ),
          ),
          GoRoute(
            path: '/home',
            builder: (_, _) => const Scaffold(body: Text('Restored account')),
          ),
          GoRoute(
            path: '/server-select',
            builder: (_, _) => const Scaffold(body: Text('Choose an account')),
          ),
        ],
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(MaterialApp.router(routerConfig: router));
      await tester.pump(const Duration(seconds: 1));
      expect(handoff.cancellations, 1);
      expect(session.restores, 0);
      expect(find.text('Restored account'), findsNothing);
      if (outcome == 'failure') {
        cleanup.completeError(StateError('Profile restoration failed'));
      } else {
        cleanup.complete();
      }
      await tester.pumpAndSettle();
      expect(session.restores, outcome == 'restore' ? 1 : 0);
      expect(
        find.text('Restored account'),
        outcome == 'failure' ? findsNothing : findsOneWidget,
      );
      expect(
        find.text('Choose an account'),
        outcome == 'failure' ? findsOneWidget : findsNothing,
      );
      await tester.pumpWidget(const SizedBox());
    });
  }

  for (final bootstrap in [false, true]) {
    for (final pending in [
      'approved',
      'waiting',
      'expired',
      'unknown server',
      'malformed',
      'absent',
    ]) {
      testWidgets('startup with $pending handoff (bootstrap: $bootstrap)', (
        tester,
      ) async {
        String? stored;
        final handoff = _StartupHandoff(
          read: () => stored,
          write: (value) => stored = value,
        );
        if (pending != 'absent') {
          handoff.remember(
            OidcPwaHandoff(
              serverBaseUrl: pending == 'unknown server'
                  ? 'https://unknown.test'
                  : 'https://jellyfin.test/base',
              providerId: 'google',
              id: 'i' * 43,
              secret: 's' * 43,
              browserUri: Uri.parse('https://jellyfin.test/base/sso/start'),
              expiresAt: DateTime.now().add(
                Duration(minutes: pending == 'expired' ? -1 : 5),
              ),
            ),
          );
          if (pending == 'approved') {
            stored = stored!.replaceFirst('{', '{"approved":true,');
          } else if (pending == 'malformed') {
            stored = '{invalid';
          }
        }
        final router = GoRouter(
          initialLocation: '/start',
          routes: [
            GoRoute(
              path: '/start',
              builder: (_, _) => StartupScreen(
                bootstrapActiveSession: bootstrap,
                handoffService: handoff,
              ),
            ),
            GoRoute(
              path: '/login',
              builder: (_, state) => Scaffold(
                body: Text(
                  'Resume Google for ${state.uri.queryParameters['serverId']}',
                ),
              ),
            ),
            GoRoute(
              path: '/home',
              builder: (_, _) => const Scaffold(body: Text('Previous account')),
            ),
          ],
        );
        addTearDown(router.dispose);
        await tester.pumpWidget(MaterialApp.router(routerConfig: router));
        await tester.pumpAndSettle();
        if (pending == 'approved' || pending == 'waiting') {
          expect(find.text('Resume Google for google-server'), findsOneWidget);
          expect(find.text('Previous account'), findsNothing);
          expect(session.restores, 0);
          expect(stored, isNotNull);
        } else {
          expect(find.text('Previous account'), findsOneWidget);
          expect(session.restores, bootstrap ? 0 : 1);
        }
        await tester.pumpWidget(const SizedBox());
      });
    }
  }
}
