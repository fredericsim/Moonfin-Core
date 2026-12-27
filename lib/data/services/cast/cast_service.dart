import 'dart:async';

import 'package:collection/collection.dart' show DeepCollectionEquality;
import 'package:flutter/foundation.dart';
import 'package:logger/logger.dart';
import 'package:playback_core/playback_core.dart' show TransportAction;

import '../../models/aggregated_item.dart';
import '../log_service.dart';
import 'cast_provider.dart';
import 'cast_session_reporter.dart';
import 'cast_target.dart';
import 'cast_transport_controls.dart';
import 'native_airplay_channel.dart';
import 'native_cast_channel.dart';
import 'native_dlna_channel.dart';

typedef _CastVersion = ({AggregatedItem item, String? sourceId});

class CastService {
  final List<CastProvider> _providers;
  final NativeCastChannel? _nativeCast;
  final NativeDlnaChannel? _nativeDlna;
  void Function(CastTarget)? _discoverySink;
  static final Logger _logger = Logger();
  final List<StreamSubscription<Map<String, dynamic>>> _nativeEventSubscriptions = [];
  final ValueNotifier<CastTargetKind?> activeKindNotifier = ValueNotifier(null);
  final ValueNotifier<CastTarget?> activeTargetNotifier = ValueNotifier(null);
  final ValueNotifier<AggregatedItem?> castItemNotifier = ValueNotifier(null);
  final ValueNotifier<String?> remoteStateNotifier = ValueNotifier(null);
  final ValueNotifier<int> remotePositionNotifier = ValueNotifier(0);
  final ValueNotifier<double?> remoteVolumeNotifier = ValueNotifier(null);
  Timer? _remotePollTimer;
  // Keep per-cut controls for the original handoff and the current queue item.
  final _castControls = <String, Map<String, dynamic>>{};
  final _queuedControls = <String, Map<String, dynamic>>{};
  _CastVersion? _castVersion;
  String? _remoteSourceId;
  String? get remoteMediaSourceId => _remoteSourceId;
  int? _remoteAudioStreamIndex;
  int? get remoteAudioStreamIndex => _remoteAudioStreamIndex;

  // The receiver can stop and replay the same item within one cast session.
  final _trackPlayback = ValueNotifier<Object?>(null);
  bool _receiverActive = false;
  bool _positionPollFailed = false;
  bool get positionPollFailed => _positionPollFailed;
  ValueListenable<Object?> get remoteTrackContextListenable => _trackPlayback;
  Object? get remoteTrackContext => castItemNotifier.value == null ? null : _trackPlayback.value;

  ({int index, Timer timeout})? _pendingAudio;
  int _castSessionId = 0;
  int _nextPollSeq = 0;
  int _appliedPollSeq = 0;
  int _ignoreAudioThroughPoll = 0;

  /// Reports a cast to its server session where the server needs it (Silo).
  late final CastSessionReporter sessionReporter = CastSessionReporter(
    read: () => (
      active: activeKindNotifier.value != null,
      itemId: castItemNotifier.value?.id,
      state: remoteStateNotifier.value,
      positionTicks: remotePositionNotifier.value,
    ),
  );
  static const _remotePollInterval = Duration(seconds: 5);

  /// Latest receiver-side failure. A load request reports success as soon as
  /// it is issued, so a receiver that cant play the stream has no other way to
  /// say so. The mini player shows the message and clears it.
  final ValueNotifier<String?> remoteErrorNotifier = ValueNotifier(null);

  CastService(
    this._providers, {
    NativeCastChannel? nativeCast,
    NativeDlnaChannel? nativeDlna,
    NativeAirPlayChannel? nativeAirPlay,
  })  : _nativeCast = nativeCast,
        _nativeDlna = nativeDlna {
    if (nativeCast != null) {
      _nativeEventSubscriptions.add(
        nativeCast.googleCastEventStream().listen(
          (e) => _handleNativeEvent(e, 'googleCast', CastTargetKind.googleCast),
          onError: (e, st) =>
              _logger.w('Google Cast event stream error', error: e, stackTrace: st),
        ),
      );
    }
    if (nativeDlna != null) {
      _nativeEventSubscriptions.add(
        nativeDlna.dlnaEventStream().listen(
          (e) => _handleNativeEvent(e, 'dlna', CastTargetKind.dlna),
          onError: (e, st) =>
              _logger.w('DLNA event stream error', error: e, stackTrace: st),
        ),
      );
    }
    if (nativeAirPlay != null) {
      _nativeEventSubscriptions.add(
        nativeAirPlay.airPlayEventStream().listen(
          (e) => _handleNativeEvent(e, 'airPlay', CastTargetKind.airPlay),
          onError: (e, st) =>
              _logger.w('AirPlay event stream error', error: e, stackTrace: st),
        ),
      );
    }
  }

  void _handleNativeEvent(
    Map<String, dynamic> event,
    String expectedKind,
    CastTargetKind castKind,
  ) {
    final kind = event['kind'] as String?;
    if (kind != expectedKind) return;
    final state = event['state'] as String?;
    switch (state) {
      case 'connected':
        activeKindNotifier.value = castKind;
        remoteStateNotifier.value = null;
        if (castKind == CastTargetKind.googleCast || castKind == CastTargetKind.dlna) {
          _refreshVolume(castKind);
        }
      case 'disconnected':
        if (activeKindNotifier.value == castKind) {
          _castSessionId++;
          _appliedPollSeq = 0;
          activeKindNotifier.value = null;
          activeTargetNotifier.value = null;
          _castControls.clear();
          _queuedControls.clear();
          _castVersion = null;
          _remoteSourceId = null;
          _remoteAudioStreamIndex = null;
          _clearPendingAudio();
          _trackPlayback.value = null;
          castItemNotifier.value = null;
          remoteStateNotifier.value = null;
          remotePositionNotifier.value = 0;
          remoteVolumeNotifier.value = null;
        }
      case 'playing' || 'paused' || 'buffering' || 'idle':
        remoteStateNotifier.value = state;
        remotePositionNotifier.value = (event['positionTicks'] as int?) ?? 0;
      case 'error':
        castDiag(
          'receiver error (${castKind.name}): '
          '${event['message'] ?? 'unknown'}',
          level: LogLevel.warning,
        );
        if (activeKindNotifier.value == castKind) {
          remoteErrorNotifier.value =
              event['message'] as String? ?? 'Playback failed on the receiver';
        }
      case 'deviceFound':
        _discoverySink?.call(_targetFromEvent(event, castKind));
    }
  }

  Future<void> _refreshVolume(CastTargetKind kind) async {
    try {
      remoteVolumeNotifier.value = await getVolume(kind);
    } catch (_) {
      remoteVolumeNotifier.value = null;
    }
  }

  /// Keeps the notifiers current for a receiver that reports nothing on its
  /// own. Without this the mini player never learns the receiver is playing,
  /// so its pause button stays a play button and its seek bar stays at zero.
  void _startRemotePolling(CastTargetKind kind) {
    _stopRemotePolling();
    final pollable = _pollableForKind(kind);
    if (pollable == null) return;
    unawaited(_pollRemoteState(kind, pollable));
    _remotePollTimer = Timer.periodic(
      _remotePollInterval,
      (_) => unawaited(_pollRemoteState(kind, pollable)),
    );
  }

  PollableRemoteState? _pollableForKind(CastTargetKind kind) {
    try {
      final Object provider = _controlProviderForKind(kind);
      return provider is PollableRemoteState ? provider : null;
    } on UnsupportedError {
      return null;
    }
  }

  Future<void> _pollRemoteState(
    CastTargetKind kind,
    PollableRemoteState pollable,
  ) async {
    if (activeKindNotifier.value != kind) return;
    final sessionId = _castSessionId;
    final seq = ++_nextPollSeq;
    RemotePlaybackSnapshot? snapshot;
    try {
      snapshot = await pollable.fetchRemoteSnapshot(kind);
    } catch (_) {
      snapshot = null;
    }
    // A late poll must not invalidate a newer session or audio selection.
    if (sessionId != _castSessionId ||
        seq <= _appliedPollSeq ||
        activeKindNotifier.value != kind) {
      return;
    }
    _appliedPollSeq = seq;
    _positionPollFailed = snapshot == null;
    if (snapshot == null) {
      // Another controller may have changed tracks. Keep the controls and
      // any pending choice, but don't suppress a pick based on an old poll.
      if (seq > _ignoreAudioThroughPoll) _remoteAudioStreamIndex = null;
      return;
    }
    try {
      final reported = snapshot.item;
      // A local Play or Pause can update the UI before the receiver starts.
      // Only a receiver-confirmed transition to idle invalidates the picker.
      if (reported != null || snapshot.state != null) {
        _receiverActive = true;
      } else if (_receiverActive) {
        _receiverActive = false;
        _trackPlayback.value = null;
        _remoteAudioStreamIndex = null;
        _clearPendingAudio();
      }
      if (seq > _ignoreAudioThroughPoll) {
        _remoteAudioStreamIndex = reported == null ? null : snapshot.audioStreamIndex;
        if (_pendingAudio != null && _pendingAudio!.index == _remoteAudioStreamIndex) {
          _clearPendingAudio();
        }
      }
      if (reported != null) {
        // A state-only poll after idle cannot confirm which cut started.
        // Wait for the first item before enabling its track picker again.
        final replay = _trackPlayback.value == null;
        final current = castItemNotifier.value;
        // Preserve the receiver's spelling when sending the ID back. Only
        // comparisons and cache keys are case insensitive.
        final sourceId = snapshot.mediaSourceId;
        final hasSource = sourceId != null && sourceId.isNotEmpty;
        // Jellyfin may put the playing cut's controls only on NowPlayingItem.
        // A list containing another cut makes those top-level fields ambiguous.
        final confirmedControls = hasSource && reported.mediaSources.every(
          (source) => source['Id']?.toString().toLowerCase() == sourceId.toLowerCase(),
        ) ? _sourceControls(reported.rawData) : const <String, dynamic>{};
        // A first confirmation can contain only an ID. Keep the sender's
        // controls until the receiver actually changes the known version.
        final changedVersion = hasSource &&
            _remoteSourceId != null &&
            sourceId.toLowerCase() != _remoteSourceId?.toLowerCase();
        final handoff = _castVersion;
        final isCastItem = handoff != null &&
            handoff.item.id == reported.id &&
            handoff.item.serverId == reported.serverId;
        final sameTitle = current != null &&
            reported.id == current.id &&
            reported.serverId == current.serverId;
        if (!sameTitle) _queuedControls.clear();
        final controls = isCastItem ? _castControls : _queuedControls;
        final version = isCastItem
            ? handoff
            : sameTitle ? (item: current, sourceId: _remoteSourceId) : null;
        final knownSource = version?.sourceId;
        final selected = hasSource ? sourceId : (replay ? null : knownSource);
        final switched = knownSource != null && selected?.toLowerCase() != knownSource.toLowerCase();
        if (switched) {
          controls[knownSource.toLowerCase()] = _sourceControls(version!.item.rawData);
        }
        // A growing recording can keep its stream ID while its duration
        // and track indexes change only on NowPlayingItem.
        final activeRecording = hasSource && version != null &&
            _canUseRecordingControls(version.item, reported, sourceId.toLowerCase());
        // The switch itself may repeat an old catalog entry for the outgoing
        // cut. Keep the player's last controls until a later poll changes them.
        if (version != null && controls.isNotEmpty) {
          for (final source in reported.mediaSources) {
            final id = source['Id']?.toString().toLowerCase();
            final saved = controls[id];
            if (saved == null || (id == knownSource?.toLowerCase() && !(replay && !hasSource))) continue;
            final previous = _sourceFields(version.item, id);
            _sourceControls(source).forEach((key, value) {
              if (!const DeepCollectionEquality().equals(value, previous[key])) {
                saved[key] = value;
              }
            });
          }
        }
        if (!sameTitle || changedVersion || replay) {
          // Invalidate open pickers on a real change. Learning the first
          // source ID for the current title keeps the same playback.
          _trackPlayback.value = Object();
          _clearPendingAudio();
          _remoteAudioStreamIndex = snapshot.audioStreamIndex;
          if (version != null) {
            // A poll for the outgoing title can precede the first source ID.
            // Resolve that ID against the original handoff, even after a detour.
            _remoteSourceId = selected;
            castItemNotifier.value = _itemForRemoteControls(
              version.item,
              selected,
              receiver: reported,
              confirmedControls: confirmedControls,
              firstSource: knownSource == null,
              activeRecording: activeRecording,
              // An unidentified replay owns its reported tracks and duration,
              // even if the previous playback also had no source ID.
              switched: switched || (replay && !hasSource),
              savedControls: switched ? controls[selected?.toLowerCase()] : null,
            );
          } else {
            _remoteSourceId = hasSource ? sourceId : null;
            castItemNotifier.value = _itemForRemoteControls(reported, sourceId);
          }
        } else {
          final firstSource = hasSource && _remoteSourceId == null;
          final replayControls = firstSource ? controls[sourceId.toLowerCase()] : null;
          if (hasSource) _remoteSourceId = sourceId;
          final alternate = _isAlternateCut(current, _remoteSourceId, reported);
          final additions = <String, dynamic>{
            ..._missingFields(current, reported),
            if (firstSource && !activeRecording && replayControls == null) ..._sourceControls(reported.rawData),
            // A partial catalog can repeat the default file's controls.
            // Use the receiver's confirmed fields until exact source data arrives.
            if (alternate && (firstSource || current.mediaStreams.isEmpty))
              'MediaStreams': confirmedControls['MediaStreams'] ?? const [],
            if (alternate && (firstSource || (current.runTimeTicks ?? 0) <= 0))
              'RunTimeTicks': confirmedControls['RunTimeTicks'],
            if (firstSource) ..._sourceFields(current, sourceId),
            // Before the replay's source ID arrived, the item could describe
            // the default file. Only confirmed updates can override another cut.
            ...?replayControls,
            if (replayControls != null && !alternate) ..._sourceControls(current.rawData),
            if (activeRecording || (replayControls != null && !alternate))
              ..._sourceControls(reported.rawData)
            else if (replayControls != null)
              ...confirmedControls,
            ..._sourceFields(reported, _remoteSourceId),
          };
          additions.removeWhere((key, value) =>
              const DeepCollectionEquality().equals(current.rawData[key], value));
          if (additions.isNotEmpty) {
            castItemNotifier.value = AggregatedItem(
              id: current.id,
              serverId: current.serverId,
              rawData: {...current.rawData, ...additions},
            );
          }
        }
        // Keep the resolved controls for a later queue return. A later poll
        // may contain no more than the title and source IDs.
        final resolved = castItemNotifier.value;
        if (knownSource == null && hasSource && resolved != null) {
          // A queued title can arrive with its first source ID or one poll before it.
          _rememberDefaultControls(version?.item ?? reported, resolved, sourceId, controls);
        }
        if (isCastItem && resolved != null &&
            (_remoteSourceId != knownSource || !identical(resolved, handoff.item))) {
          _castVersion = (item: resolved, sourceId: _remoteSourceId);
        }
      }
      remoteStateNotifier.value = snapshot.state;
      remotePositionNotifier.value = snapshot.positionTicks;
      remoteVolumeNotifier.value = snapshot.volume;
    } catch (_) {}
  }

  void _stopRemotePolling() {
    _remotePollTimer?.cancel();
    _remotePollTimer = null;
  }

  CastTargetKind? get activeKind => activeKindNotifier.value;

  void setActiveKind(CastTargetKind? kind) {
    activeKindNotifier.value = kind;
  }

  /// Streams cast targets as they are found, keeping the native scan running
  /// until the listener cancels. A single one-shot scan returns before mDNS
  /// (Cast) and SSDP (DLNA) renderers have answered, so discovery must stay
  /// open: this emits an initial snapshot from every provider, then forwards
  /// `deviceFound` events (via [_handleNativeEvent]) for as long as the picker
  /// is listening.
  Stream<CastTarget> discoverTargetsStreamed(AggregatedItem item) {
    late final StreamController<CastTarget> controller;
    final seen = <String>{};

    void emit(CastTarget target) {
      if (target.id.isEmpty) return;
      final key = '${target.kind.name}:${target.id}';
      if (seen.add(key) && !controller.isClosed) {
        controller.add(target);
      }
    }

    void start() {
      _discoverySink = emit;
      _nativeCast?.startGoogleCastDiscovery().catchError(
            (e, st) => _logger.w('Failed to start Google Cast discovery',
                error: e, stackTrace: st),
          );
      _nativeDlna?.startDlnaDiscovery().catchError(
            (e, st) =>
                _logger.w('Failed to start DLNA discovery', error: e, stackTrace: st),
          );

      for (final provider in _providers) {
        provider.discoverTargets(item).then((targets) {
          targets.forEach(emit);
        }).catchError((e, st) {
          _logger.w('Cast provider snapshot discovery failed',
              error: e, stackTrace: st);
        });
      }
    }

    void stop() {
      if (identical(_discoverySink, emit)) _discoverySink = null;
      _nativeCast?.stopGoogleCastDiscovery().catchError(
            (e, st) => _logger.w('Failed to stop Google Cast discovery',
                error: e, stackTrace: st),
          );
      _nativeDlna?.stopDlnaDiscovery().catchError(
            (e, st) =>
                _logger.w('Failed to stop DLNA discovery', error: e, stackTrace: st),
          );
    }

    controller = StreamController<CastTarget>(onListen: start, onCancel: stop);
    return controller.stream;
  }

  CastTarget _targetFromEvent(Map<String, dynamic> event, CastTargetKind kind) {
    return CastTarget(
      id: event['id']?.toString() ?? '',
      kind: kind,
      title: event['title']?.toString() ?? '',
      subtitle: event['subtitle']?.toString() ?? '',
    );
  }

  Map<String, dynamic> _missingFields(AggregatedItem item, AggregatedItem reported) {
    return {
      for (final e in reported.rawData.entries)
        if (e.value != null && item.rawData[e.key] == null) e.key: e.value,
      if ((item.runTimeTicks ?? 0) <= 0 && (reported.runTimeTicks ?? 0) > 0)
        'RunTimeTicks': reported.runTimeTicks,
      if (item.mediaStreams.isEmpty && reported.mediaStreams.isNotEmpty)
        'MediaStreams': reported.rawData['MediaStreams'],
      if (reported.mediaSources.isNotEmpty)
        'MediaSources': _mergedSources(item, reported),
    };
  }

  // Cache each cut independently. A later version switch may report only its ID.
  List<Map<String, dynamic>> _mergedSources(AggregatedItem item, AggregatedItem reported) {
    final sources = [...item.mediaSources];
    if (sources.isEmpty) return reported.mediaSources;
    for (final source in reported.mediaSources) {
      final id = source['Id']?.toString().toLowerCase();
      if (id == null || id.isEmpty) continue;
      final index = sources.indexWhere((s) => s['Id']?.toString().toLowerCase() == id);
      if (index < 0) {
        sources.add(source);
      } else {
        sources[index] = {...sources[index], ..._sourceControls(source)};
      }
    }
    return sources;
  }

  bool _canUseRecordingControls(AggregatedItem item, AggregatedItem reported, String sourceId) {
    bool recording(AggregatedItem entry) =>
        entry.rawData['Status'] == 'InProgress' || entry.type == 'Recording';
    if (!recording(item) && !recording(reported)) return false;
    bool active(Map<String, dynamic> source) => source['Id']?.toString().toLowerCase() == sourceId;
    // The playing item can describe a stream absent from the library, or
    // list only its ID. Fresh fields on the exact source still win.
    final listed = reported.mediaSources;
    final known = item.mediaSources;
    // The handoff can include both the library file and the active stream.
    // A growing recording may report later track changes only on NowPlayingItem.
    if (listed.isEmpty &&
        (item.rawData['Status'] == 'InProgress' || reported.rawData['Status'] == 'InProgress')) {
      return true;
    }
    final sources = listed.isEmpty ? known : listed;
    if (sources.length == 1 && active(sources.single)) return true;
    return !known.any(active) && !listed.any(active);
  }

  Map<String, dynamic> _sourceFields(AggregatedItem item, String? sourceId) {
    if (sourceId == null || sourceId.isEmpty) return const {};
    final id = sourceId.toLowerCase();
    final source = item.mediaSources
        .where((s) => s['Id']?.toString().toLowerCase() == id)
        .firstOrNull;
    return source == null ? const {} : _sourceControls(source);
  }

  bool _isAlternateCut(AggregatedItem item, String? sourceId, AggregatedItem? receiver) {
    if (sourceId == null || sourceId.isEmpty) return false;
    final first = item.mediaSources.firstOrNull ?? receiver?.mediaSources.firstOrNull;
    final defaultId = first?['Id']?.toString().toLowerCase();
    return defaultId != null && defaultId.isNotEmpty && defaultId != sourceId.toLowerCase();
  }

  Map<String, dynamic> _sourceControls(Map<String, dynamic> source) {
    final streams = source['MediaStreams'];
    final ticks = source['RunTimeTicks'];
    return {
      if (streams is List && streams.isNotEmpty) 'MediaStreams': streams,
      if (ticks is num && ticks > 0) 'RunTimeTicks': ticks.toInt(),
    };
  }

  // The mini player reads top-level fields. A player handoff can put the
  // original cut's tracks there, even if the receiver later changes cuts.
  AggregatedItem _itemForRemoteControls(
    AggregatedItem item,
    String? sourceId, {
    AggregatedItem? receiver,
    Map<String, dynamic> confirmedControls = const {},
    bool firstSource = false,
    bool activeRecording = false,
    bool switched = false,
    Map<String, dynamic>? savedControls,
  }) {
    if (receiver == null && (sourceId == null || sourceId.isEmpty)) return item;
    // On a same-cut queue return, the resolved top-level controls can be
    // newer than the original MediaSources. Only fresh receiver fields win.
    final fields = receiver == null || firstSource || switched
        ? _sourceFields(item, sourceId)
        : const <String, dynamic>{};
    final alternate = _isAlternateCut(item, sourceId, receiver);
    if (receiver == null && fields.isEmpty && !alternate) return item;
    final base = switched && receiver != null ? receiver : item;
    return AggregatedItem(
      id: item.id,
      serverId: item.serverId,
      rawData: {
        ...base.rawData,
        if (switched)
          for (final key in const ['Name', 'Type', 'MediaType', 'Status'])
            if (base.rawData[key] == null && item.rawData[key] != null)
              key: item.rawData[key],
        if (!switched && receiver != null) ..._missingFields(item, receiver),
        if (switched && receiver != null && item.mediaSources.isNotEmpty)
          'MediaSources': _mergedSources(item, receiver),
        if (firstSource && !activeRecording && sourceId != null && receiver != null)
          ..._sourceControls(receiver.rawData),
        if (alternate && (receiver == null || firstSource || switched || item.mediaStreams.isEmpty))
          'MediaStreams': confirmedControls['MediaStreams'] ?? const [],
        if (alternate && (receiver == null || firstSource || switched || (item.runTimeTicks ?? 0) <= 0))
          'RunTimeTicks': confirmedControls['RunTimeTicks'],
        ...fields,
        // The last active controls outrank older entries in the version list.
        // Fresh fields for this exact source still take precedence.
        ...?savedControls,
        if (activeRecording && receiver != null) ..._sourceControls(receiver.rawData),
        if (receiver != null) ..._sourceFields(receiver, sourceId),
      },
    );
  }

  void _rememberDefaultControls(
    AggregatedItem item,
    AggregatedItem controls,
    String? sourceId,
    Map<String, Map<String, dynamic>> cache,
  ) {
    // The library can put the default cut's controls only on the item.
    // Save fields displaced by the alternate cut, without copying the
    // active player's own metadata onto a different version.
    final first = item.mediaSources.firstOrNull;
    final defaultId = first?['Id']?.toString().toLowerCase();
    if (first != null && defaultId != null && defaultId.isNotEmpty &&
        sourceId != null && defaultId != sourceId.toLowerCase() && !cache.containsKey(defaultId)) {
      final listed = _sourceControls(first);
      // Two encodes can have identical runtimes or tracks. If the alternate
      // supplies its own field, equality doesn't mean it inherited the default.
      final alternate = _sourceFields(controls, sourceId);
      final displaced = _sourceControls(item.rawData)
        ..removeWhere((key, value) {
          if (listed.containsKey(key)) return true;
          if (alternate.containsKey(key)) return false;
          return const DeepCollectionEquality().equals(value, controls.rawData[key]);
        });
      if (displaced.isNotEmpty) cache[defaultId] = displaced;
    }
  }

  Future<void> playToTarget(
    CastTarget target, {
    required AggregatedItem item,
    Map<String, dynamic> playerControls = const {},
    List<AggregatedItem>? queueItems,
    int? startPositionTicks,
    String? mediaSourceId,
    int? audioStreamIndex,
    int? subtitleStreamIndex,
  }) async {
    final provider = _providers.firstWhere(
      (p) => p.supportedKinds.contains(target.kind),
      orElse: () => throw StateError('No cast provider found for target'),
    );
    castDiag(
      'playToTarget ${target.kind.name} "${target.title}" item=${item.id} '
      'audio=$audioStreamIndex subtitle=$subtitleStreamIndex '
      'source=$mediaSourceId',
    );
    await provider.playToTarget(
      target,
      item: item,
      queueItems: queueItems,
      startPositionTicks: startPositionTicks,
      mediaSourceId: mediaSourceId,
      audioStreamIndex: audioStreamIndex,
      subtitleStreamIndex: subtitleStreamIndex,
    );

    _castSessionId++;
    _appliedPollSeq = 0;
    activeTargetNotifier.value = target;
    _trackPlayback.value = Object();
    _receiverActive = false;
    _positionPollFailed = false;
    _remoteSourceId = mediaSourceId == null || mediaSourceId.isEmpty ? null : mediaSourceId;
    _remoteAudioStreamIndex = null;
    _clearPendingAudio();
    // Temporary recording metadata belongs to the phone controls only.
    // The provider resolves versions against the original library sources.
    final controls = _itemForRemoteControls(item, mediaSourceId, confirmedControls: playerControls);
    _castControls.clear();
    _queuedControls.clear();
    _rememberDefaultControls(item, controls, _remoteSourceId, _castControls);
    // Next Up can hand off just the title. Bind its cut on first confirmation.
    _castVersion = (item: controls, sourceId: _remoteSourceId);
    castItemNotifier.value = controls;
    activeKindNotifier.value = target.kind;
    remoteStateNotifier.value = null;
    remotePositionNotifier.value = startPositionTicks ?? 0;
    remoteVolumeNotifier.value = null;
    remoteErrorNotifier.value = null;
    _startRemotePolling(target.kind);

    final playback = provider is CastServerPlaybackSource
        ? (provider as CastServerPlaybackSource).takeServerPlayback()
        : null;
    if (playback == null) {
      unawaited(sessionReporter.end());
    } else {
      unawaited(
        sessionReporter.begin(
          service: playback.service,
          item: playback.item,
          resolution: playback.resolution,
          currentResolution: playback.currentResolution,
          replacing: playback.replacing,
          positionsOnMediaTimeline: playback.positionsOnMediaTimeline,
        ),
      );
    }
  }

  void _clearPendingAudio() {
    _pendingAudio?.timeout.cancel();
    _pendingAudio = null;
  }

  void _forgetUnconfirmedAudio() {
    // The last poll may predate a successful switch, even if a later send failed.
    _remoteAudioStreamIndex = null;
    _clearPendingAudio();
  }

  // The receiver can report the old track while it opens a replacement stream.
  // Suppress only repeats of the latest pick, for at most two polling intervals.
  Future<void> selectRemoteAudio(int index, Future<void> Function() send) async {
    if ((_pendingAudio?.index ?? _remoteAudioStreamIndex) == index) return;
    _clearPendingAudio();
    _ignoreAudioThroughPoll = _nextPollSeq;
    final timeout = Timer(_remotePollInterval * 2, _forgetUnconfirmedAudio);
    _pendingAudio = (index: index, timeout: timeout);
    try {
      await send();
    } catch (_) {
      if (_pendingAudio?.timeout == timeout) _forgetUnconfirmedAudio();
      rethrow;
    }
  }

  Future<void> play(CastTargetKind kind) async {
    final sessionId = _castSessionId;
    final provider = _controlProviderForKind(kind);
    await provider.play(kind);
    if (sessionId == _castSessionId && activeKindNotifier.value == kind) {
      _appliedPollSeq = _nextPollSeq;
      remoteStateNotifier.value = 'playing';
    }
  }

  Future<void> pause(CastTargetKind kind) async {
    final sessionId = _castSessionId;
    final provider = _controlProviderForKind(kind);
    await provider.pause(kind);
    if (sessionId == _castSessionId && activeKindNotifier.value == kind) {
      _appliedPollSeq = _nextPollSeq;
      remoteStateNotifier.value = 'paused';
    }
  }

  Future<void> seek(CastTargetKind kind, {required int positionTicks}) async {
    final sessionId = _castSessionId;
    final provider = _controlProviderForKind(kind);
    await provider.seek(kind, positionTicks: positionTicks);
    if (sessionId == _castSessionId && activeKindNotifier.value == kind) {
      _appliedPollSeq = _nextPollSeq;
      remotePositionNotifier.value = positionTicks;
    }
  }

  Future<void> nextTrack(CastTargetKind kind) async {
    final provider = _trackSkipProviderForKind(kind);
    if (provider == null) return;
    await provider.nextTrack(kind);
    final pollable = _pollableForKind(kind);
    if (pollable != null) unawaited(_pollRemoteState(kind, pollable));
  }

  Future<void> previousTrack(CastTargetKind kind) async {
    final provider = _trackSkipProviderForKind(kind);
    if (provider == null) return;
    await provider.previousTrack(kind);
    final pollable = _pollableForKind(kind);
    if (pollable != null) unawaited(_pollRemoteState(kind, pollable));
  }

  Future<void> stop(CastTargetKind kind) async {
    final provider = _controlProviderForKind(kind);
    await provider.stop(kind);
    if (activeKindNotifier.value == kind) {
      _castSessionId++;
      _appliedPollSeq = 0;
      unawaited(sessionReporter.end());
      _stopRemotePolling();
      activeKindNotifier.value = null;
      activeTargetNotifier.value = null;
      _castControls.clear();
      _queuedControls.clear();
      _castVersion = null;
      _remoteSourceId = null;
      _remoteAudioStreamIndex = null;
      _clearPendingAudio();
      _trackPlayback.value = null;
      castItemNotifier.value = null;
      remoteStateNotifier.value = null;
      remotePositionNotifier.value = 0;
      remoteVolumeNotifier.value = null;
    }
  }

  Future<double?> getVolume(CastTargetKind kind) async {
    final provider = _controlProviderForKind(kind);
    return provider.getVolume(kind);
  }

  Future<void> setVolume(CastTargetKind kind, {required double volume}) async {
    final provider = _controlProviderForKind(kind);
    await provider.setVolume(kind, volume: volume);
  }

  CastTrackSkipControls? _trackSkipProviderForKind(CastTargetKind kind) {
    try {
      final Object provider = _controlProviderForKind(kind);
      return provider is CastTrackSkipControls ? provider : null;
    } on UnsupportedError {
      return null;
    }
  }

  CastTransportControls _controlProviderForKind(CastTargetKind kind) {
    final provider = _providers.whereType<CastTransportControls>().firstWhere(
      (p) => p.controllableKinds.contains(kind),
      orElse: () => throw UnsupportedError('No transport controls for cast kind: $kind'),
    );

    return provider;
  }

  Future<void> dispose() async {
    _clearPendingAudio();
    await sessionReporter.end();
    _stopRemotePolling();
    for (final subscription in _nativeEventSubscriptions) {
      await subscription.cancel();
    }
    _nativeEventSubscriptions.clear();
    activeKindNotifier.dispose();
    activeTargetNotifier.dispose();
    _trackPlayback.dispose();
    castItemNotifier.dispose();
    remoteStateNotifier.dispose();
    remotePositionNotifier.dispose();
    remoteVolumeNotifier.dispose();
    remoteErrorNotifier.dispose();
  }
}

/// Whether [cast]'s receiver reports playing, buffering included.
bool castReportsPlaying(CastService cast) =>
    switch (cast.remoteStateNotifier.value) {
      'playing' || 'buffering' => true,
      _ => false,
    };

/// Sends a player's transport [action] to [cast]'s receiver through [run],
/// which reports a failed command. Stop isn't handled here, so the player
/// stops and ends the cast itself.
Future<bool> runCastTransport(
  CastService cast,
  TransportAction action,
  Future<void> Function(Future<void> Function(CastTargetKind kind)) run, {
  Duration? position,
}) async {
  switch (action) {
    case TransportAction.resume:
      await run(cast.play);
    case TransportAction.pause:
      await run(cast.pause);
    case TransportAction.seek:
      await run(
        (k) => cast.seek(k, positionTicks: position!.inMicroseconds * 10),
      );
    case TransportAction.next || TransportAction.nextAsFinished:
      await run(cast.nextTrack);
    case TransportAction.previous:
      await run(cast.previousTrack);
    case TransportAction.stop:
      return false;
  }
  return true;
}
