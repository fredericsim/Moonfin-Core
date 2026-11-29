import 'package:flutter/widgets.dart';
import 'package:go_router/go_router.dart';

import '../../../data/models/aggregated_item.dart';
import '../../../util/season_queue_context.dart';
import '../../navigation/destinations.dart';

/// Opens an episode, keeping sibling episodes in a single history entry.
void openEpisodeDetails(
  BuildContext context,
  AggregatedItem episode, {
  String? contextSeasonId,
  bool replacePage = false,
}) {
  final location = Destinations.item(
    episode.id,
    serverId: episode.serverId,
    seasonContext: seasonContextParam(
      contextSeasonId: contextSeasonId,
      episodeSeasonId: episode.seasonId,
    ),
  );
  if (replacePage) {
    context.pushReplacement(location);
  } else {
    context.push(location);
  }
}
