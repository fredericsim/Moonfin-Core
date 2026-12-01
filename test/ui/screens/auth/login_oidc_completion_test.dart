import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get_it/get_it.dart';
import 'package:go_router/go_router.dart';
import 'package:jellyfin_preference/jellyfin_preference.dart';
import 'package:moonfin/auth/models/login_state.dart';
import 'package:moonfin/auth/models/server.dart';
import 'package:moonfin/auth/models/user.dart';
import 'package:moonfin/auth/services/oidc_pwa_handoff_service.dart';
import 'package:moonfin/auth/repositories/auth_repository.dart';
import 'package:moonfin/auth/repositories/server_repository.dart';
import 'package:moonfin/auth/repositories/server_user_repository.dart';
import 'package:moonfin/auth/repositories/session_repository.dart';
import 'package:moonfin/auth/store/authentication_store.dart';
import 'package:moonfin/auth/store/authentication_preferences.dart';
import 'package:moonfin/auth/repositories/user_repository.dart';
import 'package:moonfin/data/services/media_server_client_factory.dart';
import 'package:moonfin/data/services/server_pin_service.dart';
import 'package:moonfin/l10n/app_localizations.dart';
import 'package:moonfin/preference/user_preferences.dart';
import 'package:moonfin/ui/screens/auth/login_screen.dart';
import 'package:moonfin/ui/widgets/oidc_sign_in_buttons.dart';
import 'package:moonfin/ui/widgets/pin_entry_dialog.dart';
import 'package:server_core/server_core.dart';
import 'package:shared_preferences/shared_preferences.dart';

final _server = Server(
  id: 'server',
  name: 'Jellyfin',
  address: 'https://jellyfin.test',
  version: '12',
  serverType: ServerType.jellyfin,
  dateAdded: DateTime(2026),
);
const _response = {
  'AccessToken': 'token',
  'User': {'Id': 'google-user'},
};

class _HandoffAdapter implements HttpClientAdapter {
  final requests = <RequestOptions>[];
  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    return ResponseBody.fromString(
      jsonEncode(
        options.path.contains('/Poll/') ? {'Status': 'complete'} : _response,
      ),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class _Servers extends Fake implements ServerRepository {
  @override
  Future<void> loadStoredServers() async {}
  @override
  Server? getServer(String id) => _server;
  @override
  Future<Server> withCheckedType(Server server) async => server;
}

class _Users extends Fake implements ServerUserRepository {
  @override
  List<PrivateUser> getStoredServerUsers(String id) => [
    PrivateUser(
      id: 'google-user',
      name: 'Alice',
      serverId: id,
      accessToken: 'token',
      lastUsed: DateTime(2026),
    ),
  ];
}

class _Auth extends Fake implements AuthRepository {
  int calls = 0;
  int passwordCalls = 0;
  int quickConnectCalls = 0;
  Completer<LoginState>? quickConnectPending;
  bool throwNext = false;
  Completer<LoginState>? pending;
  @override
  Future<LoginState> authenticate({
    required MediaServerClient client,
    required String serverId,
    required String username,
    required String password,
  }) async {
    passwordCalls++;
    return const Authenticated(userId: 'google-user', serverId: 'server');
  }

  @override
  Future<LoginState> authenticateWith({
    required MediaServerClient client,
    required String serverId,
    required Future<Map<String, dynamic>> Function() request,
    String? oidcHandoffToken,
  }) async {
    calls++;
    await request();
    if (pending != null) return pending!.future;
    if (throwNext) {
      throwNext = false;
      throw StateError('authentication failed');
    }
    return const Authenticated(userId: 'google-user', serverId: 'server');
  }

  @override
  Future<LoginState> authenticateWithQuickConnect({
    required MediaServerClient client,
    required String serverId,
    required String secret,
  }) async {
    quickConnectCalls++;
    await client.authApi.authenticateWithQuickConnect(secret);
    if (quickConnectPending != null) return quickConnectPending!.future;
    return const Authenticated(userId: 'google-user', serverId: 'server');
  }
}

class _Sessions extends Fake implements SessionRepository {
  final switchStarted = Completer<void>();
  @override
  ({String serverBaseUrl, String accessToken})? committedAuthentication = (
    serverBaseUrl: _server.address,
    accessToken: 'previous-token',
  );
  bool succeeds = true;
  int calls = 0;
  String? _activeUserId = 'previous-user';
  @override
  String? get activeUserId => _activeUserId;
  bool throwNext = false;
  Completer<bool>? pending;
  @override
  Future<bool> switchCurrentSession({
    required String serverId,
    required String userId,
    String? username,
    String? password,
    bool validateToken = false,
  }) async {
    calls++;
    if (!switchStarted.isCompleted) switchStarted.complete();
    if (throwNext) {
      throwNext = false;
      throw StateError('session switch failed');
    }
    final switched = pending == null ? succeeds : await pending!.future;
    if (switched) {
      final store = GetIt.instance<AuthenticationStore>();
      if (store.getUser(serverId, userId)?.accessToken == 'token') {
        await store.markSessionCommitted(serverId, userId, 'token');
      }
      _activeUserId = userId;
      committedAuthentication = (
        serverBaseUrl: _server.address,
        accessToken: 'token',
      );
    }
    return switched;
  }
}

class _Api extends Fake implements AuthApi {
  bool quickConnectEnabled = false;
  int initiations = 0;
  int checks = 0;
  final _collectedSecrets = <String>{};
  final _approvedSecrets = <String>{};
  final redeemedSecrets = <String>[];
  @override
  Future<Map<String, dynamic>> initiateQuickConnect() async {
    if (!quickConnectEnabled) throw const QuickConnectUnavailableError();
    initiations++;
    return {'Code': '123456', 'Secret': 'quick-connect-secret-$initiations'};
  }

  @override
  Future<Map<String, dynamic>> checkQuickConnect(String secret) async {
    checks++;
    // Like Silo, polling collects the tokens once; another poll sees 'used'.
    if (!_collectedSecrets.add(secret)) {
      return {
        'Authenticated': false,
        QuickConnectKeys.status: QuickConnectKeys.statusUsed,
      };
    }
    _approvedSecrets.add(secret);
    return {'Authenticated': true};
  }

  @override
  Future<Map<String, dynamic>> authenticateWithQuickConnect(
    String secret,
  ) async {
    if (!_approvedSecrets.remove(secret)) {
      throw StateError('No cached approval for this secret');
    }
    redeemedSecrets.add(secret);
    return _response;
  }
}

class _Client extends Fake implements MediaServerClient {
  _Client(this.authApi);
  @override
  String? accessToken = 'previous-token';
  @override
  String? userId = 'previous-user';
  @override
  String get baseUrl => _server.address;
  @override
  final AuthApi authApi;
}

class _Factory extends Fake implements MediaServerClientFactory {
  _Factory(this.api) : client = _Client(api);
  final _Api api;
  final _Client client;
  @override
  MediaServerClient? getClientIfExists(String serverId) => client;
  @override
  DeviceInfo get deviceInfo => const DeviceInfo(
    id: 'test',
    name: 'Test',
    appName: 'Moonfin',
    appVersion: 'test',
  );
  @override
  MediaServerClient getClient({
    required String serverId,
    required ServerType serverType,
    required String baseUrl,
  }) => client;
}

class _Prefs extends Fake implements UserPreferences {}

class _Pins extends Fake implements ServerPinService {
  int calls = 0;
  ServerPinAvailability availability = ServerPinAvailability.disabled;
  bool throwNext = false;
  Completer<ServerPinAvailability>? pending;
  @override
  Future<ServerPinAvailability> status(ServerPinAccount account) async {
    calls++;
    if (pending != null) return pending!.future;
    if (throwNext) {
      throwNext = false;
      throw StateError('PIN refresh failed');
    }
    return availability;
  }
}

class _ApprovedHandoff extends OidcPwaHandoffService {
  _ApprovedHandoff({
    required String? Function() read,
    required void Function(String?) write,
  }) : super(
         exchangeStore: OidcPwaHandoffExchangeStore(),
         readPending: read,
         writePending: write,
       );
  int polls = 0;
  @override
  Future<void> cancel(OidcPwaHandoff handoff) async => acknowledge(handoff);
  @override
  Future<Map<String, dynamic>?> pollOnce(OidcPwaHandoff handoff) async {
    polls++;
    return _response;
  }
}

void main() {
  late _Auth auth;
  late _Sessions sessions;
  late _Pins pins;
  late _Api api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    final store = AuthenticationStore();
    await store.init();
    final prefs = PreferenceStore();
    await prefs.init();
    auth = _Auth();
    sessions = _Sessions();
    pins = _Pins();
    api = _Api();
    GetIt.instance
      ..registerSingleton<AuthenticationStore>(store)
      ..registerSingleton<ServerRepository>(_Servers())
      ..registerSingleton<ServerUserRepository>(_Users())
      ..registerSingleton<AuthRepository>(auth)
      ..registerSingleton<SessionRepository>(sessions)
      ..registerSingleton<MediaServerClientFactory>(_Factory(api))
      ..registerSingleton<UserPreferences>(_Prefs())
      ..registerSingleton<PreferenceStore>(prefs)
      ..registerSingleton<AuthenticationPreferences>(
        AuthenticationPreferences(prefs),
      )
      ..registerSingleton<ServerPinService>(pins);
  });
  tearDown(() async {
    await GetIt.instance.reset();
  });
  for (final outcome in [
    'PIN rejected',
    'success',
    'navigation during success',
    'switch refused',
    'switch throws',
    'same-user switch refused',
    'inactive-profile switch refused',
    'inactive-profile switch throws',
  ]) {
    final verified = outcome != 'PIN rejected';
    testWidgets(
      'login handoff preserves or commits credentials after $outcome',
      (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(1280, 1000);
        addTearDown(tester.view.reset);
        pins.availability = ServerPinAvailability.enabled;
        sessions.succeeds = !outcome.contains('switch refused');
        sessions.throwNext = outcome.endsWith('switch throws');
        final navigation = outcome == 'navigation during success';
        final successful = outcome == 'success' || navigation;
        final completingSwitch = Completer<bool>();
        if (navigation) sessions.pending = completingSwitch;
        final previousId = outcome.startsWith('same-user')
            ? 'google-user'
            : 'previous-user';
        sessions._activeUserId = previousId;
        final savedGoogleToken = previousId == 'google-user'
            ? 'previous-token'
            : outcome.startsWith('inactive-profile')
            ? 'saved-google-token'
            : null;
        final store = GetIt.instance<AuthenticationStore>();
        await tester.runAsync(() => store.putServer(_server));
        final previous = PrivateUser(
          id: previousId,
          name: 'Previous',
          serverId: _server.id,
          accessToken: 'previous-token',
          lastUsed: DateTime(2026),
        );
        await tester.runAsync(() => store.putUser(previous));
        if (outcome.startsWith('inactive-profile')) {
          await tester.runAsync(
            () => store.putUser(
              PrivateUser(
                id: 'google-user',
                name: 'Saved Google',
                serverId: _server.id,
                accessToken: savedGoogleToken!,
                jellyfinSessionDeviceId: 'saved-device',
                jellyfinSessionClient: 'Moonfin',
                isAdministrator: true,
                lastUsed: DateTime(2025),
              ),
            ),
          );
        }
        final users = UserRepository()..setCurrentUser(previous);
        GetIt.instance.registerSingleton<UserRepository>(users);
        final authPrefs = GetIt.instance<AuthenticationPreferences>();
        await tester.runAsync(() async {
          await authPrefs.setLastServerId(_server.id);
          await authPrefs.setLastUserId(previousId);
        });
        final realAuth = AuthRepository(store, authPrefs, sessions, users);
        await GetIt.instance.unregister<AuthRepository>();
        GetIt.instance.registerSingleton<AuthRepository>(realAuth);
        final client =
            (GetIt.instance<MediaServerClientFactory>() as _Factory).client;
        client.userId = previousId;
        GetIt.instance.registerSingleton<MediaServerClient>(client);
        addTearDown(() {
          realAuth.dispose();
          users.dispose();
        });
        String? pending;
        final adapter = _HandoffAdapter();
        final handoff = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => pending,
          writePending: (value) => pending = value,
        );
        final attempt = OidcPwaHandoff(
          serverBaseUrl: _server.address,
          providerId: 'google',
          id: 'i' * 43,
          secret: 's' * 43,
          browserUri: Uri.parse('${_server.address}/start'),
          expiresAt: DateTime.now().add(const Duration(minutes: 5)),
        );
        handoff.remember(attempt);
        final credentials = (await tester.runAsync(
          () => handoff.poll(attempt),
        ))!;
        final pendingSnapshot = pending!;
        final router = GoRouter(
          initialLocation: '/login',
          routes: [
            GoRoute(
              path: '/login',
              builder: (_, _) =>
                  LoginScreen(serverId: 'server', handoffService: handoff),
            ),
            GoRoute(
              path: '/home',
              builder: (_, _) => const Scaffold(body: Text('Signed in home')),
            ),
          ],
        );
        addTearDown(router.dispose);
        await tester.pumpWidget(
          MaterialApp.router(
            routerConfig: router,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: const [Locale('en')],
          ),
        );
        await tester.pumpAndSettle();
        final callback = tester
            .widget<OidcSignInButtons>(find.byType(OidcSignInButtons))
            .onAuthenticated!;
        late Future<bool> completion;
        await tester.runAsync(() async {
          completion = handoff.processCompletion(
            attempt,
            () => callback(credentials),
          );
        });
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 300));
        expect(find.byType(PinEntryDialog), findsOneWidget);
        expect(sessions.calls, 0);
        expect(sessions.activeUserId, previousId);
        expect(client.accessToken, 'previous-token');
        expect(client.userId, previousId);
        expect(users.currentUser, same(previous));
        expect(
          store.getUser(_server.id, 'google-user')?.accessToken,
          savedGoogleToken,
        );
        Navigator.of(tester.element(find.byType(PinEntryDialog))).pop(verified);
        if (navigation) {
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 300));
          await tester.runAsync(() => sessions.switchStarted.future);
          expect(sessions.calls, 1);
          await tester.pumpWidget(const SizedBox());
          completingSwitch.complete(true);
        }
        expect(await tester.runAsync(() => completion), true);
        await tester.pumpAndSettle();
        expect(pending, isNull);
        expect(
          adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
          hasLength(successful ? 0 : 1),
        );
        expect(sessions.calls, verified ? 1 : 0);
        expect(client.accessToken, successful ? 'token' : 'previous-token');
        expect(client.userId, successful ? 'google-user' : previousId);
        expect(users.currentUser?.id, successful ? 'google-user' : previousId);
        expect(authPrefs.savedLastServerId, _server.id);
        expect(
          authPrefs.savedLastUserId,
          successful ? 'google-user' : previousId,
        );
        expect(
          store.getUser(_server.id, 'google-user')?.accessToken,
          successful ? 'token' : savedGoogleToken,
        );
        if (outcome.startsWith('inactive-profile')) {
          final restored = store.getUser(_server.id, 'google-user')!;
          expect(restored.name, 'Saved Google');
          expect(restored.isAdministrator, true);
          expect(restored.jellyfinSessionDeviceId, 'saved-device');
          expect(restored.jellyfinSessionClient, 'Moonfin');
          expect(restored.lastUsed, DateTime(2025));
        }
        expect(sessions.activeUserId, successful ? 'google-user' : previousId);
        expect(
          find.text('Signed in home'),
          successful && !navigation ? findsOneWidget : findsNothing,
        );
        if (navigation) {
          final coldStore = AuthenticationStore();
          await coldStore.init();
          await GetIt.instance.unregister<AuthenticationStore>();
          await GetIt.instance.unregister<SessionRepository>();
          await GetIt.instance.unregister<MediaServerClient>();
          GetIt.instance.registerSingleton<AuthenticationStore>(coldStore);
          users.setCurrentUser(null);
          final stale = jsonDecode(pendingSnapshot) as Map<String, dynamic>;
          stale['expiresAt'] = DateTime.now()
              .subtract(const Duration(minutes: 1))
              .toIso8601String();
          String? coldPending = jsonEncode(stale);
          final requests = adapter.requests.length;
          final cold = OidcPwaHandoffService(
            dio: Dio()..httpClientAdapter = adapter,
            exchangeStore: OidcPwaHandoffExchangeStore(),
            readPending: () => coldPending,
            writePending: (value) => coldPending = value,
          );
          expect(cold.pendingHandoff(), isNull);
          expect(coldPending, isNull);
          expect(adapter.requests.length, requests);
          expect(
            coldStore.getUser(_server.id, 'google-user')!.accessToken,
            'token',
          );
          expect(
            coldStore.getUser(_server.id, 'google-user')!.sessionCommitted,
            true,
          );
        }
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  for (final method in ['password', 'Quick Connect']) {
    testWidgets('successful $method sign-in retires the older Google handoff', (
      tester,
    ) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 1000);
      addTearDown(tester.view.reset);
      String? stored;
      final handoff = _ApprovedHandoff(
        read: () => stored,
        write: (value) => stored = value,
      );
      final attempt = OidcPwaHandoff(
        serverBaseUrl: _server.address,
        providerId: 'google',
        id: 'i' * 43,
        secret: 's' * 43,
        browserUri: Uri.parse('https://jellyfin.test/start'),
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
      );
      handoff.remember(attempt);
      final approved = (await handoff.poll(attempt))!;
      final switched = Completer<bool>();
      sessions.pending = switched;
      api.quickConnectEnabled = method == 'Quick Connect';
      final router = GoRouter(
        initialLocation: '/login',
        routes: [
          GoRoute(
            path: '/login',
            builder: (_, _) => LoginScreen(
              serverId: 'server',
              prefillUsername: 'Bob',
              handoffService: handoff,
            ),
          ),
          GoRoute(
            path: '/home',
            builder: (_, _) => const Scaffold(body: Text('Signed in home')),
          ),
        ],
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        MaterialApp.router(
          routerConfig: router,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: const [Locale('en')],
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      if (method == 'Quick Connect') {
        await tester.pump(const Duration(seconds: 5));
      } else {
        await tester.tap(find.widgetWithText(OutlinedButton, 'Sign In'));
      }
      await tester.pump();
      final callback = tester
          .widget<OidcSignInButtons>(find.byType(OidcSignInButtons))
          .onAuthenticated!;
      expect(
        await handoff.processCompletion(attempt, () => callback(approved)),
        false,
      );
      expect(
        stored,
        isNotNull,
        reason: 'A merely busy sign-in must retain Google credentials',
      );
      expect(auth.calls, 0);
      sessions.pending = null;
      switched.complete(true);
      await tester.pumpAndSettle();
      expect(find.text('Signed in home'), findsOneWidget);
      expect(stored, isNull);
      expect(handoff.pendingHandoff(), isNull);
      router.go('/login');
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      var reapplied = false;
      expect(
        await handoff.processCompletion(attempt, () async {
          reapplied = true;
          return true;
        }),
        false,
      );
      expect(reapplied, false);
      expect(auth.calls, 0);
      await tester.pumpWidget(const SizedBox());
    });
  }
  for (final oidcFirst in [true, false]) {
    for (final phase in ['authentication', 'session', 'PIN']) {
      testWidgets(
        '${oidcFirst ? 'OIDC' : 'Quick Connect'} holds the shared guard during $phase',
        (tester) async {
          tester.view.devicePixelRatio = 1;
          tester.view.physicalSize = const Size(1280, 1000);
          addTearDown(tester.view.reset);
          api.quickConnectEnabled = true;
          final router = GoRouter(
            initialLocation: '/login',
            routes: [
              GoRoute(
                path: '/login',
                builder: (_, _) => const LoginScreen(serverId: 'server'),
              ),
              GoRoute(
                path: '/home',
                builder: (_, _) => const Scaffold(body: Text('Signed in home')),
              ),
            ],
          );
          addTearDown(router.dispose);
          await tester.pumpWidget(
            MaterialApp.router(
              routerConfig: router,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              supportedLocales: const [Locale('en')],
            ),
          );
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 200));
          final completeOidc = tester
              .widget<OidcSignInButtons>(find.byType(OidcSignInButtons))
              .onAuthenticated!;
          final authentication = Completer<LoginState>();
          final session = Completer<bool>();
          final pin = Completer<ServerPinAvailability>();
          switch (phase) {
            case 'authentication':
              if (oidcFirst) {
                auth.pending = authentication;
              } else {
                auth.quickConnectPending = authentication;
              }
            case 'session':
              sessions.pending = session;
            case 'PIN':
              pins.pending = pin;
          }

          final firstOidc = oidcFirst ? completeOidc(_response) : null;
          await tester.pump();
          await tester.pump(const Duration(seconds: 5));
          await tester.pump();
          if (oidcFirst) {
            expect(api.checks, 1);
            expect(auth.quickConnectCalls, 0);
            // Several local retries must preserve Silo's one-use approval.
            for (var retry = 0; retry < 3; retry++) {
              await tester.pump(const Duration(seconds: 5));
              expect(api.checks, 1);
              expect(api.initiations, 1);
            }
            expect(auth.quickConnectCalls, 0);
          } else {
            expect(await completeOidc(_response), false);
            expect(auth.calls, 0);
            expect(auth.quickConnectCalls, 1);
          }
          expect(
            sessions.calls,
            phase == 'authentication' || (oidcFirst && phase == 'PIN') ? 0 : 1,
          );
          expect(pins.calls, phase == 'PIN' || oidcFirst ? 1 : 0);
          expect(find.text('Signed in home'), findsNothing);

          auth.pending = null;
          auth.quickConnectPending = null;
          sessions.pending = null;
          pins.pending = null;
          switch (phase) {
            case 'authentication':
              authentication.complete(const ApiClientError(error: 'Try again'));
            case 'session':
              session.complete(false);
            case 'PIN':
              pin.completeError(StateError('PIN unavailable'));
          }
          if (firstOidc != null) expect(await firstOidc, true);
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 200));
          expect(find.text('Signed in home'), findsNothing);
          if (oidcFirst) {
            await tester.pump(const Duration(seconds: 5));
          } else {
            expect(await completeOidc(_response), true);
          }
          await tester.pumpAndSettle();
          expect(auth.calls, oidcFirst && phase == 'PIN' ? 0 : 1);
          expect(auth.quickConnectCalls, 1);
          expect(api.checks, 1);
          expect(api.initiations, 1);
          expect(api.redeemedSecrets, ['quick-connect-secret-1']);
          expect(find.text('Signed in home'), findsOneWidget);
          await tester.pumpWidget(const SizedBox());
        },
      );
    }
  }
  for (final failure in ['session switch', 'PIN check', 'authentication']) {
    testWidgets('Google sign-in can retry after a $failure exception', (
      tester,
    ) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 1000);
      addTearDown(tester.view.reset);
      final router = GoRouter(
        initialLocation: '/login',
        routes: [
          GoRoute(
            path: '/login',
            builder: (_, _) => const LoginScreen(serverId: 'server'),
          ),
          GoRoute(
            path: '/home',
            builder: (_, _) => const Scaffold(body: Text('Signed in home')),
          ),
        ],
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        MaterialApp.router(
          routerConfig: router,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: const [Locale('en')],
        ),
      );
      await tester.pumpAndSettle();
      sessions.throwNext = failure == 'session switch';
      pins.throwNext = failure == 'PIN check';
      auth.throwNext = failure == 'authentication';
      Future<bool> complete() => tester
          .widget<OidcSignInButtons>(find.byType(OidcSignInButtons))
          .onAuthenticated!(_response);
      await complete();
      await tester.pumpAndSettle();
      expect(find.text('Login failed'), findsOneWidget);
      expect(find.text('Signed in home'), findsNothing);
      expect(auth.calls, failure == 'PIN check' ? 0 : 1);
      await complete();
      await tester.pumpAndSettle();
      expect(
        auth.calls,
        failure == 'PIN check' ? 1 : 2,
        reason: 'The loading guard must be released after the exception',
      );
      expect(find.text('Signed in home'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  }
  testWidgets(
    'a busy login screen defers credentials until the competing sign-in ends',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 1000);
      addTearDown(tester.view.reset);
      final router = GoRouter(
        initialLocation: '/login',
        routes: [
          GoRoute(
            path: '/login',
            builder: (_, _) => const LoginScreen(serverId: 'server'),
          ),
          GoRoute(
            path: '/home',
            builder: (_, _) => const Scaffold(body: Text('Signed in home')),
          ),
        ],
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        MaterialApp.router(
          routerConfig: router,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: const [Locale('en')],
        ),
      );
      await tester.pumpAndSettle();
      final complete = tester
          .widget<OidcSignInButtons>(find.byType(OidcSignInButtons))
          .onAuthenticated!;
      final competing = Completer<LoginState>();
      auth.pending = competing;
      final first = complete(_response);
      await tester.pump();
      expect(await complete(_response), false);
      expect(auth.calls, 1);
      auth.pending = null;
      competing.complete(const ApiClientError(error: 'Other sign-in failed'));
      expect(await first, true);
      await tester.pumpAndSettle();
      expect(await complete(_response), true);
      await tester.pumpAndSettle();
      expect(auth.calls, 2);
      expect(find.text('Signed in home'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );
  for (final phase in [
    'authentication',
    'session',
    'PIN',
    'authentication error',
  ]) {
    testWidgets(
      'navigation during $phase leaves login resumable without the browser',
      (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(1280, 1000);
        addTearDown(tester.view.reset);
        Future<void> mount() async {
          final router = GoRouter(
            initialLocation: '/login',
            routes: [
              GoRoute(
                path: '/login',
                builder: (_, _) => const LoginScreen(serverId: 'server'),
              ),
              GoRoute(
                path: '/home',
                builder: (_, _) => const Scaffold(body: Text('Signed in home')),
              ),
            ],
          );
          addTearDown(router.dispose);
          await tester.pumpWidget(
            MaterialApp.router(
              routerConfig: router,
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              supportedLocales: const [Locale('en')],
            ),
          );
          await tester.pumpAndSettle();
        }

        String? stored;
        final handoff = _ApprovedHandoff(
          read: () => stored,
          write: (value) => stored = value,
        );
        final attempt = OidcPwaHandoff(
          serverBaseUrl: _server.address,
          providerId: 'google',
          id: 'i' * 43,
          secret: 's' * 43,
          browserUri: Uri.parse('https://jellyfin.test/start'),
          expiresAt: DateTime.now().add(const Duration(minutes: 5)),
        );
        handoff.remember(attempt);
        final credentials = (await handoff.poll(attempt))!;
        final authPending = Completer<LoginState>();
        final sessionPending = Completer<bool>();
        final pinPending = Completer<ServerPinAvailability>();
        await mount();
        if (phase.startsWith('authentication')) auth.pending = authPending;
        if (phase == 'session') sessions.pending = sessionPending;
        if (phase == 'PIN') pins.pending = pinPending;
        final original = tester
            .widget<OidcSignInButtons>(find.byType(OidcSignInButtons))
            .onAuthenticated!;
        final processing = handoff.processCompletion(
          attempt,
          () => original(credentials),
        );
        await tester.pump();
        await tester.pump();
        expect(handoff.isCompleting(attempt), true);
        await tester.pumpWidget(const SizedBox());
        auth.pending = null;
        sessions.pending = null;
        pins.pending = null;
        if (phase == 'authentication error') {
          authPending.completeError(StateError('interrupted authentication'));
        } else if (phase == 'authentication') {
          authPending.complete(
            const Authenticated(userId: 'google-user', serverId: 'server'),
          );
        } else if (phase == 'session') {
          sessionPending.complete(true);
        } else {
          pinPending.complete(ServerPinAvailability.disabled);
        }
        if (phase == 'session') {
          expect(await processing, true);
          expect(stored, isNull);
          expect(handoff.isRetired(attempt), true);
          expect(await handoff.poll(attempt), isNull);
          return;
        }
        expect(
          await processing,
          false,
          reason: 'A disposed screen has not finished sign-in',
        );
        expect(stored, isNotNull);
        await mount();
        final replacement = tester
            .widget<OidcSignInButtons>(find.byType(OidcSignInButtons))
            .onAuthenticated!;
        final resumed = (await handoff.poll(attempt))!;
        expect(
          await handoff.processCompletion(attempt, () => replacement(resumed)),
          true,
        );
        await tester.pumpAndSettle();
        expect(
          handoff.polls,
          1,
          reason: 'Navigation must reuse the approved credentials',
        );
        expect(stored, isNull);
        expect(find.text('Signed in home'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
}
