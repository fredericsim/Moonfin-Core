import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:moonfin/data/models/aggregated_item.dart';
import 'package:moonfin/ui/screens/detail/open_episode_details.dart';
import 'package:moonfin/ui/screens/detail/play_item_on_screen.dart';

import 'browser_history_harness.dart';

void main() {
  for (final reflectsUrl in [false, true]) {
    testWidgets(
      'episode switches replace browser history (reflects URL: $reflectsUrl)',
      (tester) async {
        final previous = GoRouter.optionURLReflectsImperativeAPIs;
        GoRouter.optionURLReflectsImperativeAPIs = reflectsUrl;
        addTearDown(() => GoRouter.optionURLReflectsImperativeAPIs = previous);

        AggregatedItem episode(int number) => AggregatedItem(
          id: 'episode-$number',
          serverId: 'server-1',
          rawData: const {'Type': 'Episode', 'SeasonId': 'specials'},
        );

        final router = GoRouter(
          routes: [
            GoRoute(path: '/', builder: (_, _) => const Text('menu')),
            GoRoute(
              path: '/item/:id',
              builder: (context, state) {
                final number = int.parse(
                  state.pathParameters['id']!.split('-').last,
                );
                return Column(
                  children: [
                    Text('episode $number'),
                    TextButton(
                      onPressed: () => openEpisodeDetails(
                        context,
                        episode(number + 1),
                        replacePage: true,
                        contextSeasonId: 'season-2',
                      ),
                      child: const Text('next'),
                    ),
                    TextButton(
                      onPressed: () => playItemOnScreen(context),
                      child: const Text('play'),
                    ),
                  ],
                );
              },
            ),
          ],
        );
        addTearDown(router.dispose);
        final browser = BrowserHistoryHarness(tester, router);
        final history = browser.entries;
        final replacements = browser.replacements;
        await tester.pumpWidget(
          MaterialApp.router(routerConfig: browser.history.config),
        );
        await tester.pumpAndSettle();
        expect(history, hasLength(1));

        openEpisodeDetails(
          tester.element(find.text('menu')),
          episode(1),
          contextSeasonId: 'season-2',
        );
        await tester.pumpAndSettle();
        expect(replacements.last, isFalse);
        expect(history, hasLength(2));

        for (final number in [2, 3]) {
          await tester.tap(find.text('next'));
          await tester.pumpAndSettle();
          expect(find.text('episode $number'), findsOneWidget);
          expect(replacements.last, isTrue);
          expect(history, hasLength(2));
          expect(router.state.uri.queryParameters, {
            'serverId': 'server-1',
            'seasonContext': 'season-2',
          });
        }

        // Browser Back restores the menu; Forward restores the latest episode.
        browser.go(-1);
        await tester.pumpAndSettle();
        expect(find.text('menu'), findsOneWidget);
        browser.go(1);
        await tester.pumpAndSettle();
        expect(find.text('episode 3'), findsOneWidget);

        // Turning on autoPlay on the current episode also replaces history.
        await tester.tap(find.text('play'));
        await tester.pumpAndSettle();
        expect(replacements.last, isTrue);
        expect(history, hasLength(2));
        expect(router.state.uri.queryParameters['autoPlay'], 'true');

        router.pop();
        await tester.pumpAndSettle();
        expect(find.text('menu'), findsOneWidget);
      },
    );
  }
}
