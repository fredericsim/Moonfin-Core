import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:moonfin/platform/browser_history_snapshot.dart';

import 'browser_history_harness.dart';

void main() {
  for (final reflectsUrl in [false, true]) {
    group('browser history (reflects URL: $reflectsUrl)', () {
      late GoRouter router;
      late BrowserHistoryHarness browser;

      Future<void> start(
        WidgetTester tester, {
        String? initialLocation,
        FutureOr<bool> Function()? canLeaveDetail,
      }) async {
        final previous = GoRouter.optionURLReflectsImperativeAPIs;
        GoRouter.optionURLReflectsImperativeAPIs = reflectsUrl;
        addTearDown(() => GoRouter.optionURLReflectsImperativeAPIs = previous);
        router = GoRouter(
          initialLocation: initialLocation,
          routes: [
            for (final path in [
              '/',
              '/library',
              '/search',
              '/detail',
              '/player',
            ])
              GoRoute(
                path: path,
                onExit: path == '/detail' && canLeaveDetail != null
                    ? (_, _) => canLeaveDetail()
                    : null,
                builder: (context, state) =>
                    Scaffold(body: Text(state.uri.toString())),
              ),
            GoRoute(
              path: '/admin',
              builder: (_, _) => const Text('/admin'),
              routes: [
                GoRoute(
                  path: 'user',
                  builder: (_, _) => const Text('/admin/user'),
                ),
              ],
            ),
            ShellRoute(
              builder: (_, _, child) => child,
              routes: [
                GoRoute(
                  path: '/manage',
                  builder: (_, _) => const Text('/manage'),
                  routes: [
                    GoRoute(
                      path: 'user',
                      builder: (_, _) => const Text('/manage/user'),
                    ),
                  ],
                ),
              ],
            ),
          ],
        );
        addTearDown(router.dispose);
        browser = BrowserHistoryHarness(tester, router);
        await tester.pumpWidget(
          MaterialApp.router(routerConfig: browser.history.config),
        );
        await tester.pumpAndSettle();
      }

      testWidgets('all replacement APIs replace browser entries', (
        tester,
      ) async {
        await start(tester);
        router.push('/library');
        await tester.pumpAndSettle();
        expect(browser.entries, hasLength(2));

        router.pushReplacement('/detail');
        await tester.pumpAndSettle();
        expect(browser.entries, hasLength(2));
        expect(browser.replacements.last, isTrue);

        router.replace('/detail?version=2');
        await tester.pumpAndSettle();
        expect(browser.entries, hasLength(2));
        expect(browser.replacements.last, isTrue);

        browser.go(-1);
        await tester.pumpAndSettle();
        expect(find.text('/'), findsOneWidget);
        browser.go(1);
        await tester.pumpAndSettle();
        expect(find.text('/detail?version=2'), findsOneWidget);
      });

      testWidgets('Back traverses existing entries and Forward still works', (
        tester,
      ) async {
        await start(tester);
        for (final path in ['/library', '/detail', '/player']) {
          router.push(path);
          await tester.pumpAndSettle();
        }
        expect(browser.entries, hasLength(4));

        // Covers direct router.pop as well as Navigator-based back buttons.
        router.pop();
        await tester.pumpAndSettle();
        expect(find.text('/detail'), findsOneWidget);
        expect(browser.index, 2);
        expect(browser.entries, hasLength(4));

        await router.routerDelegate.navigatorKey.currentState!.maybePop();
        await tester.pumpAndSettle();
        expect(find.text('/library'), findsOneWidget);
        expect(browser.index, 1);
        expect(browser.traversals, [-1, -1]);

        browser.go(1);
        await tester.pumpAndSettle();
        expect(find.text('/detail'), findsOneWidget);
        browser.go(-1);
        await tester.pumpAndSettle();
        router.push('/search');
        await tester.pumpAndSettle();
        expect(find.text('/search'), findsOneWidget);
        expect(browser.entries, hasLength(3));
      });

      testWidgets('re-selecting any current destination adds no copy', (
        tester,
      ) async {
        await start(tester);
        router.push('/library');
        await tester.pumpAndSettle();
        var duplicateCompleted = false;
        router.push('/library').then((_) => duplicateCompleted = true);
        await tester.pumpAndSettle();
        expect(duplicateCompleted, isTrue);
        expect(browser.entries, hasLength(2));

        router.pop();
        await tester.pumpAndSettle();
        expect(find.text('/'), findsOneWidget);
        expect(router.canPop(), isFalse);
      });

      testWidgets('query updates replace the current page', (tester) async {
        await start(tester);
        router.go('/search?q=one');
        await tester.pumpAndSettle();
        router.go('/search?q=two');
        await tester.pumpAndSettle();
        expect(browser.entries, hasLength(2));
        expect(find.text('/search?q=two'), findsOneWidget);
        browser.go(-1);
        await tester.pumpAndSettle();
        expect(find.text('/'), findsOneWidget);
      });

      testWidgets('a deep-linked parent replaces an unrecorded child', (
        tester,
      ) async {
        await start(tester, initialLocation: '/admin/user');
        router.pop();
        await tester.pumpAndSettle();
        expect(find.text('/admin'), findsOneWidget);
        expect(browser.entries, hasLength(1));
        expect(browser.replacements.last, isTrue);
        expect(browser.traversals, isEmpty);
      });

      testWidgets('dialogs do not create browser entries', (tester) async {
        await start(tester);
        showDialog<void>(
          context: router.routerDelegate.navigatorKey.currentContext!,
          builder: (_) => const AlertDialog(content: Text('dialog')),
        );
        await tester.pumpAndSettle();
        router.pop();
        await tester.pumpAndSettle();
        expect(browser.entries, hasLength(1));
        expect(browser.traversals, isEmpty);
      });

      testWidgets('rapid Back waits for the browser cursor to settle', (
        tester,
      ) async {
        await start(tester);
        for (final path in ['/library', '/detail', '/player']) {
          router.push(path);
          await tester.pumpAndSettle();
        }
        browser.autoDispatch = false;
        router.pop();
        await tester.pumpAndSettle();
        router.pop();
        await tester.pumpAndSettle();
        expect(browser.traversals, [-1]);
        expect(browser.entries, hasLength(4));
        browser.dispatchPending();
        await tester.pumpAndSettle();
        expect(browser.traversals, [-1, -1]);
        browser.dispatchPending();
        await tester.pumpAndSettle();
        expect(find.text('/library'), findsOneWidget);
        expect(browser.index, 1);
        expect(browser.entries, hasLength(4));
      });

      testWidgets('a new page during Back keeps the newer navigation', (
        tester,
      ) async {
        await start(tester);
        for (final path in ['/library', '/detail']) {
          router.push(path);
          await tester.pumpAndSettle();
        }
        browser.autoDispatch = false;
        router.pop();
        await tester.pumpAndSettle();
        router.push('/search');
        await tester.pumpAndSettle();
        browser.dispatchPending();
        await tester.pumpAndSettle();
        expect(find.text('/search'), findsOneWidget);
        expect(browser.index, 2);
        expect(browser.entries, hasLength(3));
        browser.autoDispatch = true;
        browser.go(-1);
        await tester.pumpAndSettle();
        expect(find.text('/library'), findsOneWidget);
      });

      testWidgets('nested shell routes restore their parent and child', (
        tester,
      ) async {
        await start(tester);
        router.push('/manage');
        await tester.pumpAndSettle();
        router.push('/manage/user');
        await tester.pumpAndSettle();
        router.pop();
        await tester.pumpAndSettle();
        expect(find.text('/manage'), findsOneWidget);
        expect(browser.index, 1);
        expect(browser.traversals, [-1]);
        browser.go(1);
        await tester.pumpAndSettle();
        expect(find.text('/manage/user'), findsOneWidget);
      });

      testWidgets('a blocked Back leaves browser history alone', (
        tester,
      ) async {
        var canLeave = false;
        await start(tester, canLeaveDetail: () => canLeave);
        String? result;
        router.push<String>('/detail').then((value) => result = value);
        await tester.pumpAndSettle();
        router.pop('done');
        await tester.pumpAndSettle();
        expect(find.text('/detail'), findsOneWidget);
        expect(browser.index, 1);
        expect(browser.traversals, isEmpty);
        expect(result, isNull);
        canLeave = true;
        router.pop('done');
        await tester.pumpAndSettle();
        expect(find.text('/'), findsOneWidget);
        expect(browser.index, 0);
        expect(result, 'done');
      });

      testWidgets('app Back preserves live parent extras and push futures', (
        tester,
      ) async {
        await start(tester);
        final extra = Object();
        String? parentResult;
        String? childResult;
        router.push<String>('/detail', extra: extra).then((result) {
          parentResult = result;
        });
        await tester.pumpAndSettle();
        final parent = router.routerDelegate.currentConfiguration.last;
        router.push<String>('/player').then((result) {
          childResult = result;
        });
        await tester.pumpAndSettle();
        router.pop('playback finished');
        await tester.pumpAndSettle();
        expect(childResult, 'playback finished');
        expect(identical(router.state.extra, extra), isTrue);
        expect(router.routerDelegate.currentConfiguration.last, same(parent));
        router.pop('detail refreshed');
        await tester.pumpAndSettle();
        expect(parentResult, 'detail refreshed');
        expect(browser.index, 0);
      });

      testWidgets('rejecting browser Back preserves the previous entry', (
        tester,
      ) async {
        var canLeave = false;
        await start(tester, canLeaveDetail: () => canLeave);
        router.push('/library');
        await tester.pumpAndSettle();
        router.push('/detail');
        await tester.pumpAndSettle();
        final previousEntry = browser.entries[1];
        final currentEntry = browser.entries[2];
        final liveConfiguration = router.routerDelegate.currentConfiguration;
        for (final delta in [-1, -2]) {
          browser.go(delta);
          await tester.pumpAndSettle();
          expect(find.text('/detail'), findsOneWidget);
          expect(browser.index, 2);
          expect(browser.entries[1], same(previousEntry));
          expect(browser.entries[2], same(currentEntry));
          expect(
            router.routerDelegate.currentConfiguration,
            same(liveConfiguration),
          );
        }
        canLeave = true;
        browser.go(-1);
        await tester.pumpAndSettle();
        expect(find.text('/library'), findsOneWidget);
        expect(browser.index, 1);
        browser.go(1);
        await tester.pumpAndSettle();
        expect(find.text('/detail'), findsOneWidget);
      });

      testWidgets(
        'an async Keep editing decision restores the browser cursor',
        (tester) async {
          var decision = Completer<bool>();
          await start(tester, canLeaveDetail: () => decision.future);
          router.push('/library');
          await tester.pumpAndSettle();
          router.push('/detail');
          await tester.pumpAndSettle();
          final previousEntry = browser.entries[1];
          browser.go(-1);
          await tester.pumpAndSettle();
          expect(find.text('/detail'), findsOneWidget);
          expect(browser.index, 1);
          expect(browser.entries[1], same(previousEntry));
          decision.complete(false);
          await tester.pumpAndSettle();
          expect(browser.index, 2);
          expect(browser.entries[1], same(previousEntry));
          decision = Completer<bool>();
          browser.go(-1);
          await tester.pumpAndSettle();
          decision.complete(true);
          await tester.pumpAndSettle();
          expect(find.text('/library'), findsOneWidget);
          expect(browser.index, 1);
        },
      );

      testWidgets('rejecting browser Forward preserves both entries', (
        tester,
      ) async {
        var canLeave = true;
        await start(tester, canLeaveDetail: () => canLeave);
        router.push('/detail');
        await tester.pumpAndSettle();
        router.push('/player');
        await tester.pumpAndSettle();
        browser.go(-1);
        await tester.pumpAndSettle();
        final detailEntry = browser.entries[1];
        final playerEntry = browser.entries[2];
        canLeave = false;
        browser.go(1);
        await tester.pumpAndSettle();
        expect(find.text('/detail'), findsOneWidget);
        expect(browser.index, 1);
        expect(browser.entries[1], same(detailEntry));
        expect(browser.entries[2], same(playerEntry));
        canLeave = true;
        browser.go(1);
        await tester.pumpAndSettle();
        expect(find.text('/player'), findsOneWidget);
        expect(browser.index, 2);
      });

      for (final viaPlatform in [false, true]) {
        testWidgets(
          'null-state hash navigation adds one visit (platform: $viaPlatform)',
          (tester) async {
            await start(tester);
            final external = RouteInformation(uri: Uri.parse('/search'));
            // Editing the hash creates the browser visit before Flutter hears
            // about it. Cover both raw framework and normalized provider input.
            browser.entries.add(external);
            browser.index++;
            if (viaPlatform) {
              // Raw provenance must work even without a readable DOM cursor.
              browser.snapshotOverride = () => const BrowserHistorySnapshot();
              await tester.runAsync(() async {
                final delivered = Completer<void>();
                tester.binding.channelBuffers.push(
                  SystemChannels.navigation.name,
                  const JSONMethodCodec().encodeMethodCall(
                    const MethodCall('pushRouteInformation', {
                      'location': '/search',
                      'state': null,
                    }),
                  ),
                  (_) => delivered.complete(),
                );
                await delivered.future;
              });
            } else {
              await router.routeInformationProvider.didPushRouteInformation(
                external,
              );
            }
            await tester.pumpAndSettle();
            expect(find.text('/search'), findsOneWidget);
            expect(browser.entries, hasLength(2));
            expect(browser.replacements.last, isTrue);

            // A subsequent app go() remains a genuine forward navigation.
            router.go('/detail');
            await tester.pumpAndSettle();
            expect(browser.entries, hasLength(3));
            browser.go(-1);
            await tester.pumpAndSettle();
            expect(find.text('/search'), findsOneWidget);
            browser.go(-1);
            await tester.pumpAndSettle();
            expect(find.text('/'), findsOneWidget);
          },
        );
      }

      testWidgets('Keep editing preserves entries from before a restart', (
        tester,
      ) async {
        var canLeave = false;
        await start(tester, canLeaveDetail: () => canLeave);
        router.push('/library');
        await tester.pumpAndSettle();
        router.push('/detail');
        await tester.pumpAndSettle();
        final libraryEntry = browser.entries[1];
        browser.restart();
        await tester.pumpWidget(
          MaterialApp.router(routerConfig: browser.history.config),
        );
        await tester.pumpAndSettle();
        final editorEntry = browser.entries[2];
        final editor = router.routerDelegate.currentConfiguration;
        browser.go(-1);
        await tester.pumpAndSettle();
        expect(find.text('/detail'), findsOneWidget);
        expect(browser.index, 2);
        expect(browser.entries[1], same(libraryEntry));
        expect(browser.entries[2], same(editorEntry));
        expect(router.routerDelegate.currentConfiguration, same(editor));
        canLeave = true;
        browser.go(-1);
        await tester.pumpAndSettle();
        expect(find.text('/library'), findsOneWidget);
        expect(browser.index, 1);
      });

      testWidgets('Keep editing preserves evicted entries on a history jump', (
        tester,
      ) async {
        var canLeave = false;
        await start(tester, canLeaveDetail: () => canLeave);
        final rootEntry = browser.entries.first;
        // Exceed the 128-entry cache with genuine top-level destinations.
        for (var i = 0; i < 130; i++) {
          router.go('${i.isEven ? '/library' : '/search'}?visit=$i');
          await tester.pumpAndSettle();
        }
        router.go('/detail');
        await tester.pumpAndSettle();
        final editorIndex = browser.index;
        final editorEntry = browser.entries.last;
        browser.go(-editorIndex);
        await tester.pumpAndSettle();
        expect(find.text('/detail'), findsOneWidget);
        expect(browser.index, editorIndex);
        expect(browser.entries.first, same(rootEntry));
        expect(browser.entries.last, same(editorEntry));
        canLeave = true;
        browser.go(-editorIndex);
        await tester.pumpAndSettle();
        expect(find.text('/'), findsOneWidget);
        expect(browser.index, 0);
      });

      testWidgets(
        'a fresh router preserves history from the previous instance',
        (tester) async {
          var canLeave = false;
          await start(tester, canLeaveDetail: () => canLeave);
          router.push('/library');
          await tester.pumpAndSettle();
          router.push('/detail');
          await tester.pumpAndSettle();
          final libraryEntry = browser.entries[1];
          // A full refresh creates a fresh router as well as an empty history
          // cache; the browser itself retains its cursor and serialized entries.
          router = GoRouter(
            initialLocation: '/detail',
            routes: [
              for (final path in ['/', '/library', '/detail'])
                GoRoute(
                  path: path,
                  onExit: path == '/detail' ? (_, _) => canLeave : null,
                  builder: (_, state) => Text(state.uri.toString()),
                ),
            ],
          );
          addTearDown(router.dispose);
          browser.restart(router: router);
          await tester.pumpWidget(
            MaterialApp.router(routerConfig: browser.history.config),
          );
          await tester.pumpAndSettle();
          expect(browser.entries, hasLength(3));
          browser.go(-1);
          await tester.pumpAndSettle();
          expect(find.text('/detail'), findsOneWidget);
          expect(browser.index, 2);
          expect(browser.entries[1], same(libraryEntry));
          canLeave = true;
          browser.go(-1);
          await tester.pumpAndSettle();
          expect(find.text('/library'), findsOneWidget);
          expect(browser.index, 1);
        },
      );
    });
  }
}
