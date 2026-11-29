import 'dart:js_interop';

import 'package:web/web.dart' as web;

import 'browser_history_snapshot.dart';

void goBrowserHistory(int delta) => web.window.history.go(delta);

BrowserHistorySnapshot readBrowserHistory() {
  final state = web.window.history.state.dartify();
  // Flutter's web engine keeps its cursor outside the serialized route state.
  // It survives refreshes and is available even for entries no longer cached
  // by the app. See MultiEntriesBrowserHistory in the pinned Flutter SDK.
  if (state is Map && state['serialCount'] is num) {
    return BrowserHistorySnapshot(
      position: (state['serialCount'] as num).toInt(),
      routeState: state['state'],
    );
  }
  return BrowserHistorySnapshot(routeState: state);
}
