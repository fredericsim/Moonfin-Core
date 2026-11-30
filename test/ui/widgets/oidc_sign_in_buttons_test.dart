import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:moonfin/auth/models/server.dart';
import 'package:moonfin/auth/services/oidc_provider_service.dart';
import 'package:moonfin/auth/services/oidc_pwa_handoff_service.dart';
import 'package:moonfin/l10n/app_localizations.dart';
import 'package:moonfin/ui/widgets/oidc_sign_in_buttons.dart';
import 'package:server_core/server_core.dart';

Server _server({ServerType type = ServerType.jellyfin}) => Server(
  id: 'server',
  name: 'Test Jellyfin',
  address: 'https://jellyfin.example.com',
  version: '12.2.0',
  serverType: type,
  dateAdded: DateTime(2026),
);

OidcProvider _google({bool handoff = false}) => OidcProvider(
  supportsPwaHandoff: handoff,
  id: 'google',
  displayName: 'google',
  buttonColor: '#4285f4',
  buttonIcon: '',
  startUri: Uri.parse('https://jellyfin.example.com/sso/OIDC/Start/google'),
);

Widget _app(Widget child) => MaterialApp(
  localizationsDelegates: AppLocalizations.localizationsDelegates,
  supportedLocales: const [Locale('en')],
  home: Scaffold(body: Center(child: child)),
);

class _Handoff extends OidcPwaHandoffService {
  _Handoff({OidcPwaHandoffExchangeStore? exchangeStore})
    : super(exchangeStore: exchangeStore ?? OidcPwaHandoffExchangeStore());
  static int nextTicket = 0;
  int prepares = 0;
  int polls = 0;
  int cancels = 0;
  bool ready = false;
  bool rememberBlocked = false;
  Completer<void>? pendingCleanup;
  int discarded = 0;
  Completer<Map<String, dynamic>?>? delayed;
  OidcPwaHandoff? saved;
  @override
  Future<OidcPwaHandoff> prepare(String baseUrl, OidcProvider provider) async {
    prepares++;
    return _ExpiringAttempt(
      serverBaseUrl: baseUrl,
      providerId: provider.id,
      id: (++nextTicket).toString().padLeft(43, 'i'),
      secret: 's' * 43,
      browserUri: Uri.parse('$baseUrl/sso/OIDC/Pwa/Start/google?launch=nonce'),
      expiresAt: DateTime.now().add(const Duration(minutes: 5)),
    );
  }

  @override
  Future<Map<String, dynamic>?> pollOnce(OidcPwaHandoff handoff) async {
    polls++;
    if (delayed != null) return delayed!.future;
    return ready
        ? {
            'AccessToken': 'token',
            'User': {'Id': 'alice'},
          }
        : null;
  }

  @override
  Future<void> discardAuthentication(
    OidcPwaHandoff handoff,
    Map<String, dynamic> auth,
  ) async {
    acknowledge(handoff);
    discarded++;
  }

  @override
  void acknowledge(OidcPwaHandoff handoff) {
    super.acknowledge(handoff);
    if (saved?.id == handoff.id) saved = null;
  }

  @override
  Future<void> cancel(OidcPwaHandoff handoff) async {
    acknowledge(handoff);
    cancels++;
  }

  @override
  void remember(OidcPwaHandoff? handoff) {
    if (rememberBlocked) throw StateError('Cleanup has not finished');
    saved = handoff;
  }

  @override
  Future<OidcPwaHandoff?> resumePendingHandoff() async {
    await pendingCleanup?.future;
    return super.resumePendingHandoff();
  }

  @override
  OidcPwaHandoff? restore(String baseUrl, List<OidcProvider> providers) {
    if (saved != null && isRetired(saved!)) saved = null;
    return saved;
  }
}

class _ExpiringAttempt extends OidcPwaHandoff {
  _ExpiringAttempt({
    required super.serverBaseUrl,
    required super.providerId,
    required super.id,
    required super.secret,
    required super.browserUri,
    required super.expiresAt,
  });
  bool forceExpired = false;
  @override
  bool get expired => forceExpired || super.expired;
}

void main() {
  testWidgets('waiting for previous cleanup keeps a new handoff disabled', (
    tester,
  ) async {
    final service = _Handoff()..pendingCleanup = Completer<void>();
    var launches = 0;
    await tester.pumpWidget(
      _app(
        OidcSignInButtons(
          server: _server(),
          webEnabled: true,
          handoffEnabled: true,
          pageOrigin: 'https://jellyfin.example.com',
          handoffService: service,
          loadProviders: (_) async => [_google(handoff: true)],
          openBrowser: (_) {
            launches++;
            return true;
          },
          onAuthenticated: (_) async => true,
        ),
      ),
    );
    await tester.pump();
    final button = find.byKey(const ValueKey('oidc-google'));
    expect(tester.widget<OutlinedButton>(button).onPressed, isNull);
    expect(service.prepares, 0);
    service.pendingCleanup!.complete();
    await tester.pumpAndSettle();
    expect(tester.widget<OutlinedButton>(button).onPressed, isNotNull);
    await tester.tap(button);
    expect(launches, 1);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a cleanup conflict during the tap offers a retry without opening Safari',
    (tester) async {
      final service = _Handoff()..rememberBlocked = true;
      var launches = 0;
      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google(handoff: true)],
            openBrowser: (_) {
              launches++;
              return true;
            },
            onAuthenticated: (_) async => true,
          ),
        ),
      );
      await tester.pump();
      final button = find.byKey(const ValueKey('oidc-google'));
      await tester.tap(button);
      await tester.pump();
      expect(tester.takeException(), isNull);
      expect(launches, 0);
      expect(find.text('Retry'), findsOneWidget);
      service.rememberBlocked = false;
      await tester.tap(find.text('Retry'));
      await tester.pump();
      await tester.tap(button);
      expect(launches, 1);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'installed PWA opens Safari synchronously, then signs in on resume without a code',
    (tester) async {
      final service = _Handoff();
      Uri? browser;
      Map<String, dynamic>? authenticated;
      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google(handoff: true)],
            navigate: (_) => throw StateError('Must retain the PWA'),
            openBrowser: (uri) {
              browser = uri;
              return true;
            },
            onAuthenticated: (auth) async {
              authenticated = auth;

              return true;
            },
          ),
        ),
      );
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('oidc-google')));
      // Navigation happened in the tap handler, before another async pump.
      expect(browser, isNotNull);
      expect(service.saved, isNotNull);
      await tester.pump();
      expect(authenticated, isNull);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      final polls = service.polls;
      await tester.pump(const Duration(seconds: 5));
      expect(service.polls, polls);
      service.ready = true;
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      expect(authenticated?['AccessToken'], 'token');
      expect(service.saved, isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'cancelling revokes the waiting request and lets the user retry',
    (tester) async {
      final service = _Handoff();
      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google(handoff: true)],
            openBrowser: (_) => true,
            onAuthenticated: (_) async {
              return true;
            },
          ),
        ),
      );
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('oidc-google')));
      await tester.pump();
      await tester.tap(find.text('Cancel'));
      await tester.pump();
      expect(service.cancels, 1);
      expect(service.saved, isNull);
      expect(service.prepares, 2);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'relaunch resumes a retained request instead of launching Safari again',
    (tester) async {
      final service = _Handoff();
      service.saved = await service.prepare(
        _server().address,
        _google(handoff: true),
      );
      service.ready = true;
      var completions = 0;
      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google(handoff: true)],
            openBrowser: (_) => throw StateError('Already opened'),
            onAuthenticated: (_) async {
              completions++;

              return true;
            },
          ),
        ),
      );
      await tester.pump();
      expect(completions, 1);
      expect(service.saved, isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'old plugin keeps current-tab login when handoff is unavailable',
    (tester) async {
      var currentTab = false;
      final service = _Handoff();
      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google()],
            navigate: (_) {
              currentTab = true;
              return true;
            },
            onAuthenticated: (_) async {
              return true;
            },
          ),
        ),
      );
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('oidc-google')));
      expect(currentTab, isTrue);
      expect(service.prepares, 0);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'a session finishing after cancellation is revoked and never imported',
    (tester) async {
      final service = _Handoff()..delayed = Completer<Map<String, dynamic>?>();
      var imported = false;
      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google(handoff: true)],
            openBrowser: (_) => true,
            onAuthenticated: (_) async {
              imported = true;

              return true;
            },
          ),
        ),
      );
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('oidc-google')));
      await tester.pump();
      await tester.tap(find.text('Cancel'));
      await tester.pump();
      service.delayed!.complete({'AccessToken': 'late-token'});
      await tester.pump();
      expect(imported, isFalse);
      expect(service.discarded, 1);
      await tester.pumpWidget(const SizedBox());
    },
  );

  for (final staleResult in ['pending', 'error', 'authenticated']) {
    testWidgets(
      'retry keeps polling when the cancelled request finishes $staleResult',
      (tester) async {
        final firstPoll = Completer<Map<String, dynamic>?>();
        final replacementPoll = Completer<Map<String, dynamic>?>();
        final service = _Handoff()..delayed = firstPoll;
        Map<String, dynamic>? imported;
        await tester.pumpWidget(
          _app(
            OidcSignInButtons(
              server: _server(),
              webEnabled: true,
              handoffEnabled: true,
              pageOrigin: 'https://jellyfin.example.com',
              handoffService: service,
              loadProviders: (_) async => [_google(handoff: true)],
              openBrowser: (_) => true,
              onAuthenticated: (auth) async {
                imported = auth;

                return true;
              },
            ),
          ),
        );
        await tester.pump();
        await tester.tap(find.byKey(const ValueKey('oidc-google')));
        await tester.pump();
        expect(service.polls, 1);
        await tester.tap(find.text('Cancel'));
        await tester.pump();
        service.delayed = replacementPoll;
        await tester.tap(find.byKey(const ValueKey('oidc-google')));
        await tester.pump();
        expect(
          service.polls,
          2,
          reason: 'A pending cancelled request must not block its replacement',
        );
        switch (staleResult) {
          case 'error':
            firstPoll.completeError(StateError('old request failed'));
          case 'authenticated':
            firstPoll.complete({'AccessToken': 'stale-token'});
          default:
            firstPoll.complete(null);
        }
        await tester.pump();
        expect(imported, isNull);
        expect(service.discarded, staleResult == 'authenticated' ? 1 : 0);
        // An old finally block must not unlock the replacement's in-flight poll.
        tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        );
        await tester.pump();
        expect(service.polls, 2);
        replacementPoll.complete(null);
        await tester.pump();
        service.delayed = null;
        service.ready = true;
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(service.polls, 3);
        expect(imported?['AccessToken'], 'token');
        await tester.pumpWidget(const SizedBox());
      },
    );
  }

  for (final approvedBeforeRemount in [false, true]) {
    testWidgets(
      'navigation retains an approved handoff (approved before remount: $approvedBeforeRemount)',
      (tester) async {
        final store = OidcPwaHandoffExchangeStore();
        final response = Completer<Map<String, dynamic>?>();
        final original = _Handoff(exchangeStore: store)..delayed = response;
        var oldCompletions = 0;
        Widget buttons(
          _Handoff service,
          Future<bool> Function(Map<String, dynamic>) complete,
        ) => _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google(handoff: true)],
            openBrowser: (_) => true,
            onAuthenticated: complete,
          ),
        );
        await tester.pumpWidget(
          buttons(original, (_) async {
            oldCompletions++;

            return true;
          }),
        );
        await tester.pump();
        await tester.tap(find.byKey(const ValueKey('oidc-google')));
        await tester.pump();
        final pending = original.saved;
        expect(original.polls, 1);
        await tester.pumpWidget(const SizedBox());
        if (approvedBeforeRemount) {
          response.complete({'AccessToken': 'approved-token'});
          await tester.pump();
          expect(original.saved, same(pending));
          expect(original.discarded, 0);
        }
        final replacement = _Handoff(exchangeStore: store)..saved = pending;
        Map<String, dynamic>? imported;
        await tester.pumpWidget(
          buttons(replacement, (auth) async {
            imported = auth;

            return true;
          }),
        );
        await tester.pump();
        if (!approvedBeforeRemount) {
          response.complete({'AccessToken': 'approved-token'});
        }
        await tester.pump();
        expect(imported?['AccessToken'], 'approved-token');
        expect(oldCompletions, 0);
        expect(original.discarded, 0);
        expect(replacement.discarded, 0);
        expect(
          replacement.polls,
          0,
          reason: 'The replacement must share the existing one-use exchange',
        );
        expect(replacement.saved, isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }

  for (final throwsOnce in [false, true]) {
    testWidgets(
      'retains approved credentials until the screen processes them (throws once: $throwsOnce)',
      (tester) async {
        final service = _Handoff()..ready = true;
        var busy = true;
        var deliveries = 0;
        Map<String, dynamic>? imported;
        await tester.pumpWidget(
          _app(
            OidcSignInButtons(
              server: _server(),
              webEnabled: true,
              handoffEnabled: true,
              pageOrigin: 'https://jellyfin.example.com',
              handoffService: service,
              loadProviders: (_) async => [_google(handoff: true)],
              openBrowser: (_) => true,
              onAuthenticated: (auth) async {
                deliveries++;
                if (busy) {
                  if (throwsOnce) throw StateError('completion interrupted');
                  return false;
                }
                imported = auth;
                return true;
              },
            ),
          ),
        );
        await tester.pump();
        await tester.tap(find.byKey(const ValueKey('oidc-google')));
        await tester.pump();
        expect(deliveries, 1);
        expect(imported, isNull);
        expect(
          service.saved,
          isNotNull,
          reason: 'Deferral must not acknowledge the approved credentials',
        );
        busy = false;
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(deliveries, 2);
        expect(imported?['AccessToken'], 'token');
        expect(find.text('Login failed'), findsNothing);
        expect(
          service.polls,
          1,
          reason: 'Redelivery must use the cached credentials',
        );
        expect(service.saved, isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }

  testWidgets(
    'Cancel cannot revoke credentials once completion is applying them',
    (tester) async {
      final service = _Handoff();
      final completion = Completer<bool>();
      var completed = false;
      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google(handoff: true)],
            openBrowser: (_) => true,
            onAuthenticated: (_) async {
              final processed = await completion.future;
              completed = processed;
              return processed;
            },
          ),
        ),
      );
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('oidc-google')));
      await tester.pump();
      final staleCancel = tester
          .widget<TextButton>(find.widgetWithText(TextButton, 'Cancel'))
          .onPressed!;
      service.ready = true;
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(
        tester
            .widget<TextButton>(find.widgetWithText(TextButton, 'Cancel'))
            .onPressed,
        isNull,
      );
      staleCancel();
      await tester.pump();
      expect(
        service.cancels,
        0,
        reason: 'A handler from an earlier frame must also be guarded',
      );
      expect(service.discarded, 0);
      expect(service.saved, isNotNull);
      completion.complete(true);
      await tester.pump();
      expect(completed, true);
      expect(service.saved, isNull);
      expect(service.discarded, 0);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('shows Google and navigates in the current tab', (tester) async {
    Uri? opened;
    await tester.pumpWidget(
      _app(
        OidcSignInButtons(
          server: _server(),
          webEnabled: true,
          pageOrigin: 'https://jellyfin.example.com',
          loadProviders: (_) async => [_google()],
          navigate: (uri) {
            opened = uri;
            return true;
          },
        ),
      ),
    );
    await tester.pump();

    expect(find.text('Sign In · Google'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('oidc-google')));
    expect(
      opened,
      Uri.parse('https://jellyfin.example.com/sso/OIDC/Start/google'),
    );
  });

  testWidgets(
    'does not query providers outside a same-origin Jellyfin web app',
    (tester) async {
      var calls = 0;
      Future<List<OidcProvider>> loader(String _) async {
        calls++;
        return [_google()];
      }

      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            pageOrigin: 'https://other.example.com',
            loadProviders: loader,
          ),
        ),
      );
      await tester.pump();
      expect(calls, 0);
      expect(find.byKey(const ValueKey('oidc-google')), findsNothing);

      await tester.pumpWidget(
        _app(
          OidcSignInButtons(
            server: _server(type: ServerType.plex),
            webEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            loadProviders: loader,
          ),
        ),
      );
      await tester.pump();
      expect(calls, 0);
    },
  );

  testWidgets('keeps native sign-in unchanged', (tester) async {
    var called = false;
    await tester.pumpWidget(
      _app(
        OidcSignInButtons(
          server: _server(),
          webEnabled: false,
          pageOrigin: 'https://jellyfin.example.com',
          loadProviders: (_) async {
            called = true;
            return [_google()];
          },
        ),
      ),
    );
    await tester.pump();

    expect(called, isFalse);
    expect(find.byKey(const ValueKey('oidc-google')), findsNothing);
  });
  testWidgets(
    'acknowledging a dismissed prompt stops the waiting replacement',
    (tester) async {
      final exchanges = OidcPwaHandoffExchangeStore();
      final original = _Handoff(exchangeStore: exchanges)..ready = true;
      final replacement = _Handoff(exchangeStore: exchanges)..ready = true;
      final dismissed = Completer<bool>();
      var originalDeliveries = 0;
      var replacementDeliveries = 0;
      Widget buttons(_Handoff service, {required bool first}) => _app(
        OidcSignInButtons(
          server: _server(),
          webEnabled: true,
          handoffEnabled: true,
          pageOrigin: 'https://jellyfin.example.com',
          handoffService: service,
          loadProviders: (_) async => [_google(handoff: true)],
          openBrowser: (_) => true,
          onAuthenticated: (_) async {
            if (first) {
              originalDeliveries++;
              return dismissed.future;
            }
            replacementDeliveries++;
            return true;
          },
        ),
      );
      await tester.pumpWidget(buttons(original, first: true));
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('oidc-google')));
      await tester.pump();
      final attempt = original.saved!;
      expect(originalDeliveries, 1);
      await tester.pumpWidget(const SizedBox());
      replacement.saved = attempt;
      await tester.pumpWidget(buttons(replacement, first: false));
      await tester.pump();
      expect(replacementDeliveries, 0);
      dismissed.complete(true);
      await tester.pump();
      final cancellations = replacement.cancels;
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(replacementDeliveries, 0);
      expect(replacement.polls, 0);
      expect(
        replacement.cancels,
        cancellations,
        reason: 'Finishing an acknowledged attempt must not send server cancellation',
      );
      expect(find.text('Cancel'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );
  for (final outcome in ['completed', 'deferred', 'exception']) {
    testWidgets(
      'expiry recovers the replacement after a $outcome completion lease',
      (tester) async {
        final exchanges = OidcPwaHandoffExchangeStore();
        final original = _Handoff(exchangeStore: exchanges)..ready = true;
        final replacement = _Handoff(exchangeStore: exchanges)..ready = true;
        final completion = Completer<bool>();
        var deliveries = 0;
        Widget buttons(_Handoff service, bool first) => _app(
          OidcSignInButtons(
            server: _server(),
            webEnabled: true,
            handoffEnabled: true,
            pageOrigin: 'https://jellyfin.example.com',
            handoffService: service,
            loadProviders: (_) async => [_google(handoff: true)],
            openBrowser: (_) => true,
            onAuthenticated: (_) async {
              if (first) return completion.future;
              deliveries++;
              return true;
            },
          ),
        );
        await tester.pumpWidget(buttons(original, true));
        await tester.pump();
        await tester.tap(find.byKey(const ValueKey('oidc-google')));
        await tester.pump();
        final attempt = original.saved! as _ExpiringAttempt;
        expect(original.isCompleting(attempt), true);
        await tester.pumpWidget(const SizedBox());
        replacement.saved = attempt;
        await tester.pumpWidget(buttons(replacement, false));
        await tester.pump();
        attempt.forceExpired = true;
        for (var tick = 0; tick < 2; tick++) {
          await tester.pump(const Duration(seconds: 2));
          final cancel = tester.widget<TextButton>(
            find.widgetWithText(TextButton, 'Cancel'),
          );
          expect(cancel.onPressed, isNull);
          expect(deliveries, 0);
        }
        if (outcome == 'exception') {
          completion.completeError(StateError('interrupted completion'));
        } else {
          completion.complete(outcome == 'completed');
        }
        await tester.pump();
        expect(original.isCompleting(attempt), false);
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(find.text('Cancel'), findsNothing);
        expect(
          tester
              .widget<OutlinedButton>(find.byKey(const ValueKey('oidc-google')))
              .onPressed,
          isNotNull,
        );
        expect(
          deliveries,
          0,
          reason: 'An expired attempt cannot be redelivered',
        );
        await tester.tap(find.byKey(const ValueKey('oidc-google')));
        await tester.pump();
        expect(
          deliveries,
          1,
          reason: 'The replacement must allow a fresh sign-in',
        );
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
}
