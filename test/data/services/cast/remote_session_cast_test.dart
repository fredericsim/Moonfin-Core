import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get_it/get_it.dart';
import 'package:moonfin/data/models/aggregated_item.dart';
import 'package:moonfin/data/services/cast/cast_provider.dart';
import 'package:moonfin/data/services/cast/cast_service.dart';
import 'package:moonfin/data/services/cast/cast_target.dart';
import 'package:moonfin/data/services/cast/cast_transport_controls.dart';
import 'package:moonfin/data/services/cast/remote_session_cast_provider.dart';
import 'package:moonfin/data/services/media_server_client_factory.dart';
import 'package:moonfin/l10n/app_localizations.dart';
import 'package:moonfin/ui/widgets/cast_mini_player.dart';
import 'package:playback_core/playback_core.dart' show TransportAction;
import 'package:server_core/server_core.dart';

class _FakeSessionApi extends Fake implements SessionApi {
  final playStateCommands = <String>[];
  final generalCommands = <Map<String, String>>[];
  final audioSelections = <int?>[];
  final subtitleSelections = <int?>[];
  final sourceSelections = <String?>[];
  List<Map<String, dynamic>> sessions = const [];

  @override
  Future<List<Map<String, dynamic>>> getSessions({
    String? controllableByUserId,
    int? activeWithinSeconds,
  }) async => sessions;

  @override
  Future<void> sendGeneralCommand(
    String sessionId,
    String commandName, {
    Map<String, String>? arguments,
  }) async {
    generalCommands.add({'Session': sessionId, 'Name': commandName, ...?arguments});
  }

  @override
  Future<void> sendPlayCommand(
    String sessionId, {
    required String playCommand,
    required List<String> itemIds,
    int? startPositionTicks,
    String? mediaSourceId,
    int? audioStreamIndex,
    int? subtitleStreamIndex,
    int? startIndex,
  }) async {
    audioSelections.add(audioStreamIndex);
    subtitleSelections.add(subtitleStreamIndex);
    sourceSelections.add(mediaSourceId);
  }

  @override
  Future<void> sendPlayStateCommand(
    String sessionId,
    String command, {
    int? seekPositionTicks,
  }) async {
    playStateCommands.add('$sessionId:$command');
  }
}

class _FakeClient extends Fake implements MediaServerClient {
  @override
  final SessionApi sessionApi;

  @override
  DeviceInfo get deviceInfo => const DeviceInfo(id: 'phone', name: 'Phone', appName: 'Moonfin', appVersion: 'test');

  _FakeClient(this.sessionApi);
}

class _FakeClientFactory extends Fake implements MediaServerClientFactory {
  final MediaServerClient client;

  _FakeClientFactory(this.client);

  @override
  MediaServerClient? getClientIfExists(String serverId) => client;
}

class _FakeRemoteProvider
    implements
        CastProvider,
        CastTransportControls,
        CastTrackSkipControls,
        PollableRemoteState {
  final commands = <String>[];
  RemotePlaybackSnapshot? snapshot;
  Future<RemotePlaybackSnapshot?> Function()? onFetchSnapshot;
  Future<void> Function()? onPause;

  @override
  Set<CastTargetKind> get supportedKinds => {CastTargetKind.jellyfinSession};

  @override
  Set<CastTargetKind> get controllableKinds => {CastTargetKind.jellyfinSession};

  @override
  Future<List<CastTarget>> discoverTargets(AggregatedItem item) async => const [];

  @override
  Future<void> playToTarget(
    CastTarget target, {
    required AggregatedItem item,
    List<AggregatedItem>? queueItems,
    int? startPositionTicks,
    String? mediaSourceId,
    int? audioStreamIndex,
    int? subtitleStreamIndex,
  }) async {
    commands.add('playToTarget:${item.id}');
  }

  @override
  Future<void> play(CastTargetKind kind) async => commands.add('play');

  @override
  Future<void> pause(CastTargetKind kind) async {
    commands.add('pause');
    if (onPause != null) await onPause!();
  }

  @override
  Future<void> seek(CastTargetKind kind, {required int positionTicks}) async =>
      commands.add('seek:$positionTicks');

  @override
  Future<void> stop(CastTargetKind kind) async => commands.add('stop');

  @override
  Future<void> nextTrack(CastTargetKind kind) async =>
      commands.add('nextTrack');

  @override
  Future<void> previousTrack(CastTargetKind kind) async =>
      commands.add('previousTrack');

  @override
  Future<double?> getVolume(CastTargetKind kind) async => null;

  @override
  Future<void> setVolume(CastTargetKind kind, {required double volume}) async {}

  @override
  Future<RemotePlaybackSnapshot?> fetchRemoteSnapshot(
    CastTargetKind kind,
  ) async => onFetchSnapshot != null ? onFetchSnapshot!() : snapshot;
}

class _NoSkipProvider implements CastProvider, CastTransportControls {
  @override
  Set<CastTargetKind> get supportedKinds => {CastTargetKind.googleCast};

  @override
  Set<CastTargetKind> get controllableKinds => {CastTargetKind.googleCast};

  @override
  Future<List<CastTarget>> discoverTargets(AggregatedItem item) async => const [];

  @override
  Future<void> playToTarget(
    CastTarget target, {
    required AggregatedItem item,
    List<AggregatedItem>? queueItems,
    int? startPositionTicks,
    String? mediaSourceId,
    int? audioStreamIndex,
    int? subtitleStreamIndex,
  }) async {}

  @override
  Future<void> play(CastTargetKind kind) async {}

  @override
  Future<void> pause(CastTargetKind kind) async {}

  @override
  Future<void> seek(CastTargetKind kind, {required int positionTicks}) async {}

  @override
  Future<void> stop(CastTargetKind kind) async {}

  @override
  Future<double?> getVolume(CastTargetKind kind) async => null;

  @override
  Future<void> setVolume(CastTargetKind kind, {required double volume}) async {}
}

void main() {
  const target = CastTarget(
    id: 'tv-session-1',
    kind: CastTargetKind.jellyfinSession,
    title: 'Living Room TV',
    subtitle: 'Moonfin for webOS',
  );

  final track1 = AggregatedItem(
    id: 'track-1',
    serverId: 'srv-1',
    rawData: const {
      'Id': 'track-1',
      'Name': 'Money',
      'Type': 'Audio',
      'RunTimeTicks': 3890000000,
      'MediaStreams': [
        {'Type': 'Audio', 'Codec': 'flac'},
      ],
    },
  );

  final track2 = AggregatedItem(
    id: 'track-2',
    serverId: 'srv-1',
    rawData: const {
      'Id': 'track-2',
      'Name': 'Us and Them',
      'Type': 'Audio',
      'RunTimeTicks': 4690000000,
    },
  );

  final video = AggregatedItem(
    id: 'movie-1',
    serverId: 'srv-1',
    rawData: const {
      'Id': 'movie-1',
      'Name': 'The Matrix',
      'Type': 'Movie',
      'RunTimeTicks': 81600000000,
    },
  );

  const versionedMovie = AggregatedItem(
    id: 'movie-1',
    serverId: 'srv-1',
    rawData: {
      'Name': 'The Matrix',
      'RunTimeTicks': 1200000000,
      'MediaStreams': [
        {'Type': 'Audio', 'Index': 1},
      ],
      'MediaSources': [
        {'Id': 'default'},
        {
          'Id': 'extended',
          'RunTimeTicks': 1800000000,
          'MediaStreams': [
            {'Type': 'Audio', 'Index': 3},
            {'Type': 'Subtitle', 'Index': 7},
          ],
        },
      ],
    },
  );

  const pickerMovie = AggregatedItem(
    id: 'movie-1',
    serverId: 'srv-1',
    rawData: {
      'Type': 'Movie',
      'RunTimeTicks': 1800000000,
      'MediaStreams': [
        {'Type': 'Audio', 'Index': 1, 'DisplayTitle': 'English'},
        {'Type': 'Audio', 'Index': 3, 'DisplayTitle': 'French'},
        {'Type': 'Subtitle', 'Index': 7, 'DisplayTitle': 'Spanish'},
      ],
    },
  );

  Future<void> mountMiniPlayer(WidgetTester tester, CastService service, _FakeSessionApi api) async {
    GetIt.instance.pushNewScope();
    addTearDown(GetIt.instance.popScope);
    GetIt.instance.registerSingleton<CastService>(service);
    GetIt.instance.registerSingleton<MediaServerClientFactory>(
      _FakeClientFactory(_FakeClient(api)),
    );
    await tester.pumpWidget(const MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      home: Scaffold(body: CastMiniPlayer()),
    ));
  }

  test('session discovery respects advertised media types for music, audiobooks and movies', () async {
    final api = _FakeSessionApi()
      ..sessions = const [
        {'Id': 'tv', 'SupportsMediaControl': true, 'PlayableMediaTypes': ['Video']},
        {'Id': 'speaker', 'PlayableMediaTypes': ['Audio']},
        {'Id': 'both', 'PlayableMediaTypes': ['audio', 'video']},
        {'Id': 'legacy'},
        {'Id': 'empty', 'PlayableMediaTypes': []},
      ];
    final provider = RemoteSessionCastProvider(_FakeClientFactory(_FakeClient(api)));
    const book = AggregatedItem(id: 'book', serverId: 'srv-1', rawData: {'Type': 'AudioBook'});
    for (final item in [track1, book, video]) {
      final targets = await provider.discoverTargets(item);
      expect(targets.map((t) => t.id), [item == video ? 'tv' : 'speaker', 'both', 'legacy', 'empty']);
    }
  });

  for (final nested in [false, true]) {
    testWidgets('TV track controls avoid stale PlayNow positions after a failed poll (nested $nested)', (tester) async {
      const commands = ['SetAudioStreamIndex', 'SetSubtitleStreamIndex'];
      final api = _FakeSessionApi()
        ..sessions = [
          {
            'Id': 'receiver', 'Client': 'Moonfin TV',
            if (nested) 'Capabilities': {'SupportedCommands': commands} else 'SupportedCommands': commands,
          },
        ];
      final discovery = RemoteSessionCastProvider(_FakeClientFactory(_FakeClient(api)));
      final receiver = (await discovery.discoverTargets(pickerMovie)).single;
      final provider = _FakeRemoteProvider()
        ..snapshot = const RemotePlaybackSnapshot(
          item: pickerMovie, mediaSourceId: 'cut', positionTicks: 200000000, state: 'paused',
        );
      final service = CastService([provider]);
      await service.playToTarget(receiver, item: pickerMovie);
      await mountMiniPlayer(tester, service, api);
      provider.snapshot = null;
      await tester.pump(const Duration(seconds: 15));
      expect(service.remotePositionNotifier.value, 200000000);
      for (final audio in [true, false]) {
        await tester.tap(find.byIcon(audio ? Icons.audiotrack_outlined : Icons.subtitles_outlined));
        await tester.pumpAndSettle();
        await tester.tap(find.text(audio ? 'French' : 'Spanish'));
        await tester.pumpAndSettle();
      }
      expect(api.audioSelections, isEmpty);
      expect(api.generalCommands, [
        for (final command in commands)
          {
            'Session': 'receiver', 'Name': command, 'ItemId': pickerMovie.id,
            'MediaSourceId': 'cut', 'Index': command == commands.first ? '3' : '7',
          },
      ]);
      await tester.pumpWidget(const SizedBox.shrink());
      service.dispose();
    });
  }

  testWidgets('legacy TV waits for a successful position poll before sending a track edit', (tester) async {
    final api = _FakeSessionApi()
      ..sessions = const [{'Id': 'receiver', 'Client': 'Moonfin TV'}];
    final discovery = RemoteSessionCastProvider(_FakeClientFactory(_FakeClient(api)));
    final receiver = (await discovery.discoverTargets(pickerMovie)).single;
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(item: pickerMovie, positionTicks: 200000000);
    final service = CastService([provider]);
    await service.playToTarget(receiver, item: pickerMovie);
    await mountMiniPlayer(tester, service, api);
    for (final recovered in [false, true]) {
      provider.snapshot = recovered
          ? const RemotePlaybackSnapshot(item: pickerMovie, positionTicks: 910000000)
          : null;
      await tester.pump(const Duration(seconds: 5));
      await tester.tap(find.byIcon(Icons.audiotrack_outlined));
      await tester.pumpAndSettle();
      await tester.tap(find.text('French'));
      await tester.pumpAndSettle();
      expect(api.audioSelections, recovered ? [3] : isEmpty);
      if (!recovered) expect(find.byType(SnackBar), findsOneWidget);
    }
    await tester.pumpWidget(const SizedBox.shrink());
    service.dispose();
  });

  for (final client in ['Moonfin', 'Moonfin TV', 'Moonfin TV Browser']) {
    testWidgets('mini-player track commands respect the active cut on $client', (tester) async {
      final api = _FakeSessionApi()
        ..sessions = [
          {'Id': 'receiver', 'Client': client, 'NowPlayingItem': pickerMovie.rawData},
        ];
      final discovery = RemoteSessionCastProvider(_FakeClientFactory(_FakeClient(api)));
      final receiver = (await discovery.discoverTargets(pickerMovie)).single;
      final service = CastService([
        _FakeRemoteProvider()..snapshot = const RemotePlaybackSnapshot(item: pickerMovie),
      ]);
      await service.playToTarget(receiver, item: pickerMovie, mediaSourceId: 'Extended-Cut');
      await mountMiniPlayer(tester, service, api);
      for (final audio in [true, false]) {
        await tester.tap(find.byIcon(audio ? Icons.audiotrack_outlined : Icons.subtitles_outlined));
        await tester.pumpAndSettle();
        await tester.tap(find.text(audio ? 'French' : 'Spanish'));
        await tester.pumpAndSettle();
      }
      expect(api.audioSelections, [3, null]);
      expect(api.subtitleSelections, [null, 7]);
      final source = client == 'Moonfin' ? 'Extended-Cut' : null;
      expect(api.sourceSelections, [source, source]);
      await tester.pumpWidget(const SizedBox.shrink());
      service.dispose();
    });
  }

  for (final choice in [
    'audio',
    'subtitle',
    'added bitrate',
    'subtitle metadata',
    'replaced track',
    'commentary',
    'different cut',
    'alternate without tracks',
    'unlisted alternate',
  ]) {
    testWidgets('first source confirmation with an open track picker ($choice)', (tester) async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      final api = _FakeSessionApi();
      await service.playToTarget(target, item: pickerMovie);
      await mountMiniPlayer(tester, service, api);
      final audio = choice != 'subtitle' && choice != 'subtitle metadata';
      await tester.tap(find.byIcon(audio ? Icons.audiotrack_outlined : Icons.subtitles_outlined));
      await tester.pumpAndSettle();
      provider.snapshot = RemotePlaybackSnapshot(
        item: AggregatedItem(
          id: pickerMovie.id,
          serverId: pickerMovie.serverId,
          rawData: {
            if (choice == 'unlisted alternate')
              'MediaSources': [{'Id': 'default'}]
            else if (choice == 'alternate without tracks')
              'MediaSources': [{'Id': 'default'}, {'Id': 'extended'}]
            else if (choice != 'different cut' && choice != 'subtitle')
              'MediaSources': [
                {
                  'Id': 'default',
                  'MediaStreams': [
                    if (audio)
                      {
                        'Type': 'Audio',
                        'Index': 3,
                        'DisplayTitle': choice == 'replaced track' ? 'German' : 'French',
                        if (choice == 'added bitrate') 'BitRate': 384000,
                        if (choice == 'commentary') 'IsCommentary': true,
                      }
                    else
                      {'Type': 'Subtitle', 'Index': 7, 'DisplayTitle': 'Spanish', 'IsDefault': true},
                  ],
                },
              ],
          },
        ),
        mediaSourceId: choice.contains('alternate') ? 'extended' : 'default',
      );
      await tester.pump(const Duration(seconds: 5));
      if (choice == 'different cut') {
        provider.snapshot = const RemotePlaybackSnapshot(item: pickerMovie, mediaSourceId: 'extended');
        await tester.pump(const Duration(seconds: 5));
      }
      // A cut without a duration shows an indeterminate progress bar. Wait
      // for the poll and picker action, not for that animation to finish.
      await tester.pump();
      if (choice.contains('alternate')) expect(find.byType(Slider), findsNothing);
      await tester.tap(find.text(audio ? 'French' : 'Spanish'));
      await tester.pump();
      if (choice == 'audio' || choice == 'added bitrate') {
        expect(api.audioSelections, [3]);
        expect(api.sourceSelections, ['default']);
      } else if (!audio) {
        expect(api.subtitleSelections, [7]);
        expect(api.sourceSelections, ['default']);
      } else {
        expect(api.audioSelections, isEmpty);
      }
      await tester.pumpWidget(const SizedBox.shrink());
      service.dispose();
    });
  }

  for (final change in ['title', 'source', 'receiver']) {
    testWidgets('an open track picker ignores a tap after changing $change', (tester) async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      final api = _FakeSessionApi();
      await service.playToTarget(target, item: pickerMovie, mediaSourceId: 'default');
      await mountMiniPlayer(tester, service, api);
      final audio = change != 'source';
      await tester.tap(find.byIcon(audio ? Icons.audiotrack_outlined : Icons.subtitles_outlined));
      await tester.pumpAndSettle();
      if (change == 'receiver') {
        const other = CastTarget(id: 'tv-2', kind: CastTargetKind.jellyfinSession, title: 'Kitchen');
        await service.playToTarget(other, item: pickerMovie, mediaSourceId: 'default');
      } else {
        provider.snapshot = RemotePlaybackSnapshot(
          item: change == 'title' ? track1 : pickerMovie,
          mediaSourceId: change == 'source' ? 'extended' : 'default',
          positionTicks: 52000000,
        );
        await tester.pump(const Duration(seconds: 5));
      }
      await tester.pumpAndSettle();
      await tester.tap(find.text(audio ? 'French' : 'Spanish'));
      await tester.pumpAndSettle();
      expect(api.audioSelections, isEmpty);
      var sent = false;
      await service.selectRemoteAudio(3, () async { sent = true; });
      expect(sent, isTrue);
      await tester.pumpWidget(const SizedBox.shrink());
      service.dispose();
    });
  }

  testWidgets('track buttons hide on idle until the receiver identifies the replay', (tester) async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    await service.playToTarget(target, item: pickerMovie);
    await mountMiniPlayer(tester, service, _FakeSessionApi());

    void expectButtons(bool visible) {
      final count = visible ? findsOneWidget : findsNothing;
      expect(find.byIcon(Icons.audiotrack_outlined), count);
      expect(find.byIcon(Icons.subtitles_outlined), count);
      expect(find.byIcon(Icons.stop_rounded), findsOneWidget);
    }

    Future<void> poll(RemotePlaybackSnapshot snapshot) async {
      provider.snapshot = snapshot;
      await tester.pump(const Duration(seconds: 5));
      await tester.pump();
    }

    expectButtons(true);
    await poll(RemotePlaybackSnapshot(item: pickerMovie));
    await poll(const RemotePlaybackSnapshot());
    expectButtons(false);
    await poll(const RemotePlaybackSnapshot(state: 'playing'));
    expectButtons(false);
    await poll(RemotePlaybackSnapshot(item: pickerMovie, state: 'playing'));
    expectButtons(true);
    await tester.pumpWidget(const SizedBox.shrink());
    await service.dispose();
  });

  for (final state in ['playing', 'paused', 'starting', 'starting with Pause']) {
    final starting = state.startsWith('starting');
    testWidgets('an empty poll while $state ${starting ? 'keeps' : 'invalidates'} the open picker', (tester) async {
      final provider = _FakeRemoteProvider();
      if (!starting) {
        provider.snapshot = RemotePlaybackSnapshot(
          item: pickerMovie,
          state: state,
          positionTicks: 200000000,
          mediaSourceId: 'default',
        );
      }
      final service = CastService([provider]);
      final api = _FakeSessionApi();
      await service.playToTarget(target, item: pickerMovie, mediaSourceId: 'default');
      await mountMiniPlayer(tester, service, api);
      await tester.tap(find.byIcon(Icons.audiotrack_outlined));
      await tester.pumpAndSettle();
      if (state == 'starting with Pause') await service.pause(target.kind);
      provider.snapshot = const RemotePlaybackSnapshot();
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 11));
      await tester.tap(find.text('French'));
      await tester.pumpAndSettle();
      expect(api.audioSelections, starting ? [3] : isEmpty);
      await tester.pumpWidget(const SizedBox.shrink());
      service.dispose();
    });
  }

  for (final (update, audio, duration) in [
    ('cached', 3, 1800000000),
    ('first poll', 9, 2400000000),
    ('confirmation', 9, 2400000000),
    ('exact source', 5, 2400000000),
    ('early source', 5, 1800000000),
  ]) {
    test('late replay source confirmation uses $update controls', () async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      addTearDown(service.dispose);
      const handoff = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {
        'RunTimeTicks': 1800000000,
        'MediaStreams': [{'Type': 'Audio', 'Index': 3}],
      });
      const sparse = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {});
      await service.playToTarget(target, item: handoff, mediaSourceId: 'extended');
      Future<void> poll(RemotePlaybackSnapshot snapshot) async {
        provider.snapshot = snapshot;
        await service.nextTrack(target.kind);
        await Future<void>.delayed(Duration.zero);
      }

      await poll(const RemotePlaybackSnapshot(item: sparse, mediaSourceId: 'extended'));
      await poll(const RemotePlaybackSnapshot());
      const updated = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {
        'RunTimeTicks': 2400000000,
        'MediaStreams': [{'Type': 'Audio', 'Index': 9}],
      });
      const exact = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {
        'MediaSources': [
          {'Id': 'extended', 'MediaStreams': [{'Type': 'Audio', 'Index': 5}]},
        ],
      });
      final first = switch (update) {
        'first poll' || 'exact source' => updated,
        'early source' => exact,
        _ => sparse,
      };
      await poll(RemotePlaybackSnapshot(item: first, state: 'playing'));
      if (first == sparse) expect(service.castItemNotifier.value!.mediaStreams, isEmpty);
      final confirmation = switch (update) {
        'exact source' => exact,
        'confirmation' => updated,
        _ => sparse,
      };
      await poll(RemotePlaybackSnapshot(item: confirmation, mediaSourceId: 'EXTENDED'));
      final replay = service.castItemNotifier.value!;
      expect(replay.mediaStreams.single['Index'], audio);
      expect(replay.runTimeTicks, duration);
    });
  }

  for (final catalogAt in ['replay', 'confirmation', 'both']) {
    test('late replay source confirmation ignores default cut metadata at $catalogAt', () async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      addTearDown(service.dispose);
      await service.playToTarget(target, item: versionedMovie, mediaSourceId: 'extended');
      Future<void> poll(RemotePlaybackSnapshot snapshot) async {
        provider.snapshot = snapshot;
        await service.nextTrack(target.kind);
        await Future<void>.delayed(Duration.zero);
      }

      const sparse = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {});
      final catalog = AggregatedItem(id: sparse.id, serverId: sparse.serverId, rawData: {
        ...versionedMovie.rawData,
        'MediaSources': [{'Id': 'default'}, {'Id': 'extended'}],
      });
      await poll(const RemotePlaybackSnapshot(item: sparse, mediaSourceId: 'extended'));
      await poll(const RemotePlaybackSnapshot());
      await poll(RemotePlaybackSnapshot(item: catalogAt == 'confirmation' ? sparse : catalog));
      await poll(RemotePlaybackSnapshot(
        item: catalogAt == 'replay' ? sparse : catalog,
        mediaSourceId: 'EXTENDED',
      ));
      final replay = service.castItemNotifier.value!;
      expect(replay.mediaStreams.map((stream) => stream['Index']), [3, 7]);
      expect(replay.runTimeTicks, 1800000000);
      await poll(const RemotePlaybackSnapshot(item: sparse, mediaSourceId: 'default'));
      expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 1);
      expect(service.castItemNotifier.value!.runTimeTicks, versionedMovie.runTimeTicks);
    });
  }

  for (final stateOnly in [false, true]) {
    test('replay without a source ID refreshes controls after idle (state-only poll: $stateOnly)', () async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      addTearDown(service.dispose);
      await service.playToTarget(target, item: versionedMovie, mediaSourceId: 'extended');
      Future<void> poll(RemotePlaybackSnapshot snapshot) async {
        provider.snapshot = snapshot;
        await service.nextTrack(target.kind);
        await Future<void>.delayed(Duration.zero);
      }

      await poll(const RemotePlaybackSnapshot(item: versionedMovie, mediaSourceId: 'extended'));
      final original = service.remoteTrackContext;
      expect(service.castItemNotifier.value!.mediaStreams.map((s) => s['Index']), [3, 7]);
      await poll(const RemotePlaybackSnapshot());
      if (stateOnly) await poll(const RemotePlaybackSnapshot(state: 'playing'));
      expect(service.remoteTrackContext, isNull);

      await poll(const RemotePlaybackSnapshot(
        item: AggregatedItem(
          id: 'movie-1',
          serverId: 'srv-1',
          rawData: {
            'RunTimeTicks': 1200000000,
            'MediaStreams': [{'Type': 'Audio', 'Index': 1}],
          },
        ),
        state: 'playing',
        audioStreamIndex: 1,
      ));
      expect(service.remoteTrackContext, isNotNull);
      expect(service.remoteTrackContext, isNot(same(original)));
      final replay = service.castItemNotifier.value!;
      expect(replay.mediaStreams.map((s) => s['Index']), [1]);
      expect(replay.runTimeTicks, 1200000000);
      expect(service.remoteAudioStreamIndex, 1);
    });
  }

  test('a source-only audio update keeps the title type but clears old controls', () async {
    const audio = AggregatedItem(
      id: 'book-1',
      serverId: 'srv-1',
      rawData: {
        'Type': 'AudioBook',
        'MediaType': 'Audio',
        'RunTimeTicks': 1800000000,
        'MediaStreams': [{'Type': 'Audio', 'Index': 1}],
      },
    );
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        item: AggregatedItem(id: 'book-1', serverId: 'srv-1', rawData: {}),
        mediaSourceId: 'alternate',
      );
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: audio, mediaSourceId: 'default');
    await Future<void>.delayed(Duration.zero);
    final updated = service.castItemNotifier.value!;
    expect(updated.isAudioLike, isTrue);
    expect(updated.type, 'AudioBook');
    expect(updated.rawData['MediaType'], 'Audio');
    expect(updated.runTimeTicks, isNull);
    expect(updated.mediaStreams, isEmpty);
  });

  testWidgets('mini player allows switching back before and after a stale poll',
      (tester) async {
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        item: pickerMovie,
        state: 'paused',
        audioStreamIndex: 1,
      );
    final service = CastService([provider]);
    final api = _FakeSessionApi();
    await service.playToTarget(target, item: pickerMovie);
    await mountMiniPlayer(tester, service, api);
    Future<void> pick(String label, {bool waitForPoll = false}) async {
      await tester.tap(find.byIcon(Icons.audiotrack_outlined));
      await tester.pumpAndSettle();
      if (waitForPoll) await tester.pump(const Duration(seconds: 5));
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }
    await pick('English');
    // A routine poll on the same source must leave the open picker usable.
    await pick('French', waitForPoll: true);
    await pick('English');
    expect(api.audioSelections, [3, 1]);
    await pick('French');
    // The receiver is still negotiating French at the next five-second poll.
    await tester.pump(const Duration(seconds: 5));
    await pick('French');
    await pick('English');
    expect(api.audioSelections, [3, 1, 3, 1]);
    await tester.pumpWidget(const SizedBox.shrink());
    service.dispose();
  });

  test('a poll started before an audio change updates progress only', () async {
    final poll = Completer<RemotePlaybackSnapshot?>();
    final provider = _FakeRemoteProvider()..onFetchSnapshot = () => poll.future;
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: versionedMovie);
    await service.selectRemoteAudio(3, () async {});
    poll.complete(const RemotePlaybackSnapshot(
      item: versionedMovie,
      positionTicks: 420000000,
      audioStreamIndex: 1,
    ));
    await Future<void>.delayed(Duration.zero);
    expect(service.remotePositionNotifier.value, 420000000);
    expect(service.remoteAudioStreamIndex, isNull);

    provider.onFetchSnapshot = null;
    provider.snapshot = const RemotePlaybackSnapshot(
      item: versionedMovie,
      audioStreamIndex: 3,
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.remoteAudioStreamIndex, 3);
  });

  for (final differentTitle in [true, false]) {
    final change = differentTitle ? 'title' : 'version';
    test('a pending audio change does not suppress a selection on a new $change', () async {
      final provider = _FakeRemoteProvider()
        ..snapshot = const RemotePlaybackSnapshot(
          item: versionedMovie,
          mediaSourceId: 'default',
          audioStreamIndex: 1,
        );
      final service = CastService([provider]);
      addTearDown(service.dispose);
      await service.playToTarget(target, item: versionedMovie, mediaSourceId: 'default');
      await Future<void>.delayed(Duration.zero);
      expect(service.remoteAudioStreamIndex, 1);

      final poll = Completer<RemotePlaybackSnapshot?>();
      provider.onFetchSnapshot = () => poll.future;
      await service.nextTrack(target.kind);
      await service.selectRemoteAudio(5, () async {});
      poll.complete(RemotePlaybackSnapshot(
        item: differentTitle ? track1 : versionedMovie,
        mediaSourceId: 'extended',
        audioStreamIndex: 3,
      ));
      await Future<void>.delayed(Duration.zero);

      var sent = false;
      await service.selectRemoteAudio(1, () async {
        sent = true;
      });
      expect(sent, isTrue);
      expect(service.remoteAudioStreamIndex, 3);
    });
  }

  for (final failure in ['null', 'exception']) {
    testWidgets('a $failure poll permits reselecting the last reported audio track', (tester) async {
      final provider = _FakeRemoteProvider()
        ..snapshot = const RemotePlaybackSnapshot(
          item: versionedMovie,
          audioStreamIndex: 1,
        );
      final service = CastService([provider]);
      await service.playToTarget(target, item: versionedMovie);
      await tester.pump();
      final sent = <int>[];
      Future<void> select() => service.selectRemoteAudio(1, () async => sent.add(1));
      await select();
      expect(sent, isEmpty);

      // Another controller may have switched tracks since the last good poll.
      provider.onFetchSnapshot = () async {
        if (failure == 'exception') throw StateError('receiver offline');
        return null;
      };
      await tester.pump(const Duration(seconds: 6));
      await select();
      await select();
      await service.dispose();
      expect(sent, [1]);
    });
  }

  testWidgets('failed polls cannot suppress a switch back to the previous audio track', (tester) async {
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        item: versionedMovie,
        audioStreamIndex: 1,
      );
    final service = CastService([provider]);
    await service.playToTarget(target, item: versionedMovie);
    await tester.pump();
    expect(service.remoteAudioStreamIndex, 1);

    provider.onFetchSnapshot = () async => throw StateError('receiver offline');
    final sent = <int>[];
    Future<void> select(int index) =>
        service.selectRemoteAudio(index, () async => sent.add(index));
    await select(3);
    await tester.pump(const Duration(seconds: 11));
    await select(1);
    await service.dispose();
    expect(sent, [3, 1]);
  });

  test('a failed switch back to the last reported audio track can be retried immediately', () async {
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        item: versionedMovie,
        audioStreamIndex: 1,
      );
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: versionedMovie);
    await Future<void>.delayed(Duration.zero);
    expect(service.remoteAudioStreamIndex, 1);

    final sent = <int>[];
    await service.selectRemoteAudio(3, () async => sent.add(3));
    await expectLater(
      service.selectRemoteAudio(1, () async => throw StateError('unavailable')),
      throwsStateError,
    );
    await service.selectRemoteAudio(1, () async => sent.add(1));
    expect(sent, [3, 1]);
  });

  testWidgets('a failed or unconfirmed audio change can be retried', (tester) async {
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        item: versionedMovie,
        audioStreamIndex: 1,
      );
    final service = CastService([provider]);
    await service.playToTarget(target, item: versionedMovie);
    await tester.pump();
    await expectLater(
      service.selectRemoteAudio(3, () async => throw StateError('unavailable')),
      throwsStateError,
    );
    var calls = 0;
    Future<void> send() async { calls++; }
    await service.selectRemoteAudio(3, send);
    await service.selectRemoteAudio(3, send);
    expect(calls, 1);
    await tester.pump(const Duration(seconds: 11));
    await service.selectRemoteAudio(3, send);
    expect(calls, 2);
    await service.dispose();
  });

  test('a queue return fills missing controls from top-level receiver fields', () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    const sparse = AggregatedItem(
      id: 'movie-1',
      serverId: 'srv-1',
      rawData: {'Name': 'The Matrix', 'RunTimeTicks': 0, 'MediaStreams': []},
    );
    await service.playToTarget(target, item: sparse, mediaSourceId: 'default');
    provider.snapshot = RemotePlaybackSnapshot(item: track1);
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'default',
      item: versionedMovie,
    );
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final restored = service.castItemNotifier.value!;
    expect(restored.runTimeTicks, 1200000000);
    expect(restored.mediaStreams.single['Index'], 1);
  });

  test('a sparse version change uses the queued title’s known sources', () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: track1, mediaSourceId: 'track-source');
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'default',
      audioStreamIndex: 1,
      item: versionedMovie,
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 1);
    expect(service.remoteAudioStreamIndex, 1);

    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'EXTENDED',
      item: AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final changed = service.castItemNotifier.value!;
    expect(service.remoteAudioStreamIndex, isNull);
    expect(changed.runTimeTicks, 1800000000);
    expect(changed.mediaStreams.map((s) => s['Index']), [3, 7]);
    expect(changed.name, versionedMovie.name);

    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'DEFAULT',
      item: AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
    );
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final restored = service.castItemNotifier.value!;
    expect(restored.runTimeTicks, 1200000000);
    expect(restored.mediaStreams.single['Index'], 1);

    // Another queued title may reuse the same source IDs.
    const other = AggregatedItem(id: 'movie-2', serverId: 'srv-1', rawData: {});
    for (final source in ['default', 'extended']) {
      provider.snapshot = RemotePlaybackSnapshot(mediaSourceId: source, item: other);
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      expect(service.castItemNotifier.value!.mediaStreams, isEmpty);
      expect(service.castItemNotifier.value!.runTimeTicks, isNull);
    }
  });

  for (final delayed in [false, true]) {
    test('a queued alternate cut preserves default controls with ${delayed ? "late" : "immediate"} confirmation', () async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      addTearDown(service.dispose);
      await service.playToTarget(target, item: track1, mediaSourceId: 'track-source');
      const sparse = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {});
      provider.snapshot = RemotePlaybackSnapshot(
        item: versionedMovie,
        mediaSourceId: delayed ? null : 'extended',
      );
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      if (delayed) {
        provider.snapshot = const RemotePlaybackSnapshot(item: sparse, mediaSourceId: 'extended');
        await service.nextTrack(target.kind);
        await Future<void>.delayed(Duration.zero);
      }
      expect(service.castItemNotifier.value!.runTimeTicks, 1800000000);
      expect(service.castItemNotifier.value!.mediaStreams.map((s) => s['Index']), [3, 7]);

      provider.snapshot = const RemotePlaybackSnapshot(item: sparse, mediaSourceId: 'DEFAULT');
      await service.previousTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      expect(service.castItemNotifier.value!.runTimeTicks, versionedMovie.runTimeTicks);
      expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 1);
    });
  }

  test('initial source confirmation preserves the sender’s default controls',
      () async {
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        mediaSourceId: 'default',
        item: AggregatedItem(
          id: 'movie-1',
          serverId: 'srv-1',
          rawData: {
            'MediaSources': [{'Id': 'default'}],
          },
        ),
      );
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: versionedMovie);
    await Future<void>.delayed(Duration.zero);
    final controls = service.castItemNotifier.value!;
    expect(controls.runTimeTicks, 1200000000);
    expect(controls.mediaStreams.single['Index'], 1);
  });

  test('the receiver can fill missing tracks and runtime for the active cut',
      () async {
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        item: versionedMovie,
        mediaSourceId: 'extended',
      );
    final service = CastService([provider]);
    addTearDown(service.dispose);
    final sparse = AggregatedItem(
      id: versionedMovie.id,
      serverId: versionedMovie.serverId,
      rawData: {
        ...versionedMovie.rawData,
        'MediaSources': [{'Id': 'default'}, {'Id': 'extended'}],
      },
    );
    await service.playToTarget(target, item: sparse, mediaSourceId: 'extended');
    await Future<void>.delayed(Duration.zero);
    final controls = service.castItemNotifier.value!;
    expect(controls.runTimeTicks, 1800000000);
    expect(controls.mediaStreams.map((s) => s['Index']), [3, 7]);
  });

  for (final start in ['extended', 'default', null]) {
    test('alternate cut accepts confirmed receiver controls (initial source: $start)', () async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      addTearDown(service.dispose);
      final catalog = AggregatedItem(
        id: versionedMovie.id,
        serverId: versionedMovie.serverId,
        rawData: {
          ...versionedMovie.rawData,
          'MediaSources': [{'Id': 'default'}, {'Id': 'extended'}],
        },
      );
      await service.playToTarget(target, item: catalog, mediaSourceId: start);
      Future<AggregatedItem> poll(String id, Map<String, dynamic> fields) async {
        provider.snapshot = RemotePlaybackSnapshot(
          mediaSourceId: id,
          item: AggregatedItem(id: catalog.id, serverId: catalog.serverId, rawData: fields),
        );
        await service.nextTrack(target.kind);
        await Future<void>.delayed(Duration.zero);
        return service.castItemNotifier.value!;
      }

      if (start == 'extended') {
        final first = await poll('extended', {'RunTimeTicks': 2100000000});
        expect(first.runTimeTicks, 2100000000);
        expect(first.mediaStreams, isEmpty);
      }
      final active = await poll('EXTENDED', {
        if (start == 'extended') 'MediaSources': [{'Id': 'extended'}],
        'MediaStreams': [{'Type': 'Audio', 'Index': 5}, {'Type': 'Subtitle', 'Index': 8}],
        if (start != 'extended') 'RunTimeTicks': 2100000000,
      });
      expect(active.mediaStreams.map((s) => s['Index']), [5, 8]);
      expect(active.runTimeTicks, 2100000000);
      final original = await poll('default', {});
      expect(original.mediaStreams.single['Index'], 1);
      expect(original.runTimeTicks, versionedMovie.runTimeTicks);
      final restored = await poll('extended', {});
      expect(restored.mediaStreams.map((s) => s['Index']), [5, 8]);
      expect(restored.runTimeTicks, 2100000000);
    });
  }

  test('a poll fills an empty version list for a later source-only switch',
      () async {
    const sparse = AggregatedItem(
      id: 'movie-1',
      serverId: 'srv-1',
      rawData: {'MediaSources': []},
    );
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        item: versionedMovie,
        mediaSourceId: 'default',
      );
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: sparse, mediaSourceId: 'default');
    await Future<void>.delayed(Duration.zero);

    provider.snapshot = const RemotePlaybackSnapshot(
      item: sparse,
      mediaSourceId: 'extended',
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final controls = service.castItemNotifier.value!;
    expect(controls.runTimeTicks, 1800000000);
    expect(controls.mediaStreams.map((s) => s['Index']), [3, 7]);
  });

  test('polls fill partial source entries by ID before a sparse version switch',
      () async {
    const handoff = AggregatedItem(
      id: 'movie-1',
      serverId: 'srv-1',
      rawData: {
        'MediaSources': [
          {'Id': 'default', 'RunTimeTicks': 1200000000},
          {'Id': 'sender-only'},
          {'Id': 'EXTENDED', 'MediaStreams': []},
        ],
      },
    );
    final provider = _FakeRemoteProvider()
      ..snapshot = const RemotePlaybackSnapshot(
        item: versionedMovie,
        mediaSourceId: 'default',
      );
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: handoff, mediaSourceId: 'default');
    await Future<void>.delayed(Duration.zero);

    // A later partial response must not clear the extended cut's tracks.
    provider.snapshot = const RemotePlaybackSnapshot(
      item: handoff,
      mediaSourceId: 'default',
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);

    provider.snapshot = const RemotePlaybackSnapshot(
      item: AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
      mediaSourceId: 'extended',
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final controls = service.castItemNotifier.value!;
    expect(controls.runTimeTicks, 1800000000);
    expect(controls.mediaStreams.map((s) => s['Index']), [3, 7]);
    expect(controls.mediaSources.map((s) => s['Id']), ['default', 'sender-only', 'EXTENDED']);
    expect(controls.mediaSources.first['RunTimeTicks'], 1200000000);
  });

  test('casting the alternate cut first preserves default controls on an ID-only switch', () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: versionedMovie, mediaSourceId: 'extended');
    expect(service.castItemNotifier.value!.mediaStreams.map((s) => s['Index']), [3, 7]);
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'DEFAULT',
      item: AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
    );
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final returned = service.castItemNotifier.value!;
    expect(returned.runTimeTicks, versionedMovie.runTimeTicks);
    expect(returned.mediaStreams.single['Index'], 1);
  });

  test('equal-length versions keep the default seek range on an ID-only switch', () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    final movie = AggregatedItem(
      id: versionedMovie.id,
      serverId: versionedMovie.serverId,
      rawData: {
        ...versionedMovie.rawData,
        'MediaSources': [
          versionedMovie.mediaSources.first,
          {...versionedMovie.mediaSources.last, 'RunTimeTicks': versionedMovie.runTimeTicks},
        ],
      },
    );
    await service.playToTarget(target, item: movie, mediaSourceId: 'extended');
    expect(service.castItemNotifier.value!.mediaStreams.first['Index'], 3);
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'DEFAULT',
      item: AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
    );
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final returned = service.castItemNotifier.value!;
    expect(returned.mediaStreams.single['Index'], 1);
    expect(returned.runTimeTicks, movie.runTimeTicks);
  });

  test('versions with identical tracks keep both pickers on an ID-only return', () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    final movie = AggregatedItem(
      id: versionedMovie.id,
      serverId: versionedMovie.serverId,
      rawData: {
        ...versionedMovie.rawData,
        'MediaStreams': versionedMovie.mediaSources.last['MediaStreams'],
      },
    );
    await service.playToTarget(target, item: movie, mediaSourceId: 'extended');
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'default',
      item: AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
    );
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final returned = service.castItemNotifier.value!;
    expect(returned.mediaStreams.map((s) => s['Index']), [3, 7]);
    expect(returned.runTimeTicks, movie.runTimeTicks);
  });

  for (final explicit in [false, true]) {
    testWidgets('alternate cut keeps a separate seek range when its duration is missing (explicit source: $explicit)', (tester) async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      final partial = AggregatedItem(
        id: versionedMovie.id,
        serverId: versionedMovie.serverId,
        rawData: {
          ...versionedMovie.rawData,
          'MediaSources': [
            versionedMovie.mediaSources.first,
            {...versionedMovie.mediaSources.last, 'RunTimeTicks': 0},
          ],
        },
      );
      const sparse = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {});
      Future<AggregatedItem> poll(String source, AggregatedItem item) async {
        provider.snapshot = RemotePlaybackSnapshot(mediaSourceId: source, item: item);
        await tester.pump(const Duration(seconds: 5));
        await tester.pump();
        final current = service.castItemNotifier.value!;
        final slider = find.byType(Slider);
        if (current.runTimeTicks == null) {
          expect(slider, findsNothing);
        } else {
          expect(tester.widget<Slider>(slider).max, current.runTimeTicks);
        }
        return current;
      }

      await service.playToTarget(target, item: partial, mediaSourceId: explicit ? 'extended' : null);
      await mountMiniPlayer(tester, service, _FakeSessionApi());
      if (explicit) expect(service.castItemNotifier.value!.runTimeTicks, isNull);
      final confirmed = await poll('EXTENDED', sparse);
      expect(confirmed.runTimeTicks, isNull);
      expect(confirmed.mediaStreams.map((s) => s['Index']), [3, 7]);
      expect((await poll('extended', partial)).runTimeTicks, isNull);
      expect((await poll('default', sparse)).runTimeTicks, versionedMovie.runTimeTicks);
      expect((await poll('extended', versionedMovie)).runTimeTicks, 1800000000);
      expect((await poll('default', sparse)).runTimeTicks, versionedMovie.runTimeTicks);
      expect((await poll('extended', sparse)).runTimeTicks, 1800000000);
      await tester.pumpWidget(const SizedBox.shrink());
      service.dispose();
    });

    test('alternate cut never borrows default track indexes (explicit source: $explicit)', () async {
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      addTearDown(service.dispose);
      final partial = AggregatedItem(
        id: versionedMovie.id,
        serverId: versionedMovie.serverId,
        rawData: {
          ...versionedMovie.rawData,
          'MediaSources': [
            {'Id': 'default'},
            {'Id': 'extended', 'RunTimeTicks': 1800000000},
          ],
        },
      );
      await service.playToTarget(target, item: partial, mediaSourceId: explicit ? 'extended' : null);
      const sparse = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {});
      Future<AggregatedItem> poll(String source, AggregatedItem item) async {
        provider.snapshot = RemotePlaybackSnapshot(mediaSourceId: source, item: item);
        await service.nextTrack(target.kind);
        await Future<void>.delayed(Duration.zero);
        return service.castItemNotifier.value!;
      }

      final confirmed = await poll('EXTENDED', sparse);
      expect(confirmed.runTimeTicks, 1800000000);
      expect(confirmed.mediaStreams, isEmpty);
      expect((await poll('extended', partial)).mediaStreams, isEmpty);
      expect((await poll('extended', versionedMovie)).mediaStreams.map((s) => s['Index']), [3, 7]);
      expect((await poll('default', sparse)).mediaStreams.single['Index'], 1);
    });
  }

  test('late confirmation of an alternate cut preserves the default controls', () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: versionedMovie);
    const sparse = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {});
    provider.snapshot = const RemotePlaybackSnapshot(mediaSourceId: 'extended', item: sparse);
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.runTimeTicks, 1800000000);
    expect(service.castItemNotifier.value!.mediaStreams.map((s) => s['Index']), [3, 7]);

    provider.snapshot = const RemotePlaybackSnapshot(mediaSourceId: 'DEFAULT', item: sparse);
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final returned = service.castItemNotifier.value!;
    expect(returned.runTimeTicks, versionedMovie.runTimeTicks);
    expect(returned.mediaStreams.single['Index'], 1);
  });

  test('a version switch replaces top-level controls from a player handoff',
      () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    final extended = versionedMovie.mediaSources.last;
    final handoff = AggregatedItem(
      id: versionedMovie.id,
      serverId: versionedMovie.serverId,
      rawData: {
        'RunTimeTicks': extended['RunTimeTicks'],
        'MediaStreams': extended['MediaStreams'],
      },
    );
    await service.playToTarget(target, item: handoff, mediaSourceId: 'extended');
    provider.snapshot = const RemotePlaybackSnapshot(
      item: versionedMovie,
      mediaSourceId: 'default',
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final controls = service.castItemNotifier.value!;
    expect(controls.runTimeTicks, 1200000000);
    expect(controls.mediaStreams.single['Index'], 1);

    provider.snapshot = RemotePlaybackSnapshot(item: track1);
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    provider.snapshot = RemotePlaybackSnapshot(item: video);
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.runTimeTicks, 1200000000);
    expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 1);
  });

  test('a poll for the old cut cannot erase the pending handoff metadata',
      () async {
    final poll = Completer<RemotePlaybackSnapshot?>();
    final provider = _FakeRemoteProvider()..onFetchSnapshot = () => poll.future;
    final service = CastService([provider]);
    addTearDown(service.dispose);
    final extended = versionedMovie.mediaSources.last;
    final handoff = AggregatedItem(
      id: versionedMovie.id,
      serverId: versionedMovie.serverId,
      rawData: {
        'RunTimeTicks': extended['RunTimeTicks'],
        'MediaStreams': extended['MediaStreams'],
      },
    );
    await service.playToTarget(target, item: handoff, mediaSourceId: 'extended');
    // The receiver is still on the default cut during the initial poll.
    poll.complete(const RemotePlaybackSnapshot(
      mediaSourceId: 'default',
      item: AggregatedItem(
        id: 'movie-1',
        serverId: 'srv-1',
        rawData: {
          'RunTimeTicks': 1200000000,
          'MediaStreams': [{'Type': 'Audio', 'Index': 1}],
        },
      ),
    ));
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.runTimeTicks, 1200000000);

    provider.onFetchSnapshot = null;
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'EXTENDED',
      item: AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final restored = service.castItemNotifier.value!;
    expect(restored.runTimeTicks, 1800000000);
    expect(restored.mediaStreams.map((s) => s['Index']), [3, 7]);
  });

  test('incomplete receiver metadata keeps the latest fields for the cast cut',
      () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: versionedMovie, mediaSourceId: 'extended');

    Future<AggregatedItem> returnWith(Map<String, dynamic> source) async {
      provider.snapshot = RemotePlaybackSnapshot(item: track1);
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      provider.snapshot = RemotePlaybackSnapshot(
        mediaSourceId: 'extended',
        item: AggregatedItem(
          id: versionedMovie.id,
          serverId: versionedMovie.serverId,
          rawData: {
            ...versionedMovie.rawData,
            'MediaSources': [
              {'Id': 'extended', ...source},
            ],
          },
        ),
      );
      await service.previousTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      return service.castItemNotifier.value!;
    }

    final sparse = await returnWith({'MediaStreams': [], 'RunTimeTicks': 0});
    expect(sparse.runTimeTicks, 1800000000);
    expect(sparse.mediaStreams.map((s) => s['Index']), [3, 7]);

    final duration = await returnWith({'RunTimeTicks': 1810000000});
    expect(duration.runTimeTicks, 1810000000);
    expect(duration.mediaStreams.map((s) => s['Index']), [3, 7]);

    final tracks = await returnWith({
      'MediaStreams': [
        {'Type': 'Audio', 'Index': 9},
      ],
    });
    // The new tracks do not invalidate the receiver's corrected duration.
    expect(tracks.runTimeTicks, duration.runTimeTicks);
    expect(tracks.mediaStreams.single['Index'], 9);
  });

  Future<void> checkCorrectedControls(RemotePlaybackSnapshot away) async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'extended',
      item: AggregatedItem(
        id: 'movie-1',
        serverId: 'srv-1',
        rawData: {
          'MediaSources': [
            {
              'Id': 'extended',
              'RunTimeTicks': 1810000000,
              'MediaStreams': [{'Type': 'Audio', 'Index': 9}],
            },
          ],
        },
      ),
    );
    await service.playToTarget(target, item: versionedMovie, mediaSourceId: 'extended');
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 9);

    provider.snapshot = away;
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.id, away.item!.id);
    if (away.mediaSourceId == 'default') {
      expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 1);
      expect(service.castItemNotifier.value!.runTimeTicks, 1200000000);
      // A repeated list of the other cuts is still the same catalog snapshot.
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
    }
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'extended',
      item: AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
    );
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final returned = service.castItemNotifier.value!;
    expect(returned.mediaStreams.map((s) => s['Index']), [9]);
    expect(returned.runTimeTicks, 1810000000);
  }

  test('a sparse queue return keeps receiver-corrected controls', () async {
    await checkCorrectedControls(RemotePlaybackSnapshot(item: track1));
  });

  test('returning to the handoff cut keeps receiver-corrected controls', () async {
    await checkCorrectedControls(const RemotePlaybackSnapshot(
      mediaSourceId: 'default',
      item: versionedMovie,
    ));
  });

  test('corrections for an inactive cut update saved controls before a sparse return', () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: versionedMovie, mediaSourceId: 'extended');

    Future<void> poll(String id, [Map<String, dynamic> data = const {}]) async {
      provider.snapshot = RemotePlaybackSnapshot(
        item: AggregatedItem(id: versionedMovie.id, serverId: versionedMovie.serverId, rawData: data),
        mediaSourceId: id,
      );
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
    }

    await poll('default');
    await poll('default', {
      'MediaSources': [
        {'Id': 'EXTENDED', 'MediaStreams': [{'Type': 'Audio', 'Index': 9}]},
      ],
    });
    await poll('default', {
      'MediaSources': [
        {'Id': 'extended', 'MediaStreams': [], 'RunTimeTicks': 2000000000},
      ],
    });
    // Corrections for the extended cut must leave the default cut intact.
    expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 1);
    await poll('extended');
    final restored = service.castItemNotifier.value!;
    expect(restored.mediaStreams.map((s) => s['Index']), [9]);
    expect(restored.runTimeTicks, 2000000000);
  });

  for (final cut in ['default', 'extended']) {
    test('a previous title poll preserves the incoming $cut controls without a handoff source ID', () async {
      final provider = _FakeRemoteProvider()
        ..snapshot = RemotePlaybackSnapshot(item: track1, mediaSourceId: 'music');
      final service = CastService([provider]);
      addTearDown(service.dispose);
      await service.playToTarget(target, item: versionedMovie);
      await Future<void>.delayed(Duration.zero);
      expect(service.castItemNotifier.value!.id, track1.id);

      provider.snapshot = RemotePlaybackSnapshot(
        item: const AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {}),
        mediaSourceId: cut,
      );
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      final confirmed = service.castItemNotifier.value!;
      expect(confirmed.id, versionedMovie.id);
      expect(confirmed.runTimeTicks, cut == 'extended' ? 1800000000 : 1200000000);
      expect(confirmed.mediaStreams.map((s) => s['Index']), cut == 'extended' ? [3, 7] : [1]);
    });
  }

  test('an ID-only recording source still accepts current tracks and duration', () async {
    const recording = AggregatedItem(
      id: 'recording-1',
      serverId: 'srv-1',
      rawData: {
        'Type': 'Recording',
        'RunTimeTicks': 1200000000,
        'MediaStreams': [{'Type': 'Audio', 'Index': 3}],
      },
    );
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: recording, mediaSourceId: 'active');

    Future<void> poll(Map<String, dynamic> data, int audio, int duration) async {
      provider.snapshot = RemotePlaybackSnapshot(
        mediaSourceId: 'ACTIVE',
        item: AggregatedItem(id: recording.id, serverId: recording.serverId, rawData: data),
      );
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      final controls = service.castItemNotifier.value!;
      expect(controls.mediaStreams.single['Index'], audio);
      expect(controls.runTimeTicks, duration);
    }

    await poll({'MediaSources': [{'Id': 'active'}]}, 3, 1200000000);
    await poll({
      'RunTimeTicks': 1500000000,
      'MediaStreams': [{'Type': 'Audio', 'Index': 5}],
    }, 5, 1500000000);
    await poll({
      'RunTimeTicks': 1600000000,
      'MediaStreams': [{'Type': 'Audio', 'Index': 5}],
      'MediaSources': [{
        'Id': 'active',
        'MediaStreams': [{'Type': 'Audio', 'Index': 7}],
      }],
    }, 7, 1600000000);
    // With multiple cuts, the top-level fields can describe the other file.
    await poll({
      'RunTimeTicks': 900000000,
      'MediaStreams': [{'Type': 'Audio', 'Index': 1}],
      'MediaSources': [{'Id': 'other'}, {'Id': 'active'}],
    }, 7, 1600000000);
  });

  test('unlisted recording controls follow the receiver back to the saved file', () async {
    const recording = AggregatedItem(
      id: 'episode-1',
      serverId: 'srv-1',
      rawData: {
        'Status': 'InProgress',
        'MediaSources': [{'Id': 'file'}],
        'MediaStreams': [{'Type': 'Audio', 'Index': 1}],
        'RunTimeTicks': 1200000000,
      },
    );
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: recording, mediaSourceId: 'active', playerControls: const {
      'RunTimeTicks': 6000000000,
      'MediaStreams': [{'Type': 'Audio', 'Index': 5}, {'Type': 'Subtitle', 'Index': 8}],
    });
    final active = service.castItemNotifier.value!;
    expect(active.mediaSources, recording.mediaSources);
    expect(active.mediaStreams.map((s) => s['Index']), [5, 8]);
    expect(active.runTimeTicks, 6000000000);

    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'file',
      item: AggregatedItem(id: 'episode-1', serverId: 'srv-1', rawData: {}),
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final saved = service.castItemNotifier.value!;
    expect(saved.mediaStreams, recording.mediaStreams);
    expect(saved.runTimeTicks, recording.runTimeTicks);
  });

  test('recording handoff keeps active tracks until the receiver updates them', () async {
    const recording = AggregatedItem(
      id: 'episode-1',
      serverId: 'srv-1',
      rawData: {
        'Status': 'InProgress',
        'MediaSources': [
          {'Id': 'file', 'MediaStreams': [{'Type': 'Audio', 'Index': 1}]},
          {'Id': 'active', 'MediaStreams': [
            {'Type': 'Audio', 'Index': 5},
            {'Type': 'Subtitle', 'Index': 8},
          ]},
        ],
      },
    );
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: recording, mediaSourceId: 'active');
    expect(service.castItemNotifier.value!.mediaStreams.map((s) => s['Index']), [5, 8]);
    provider.snapshot = const RemotePlaybackSnapshot(
      mediaSourceId: 'ACTIVE',
      item: AggregatedItem(id: 'episode-1', serverId: 'srv-1', rawData: {
        'RunTimeTicks': 7200000000,
        'MediaStreams': [
          {'Type': 'Audio', 'Index': 6},
          {'Type': 'Subtitle', 'Index': 9},
        ],
      }),
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final updated = service.castItemNotifier.value!;
    expect(updated.mediaStreams.map((s) => s['Index']), [6, 9]);
    expect(updated.runTimeTicks, 7200000000);
  });

  test('a growing episode keeps refreshing after switching from the file to the active stream', () async {
    const recording = AggregatedItem(
      id: 'episode-1',
      serverId: 'srv-1',
      rawData: {
        'Type': 'Episode',
        'Status': 'InProgress',
        'MediaSources': [{'Id': 'library-file'}],
      },
    );
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: recording, mediaSourceId: 'library-file');

    for (final (audio, duration) in [(5, 1500000000), (7, 2100000000)]) {
      provider.snapshot = RemotePlaybackSnapshot(
        mediaSourceId: 'active',
        item: AggregatedItem(id: recording.id, serverId: recording.serverId, rawData: {
          'RunTimeTicks': duration,
          'MediaStreams': [{'Type': 'Audio', 'Index': audio}],
        }),
      );
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      final controls = service.castItemNotifier.value!;
      expect(controls.mediaStreams.single['Index'], audio);
      expect(controls.runTimeTicks, duration);
    }
  });

  test('active recording controls refresh on queue return and later polls', () async {
    const recording = AggregatedItem(
      id: 'episode-1',
      serverId: 'srv-1',
      rawData: {
        'Status': 'InProgress',
        'MediaSources': [{'Id': 'library-file'}],
        'RunTimeTicks': 1200000000,
        'MediaStreams': [{'Type': 'Audio', 'Index': 3}],
      },
    );
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: recording, mediaSourceId: 'active');
    provider.snapshot = RemotePlaybackSnapshot(item: track1);
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.id, track1.id);

    Future<void> confirm(Map<String, dynamic> data, int audio, int duration) async {
      provider.snapshot = RemotePlaybackSnapshot(
        mediaSourceId: 'ACTIVE',
        item: AggregatedItem(id: recording.id, serverId: recording.serverId, rawData: data),
      );
      await service.previousTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      final controls = service.castItemNotifier.value!;
      expect(controls.mediaStreams.single['Index'], audio);
      expect(controls.runTimeTicks, duration);
    }

    await confirm({
      'RunTimeTicks': 1500000000,
      'MediaStreams': [{'Type': 'Audio', 'Index': 5}],
    }, 5, 1500000000);
    await confirm({'RunTimeTicks': 1600000000, 'MediaStreams': []}, 5, 1600000000);
    await confirm({'RunTimeTicks': 0}, 5, 1600000000);
  });

  for (final detour in [false, true]) {
    test('first active recording confirmation uses receiver controls (previous title poll: $detour)', () async {
      const active = RemotePlaybackSnapshot(
        mediaSourceId: 'active',
        item: AggregatedItem(
          id: 'movie-1',
          serverId: 'srv-1',
          rawData: {
            'RunTimeTicks': 1500000000,
            'MediaStreams': [
              {'Type': 'Audio', 'Index': 5},
              {'Type': 'Subtitle', 'Index': 8},
            ],
          },
        ),
      );
      final provider = _FakeRemoteProvider()
        ..snapshot = detour ? RemotePlaybackSnapshot(item: track1, mediaSourceId: 'music') : active;
      final service = CastService([provider]);
      addTearDown(service.dispose);
      await service.playToTarget(target, item: versionedMovie);
      await Future<void>.delayed(Duration.zero);
      if (detour) {
        expect(service.castItemNotifier.value!.id, track1.id);
        provider.snapshot = active;
        await service.nextTrack(target.kind);
        await Future<void>.delayed(Duration.zero);
      }
      final confirmed = service.castItemNotifier.value!;
      expect(confirmed.runTimeTicks, 1500000000);
      expect(confirmed.mediaStreams.map((s) => s['Index']), [5, 8]);
    });
  }

  for (final senderHasControls in [false, true]) {
    final origin = senderHasControls ? 'sender' : 'receiver';
    test('a cast without a source ID keeps $origin controls after switching cuts', () async {
      const sparse = AggregatedItem(id: 'episode-1', serverId: 'srv-1', rawData: {});
      const original = AggregatedItem(
        id: 'episode-1',
        serverId: 'srv-1',
        rawData: {
          'RunTimeTicks': 1200000000,
          'MediaStreams': [{'Type': 'Audio', 'Index': 3}],
        },
      );
      final provider = _FakeRemoteProvider()
        ..snapshot = RemotePlaybackSnapshot(
          item: senderHasControls ? sparse : original,
          mediaSourceId: 'original',
        );
      final service = CastService([provider]);
      addTearDown(service.dispose);
      await service.playToTarget(target, item: senderHasControls ? original : sparse);
      await Future<void>.delayed(Duration.zero);
      expect(service.castItemNotifier.value!.runTimeTicks, 1200000000);

      provider.snapshot = const RemotePlaybackSnapshot(item: sparse, mediaSourceId: 'other');
      await service.nextTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      expect(service.castItemNotifier.value!.mediaStreams, isEmpty);
      expect(service.castItemNotifier.value!.runTimeTicks, isNull);

      provider.snapshot = const RemotePlaybackSnapshot(item: sparse, mediaSourceId: 'ORIGINAL');
      await service.previousTrack(target.kind);
      await Future<void>.delayed(Duration.zero);
      final restored = service.castItemNotifier.value!;
      expect(restored.runTimeTicks, 1200000000);
      expect(restored.mediaStreams.single['Index'], 3);
    });
  }

  for (final nested in [true, false]) {
    test('a sparse round trip keeps alternate controls from ${nested ? 'MediaSources' : 'the player'}',
        () async {
      const sparse = AggregatedItem(id: 'movie-1', serverId: 'srv-1', rawData: {});
      const original = AggregatedItem(
        id: 'movie-1',
        serverId: 'srv-1',
        rawData: {
          'RunTimeTicks': 1200000000,
          'MediaStreams': [{'Type': 'Audio', 'Index': 1}],
        },
      );
      final provider = _FakeRemoteProvider();
      final service = CastService([provider]);
      addTearDown(service.dispose);
      await service.playToTarget(target, item: original, mediaSourceId: 'default');

      Future<AggregatedItem> poll(String source, AggregatedItem item) async {
        provider.snapshot = RemotePlaybackSnapshot(item: item, mediaSourceId: source);
        await service.nextTrack(target.kind);
        await Future<void>.delayed(Duration.zero);
        return service.castItemNotifier.value!;
      }

      final extended = versionedMovie.mediaSources.last;
      final learned = await poll('extended', AggregatedItem(
        id: sparse.id,
        serverId: sparse.serverId,
        rawData: nested ? {'MediaSources': [extended]} : {
          'RunTimeTicks': extended['RunTimeTicks'],
          'MediaStreams': extended['MediaStreams'],
        },
      ));
      expect(learned.runTimeTicks, 1800000000);
      expect(learned.mediaStreams.map((s) => s['Index']), [3, 7]);
      final back = await poll('default', sparse);
      expect(back.runTimeTicks, 1200000000);
      expect(back.mediaStreams.single['Index'], 1);
      final again = await poll('EXTENDED', sparse);
      expect(again.runTimeTicks, 1800000000);
      expect(again.mediaStreams.map((s) => s['Index']), [3, 7]);

      // A new handoff must not reuse a previous session's track indexes.
      provider.snapshot = null;
      await service.playToTarget(target, item: original, mediaSourceId: 'default');
      final fresh = await poll('extended', sparse);
      expect(fresh.runTimeTicks, isNull);
      expect(fresh.mediaStreams, isEmpty);
    });
  }

  test('phone controls keep the cast version across polls and a queue round trip',
      () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    const item = versionedMovie;
    provider.snapshot = const RemotePlaybackSnapshot(
      state: 'playing',
      positionTicks: 1500000000,
      item: item,
    );
    await service.playToTarget(target, item: item, mediaSourceId: 'extended');
    await Future<void>.delayed(Duration.zero);

    final cast = service.castItemNotifier.value!;
    expect(cast.runTimeTicks, 1800000000);
    expect(cast.mediaStreams.map((s) => s['Index']), [3, 7]);
    expect(cast.name, item.name);
    expect(item.runTimeTicks, 1200000000);
    expect(item.mediaStreams.single['Index'], 1);

    provider.snapshot = RemotePlaybackSnapshot(item: track1);
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.id, track1.id);

    // NowPlayingItem can contain only the default cut, without MediaSources.
    provider.snapshot = RemotePlaybackSnapshot(item: video);
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    final returned = service.castItemNotifier.value!;
    expect(returned.runTimeTicks, 1800000000);
    expect(returned.mediaStreams.map((s) => s['Index']), [3, 7]);

    // A different version explicitly reported by the receiver wins.
    provider.snapshot = RemotePlaybackSnapshot(item: track1);
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    provider.snapshot = const RemotePlaybackSnapshot(
      item: item,
      mediaSourceId: 'default',
    );
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.runTimeTicks, item.runTimeTicks);
    expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 1);

    // The receiver can change cuts without changing the title ID.
    provider.snapshot = RemotePlaybackSnapshot(
      item: video,
      mediaSourceId: 'EXTENDED',
    );
    await service.nextTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.runTimeTicks, 1800000000);
    final extended = service.castItemNotifier.value!;
    expect(extended.mediaStreams.map((s) => s['Index']), [3, 7]);

    provider.snapshot = const RemotePlaybackSnapshot(
      item: item,
      mediaSourceId: 'default',
    );
    await service.previousTrack(target.kind);
    await Future<void>.delayed(Duration.zero);
    expect(service.castItemNotifier.value!.runTimeTicks, item.runTimeTicks);
    expect(service.castItemNotifier.value!.mediaStreams.single['Index'], 1);
  });

  test('empty source tracks preserve the active player’s audio and subtitles',
      () async {
    final service = CastService([_FakeRemoteProvider()]);
    addTearDown(service.dispose);
    const item = AggregatedItem(
      id: 'movie-1',
      serverId: 'srv-1',
      rawData: {
        'MediaStreams': [
          {'Type': 'Audio', 'Index': 3},
          {'Type': 'Subtitle', 'Index': 7},
        ],
        'MediaSources': [
          {'Id': 'extended', 'RunTimeTicks': 1800000000, 'MediaStreams': []},
        ],
      },
    );

    await service.playToTarget(target, item: item, mediaSourceId: 'extended');
    final cast = service.castItemNotifier.value!;
    expect(cast.mediaStreams, item.mediaStreams);
    expect(cast.runTimeTicks, 1800000000);
  });

  test('polling preserves richer item when id matches and switches on item change',
      () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);

    // Same track id with sparser snapshot payload should keep the richer item.
    provider.snapshot = RemotePlaybackSnapshot(
      state: 'playing',
      positionTicks: 1010000000,
      mediaSourceId: 'track-source',
      item: AggregatedItem(
        id: 'track-1',
        serverId: 'srv-1',
        rawData: const {'Id': 'track-1', 'Name': 'Money', 'Type': 'Audio'},
      ),
    );

    await service.playToTarget(target, item: track1);
    await Future<void>.delayed(Duration.zero);

    expect(service.remoteStateNotifier.value, 'playing');
    expect(service.remotePositionNotifier.value, 1010000000);
    expect(service.castItemNotifier.value, same(track1));

    // When the TV switches to a different item (e.g. a video), castItemNotifier updates.
    provider.snapshot = RemotePlaybackSnapshot(
      state: 'playing',
      positionTicks: 500000000,
      item: video,
    );
    await service.nextTrack(CastTargetKind.jellyfinSession);
    await Future<void>.delayed(Duration.zero);

    expect(provider.commands, contains('nextTrack'));
    expect(service.castItemNotifier.value?.id, 'movie-1');
    expect(service.castItemNotifier.value?.name, 'The Matrix');
    expect(service.remotePositionNotifier.value, 500000000);
  });

  test('nextTrack and previousTrack forward to CastTrackSkipControls and no-op otherwise',
      () async {
    final remote = _FakeRemoteProvider()
      ..snapshot = RemotePlaybackSnapshot(
        state: 'playing',
        positionTicks: 0,
        item: track2,
      );
    final noSkip = _NoSkipProvider();
    final service = CastService([remote, noSkip]);
    addTearDown(service.dispose);

    await service.playToTarget(target, item: track1);
    await service.nextTrack(CastTargetKind.jellyfinSession);
    await service.previousTrack(CastTargetKind.jellyfinSession);

    expect(
      remote.commands,
      ['playToTarget:track-1', 'nextTrack', 'previousTrack'],
    );

    // Non-skipping providers (e.g. Google Cast) must safely no-op.
    await service.nextTrack(CastTargetKind.googleCast);
    await service.previousTrack(CastTargetKind.googleCast);
  });

  test('play, pause, and seek optimistically update remote notifiers', () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);

    await service.playToTarget(target, item: track1);

    await service.pause(CastTargetKind.jellyfinSession);
    expect(service.remoteStateNotifier.value, 'paused');

    await service.play(CastTargetKind.jellyfinSession);
    expect(service.remoteStateNotifier.value, 'playing');

    await service.seek(CastTargetKind.jellyfinSession, positionTicks: 420000000);
    expect(service.remotePositionNotifier.value, 420000000);
  });

  test('a player transport action reaches the receiver, but stop stays local',
      () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);
    await service.playToTarget(target, item: track1);
    Future<void> run(Future<void> Function(CastTargetKind kind) action) =>
        action(CastTargetKind.jellyfinSession);

    for (final action in [
      TransportAction.pause,
      TransportAction.resume,
      TransportAction.next,
      TransportAction.nextAsFinished,
      TransportAction.previous,
    ]) {
      expect(await runCastTransport(service, action, run), isTrue);
    }
    expect(
      await runCastTransport(
        service,
        TransportAction.seek,
        run,
        position: const Duration(seconds: 42),
      ),
      isTrue,
    );
    expect(
      await runCastTransport(service, TransportAction.stop, run),
      isFalse,
    );

    expect(provider.commands, [
      'playToTarget:track-1',
      'pause',
      'play',
      'nextTrack',
      'nextTrack',
      'previousTrack',
      'seek:420000000',
    ]);
  });

  test('RemoteSessionCastProvider sends NextTrack/PreviousTrack and parses NowPlayingItem',
      () async {
    final sessionApi = _FakeSessionApi()
      ..sessions = [
        {
          'Id': target.id,
          'PlayState': {
            'IsPaused': false,
            'PositionTicks': 1230000000,
            'MediaSourceId': 'source-2',
            'AudioStreamIndex': 3,
            'VolumeLevel': 65,
          },
          'NowPlayingItem': {
            'Id': 'track-2',
            'Name': 'Us and Them',
            'Type': 'Audio',
            'RunTimeTicks': 4690000000,
          },
        },
      ];
    final provider = RemoteSessionCastProvider(
      _FakeClientFactory(_FakeClient(sessionApi)),
    );

    await provider.playToTarget(target, item: track1);
    await provider.nextTrack(CastTargetKind.jellyfinSession);
    await provider.previousTrack(CastTargetKind.jellyfinSession);

    expect(sessionApi.playStateCommands, [
      '${target.id}:NextTrack',
      '${target.id}:PreviousTrack',
    ]);

    final snap = await provider.fetchRemoteSnapshot(
      CastTargetKind.jellyfinSession,
    );
    expect(snap, isNotNull);
    expect(snap!.state, 'playing');
    expect(snap.positionTicks, 1230000000);
    expect(snap.mediaSourceId, 'source-2');
    expect(snap.audioStreamIndex, 3);
    expect(snap.volume, closeTo(0.65, 0.001));
    expect(snap.item?.id, 'track-2');
    expect(snap.item?.name, 'Us and Them');
    expect(snap.item?.serverId, 'srv-1');
  });

  test('polling merges missing RunTimeTicks into same-ID item without losing metadata',
      () async {
    final provider = _FakeRemoteProvider();
    final service = CastService([provider]);
    addTearDown(service.dispose);

    final partial = AggregatedItem(
      id: 'track-1',
      serverId: 'srv-1',
      rawData: const {
        'Id': 'track-1',
        'Name': 'Money',
        'Type': 'Audio',
        'MediaStreams': [
          {'Type': 'Audio', 'Codec': 'flac'},
        ],
      },
    );
    provider.snapshot = RemotePlaybackSnapshot(
      state: 'playing',
      positionTicks: 100000000,
      item: AggregatedItem(
        id: 'track-1',
        serverId: 'srv-1',
        rawData: const {
          'Id': 'track-1',
          'Name': 'Money',
          'Type': 'Audio',
          'RunTimeTicks': 3890000000,
        },
      ),
    );

    await service.playToTarget(target, item: partial);
    await Future<void>.delayed(Duration.zero);

    expect(service.castItemNotifier.value?.runTimeTicks, 3890000000);
    expect(service.castItemNotifier.value?.mediaStreams, hasLength(1));
  });

  test('stale in-flight poll from previous cast target is ignored after switch',
      () async {
    final completerA = Completer<RemotePlaybackSnapshot?>();
    var calls = 0;
    final provider = _FakeRemoteProvider();
    provider.onFetchSnapshot = () {
      calls++;
      if (calls == 1) return completerA.future;
      return Future.value(
        RemotePlaybackSnapshot(
          state: 'playing',
          positionTicks: 200000000,
          item: track2,
        ),
      );
    };
    final service = CastService([provider]);
    addTearDown(service.dispose);

    const targetB = CastTarget(
      id: 'tv-session-2',
      kind: CastTargetKind.jellyfinSession,
      title: 'Bedroom TV',
      subtitle: 'Moonfin for Android TV',
    );

    await service.playToTarget(target, item: track1);
    await service.playToTarget(targetB, item: track2);
    await Future<void>.delayed(Duration.zero);

    // The stale poll from target A resolves now and mustn't overwrite target B.
    completerA.complete(
      RemotePlaybackSnapshot(
        state: 'paused',
        positionTicks: 999000000,
        item: track1,
      ),
    );
    await Future<void>.delayed(Duration.zero);

    expect(service.activeTargetNotifier.value?.id, 'tv-session-2');
    expect(service.castItemNotifier.value?.id, 'track-2');
    expect(service.remoteStateNotifier.value, 'playing');
    expect(service.remotePositionNotifier.value, 200000000);
  });

  test('older overlapping same-target poll does not overwrite newer poll result',
      () async {
    final firstPoll = Completer<RemotePlaybackSnapshot?>();
    var calls = 0;
    final provider = _FakeRemoteProvider();
    provider.onFetchSnapshot = () {
      calls++;
      if (calls == 1) return firstPoll.future;
      return Future.value(
        RemotePlaybackSnapshot(
          state: 'playing',
          positionTicks: 50000000,
          item: track2,
        ),
      );
    };
    final service = CastService([provider]);
    addTearDown(service.dispose);

    await service.playToTarget(target, item: track1);
    // Trigger a newer poll via nextTrack while the initial poll is still in flight.
    await service.nextTrack(CastTargetKind.jellyfinSession);
    await Future<void>.delayed(Duration.zero);

    expect(service.castItemNotifier.value?.id, 'track-2');
    expect(service.remotePositionNotifier.value, 50000000);

    // The older poll resolves late with track1, so it's discarded.
    firstPoll.complete(
      RemotePlaybackSnapshot(
        state: 'paused',
        positionTicks: 900000000,
        item: track1,
      ),
    );
    await Future<void>.delayed(Duration.zero);

    expect(service.castItemNotifier.value?.id, 'track-2');
    expect(service.remoteStateNotifier.value, 'playing');
    expect(service.remotePositionNotifier.value, 50000000);
  });

  test('earlier poll still applies while a newer poll is still pending',
      () async {
    final firstPoll = Completer<RemotePlaybackSnapshot?>();
    final secondPoll = Completer<RemotePlaybackSnapshot?>();
    var calls = 0;
    final provider = _FakeRemoteProvider();
    provider.onFetchSnapshot = () {
      calls++;
      return calls == 1 ? firstPoll.future : secondPoll.future;
    };
    final service = CastService([provider]);
    addTearDown(service.dispose);

    await service.playToTarget(target, item: track1);
    // Start a second poll while the first is still pending.
    await service.nextTrack(CastTargetKind.jellyfinSession);

    // The first poll finishes before the second and still applies.
    firstPoll.complete(
      RemotePlaybackSnapshot(
        state: 'playing',
        positionTicks: 150000000,
        item: track1,
      ),
    );
    await Future<void>.delayed(Duration.zero);

    expect(service.remoteStateNotifier.value, 'playing');
    expect(service.remotePositionNotifier.value, 150000000);

    // Second poll finishes later and advances state cleanly.
    secondPoll.complete(
      RemotePlaybackSnapshot(
        state: 'playing',
        positionTicks: 250000000,
        item: track2,
      ),
    );
    await Future<void>.delayed(Duration.zero);

    expect(service.castItemNotifier.value?.id, 'track-2');
    expect(service.remotePositionNotifier.value, 250000000);
  });

  test('pending pause from previous cast session does not overwrite new session',
      () async {
    final pauseCompleter = Completer<void>();
    final provider = _FakeRemoteProvider();
    provider.onPause = () => pauseCompleter.future;
    provider.snapshot = RemotePlaybackSnapshot(
      state: 'playing',
      positionTicks: 100000000,
      item: track2,
    );
    final service = CastService([provider]);
    addTearDown(service.dispose);

    const targetB = CastTarget(
      id: 'tv-session-2',
      kind: CastTargetKind.jellyfinSession,
      title: 'Bedroom TV',
      subtitle: 'Moonfin for Android TV',
    );

    await service.playToTarget(target, item: track1);
    final pendingPause = service.pause(CastTargetKind.jellyfinSession);
    await service.playToTarget(targetB, item: track2);
    await Future<void>.delayed(Duration.zero);
    expect(service.remoteStateNotifier.value, 'playing');

    pauseCompleter.complete();
    await pendingPause;

    expect(service.remoteStateNotifier.value, 'playing');
  });

  test('in-flight poll started before pause does not overwrite paused state',
      () async {
    final stalePoll = Completer<RemotePlaybackSnapshot?>();
    final provider = _FakeRemoteProvider();
    provider.onFetchSnapshot = () => stalePoll.future;
    final service = CastService([provider]);
    addTearDown(service.dispose);

    await service.playToTarget(target, item: track1);
    await service.pause(CastTargetKind.jellyfinSession);
    expect(service.remoteStateNotifier.value, 'paused');

    // Poll started before pause resolves late with stale 'playing' state.
    stalePoll.complete(
      RemotePlaybackSnapshot(
        state: 'playing',
        positionTicks: 300000000,
        item: track1,
      ),
    );
    await Future<void>.delayed(Duration.zero);

    expect(service.remoteStateNotifier.value, 'paused');
  });
}
