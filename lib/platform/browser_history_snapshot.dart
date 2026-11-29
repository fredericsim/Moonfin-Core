/// The browser cursor and Flutter route state at that cursor.
class BrowserHistorySnapshot {
  const BrowserHistorySnapshot({this.position, this.routeState});

  final int? position;
  final Object? routeState;
}
