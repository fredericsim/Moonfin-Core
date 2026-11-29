// Run the same route restoration and history regressions in a browser too.
// The widget runner mocks the navigation channel; the harness models its
// cursor and asynchronous popstate messages for deterministic coverage.
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

import '../ui/navigation/browser_history_test.dart' as navigation;
import '../ui/navigation/episode_history_test.dart' as episodes;

void main() {
  if (!kIsWeb) {
    test(
      'browser history regressions',
      () {},
      skip: 'Run with --platform chrome',
    );
    return;
  }
  navigation.main();
  episodes.main();
}
