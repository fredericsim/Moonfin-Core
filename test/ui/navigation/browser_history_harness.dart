import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:moonfin/platform/browser_history_snapshot.dart';
import 'package:moonfin/ui/navigation/browser_history.dart';

/// Models the browser's cursor, forward list and asynchronous popstate event.
class BrowserHistoryHarness {
  BrowserHistoryHarness(WidgetTester tester, this.router) {
    history = BrowserHistory(router, go: go, read: read);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.navigation,
      (call) async {
        if (call.method != 'routeInformationUpdated') return null;
        final args = call.arguments as Map<dynamic, dynamic>;
        final route = RouteInformation(
          uri: Uri.parse(args['uri'] as String),
          state: args['state'],
        );
        final replace = args['replace'] as bool;
        replacements.add(replace);
        if (replace && index >= 0) {
          entries[index] = route;
        } else {
          entries.removeRange(index + 1, entries.length);
          entries.add(route);
          index = entries.length - 1;
        }
        return null;
      },
    );
    addTearDown(() {
      history.dispose();
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.navigation,
        null,
      );
    });
  }

  GoRouter router;
  late BrowserHistory history;
  final entries = <RouteInformation>[];
  final replacements = <bool>[];
  final traversals = <int>[];
  int index = -1;
  bool autoDispatch = true;
  final _pending = <void Function()>[];
  BrowserHistorySnapshot Function()? snapshotOverride;

  BrowserHistorySnapshot read() =>
      snapshotOverride?.call() ??
      BrowserHistorySnapshot(
        position: index < 0 ? null : index,
        routeState: index < 0 ? null : entries[index].state,
      );

  void restart({GoRouter? router}) {
    history.dispose();
    if (router != null) this.router = router;
    history = BrowserHistory(this.router, go: go, read: read);
  }

  void go(int delta) {
    traversals.add(delta);
    final target = index + delta;
    expect(target, inInclusiveRange(0, entries.length - 1));
    void dispatch() {
      index = target;
      router.routeInformationProvider.didPushRouteInformation(entries[index]);
    }

    if (autoDispatch) {
      scheduleMicrotask(dispatch);
    } else {
      _pending.add(dispatch);
    }
  }

  void dispatchPending() => _pending.removeAt(0)();
}
