import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:go_router/go_router.dart';

import '../../platform/browser_history_snapshot.dart';

/// Keeps browser history in step with the Navigator, for every app route.
///
/// go_router reports a changed serialized stack as a new browser visit, even
/// when that change came from replace() or pop(). Keep those operations from
/// making Back replay pages the user has already left.
class BrowserHistory extends RouteInformationProvider
    with ChangeNotifier, WidgetsBindingObserver {
  BrowserHistory(this.router, {required this.go, required this.read}) {
    final current = router.routerDelegate.currentConfiguration;
    if (current.isNotEmpty) {
      // Reattaching to a live Router may not cause a route report: Flutter
      // sees the same provider value. Adopt its current entry immediately.
      final snapshot = read();
      _cursor = snapshot.position ?? _positionFrom(_source.value.state);
      final id =
          _entryIdFrom(snapshot.routeState) ??
          _entryIdFrom(_source.value.state) ??
          '$_session:${_nextId++}';
      _lastStack = _PageStack.from(current);
      _entries.add(_HistoryEntry(id, _lastStack!, _cursor));
      _index = 0;
    }
    // Observe raw platform events before go_router normalizes null state into
    // a go() request. Returning true prevents a second delivery to its observer.
    WidgetsBinding.instance.addObserver(this);
    _source.addListener(_onSourceChanged);
  }

  final GoRouter router;
  final void Function(int delta) go;
  final BrowserHistorySnapshot Function() read;
  GoRouteInformationProvider get _source => router.routeInformationProvider;

  static const _entryKey = 'moonfinHistoryEntry';
  static const _positionKey = 'moonfinHistoryPosition';
  static const _maxEntries = 128;
  final String _session = DateTime.now().microsecondsSinceEpoch.toString();
  final List<_HistoryEntry> _entries = [];
  int _index = -1;
  int _nextId = 0;
  NavigatingType? _operation;
  bool _fromBrowser = false;
  String? _browserEntryId;
  _HistoryEntry? _browserOrigin;
  int? _cursor;
  RouteInformation? _platformEvent;
  _PageStack? _lastStack;
  String? _pendingTraversal;
  _DeferredReport? _deferredReport;

  RouterConfig<RouteMatchList> get config => RouterConfig<RouteMatchList>(
    routeInformationProvider: this,
    routeInformationParser: router.routeInformationParser,
    routerDelegate: router.routerDelegate,
    backButtonDispatcher: router.backButtonDispatcher,
  );

  @override
  RouteInformation get value => _source.value;

  @override
  Future<bool> didPushRouteInformation(RouteInformation routeInformation) {
    _platformEvent = routeInformation;
    try {
      return _source.didPushRouteInformation(routeInformation);
    } finally {
      _platformEvent = null;
    }
  }

  void _onSourceChanged() {
    final info = _source.value;
    final state = info.state;
    final snapshot = read();
    // Also recognize direct provider delivery of a newly-created hash entry.
    // Its DOM cursor has already moved and it has no serialized route state.
    final nullStateEntry =
        state is RouteInformationState &&
        state.type == NavigatingType.go &&
        snapshot.routeState == null &&
        snapshot.position != null &&
        snapshot.position != _cursor;
    if (_platformEvent == null &&
        state is RouteInformationState &&
        !nullStateEntry) {
      _operation = state.type;
      _fromBrowser = false;
      _browserOrigin = null;
      final current = router.routerDelegate.currentConfiguration;
      // Re-selecting the current destination should not stack another copy.
      // A different extra may carry new data (for example a remote search).
      if (state.type == NavigatingType.push &&
          current.isNotEmpty &&
          info.uri == _topUri(current) &&
          identical(state.extra, _topExtra(current))) {
        state.completer?.complete(null);
        router.restore(current);
        return;
      }
    } else {
      // The source also receives browser Back/Forward and external deep links.
      // The marker lets us recognize entries after traversing in either direction.
      final pendingTraversal = _pendingTraversal;
      final currentEntry = _index >= 0 ? _entries[_index] : null;
      final origin =
          _browserOrigin ??
          (currentEntry == null
              ? null
              : _HistoryEntry(
                  currentEntry.id,
                  currentEntry.stack,
                  _cursor ?? currentEntry.position,
                ));
      _operation = null;
      _fromBrowser = true;
      final marker = state is Map ? state[_entryKey] : null;
      _browserEntryId = marker is String ? marker : null;
      _cursor = snapshot.position ?? _positionFrom(state);
      final index = _entries.indexWhere((e) => e.id == _browserEntryId);
      if (index >= 0) {
        _index = index;
      } else {
        // Keep the origin until the guard has decided. An unknown destination
        // may belong to a prior app instance or have been evicted from the cache.
        _index = -1;
      }
      _pendingTraversal = null;
      final deferred = _deferredReport;
      _deferredReport = null;
      if (pendingTraversal != null && pendingTraversal == _browserEntryId) {
        // The Navigator already applied an app Back (or rejected a browser
        // traversal). This is only the browser cursor catching up. Reparsing
        // its serialized state would replace live push completers and extras.
        _fromBrowser = false;
        _browserOrigin = null;
        if (deferred != null) {
          // A second Back or new navigation finished before popstate arrived.
          // Apply it from the browser's now-settled cursor, keeping the live UI.
          _operation = deferred.operation;
          routerReportsNewRouteInformation(deferred.info, type: deferred.type);
        }
        return;
      }
      _browserOrigin = origin;
    }
    notifyListeners();
  }

  @override
  void routerReportsNewRouteInformation(
    RouteInformation routeInformation, {
    RouteInformationReportingType type = RouteInformationReportingType.none,
  }) {
    final current = router.routerDelegate.currentConfiguration;
    if (current.isEmpty) return;
    final stack = _PageStack.from(current);
    final previous = _lastStack;
    final fromBrowser = _fromBrowser;
    final origin = _browserOrigin;
    final operation = _operation;
    _fromBrowser = false;
    _browserOrigin = null;
    _operation = null;

    if (_pendingTraversal != null && !fromBrowser) {
      _deferredReport = _DeferredReport(routeInformation, type, operation);
      return;
    }

    if (fromBrowser && origin != null) {
      if (stack.sameAs(origin.stack) &&
          (_index < 0 || !stack.sameAs(_entries[_index].stack))) {
        // onExit/onEnter kept the live route open. Undo only the browser's
        // cursor movement; replacing the destination would destroy the page
        // the next accepted Back should return to.
        _lastStack = stack;
        final originIndex = _entries.indexWhere((e) => e.id == origin.id);
        final delta = origin.position != null && _cursor != null
            ? origin.position! - _cursor!
            : originIndex >= 0 && _index >= 0
            ? originIndex - _index
            : null;
        if (delta != null && delta != 0) {
          _pendingTraversal = origin.id;
          go(delta);
        }
        // Even if a foreign entry has no position, never overwrite it just
        // because the route guard kept the editor open.
        return;
      }
    }

    // Navigator.pop(), maybePop(), keyboard Back and the app's Back buttons
    // all reach here. Traverse to the parent rather than pushing a new visit.
    if (!fromBrowser && previous != null && stack.isParentOf(previous)) {
      for (var i = _index - 1; i >= 0; i--) {
        if (_entries[i].stack.sameAs(stack)) {
          _lastStack = stack;
          if (_pendingTraversal != _entries[i].id) {
            _pendingTraversal = _entries[i].id;
            go(i - _index);
          }
          return;
        }
      }
    }

    final replace =
        fromBrowser ||
        _index < 0 ||
        type == RouteInformationReportingType.neglect ||
        operation == NavigatingType.replace ||
        operation == NavigatingType.pushReplacement ||
        (previous != null &&
            (stack.samePagesAs(previous) || stack.isParentOf(previous)));

    final id = fromBrowser && _browserEntryId != null
        ? _browserEntryId!
        : replace && _index >= 0
        ? _entries[_index].id
        : '$_session:${_nextId++}';
    final snapshot = read();
    if (!fromBrowser &&
        snapshot.position != null &&
        (_cursor == null ||
            (_index >= 0 &&
                _entryIdFrom(snapshot.routeState) == _entries[_index].id))) {
      _cursor = snapshot.position;
    }
    final position = replace ? _cursor ?? 0 : (_cursor ?? -1) + 1;
    final entry = _HistoryEntry(id, stack, position);
    _cursor = position;
    if (replace && _index >= 0) {
      _entries[_index] = entry;
    } else {
      if (fromBrowser && _index < 0) _entries.clear();
      _entries.removeRange(_index + 1, _entries.length);
      _entries.add(entry);
      _index = _entries.length - 1;
      if (_entries.length > _maxEntries) {
        _entries.removeAt(0);
        _index--;
      }
    }
    _lastStack = stack;
    // Keep go_router's serialized state intact for restoration, adding only
    // our entry marker. Its decoder ignores additional map keys.
    final state = routeInformation.state as Map;
    _source.routerReportsNewRouteInformation(
      RouteInformation(
        uri: routeInformation.uri,
        state: <Object?, Object?>{
          ...state,
          _entryKey: id,
          _positionKey: position,
        },
      ),
      type: replace
          ? RouteInformationReportingType.neglect
          : RouteInformationReportingType.navigate,
    );
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _source.removeListener(_onSourceChanged);
    super.dispose();
  }

  static String? _entryIdFrom(Object? state) {
    final id = state is Map ? state[_entryKey] : null;
    return id is String ? id : null;
  }

  static int? _positionFrom(Object? state) {
    final position = state is Map ? state[_positionKey] : null;
    return position is num ? position.toInt() : null;
  }
}

Uri _topUri(RouteMatchList configuration) {
  final last = configuration.last;
  return last is ImperativeRouteMatch ? last.matches.uri : configuration.uri;
}

Object? _topExtra(RouteMatchList configuration) {
  final last = configuration.last;
  return last is ImperativeRouteMatch
      ? last.matches.extra
      : configuration.extra;
}

class _PageStack {
  _PageStack(this.pages, this.uri);

  factory _PageStack.from(RouteMatchList configuration) {
    final pages = <String>[];
    void visit(List<RouteMatchBase> matches) {
      for (final match in matches) {
        pages.add('${match.pageKey.value}:${match.matchedLocation}');
        if (match is ShellRouteMatch) visit(match.matches);
      }
    }

    visit(configuration.matches);
    return _PageStack(pages, _topUri(configuration));
  }

  final List<String> pages;
  final Uri uri;

  bool samePagesAs(_PageStack other) => listEquals(pages, other.pages);
  bool sameAs(_PageStack other) => uri == other.uri && samePagesAs(other);
  bool isParentOf(_PageStack other) =>
      pages.length < other.pages.length &&
      listEquals(pages, other.pages.take(pages.length).toList());
}

class _HistoryEntry {
  _HistoryEntry(this.id, this.stack, this.position);

  final String id;
  final _PageStack stack;
  final int? position;
}

class _DeferredReport {
  _DeferredReport(this.info, this.type, this.operation);

  final RouteInformation info;
  final RouteInformationReportingType type;
  final NavigatingType? operation;
}
