enum CastTargetKind {
  jellyfinSession,
  googleCast,
  airPlay,
  dlna,
}

class CastTarget {
  final String id;
  final CastTargetKind kind;
  final String title;
  final String subtitle;
  final bool omitSourceForTrackChanges;
  final bool supportsTrackCommands;

  const CastTarget({
    required this.id,
    required this.kind,
    required this.title,
    this.subtitle = '',
    this.omitSourceForTrackChanges = false,
    this.supportsTrackCommands = false,
  });
}
