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
import 'package:moonfin/auth/store/authentication_preferences.dart';
import 'package:moonfin/auth/services/oidc_pwa_handoff_service.dart';
import 'package:moonfin/auth/repositories/auth_repository.dart';
import 'package:moonfin/auth/repositories/plex_repository.dart';
import 'package:moonfin/auth/repositories/server_repository.dart';
import 'package:moonfin/auth/repositories/server_user_repository.dart';
import 'package:moonfin/auth/repositories/session_repository.dart';
import 'package:moonfin/data/services/media_server_client_factory.dart';
import 'package:moonfin/data/services/server_pin_service.dart';
import 'package:moonfin/l10n/app_localizations.dart';
import 'package:moonfin/ui/screens/auth/server_screen.dart';
import 'package:moonfin/ui/widgets/oidc_sign_in_buttons.dart';
import 'package:moonfin/ui/widgets/profile_carousel.dart';
import 'package:moonfin/ui/widgets/pin_entry_dialog.dart';
import 'package:moonfin/util/platform_detection.dart';
import 'package:server_core/server_core.dart';
import 'package:shared_preferences/shared_preferences.dart';

final _server = Server(
  id: 'server',
  name: 'Jellyfin',
  address: 'https://jellyfin.example.com',
  version: '12',
  serverType: ServerType.jellyfin,
  dateAdded: DateTime(2026),
);
const _device = DeviceInfo(
  id: 'device',
  name: 'iPhone',
  appName: 'Moonfin',
  appVersion: 'test',
);
const _authResponse = {
  'AccessToken': 'google-token',
  'User': {'Id': 'google-user', 'Name': 'Alice'},
};

class _Servers extends Fake implements ServerRepository {
  @override
  Future<void> loadStoredServers() async {}
  @override
  Server? getServer(String id) => _server;
}

class _Users extends Fake implements ServerUserRepository {
  final stored = <PrivateUser>[];
  @override
  List<PrivateUser> getStoredServerUsers(String serverId) => stored;
  @override
  Future<List<PublicUser>> getPublicServerUsers(Server server) async => const [
    PublicUser(
      id: 'household-user',
      name: 'Household',
      serverId: 'server',
      hasPassword: true,
    ),
  ];
}

class _Client extends Fake implements MediaServerClient {}

class _ActiveClient extends Fake implements MediaServerClient {
  @override
  String get baseUrl => '${_server.address}/';
  @override
  String? get accessToken => 'google-token';
}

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
        options.path.contains('/Poll/')
            ? {'Status': 'complete'}
            : _authResponse,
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

class _Factory extends Fake implements MediaServerClientFactory {
  final client = _Client();
  @override
  MediaServerClient? getClientIfExists(String serverId) => client;
  @override
  DeviceInfo get deviceInfo => _device;
  @override
  MediaServerClient getClient({
    required String serverId,
    required ServerType serverType,
    required String baseUrl,
  }) => client;
}

class _Auth extends Fake implements AuthRepository {
  _Auth(this.users);
  final _Users users;
  Map<String, dynamic>? received;
  int calls = 0;
  Completer<LoginState>? pending;
  LoginState result = const Authenticated(
    userId: 'google-user',
    serverId: 'server',
  );
  @override
  Future<LoginState> authenticateWith({
    required MediaServerClient client,
    required String serverId,
    required Future<Map<String, dynamic>> Function() request,
    String? oidcHandoffToken,
  }) async {
    calls++;
    received = await request();
    if (pending != null) return pending!.future;
    if (result is Authenticated) {
      users.stored.add(
        PrivateUser(
          id: 'google-user',
          name: 'Alice',
          serverId: serverId,
          accessToken: received!['AccessToken'] as String,
          lastUsed: DateTime(2026),
        ),
      );
    }
    return result;
  }
}

class _Sessions extends Fake implements SessionRepository {
  @override
  ({String serverBaseUrl, String accessToken})? committedAuthentication;
  final switched = <String>[];
  bool succeeds = true;
  Completer<bool>? pending;
  VoidCallback? onSwitched;
  @override
  Future<bool> switchCurrentSession({
    required String serverId,
    required String userId,
    String? username,
    String? password,
    bool validateToken = false,
  }) async {
    switched.add('$serverId/$userId');
    final success = pending == null ? succeeds : await pending!.future;
    if (success) {
      committedAuthentication = (
        serverBaseUrl: _server.address,
        accessToken: GetIt.instance<ServerUserRepository>()
            .getStoredServerUsers(serverId)
            .firstWhere((u) => u.id == userId)
            .accessToken,
      );
      onSwitched?.call();
    }
    return success;
  }
}

class _Plex extends Fake implements PlexRepository {}

class _Pins extends Fake implements ServerPinService {
  ServerPinAvailability availability = ServerPinAvailability.disabled;
  final checked = <ServerPinAccount>[];
  Completer<ServerPinAvailability>? pending;
  @override
  Future<ServerPinAvailability> status(ServerPinAccount account) async {
    checked.add(account);
    if (pending != null) return pending!.future;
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
    return _authResponse;
  }
}

void main() {
  late _Users users;
  late _Auth auth;
  late _Sessions sessions;
  late _Pins pins;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    final prefs = PreferenceStore();
    await prefs.init();
    users = _Users();
    auth = _Auth(users);
    sessions = _Sessions();
    pins = _Pins();
    GetIt.instance
      ..registerSingleton<ServerRepository>(_Servers())
      ..registerSingleton<ServerUserRepository>(users)
      ..registerSingleton<AuthRepository>(auth)
      ..registerSingleton<SessionRepository>(sessions)
      ..registerSingleton<PlexRepository>(_Plex())
      ..registerSingleton<MediaServerClientFactory>(_Factory())
      ..registerSingleton<PreferenceStore>(prefs)
      ..registerSingleton<AuthenticationPreferences>(
        AuthenticationPreferences(prefs),
      )
      ..registerSingleton<ServerPinService>(pins);
  });
  tearDown(() async {
    PlatformDetection.setInterfaceLayout(InterfaceLayout.automatic);
    await GetIt.instance.reset();
  });

  Future<OidcSignInButtons> mount(
    WidgetTester tester,
    InterfaceLayout layout, {
    OidcPwaHandoffService? handoffService,
  }) async {
    PlatformDetection.setInterfaceLayout(layout);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = layout == InterfaceLayout.phone
        ? const Size(390, 844)
        : const Size(1280, 900);
    addTearDown(tester.view.reset);
    final router = GoRouter(
      initialLocation: '/watching',
      routes: [
        GoRoute(
          path: '/watching',
          builder: (_, _) =>
              ServerScreen(serverId: 'server', handoffService: handoffService),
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
    await tester.pump();
    expect(find.byType(ServerScreen), findsOneWidget);
    return tester.widget<OidcSignInButtons>(find.byType(OidcSignInButtons));
  }

  for (final layout in [InterfaceLayout.phone, InterfaceLayout.desktop]) {
    testWidgets(
      '$layout selecting a saved Google profile adopts its staged token',
      (tester) async {
        String? stored;
        final adapter = _HandoffAdapter();
        final handoff = OidcPwaHandoffService(
          dio: Dio()..httpClientAdapter = adapter,
          exchangeStore: OidcPwaHandoffExchangeStore(),
          readPending: () => stored,
          writePending: (value) => stored = value,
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
        final authResult = (await tester.runAsync(
          () => handoff.poll(attempt),
        ))!;
        final firstSwitch = Completer<bool>();
        sessions.pending = firstSwitch;
        final buttons = await mount(tester, layout, handoffService: handoff);
        final applying = handoff.processCompletion(
          attempt,
          () => buttons.onAuthenticated!(authResult),
        );
        await tester.pump();
        expect(users.stored.single.accessToken, 'google-token');
        await tester.pumpWidget(const SizedBox());
        firstSwitch.complete(false);
        expect(await applying, false);
        expect(stored, isNotNull);

        sessions.pending = null;
        sessions.onSwitched = () => GetIt.instance
            .registerSingleton<MediaServerClient>(_ActiveClient());
        await mount(tester, layout, handoffService: handoff);
        if (layout == InterfaceLayout.phone) {
          await tester.tap(find.text('Continue as Alice'));
        } else {
          final profiles = tester.widget<ProfileCarousel>(
            find.byType(ProfileCarousel),
          );
          profiles.onActivate(
            profiles.entries.indexWhere((p) => p.id == 'google-user'),
          );
        }
        await tester.pumpAndSettle();
        expect(find.text('Signed in home'), findsOneWidget);
        expect(GetIt.instance<MediaServerClient>().accessToken, 'google-token');
        expect(stored, isNull);
        // Exercise stale handlers as well as the successful selection cleanup.
        await tester.runAsync(() async {
          await handoff.cancel(attempt);
          await handoff.discardAuthentication(attempt, authResult);
        });
        expect(
          adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
          isEmpty,
        );
        expect(
          adapter.requests.where((r) => (r.data as Map?)?['Cancel'] == true),
          isEmpty,
        );
        expect(await handoff.poll(attempt), isNull);
        expect(
          auth.calls,
          1,
          reason: 'Selecting the saved profile must not apply Google credentials again',
        );
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  for (final layout in [InterfaceLayout.phone, InterfaceLayout.desktop]) {
    testWidgets(
      '$layout successful profile selection retires an older Google handoff',
      (tester) async {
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
          browserUri: Uri.parse('${_server.address}/start'),
          expiresAt: DateTime.now().add(const Duration(minutes: 5)),
        );
        handoff.remember(attempt);
        final approved = (await handoff.poll(attempt))!;
        users.stored.add(
          PrivateUser(
            id: 'household-user',
            name: 'Household',
            serverId: 'server',
            accessToken: 'household-token',
            lastUsed: DateTime(2026),
          ),
        );
        final switched = Completer<bool>();
        sessions.pending = switched;
        final buttons = await mount(tester, layout, handoffService: handoff);
        if (layout == InterfaceLayout.phone) {
          await tester.tap(find.text('Continue as Household'));
        } else {
          tester
              .widget<ProfileCarousel>(find.byType(ProfileCarousel))
              .onActivate(0);
        }
        await tester.pump();
        expect(sessions.switched, ['server/household-user']);
        expect(
          await handoff.processCompletion(
            attempt,
            () => buttons.onAuthenticated!(approved),
          ),
          false,
        );
        expect(stored, isNotNull);
        sessions.pending = null;
        switched.complete(true);
        await tester.pumpAndSettle();
        expect(find.text('Signed in home'), findsOneWidget);
        expect(stored, isNull);
        expect(await handoff.poll(attempt), isNull);
        expect(auth.calls, 0);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  for (final layout in [InterfaceLayout.phone, InterfaceLayout.desktop]) {
    testWidgets(
      '$layout Who\'s watching completes the Google handoff for the authenticated account',
      (tester) async {
        final buttons = await mount(tester, layout);
        expect(buttons.onAuthenticated, isNotNull);
        expect(buttons.handoffService?.deviceInfo, _device);
        await buttons.onAuthenticated!(_authResponse);
        await tester.pumpAndSettle();
        expect(auth.received, _authResponse);
        expect(pins.checked.single.accessToken, 'google-token');
        expect(sessions.switched, ['server/google-user']);
        expect(find.text('Signed in home'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }

  testWidgets(
    'closing the authenticated account PIN prompt prevents session switching',
    (tester) async {
      pins.availability = ServerPinAvailability.enabled;
      // This case checks PIN gating; use room for the dialog's test-font labels.
      // The phone and desktop handoff entry points are covered separately above.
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
      final credentials = (await tester.runAsync(() => handoff.poll(attempt)))!;
      final buttons = await mount(
        tester,
        InterfaceLayout.desktop,
        handoffService: handoff,
      );
      final completion = handoff.processCompletion(
        attempt,
        () => buttons.onAuthenticated!(credentials),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.byType(PinEntryDialog), findsOneWidget);
      expect(auth.calls, 0);
      expect(users.stored, isEmpty);
      expect(sessions.switched, isEmpty);
      Navigator.of(tester.element(find.byType(PinEntryDialog))).pop(false);
      await tester.pumpAndSettle();
      await tester.runAsync(() => completion);
      expect(pending, isNull);
      expect(
        adapter.requests.where((r) => r.path.endsWith('/Sessions/Logout')),
        hasLength(1),
      );
      expect(sessions.switched, isEmpty);
      expect(find.text('Signed in home'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('refused authentication stays on Who\'s watching', (
    tester,
  ) async {
    auth.result = const SignInForbidden();
    final buttons = await mount(tester, InterfaceLayout.desktop);
    await buttons.onAuthenticated!(_authResponse);
    await tester.pumpAndSettle();
    expect(sessions.switched, isEmpty);
    expect(pins.checked.single.accessToken, 'google-token');
    expect(find.byType(ServerScreen), findsOneWidget);
    expect(find.text('Login failed'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a refused session switch stays on Who\'s watching', (
    tester,
  ) async {
    sessions.succeeds = false;
    final buttons = await mount(tester, InterfaceLayout.phone);
    await buttons.onAuthenticated!(_authResponse);
    await tester.pumpAndSettle();
    expect(sessions.switched, ['server/google-user']);
    expect(find.byType(ServerScreen), findsOneWidget);
    expect(find.text('Signed in home'), findsNothing);
    expect(find.text('Login failed'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
  for (final layout in [InterfaceLayout.phone, InterfaceLayout.desktop]) {
    testWidgets('$layout busy profile picker defers approved credentials', (
      tester,
    ) async {
      final buttons = await mount(tester, layout);
      final competing = Completer<LoginState>();
      auth.pending = competing;
      final first = buttons.onAuthenticated!(_authResponse);
      await tester.pump();
      expect(await buttons.onAuthenticated!(_authResponse), false);
      expect(auth.calls, 1);
      auth.pending = null;
      competing.complete(const SignInForbidden());
      expect(await first, true);
      await tester.pumpAndSettle();
      expect(await buttons.onAuthenticated!(_authResponse), true);
      await tester.pumpAndSettle();
      expect(auth.calls, 2);
      expect(find.text('Signed in home'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  }
  for (final phase in [
    'authentication',
    'session',
    'PIN',
    'authentication error',
  ]) {
    testWidgets(
      'navigation during $phase leaves the profile-picker handoff resumable',
      (tester) async {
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
          browserUri: Uri.parse('https://jellyfin.example.com/start'),
          expiresAt: DateTime.now().add(const Duration(minutes: 5)),
        );
        handoff.remember(attempt);
        final credentials = (await handoff.poll(attempt))!;
        final original = await mount(tester, InterfaceLayout.desktop);
        final authPending = Completer<LoginState>();
        final sessionPending = Completer<bool>();
        final pinPending = Completer<ServerPinAvailability>();
        if (phase.startsWith('authentication')) auth.pending = authPending;
        if (phase == 'session') sessions.pending = sessionPending;
        if (phase == 'PIN') pins.pending = pinPending;
        final processing = handoff.processCompletion(
          attempt,
          () => original.onAuthenticated!(credentials),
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
        expect(await processing, false);
        expect(stored, isNotNull);
        final replacement = await mount(tester, InterfaceLayout.desktop);
        final resumed = (await handoff.poll(attempt))!;
        expect(
          await handoff.processCompletion(
            attempt,
            () => replacement.onAuthenticated!(resumed),
          ),
          true,
        );
        await tester.pumpAndSettle();
        expect(handoff.polls, 1);
        expect(stored, isNull);
        expect(find.text('Signed in home'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
}
