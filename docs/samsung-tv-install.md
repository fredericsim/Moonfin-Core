# Installed Samsung TV app

Moonfin TV is a small, locally bundled Jellyfin client for Samsung TVs, targeting
Tizen 2.4 and newer, including the 2016 UN55KS8500. It uses a black background,
charcoal controls, a left sidebar, poster browsing and title screens with remote
navigation. A small, low-opacity artwork tint follows the focused Home title and
fades into the black background behind the rows. It uses a bounded 640px image and simple
gradients, with no CSS filters or animation. Missing artwork leaves a plain black
background. Settings defaults to **Red** (red accent) and also offers **Moonfin** (blue accent),
remembered on this TV. It omits the full theme editor, games and other extras. It runs ES5
JavaScript without Flutter, WebAssembly, service workers or web fonts.

The installed app has its own entry point in `tizen/tv/index.html` and its own
platform, player and feature modules. It shares the tested API/browsing engine
with `web/tv/`, but does not load the [TV browser page](tv-browser.md). Changes to
installed navigation, automatic discovery and AVPlay do not appear in the browser.

## Included features

- Home: Continue watching, Up next, recently added movies and series.
- Libraries and search with wrapping, scrollable card grids.
- Season buttons with All and an episode grid that appends further batches in place.
- Title details, resume/start over, audio and subtitle choices, streaming quality.
- Watched/unwatched actions; Favorites is omitted from both TV clients.
- Live TV channels and current programs supplied by Jellyfin.
- Quick Connect or password sign-in; optional server-scoped saved login.
- Basic settings for app theme, default quality and switching server.
- Registered media keys, Back navigation and exit confirmation.

Live TV requires channels already configured on Jellyfin and access for the signed-in
user. Installing this app does not provide IPTV channels or subscriptions.

## Native playback

The installed app uses Samsung **AVPlay** by default, rather than the browser's
HTML video/HLS loader. Jellyfin negotiates a conservative stream: H.264 SDR,
stereo AAC/MP3, up to 1080p/8 Mbps, with MP4/M4V/MKV direct playback when suitable.
Unsupported sources can be remuxed or transcoded by Jellyfin. The app automatically
retries with server conversion, then HTML video/hls.js if needed; there is no
manual compatibility or alternate-player selection in the installed UI.
Retries preserve the selected tracks, quality and playback position.

Version 0.2.5 adds **Resync audio** to the playback controls. It closes and reopens
the player at the current position, keeping quality, audio/subtitle selections,
the working player strategy, and pause state. Live TV rejoins the live edge.
Use this if sound falls behind the picture instead of exiting the video manually.
Recovery keeps the fullscreen container visible. If reloading the source ends
legacy video fullscreen, the app attempts to restore it when the stream is ready;
Stop/Back or explicitly exiting fullscreen cancels that restoration.

A lightweight watchdog checks playback once a second. A clock frozen for eight
seconds while the native player reports ready (or HTML video has buffered data)
can trigger the same restart. Where HTML video exposes frame timestamps, a
discrepancy of at least 500 ms sustained for four seconds can also trigger it,
after a five-second startup grace. Pauses, seeks, buffering, app suspension and
the end of a title discard fault observations. Automatic recovery is limited to
two restarts per viewing session, at least a minute apart; manual resync remains
available. Stop/Back cancels recovery.

AVPlay exposes one media clock, so this cannot automatically detect sound that
is delayed while that clock keeps advancing. Browser frame timing also cannot
measure soundbar/output latency or detect dialogue already misaligned in a file.
The manual action covers faults that the watchdog cannot observe.

Version 0.2.1 requests a four-second startup/resume buffer (Samsung's documented
minimum) and a five-second native buffering timeout, rather than leaving the
firmware's default ten-second buffer/twenty-second timeout in place. Unsupported
tuning calls are ignored on older firmware. Installed HLS requests use two-second
segments instead of six, while retaining two initial segments. Actual segment
lengths still depend on Jellyfin, the source keyframes and encoder.

Starting in 0.2.31, when the Up next countdown starts an episode, AVPlay
requests eight seconds of buffered video for startup and resume, with a
ten-second buffering timeout. This can add a short wait between episodes
to reduce early stalls. Direct starts and manual Next keep the four-second
buffer. The [Samsung AVPlay API](https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplay-api.html)
describes these settings under `setBufferingParam` and `setTimeoutForBuffering`.

A stalled first stream automatically retries after eight seconds; a converted
stream gets twelve seconds. An advancing native buffer can extend these to hard
limits of twelve/twenty seconds respectively. Automatic episode starts in AVPlay
allow an extra four seconds at each limit. Pausing during startup suspends the
timer until Play. Native playback is only considered
started when its clock advances, not merely when `play()` returns. A pending
native operation cannot hold the next attempt in a queue: that retry uses HTML
video while the native instance waits for safe cleanup. On-demand PlaybackInfo
requests have a separate fifteen-second deadline; live-tuner allocation retains
its longer response window for cleanup. Server/permission errors are surfaced
without repeating the same failed request for each player.

After at least three seconds of playback with advancing media time, the app
remembers the working strategy for that file, media source, tracks, quality,
server and browser user agent. Reopening the same selection skips failed
paths. The cache holds at most 24 entries for seven days and contains no media
URLs or tokens. Changed selections start fresh; a failed cached strategy is
removed. **Try again** bypasses the remembered strategy. These limits bound dead
attempts; they do not guarantee a particular time to first picture on a TV.

Netflix prepares multiple encoded versions in advance and serves them through
its delivery network. Jellyfin can instead need on-demand transcoding. Faster
client decisions cannot remove encoder startup, slow storage, weak Wi-Fi or
subtitle burning; server hardware acceleration and compatible source encodes
remain relevant to startup performance.

Selected subtitles are negotiated for server burning on AVPlay, because its
external subtitle API accepts local files rather than remote VTT URLs. This can
require transcoding even if the original video codec is playable. The server must
have working transcoding and the user must be allowed to use it. Installation
cannot add codecs to the TV or guarantee that every file will direct play.

Playback disables the Samsung screensaver; pause, stop, error, app hiding and exit
restore it. Leaving for TV Home or another input stops playback. Cleanup sends
best-effort Jellyfin stopped, encoder deletion and live-stream close requests.
AVPlay preparation/seek callbacks are guarded so late completion cannot restart a
stopped movie; native cleanup waits for an in-flight operation to complete.

Samsung references: [AVPlay API](https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplay-api.html)
and [screensaver guide](https://developer.samsung.com/smarttv/develop/guides/fundamentals/setting-screensaver.html).
Physical-TV playback still needs verification; Chrome tests simulate Samsung APIs.

## Build and automatic server selection

Select the prebuilt [Moonfin-TV.wgt](../installers/samsung/Moonfin-TV.wgt) in
Apps2Samsung, or rebuild it from source below. Its [package notes](../installers/samsung/README.md)
include the checksum and the command for regenerating the checked-in file.

Python 3 is sufficient; no Flutter or Tizen SDK is required:

```sh
python3 scripts/build-tizen-tv.py \
  --server http://192.168.1.50:8096 \
  --fallback-server https://jellyfin.example.com
```

The output is `build/tizen/Moonfin-TV.wgt`. Use addresses reachable by the TV,
including a Jellyfin base path if needed. `--fallback-server` is repeatable. Both
options are optional and editable on the TV. The builder rejects credentials,
query parameters and fragments; it never copies deployment configuration or logins.
A default build embeds no server address. The unsigned archive is reproducible.

At launch the app checks the saved server, the configured default, then fallbacks
in order, using anonymous `/System/Info/Public` requests. It restores only a login
saved for that particular server. If no configured server responds, it offers
manual entry and a bounded network scan using the TV's private IPv4 address and
common Jellyfin ports 8096/8920. Discovery is best effort: custom ports, base paths,
other subnets, CORS or TLS restrictions can require manual entry or build options.
Scanning the full subnet can take about a minute when unused addresses time out.
One discovered server is selected automatically; multiple servers remain choices.
Probes never include saved login tokens and cancel when leaving the screen.

## Install or update with Apps2Samsung

The [Homelab web deployment](../README.md#deploying-this-fork-to-moonbase)
updates the PWA and TV browser. To update the installed app, select the
[Samsung package](../installers/samsung/Moonfin-TV.wgt) from the desired
Moonfin-Core revision in Apps2Samsung.

The initial package was successfully installed and launched on the UN55KS8500
using Apps2Samsung's account-free Tizen certificate. Version 0.2.178 keeps the same
package ID, `MnfTV2016x.MoonfinTV`, and appears as **Moonfin TV**.

Version 0.2.178 preserves your scroll position when a card is partly visible
and stays in place. Home updates the background when a title disappears,
even if the remote is on the sidebar.

Version 0.2.177 keeps the selected card in view when Home reorders titles.
If that card disappears, the TV picks a visible replacement or waits for
the next section to load when Home is temporarily empty.

Version 0.2.176 keeps Home at your scroll position when a watch section
refreshes after you click a heading or leave a card near the screen edge.

Version 0.2.175 keeps rewatches available when the library understates
the runtime. A Home refresh preserves your scroll position and restores
the selected card when you dismiss the exit dialog.

Version 0.2.174 refreshes Continue watching and Up next when you return
to Home after the TV suspends the app. Finished episodes stay out of
Up next. You can still resume a rewatch from Continue watching.

Version 0.2.173 uses a pure black background in both Samsung app themes.

Version 0.2.172 preserves your resume position if you skip a title
before it starts and stop while the next one loads. During a skip,
the Play/Pause button shows what you can do to the incoming title.

Version 0.2.171 sends queued Stop reports in playback order on exit
so earlier titles keep their resume positions after a skip. Pressing Next
during an audio change at startup keeps the skipped title silent while
the destination loads.

Version 0.2.170 keeps a skipped title silent when you press Next
while Jellyfin or the TV is preparing playback. If you cancel the skip
or the next title fails to load, the original title follows your last
Play or Pause command.

Version 0.2.169 keeps a skipped episode silent while the next title
loads during cast startup. If you cancel a skip during an audio change,
the current title follows your last Play or Pause command even if the
audio change fails.

Version 0.2.168 sends the final playback position on exit while an
episode is finishing, even if an earlier progress update is pending.
When a cast loads, the TV keeps audio and subtitle changes separate
for each version of the title.

Version 0.2.167 sends a queued Stop on exit even if the player is
already hidden. Rapid skips during cast startup keep the last available
title when the queue ends with a deleted item. The TV checks overlapping
audio lists before choosing direct play.

Version 0.2.166 drops queued playback updates when the app sends Stop
on exit. Rapid skips still reach a playable title if the last entry was
deleted. The TV keeps the original audio track order when Jellyfin returns
a partial list so it can request the preferred soundtrack.

Version 0.2.165 keeps the last reachable title when you press Next or
Previous several times and Jellyfin confirms a skipped episode was deleted.
Pause and Seek still apply to the destination.

Version 0.2.164 sends pending playback updates before reporting Stop or
starting the next title on Jellyfin. The autoplay setting stays in effect
for the current session even when the TV cannot save it.

Version 0.2.163 checks phone track changes against the playing movie
even when the library lists outdated tracks. Resume restores commentary
and forced subtitles confirmed during playback setup and avoids guessing
between replacements with missing language tags.

Version 0.2.162 keeps a movie playing if a requested audio or subtitle
track number now belongs to a different type of stream. When an untagged
recording track disappears, the TV only switches to a unique match.

Version 0.2.161 leaves subtitles off when a recording loses an untagged
forced subtitle and several replacements are available. Resume keeps
the original track when it is still present or uses a unique match.

Version 0.2.160 keeps manually selected forced subtitles when you
resume a recording or open its episode card, even if Jellyfin omits the
language tag. If the track moves, the TV uses a unique forced match.

Version 0.2.159 retries a failed episode lookup when you press Next
or Previous. If the server is still unavailable, the current episode
keeps playing and you can try again.

Version 0.2.158 keeps your audio and subtitle choices when you start
a recording from its episode card. The TV checks for matching tracks
when Jellyfin opens the active stream.

Version 0.2.157 follows forced subtitles, commentary and audio
description when Jellyfin renumbers tracks as a recording resumes.
Default audio checks the account language even when Jellyfin lists
only one track and reports a different default.

Version 0.2.156 keeps forced subtitles selected when resuming a recording
whose tracks have moved. Phone audio changes follow the selected region
and commentary track when Jellyfin renumbers the recording’s streams.

Version 0.2.155 offers a retry when Jellyfin temporarily fails to
load an existing episode’s stream. Rapid skips during startup count
only titles still in the library. You can select forced subtitles on
recordings even when the language tag is missing.

Version 0.2.154 checks intermediate titles during rapid skips and
finishes normally when only deleted titles remain. If you change audio
and subtitles together on a recording, the TV verifies both choices
before switching streams.

Version 0.2.153 accounts for late reports of deleted titles when
you press Next or Previous twice. Recording track changes keep the chosen
language through playback setup. If the TV cannot confirm a requested
track, it leaves the current stream playing.

Version 0.2.152 counts playable titles when you press Next or Previous
several times. A skip during cast startup can pass multiple deleted titles.
Recording track changes follow matching audio and subtitles even when
Jellyfin leaves the previous track number unused.

Version 0.2.151 skips deleted titles in the cast queue and checks
that phone track changes belong to the selected version. If a recording
renumbers its tracks, the TV looks for the matching language and role
before switching. If the track is gone, playback continues.

Version 0.2.150 checks availability before restarting the current version
of a title. With an updated phone app, changing audio or subtitles uses
the TV’s playback position and keeps the pause state and queue intact.

Version 0.2.149 opens its own live stream when the phone sends a
tuner ID that only works on the phone. Recasting the same title without
a version checks availability before stopping playback. Track labels now
follow Jellyfin’s corrections to language regions and scripts.

Version 0.2.148 checks that a Next Up cast is available before stopping
the current video. Default audio now honors the file’s default track flag
when choosing how to play your preferred language. During track changes,
Fast Forward and Rewind start from the latest seek on your phone.

Version 0.2.147 checks the requested version before interrupting the
current video for a new cast. You can also cast Live TV channels from
the phone. Playback starts at the live edge and Stop releases the tuner.

Version 0.2.146 remembers corrected audio regions and subtitle scripts
across consecutive episodes. Default audio checks all known tracks on the
same file for your preferred language when Jellyfin sends partial lists.

Version 0.2.145 keeps audio and subtitle choices on Next when Jellyfin
returns a partial track list. It prefers the selected script or region
when available. Resume now uses its single automatic retry even if the
initial file lookup fails temporarily.

Version 0.2.144 retries Resume once after a temporary server failure
or an unavailable saved conversion. If a new cast fails, Play resumes
the original video. Codec-only labels such as “AAC Stereo” no longer
hide the library’s English audio selection.

Version 0.2.143 keeps seeks before and after Next on the correct titles
while checking a cast queue. Default audio uses the library’s English track
label when Jellyfin leaves it out during playback setup.

Version 0.2.142 keeps each title’s resume position separate when you skip
after a failed audio change or start another cast while the change is loading.

Version 0.2.141 saves your latest seek when you stop playback, return
Home or switch apps while audio and subtitle changes are still loading.

Version 0.2.140 remembers audio and subtitle choices when you replay an
episode from the grid after casting a movie and episode together. Home
keeps Continue watching at the top as shelves load until you navigate.

Version 0.2.139 saves your latest seek if you stop during an audio
change. While the TV checks a new cast queue, Fast Forward, Rewind and
timeline clicks wait for the correct title before moving playback.

Version 0.2.138 drops subtitles that disappear from a recording before
playback. Changing audio during a skip leaves the old title paused.
If the skip fails, Play resumes the original title.

Version 0.2.137 enables seeking when you pause HTML video after metadata
loads. Pausing while skipping an unavailable title preserves the next
episode’s resume point. Canceling a skip honors your last Play or Pause.

Version 0.2.136 checks cast positions against the runtime reported by
PlaybackInfo or the player. Repeated skips keep the latest Play or Pause
command, and retrying a failed audio switch keeps the latest seek.

Version 0.2.135 keeps the original cast queue if the series lookup fails
during an audio change. Pressing Play while skipping leaves the old
video paused. The HTML player also enables seeking and reports a paused
cast to Jellyfin as soon as the video metadata is available.

Version 0.2.134 keeps queued skips, seeks and track selections when
you change audio or subtitles while a cast is loading. If the first
lookup fails, Previous retries the version you selected.

Version 0.2.133 keeps pending skips and seeks when the first title
lookup fails. After a title finishes, Fast Forward and Rewind also
work while the requested episode loads.

Version 0.2.132 stops requesting a subtitle track when Jellyfin assigns
its number to another stream. If an episode you selected on the TV
fails to load, a pending Next or Previous command still takes effect.

Version 0.2.131 uses the corrected audio track for playback reports and
subtitle changes. If the decoder rejects a seek, playback retries at the
requested time. Back restores the cursor as soon as the selected library
card loads.

Version 0.2.130 removes obsolete audio choices when Jellyfin reassigns
a track number to video. Resume uses the corrected audio track on
the first request.

Version 0.2.129 keeps incoming casts active when you switch seasons.
Next and Previous from your phone also work while an episode you
selected on the TV is still loading.

Version 0.2.128 applies seeks to the incoming cast and preserves the
previous movie’s resume point. Automatic audio selection skips indexes
that Jellyfin has reassigned to subtitles or other streams.

Version 0.2.127 keeps corrected audio labels when episode details arrive
late and remembers audio and subtitle choices when you retry the next
episode. Fast Forward and Rewind now apply to an incoming cast while
Up next is on screen.

Version 0.2.126 checks for reassigned audio and subtitle tracks on Next
and matches manual selections when resuming an active recording. Fast
Forward and Rewind work while a cast or its next episode is loading.

Version 0.2.125 keeps the next episode’s resume point through Pause and
Play, and sends timeline clicks to the episode that’s loading. Next up
refreshes after a delayed watched edit without moving the grid cursor.
Audio and subtitle choices follow corrected track information while
retaining known languages and track roles when Jellyfin omits them.

Version 0.2.124 shows a red FREDFLIX wordmark on black during startup.

Version 0.2.123 keeps your seek position during decoder recovery. While
the next episode loads, Forward and Rewind apply to that episode. The TV
also remembers which tracks contain commentary when Jellyfin omits those
labels during playback setup.

Version 0.2.122 gives a new cast priority over an earlier Next request.
Episodes keep the selected subtitle language when Jellyfin swaps track
numbers. Default audio recognizes commentary and audio description even
when only the shorter track list identifies them.

Version 0.2.121 keeps Next and Previous commands while checking a new cast
queue. Episodes keep the selected language when Jellyfin corrects track
numbers. If Jellyfin identifies a track as commentary, Default audio checks
the other known soundtracks on the same file for regular English audio.

Version 0.2.120 applies Pause and Seek to the right title while checking a
replacement cast queue. Next keeps forced subtitles and checks the file
for commentary labels. Default audio uses the preferred language even
when Jellyfin lists only some of the file’s audio tracks.

Version 0.2.119 keeps your audio and subtitle choices when you resume a
recording and Jellyfin initially lists only the default track. Default audio
also checks the selected file’s language tags when the source omits them.

Version 0.2.118 checks recording track numbers again on Resume.
Next turns subtitles off if only full subtitles remain after you selected
forced subtitles. Next and Default audio let Jellyfin choose the soundtrack
if the only matching track turns out to be commentary.

Version 0.2.117 follows forced subtitles across episodes and corrects
the English audio selection when Jellyfin changes track numbers. If a
recording reassigns a track and the selected language is gone, the TV
uses the server’s default audio or turns subtitles off.

Version 0.2.116 updates playback options when a recording changes track
numbers. Next follows your audio and subtitle choices, including audio
description and forced subtitles. Default audio skips known commentary
even when Jellyfin omits its label during playback setup.

Version 0.2.115 uses known file languages when Jellyfin omits audio
tags. Next follows the selected language when a recording changes
track numbers during playback setup.

Version 0.2.114 checks for commentary when Jellyfin confirms the
available tracks. Default audio and Next keep the regular soundtrack
when available. You can still select commentary manually.

Version 0.2.113 remembers audio description and commentary that Jellyfin
identifies during playback. The TV checks your preferred language even
when Jellyfin returns a partial track list. If the decoder retries a phone
track change, Jellyfin still counts one play.

Version 0.2.112 keeps audio description across episodes when Jellyfin
identifies the track during playback setup. Changing audio or subtitles
from your phone no longer counts as another play.

Version 0.2.111 keeps the newest cast queue even if the previous cast
starts while the TV checks the queue. Finishing a movie takes priority
over an earlier Mark unwatched request. The TV also checks your preferred
audio language when Jellyfin reports only the default track for a file.

Version 0.2.110 honors a new cast queue or start time while another title
is loading. A partial rewatch keeps an unsaved movie completion, and
finishing an episode takes priority over an earlier Mark unwatched request.

Version 0.2.109 starts a new cast at the requested position even while
an audio change is pending. Next keeps your audio and subtitle languages
when Jellyfin returns incomplete track details for the same file.

Version 0.2.108 keeps your new cast queue when you change tracks during setup.
You can cast a different queue immediately after Stop. Next keeps your
audio and subtitle languages when Jellyfin lists the matching tracks
only during playback setup.

Version 0.2.107 resumes playback when you press Play while the TV checks a
track change and the current stream stays open. Next keeps your audio
and subtitle languages when Jellyfin supplies the tags during playback
setup for an in-progress recording.

Version 0.2.106 honors shorter episode queues sent from your phone.
If a track lookup fails, Next, Pause and Seek still take effect. Resync audio
keeps a pending track choice, and a later TV seek takes priority over an
earlier phone seek.

Version 0.2.105 keeps your queue and pause state when you change
audio and subtitles quickly. Previous and Next still work while the TV
checks the queue. A late track change cannot restart a finished episode.
If the check fails, the TV keeps your current playback settings.

Version 0.2.104 keeps your new queue when you recast at the same
position and respects a new start time when you also change tracks.
Movies and Search keep the watched badge and clear old progress when
you mark a title watched while results are loading.

Version 0.2.103 uses the latest start time and queue when you recast
while the first title is loading. Next keeps your audio and subtitle
languages when Jellyfin lists track numbers before it supplies language tags.

Version 0.2.102 uses the new queue and start time when you recast
an episode with a different track. Next keeps your audio and subtitle
languages when Jellyfin first lists them during playback setup. Home
refreshes Continue watching and Up next when a watched edit finishes.

Version 0.2.101 honors your preferred audio language even when
Jellyfin first lists it during playback setup. **Mark watched** clears
earlier resume points and preserves newer progress. A delayed episode
completion no longer undoes **Mark unwatched**.

Version 0.2.100 recognizes playback positions Jellyfin calculates
between TV updates. A delayed track selection no longer reopens a skipped
episode or resets the queue. If a late stop clears the phone’s controls
after an audio switch, the TV immediately reports the active stream again.

Version 0.2.99 ignores delayed audio changes for the previous title
when you seek as the next episode starts. If **Mark watched** fails
while Jellyfin is saving episode completion, the TV keeps the successful
automatic update and any newer rewatch progress.

Version 0.2.98 keeps your **Mark unwatched** choice when a delayed save
overlaps a new stop. A failed manual edit no longer cancels automatic
episode completion. Reselecting a subtitle during startup preserves your
cast even when the phone leaves the media version for the TV to choose.

Version 0.2.97 preserves your latest playback position, pause state,
audio track and queue when you reselect a subtitle while a cast loads.
Audio and subtitle choices remain in **Playback options** even if Jellyfin
omits them when the TV requests your preferred audio track.

Version 0.2.96 keeps your position and queue when you reselect a
subtitle before your phone receives the first playback update. Home,
library and search cards show your latest progress during the session
even if Jellyfin cannot save it.

Version 0.2.95 keeps your cast paused and preserves its queue when you
reselect audio during startup. Casting the same subtitle at a new position
now starts playback there. If Jellyfin rejects a movie's final stop report,
the TV retries saving both the watched status and the resume point.

Version 0.2.94 retries the save if Jellyfin rejects a stop report.
Your resume point remains available for this session even if the retry
fails. When Jellyfin omits a cut's runtime, the TV uses the player's
duration for the title and progress bar.

Version 0.2.93 lets you cast the same movie at a new position with
the same audio track. You can pause an episode while it loads. Leaving
the app cancels a pending episode selection even without a remote connection.

Version 0.2.92 keeps your queue, pause state and resume point when
you reselect default audio or Subtitles Off while a cast starts. Next
remembers the audio language even if a recording's track moves to a
new index and loses its language tag.

Version 0.2.91 keeps your choice of soundtrack when a recording's tracks
change indexes without language tags. The TV remembers your audio and
subtitle languages when Jellyfin temporarily reports them as unknown.

Version 0.2.90 keeps your choice of main audio, commentary or audio
description when Jellyfin renumbers a recording's tracks. Next uses the
saved audio and subtitle languages if a replay omits the language tags.

Version 0.2.89 uses the episode's track list when Jellyfin confirms a
single file without listing its tracks. Next keeps your audio and subtitle
languages when available and distinguishes the main soundtrack from
commentary and audio description.

Version 0.2.88 clears the resume point when you finish an episode or
mark it watched, even if an earlier audio change reports its stop late.

Version 0.2.87 keeps your latest resume position when a delayed audio
change reports an earlier stop. If you stop while the TV is still seeking,
the TV saves the position you selected on the timeline.

Version 0.2.86 uses the playback duration to handle seeks during cast
startup, even when the library lists a shorter runtime. When Jellyfin
confirms the same file without listing its tracks, the next episode
keeps your audio and subtitle languages if they are available.

Version 0.2.85 checks that a recording is available before stopping
the current video. If you change audio and pause while the next episode
loads, the TV keeps your saved position. Default audio checks your Jellyfin
language preference even when the track list is empty for that version.
Playback options include additional tracks Jellyfin finds during playback.

Version 0.2.84 keeps audio and subtitle controls available after
Next when the library omits tracks that Jellyfin found during playback.
Recordings remember your chosen languages when the server temporarily
returns an empty track list. Changing one track on the phone preserves
the other language even if Jellyfin renumbers the tracks.

Version 0.2.83 retries with the server's audio choice if automatic
language selection requires conversion and Jellyfin cannot provide it.
This can play the file in its original language. Manual track choices
still take priority. Recordings now recognize equivalent language tags
and clear a subtitle selection when the last subtitle track disappears.

Version 0.2.82 keeps your selected audio and
subtitle languages when Jellyfin renumbers a recording's tracks
and you return through Resume, an episode card or Previous.
If the original languages disappear, playback falls back to default
audio and turns off unavailable subtitles.

Version 0.2.81 uses your Jellyfin account's preferred audio language
for movies and episodes. With **Default audio** selected, the TV looks
for that language, then English, then uses Jellyfin's choice. It checks
each episode separately because track numbers can change. You can still
choose a specific track in **Playback options**.

Version 0.2.80 keeps saved progress when Jellyfin confirms a longer
runtime than the library shows. Previous checks the recording’s
current audio and subtitle tracks if their numbers have changed.

Version 0.2.79 keeps the destination's saved position if you pause
while switching titles. Episode details use the runtime confirmed
by the player. Resume checks the latest length of a growing recording,
and episode cards and Next prefer its active stream unless you chose
a specific version.

Version 0.2.78 opens the active stream from an in-progress episode
card and checks a requested recording file before stopping the
current video. Resume uses the selected cut's duration, and Up next
matches audio and subtitles against the recording's latest track list.

Version 0.2.77 checks for the saved file on Resume even after you
use Next and Previous to return to a recording. If a movie ends
during a skip and a new cast fails, the TV restores Up next.

Version 0.2.76 matches audio and subtitles to the active recording.
If the recording has no track list, the TV uses its defaults. If a
track change fails and the queued recording is also unavailable,
you can retry the original video.

Version 0.2.75 checks that a queued recording is still available
before stopping the current video. Repeating Subtitles Off during
startup keeps the cast queue, selected audio and pause state.

Version 0.2.74 keeps the current video playing if Jellyfin reports
that a queued episode is unavailable. The TV only switches to a
replacement file that Jellyfin confirms in PlaybackInfo.

Version 0.2.73 checks queued recordings again when playback starts.
If a recording ended while you watched another title, the TV plays
the saved file. Next and Previous retry a failed lookup on demand
after a temporary server or network error.

Version 0.2.72 checks for a playable source before interrupting the
current video on a title-only cast. Next looks up active recordings
in the cast queue. Resume keeps the saved position when the source
duration is missing and switches to the saved file with its default
tracks if the recording has ended.

Version 0.2.71 looks up the active stream when a recording is cast
without a source ID. Previous can play the saved file after recording
ends. Resume now checks the selected cut's duration from Jellyfin when
the library omits it.

Version 0.2.70 checks for the active recording when you use Previous
or Next after resuming on the TV. It keeps your audio and subtitles
while the stream is available and can use the file once recording ends.

Version 0.2.69 keeps Resume on the active recording stream with its
selected audio and subtitles after Next and Previous. Back now shows
the latest stop position when you return to a cached episode.

Version 0.2.68 supports casting video trailers and recordings. For a
recording in progress, the TV checks Jellyfin for the active stream if
the library lists only the file. If the requested version is unavailable,
the current video keeps playing.

Version 0.2.67 saves phone track changes on the title page only after
Jellyfin accepts them. If a change fails, Resume and episode cards
keep the last working audio and subtitle selections.

Version 0.2.66 keeps the last working tracks for Previous if Jellyfin
rejects an audio change while Next is loading. Resume and Play from
beginning now use the selected version's duration. If the TV learns
the duration during startup, it checks the saved position then.

Version 0.2.65 keeps Next, Pause and Seek intact if Jellyfin rejects an
audio change. When the TV discovers a version during startup, it checks
the start time against that version's duration. If a remembered episode
version disappears, selecting the card plays the available replacement
with its default audio and subtitles off.

Version 0.2.64 keeps playback paused when you repeat Subtitles Off while
your phone still shows an earlier position. Switching cuts at the same
time also blocks delayed selections for tracks unique to the previous cut.

Version 0.2.63 keeps your pause state, audio track and queue if you select
Subtitles Off again while the first change is still loading.

Version 0.2.62 keeps playback paused and preserves the audio track and
queue when you select Subtitles Off twice. If the TV starts at a different
time than the phone requested, a late track change no longer undoes Back.

Version 0.2.61 ignores delayed phone track selections tied to the previous
cut while the new cut starts and during the next two phone polls. Once
the new cut reports the same position, its track controls work there too.

Version 0.2.60 supports casting music videos. If you seek with the TV
remote during startup and press Back, a delayed audio change no longer
reopens the title. Switching cuts also ignores late track selections
from the previous cut while the new one loads.

Version 0.2.59 keeps a delayed track change from reopening a title if
you seek from your phone while playback starts or the next title loads.

Version 0.2.58 ignores delayed phone track changes when you stop before
playback starts. If you change audio and skip ahead, a late subtitle
selection can no longer reopen the previous episode.

Version 0.2.57 keeps the queue intact when a delayed phone track change
arrives after several seeks and a skip. For playback from the episode
grid, Next and Previous cancel each other while the TV is still looking
up adjacent episodes.

Version 0.2.56 ignores delayed phone track changes for each title you
skip within 10 seconds. If you pause and resume while the next title
loads, playback uses its saved position unless you seek to another time.

Version 0.2.55 ignores delayed phone track changes for the previous title
for 10 seconds after Next or Stop. You can still cast a specific version
immediately. Previous restores your tracks even when the server changes
the capitalization of the source ID.

Version 0.2.54 keeps your selected audio on Resume even if you changed
tracks while episode details were loading. A track change for the
previous title no longer interrupts a new cast. Up next keeps its queue
when the phone reports that playback has stopped.
Back also keeps your scroll position when a Home card sits at the edge
of the screen.

Version 0.2.53 lets you navigate Home while other sections load and
restores your cursor when its section appears. Phone audio changes keep
the selected streaming quality while episode details load. Late track
changes during Up next no longer restart the episode you just finished.

Version 0.2.52 remembers your audio choice when several tracks share a
language. Following the Previous episode link and going Back keeps the
selected version, audio and subtitles. Changing audio from your phone
preserves the episode grid cursor. Try again keeps a paused cast paused.

Version 0.2.51 keeps your position, subtitles and pause state when you
resume on the TV and change audio on your phone. Previous remembers the
tracks for the same episode and version when language tags are missing.

Version 0.2.50 remembers each episode's version, audio and subtitles when
you change the season filter and use Back to return to an earlier episode.

Version 0.2.49 keeps the queue, subtitles and pause state when you tap the
default audio track again on your phone. Returning to an episode with Back
restores the audio and subtitle choices for that version.

Version 0.2.48 cancels unfinished audio and subtitle changes when an episode
ends so it stays on Up next. A new cast or a requested skip still goes through.
The remote Home command also closes the Exit Moonfin dialog.

Version 0.2.47 uses the TV's current position when a phone track change
finishes loading. If the lookup fails, the current video still follows
any seek you sent while waiting.

Version 0.2.46 keeps the TV's latest playback position when you change audio
or subtitles on your phone, even if the TV is still seeking.

Version 0.2.45 keeps your latest seek when you change audio while Jellyfin
prepares the stream. Back and Previous use the episode version you selected
when checking the runtime and resume position.

Version 0.2.44 remembers the selected cut when you return to an episode
through the grid. Changing tracks while a cast loads preserves any seek
you already requested. If Jellyfin fails to save rewatch progress, the TV
shows a warning and keeps the position for the current session. It retries
temporary failures once unless a newer stop or watched edit supersedes them.

Version 0.2.43 preserves the latest stop position when a delayed rewatch
save arrives. Previous uses the selected cut's audio tracks. Changing audio
while a cast loads keeps the queue and subtitles, and Play/Pause controls
the incoming title.

Version 0.2.42 keeps the audio and subtitles selected on the phone when
you resume a cast on the TV. If an episode's library entry omits its tracks,
the TV checks PlaybackInfo for matching languages before starting the episode.

Version 0.2.41 keeps the remote cursor in the same column when you hold
Down while Movies loads the next row. Selecting the active audio track
again preserves the queue, subtitles and pause state. Episode cards keep
the selected cut's resume point, and the next episode uses the audio
language from playback when the library omits the track list.

Version 0.2.40 checks PlaybackInfo when you return to a queued title whose
library entry omits the selected version. Previous and Resume keep the
selected cut. Tapping the active subtitle on the phone leaves the video,
audio track and queue unchanged, even when paused.

Version 0.2.39 checks Jellyfin's PlaybackInfo when a title omits its media
versions. The current video keeps playing if the requested version is
unavailable. Resuming while a paused skip loads preserves the destination's
saved position. Previous also keeps the latest stop position when Jellyfin
confirms it after the TV has loaded the episode list.

Version 0.2.38 starts immediate replays at the beginning while Jellyfin saves
completion. Next and Previous preserve the destination's resume position
when paused. During a cast handoff, Play on the remote applies to the incoming
video and leaves the outgoing video paused.

Version 0.2.37 accepts Pause on the TV remote while a cast is loading and
retries if playback stalls before the first frame after you resume. Mark
watched updates queued episodes even if the TV already loaded them. If the
phone requests a missing version, the current video keeps playing.

Version 0.2.36 keeps your rewatch position if you reopen a series while the
save is pending. Pausing from the TV or phone while a new cast loads silences
the current video and starts the new one paused. Switching versions also
updates the runtime on the open detail page.

Version 0.2.35 remembers the phone's selected cut even when you skip before
playback starts. If Mark unwatched finishes after you stop a replay, the
episode card and Resume button both use the newer stop position.

Version 0.2.34 restores the combined Play/Pause key on Up next when autoplay
is off. The TV remembers Next and Previous presses while a phone track change
loads. If you pause during an initial seek, AVPlay reports the paused position
to Jellyfin from the first playback update.

Version 0.2.33 remembers which version of a title played at each queue position.
Previous uses that version's duration when resuming. A failed phone audio change
preserves a pending skip, pause and seek. A cast with a missing or null start
position uses saved progress. An explicit zero starts from the beginning.

Version 0.2.32 preserves the latest resume point when you return to a paused
queue item while Jellyfin saves progress. Casting checks the playback position
against the selected version's duration. Previous cancels a pending Next, and
an unavailable title farther down the queue leaves neighboring titles playable.
If an episode ends while Previous is loading, the TV still honors that command.

Version 0.2.31 keeps the destination's resume point when you skip while paused.
Phone track changes retain the original queue even when Jellyfin appends
episodes. Repeated skips advance through the queue and Previous works on
Up next. Home keeps the focused card visible as other sections load.

Version 0.2.30 keeps your resume position if you pause and stop before local
playback starts. Skipping while paused keeps the next title paused. During
a phone track change, Pause on either device silences the current track and
keeps the replacement paused. Pending skips and seeks carry over too.

Version 0.2.29 preserves a newer rewatch position when a watched save arrives
late. Play and Pause on the TV also apply to the next title while it loads.
A fresh cast starts with default audio and subtitles off unless the sender
selects tracks. The detail page reuses the title fetched for playback.

Version 0.2.28 keeps both titles paused when you send Next and Pause during
the initial cast lookup. Decoder recovery and audio resync preserve a pending
skip, seek and pause. A quick rewatch keeps the watched badge and the newer
resume position. If the browser blocks autoplay, press Play once to retry.

Version 0.2.27 applies Pause and Seek to the requested queue item while it
loads. A new cast that specifies a media source starts with its own queue
and playback state. Older phones that omit the source can still change a
single track on the current cast. Delayed watched confirmations preserve
rewatch progress. Returning to a series closes the episode audio menu and
keeps focus on a season button selected while the grid loads.

Version 0.2.26 honors Pause during startup and after a failed seek. Rapid audio
and subtitle changes keep both selections. Next and Previous wait for the
requested queue item to load. Advancing within a series preserves the loaded
grid, scroll position and remote cursor. Recasting a finished movie right away
keeps its watched badge.

Version 0.2.25 starts a fresh cast when the phone sends both audio and subtitle
selections. Changing one track from the mini-player still keeps the queue.
Play/Pause works during a seek, and Back keeps the selected Home card in view
when the shelves change. Next, Previous and autoplay preserve the episode filter.
Episode cards and detail controls resume saved positions over ten seconds.

Version 0.2.24 keeps the cast queue when you change audio or subtitles on your
phone. Casts at the end of a title restart from the beginning. Decoder recovery
respects Pause, and you can pause and resume the autoplay countdown. Loading
more library cards preserves your new selection. Leaving a series releases
its episode grid, and finished movies clear their progress bars.

Version 0.2.23 remembers the latest remote seek during playback setup. Next and
Previous become available independently as their titles load. Back closes the
audio menu when returning to the episode grid. Delayed episode lookups and
watched saves preserve newer watched edits and resume positions.

Version 0.2.22 applies seeks to the incoming cast and keeps the current title
playing if the requested episode is missing. Pausing just after AVPlay starts
keeps reporting and seeking active. Mark watched takes precedence over a
pending stop, and episode grids show rewatch progress. Saved positions at or
past the end restart from zero. A failed title request shows a retry option
and removes the previous title's playback controls.

Version 0.2.21 keeps the latest resume point during a quick replay or a delayed
watched save. Resuming a cast retains the selected media version and tracks.
Pause works while the TV looks up a cast, local Play resumes during startup,
and Next skips playback attempts for invalid queue entries.

Version 0.2.20 resumes rewatches from the saved position and keeps watched
controls and episode cards in sync. Back and Stop cancel pending selections.
Casts survive automatic recovery and delayed saves, close open track dialogs,
and reset track choices when the source changes. Pause works during startup,
Next can advance after completion, and queued movies use title labels.

Version 0.2.19 gives pending cast selections priority over an older autoplay
countdown and cancels them on local Stop/Back. Episode activation revalidates watched
progress; replaying the current title preserves history and playback choices.
Queue directions fail independently, transitions match audio against the selected
media source, delayed title renders preserve playback retry controls, and Stop
restores focus to a usable control.

Version 0.2.18 preserves the phone's cast queue for Next, Previous and completion.
Season changes cancel pending episode selections and disable old cards while the
new list loads. Delayed title responses no longer cancel newer remote Play commands,
and playback dismisses the exit confirmation before taking focus. Episode completion
enters the cache only after the watched save succeeds. Series progress bars keep
their aggregate percentage, and switching servers closes the old remote connection.

Version 0.2.17 makes the card grids smaller, with six episodes across at 1080p
and five at 720p. Episode OK/click starts playback; focus and hover leave the
series detail header alone.

Version 0.2.16 registers the installed TV app as a remote playback receiver for
Moonfin/Jellyfin on your phone. It receives Play, Pause, Resume, Seek, Stop and
episode-skip commands, reconnects after connection loss, and disconnects on sign-out
or when the TV app leaves the foreground. Episode OK/click starts playback.
Its focus/hover detail previews are removed in 0.2.17; the six-episode cache
remains bounded for explicit detail loads and playback.

Version 0.2.15 refreshes retained resume bars when playback stops mid-episode and
releases cancelled season lists immediately instead of retaining them until the
title page closes.

Version 0.2.14 updates retained episode badges after Jellyfin confirms completion,
including delayed saves and successful retries after a save failure.

Version 0.2.13 restores the original Home section when a title appears in several
sections, restores saved season filters on Back/Forward, and updates watched
badges in retained episode cards as soon as a watched/unwatched action succeeds.

Version 0.2.12 fixes cursor/scroll jumps during incremental loading, restores later
episode batches when returning, retries failed season loads, and shows a visible
choice list for audio, subtitles and quality. Next episode, View series and More
about this title shortcuts have been removed from title pages.

Version 0.2.10 shows Home and libraries as wrapping card grids, removes Favorites,
and combines season buttons with a scrolling episode list. Filters and episode
selection retain the existing list instead of replacing the entire page.

Version 0.2.9 fixes the initial “Connecting to your server…” screen getting stuck
on 2016 TVs. Their WebKit rejects function declarations inside strict conditional
blocks, even though modern Chrome accepts them. The shared Home shelf renderer
now uses a function expression. TV script checks enforce that older syntax rule;
the corrected startup was also verified against the UN55KS8500's actual engine
and loaded its Home page using the saved login.

1. Keep the Mac and TV on the same network. On an M4 Mac use Apps2Samsung's
   **macOS arm64** build. Select the TV in Apps2Samsung.
2. For initial setup, open the TV's **full Apps catalogue**, then enter `12345`.
   A USB keyboard works if the Smart Remote's keypad does not. Entering digits on
   Live TV only changes channels and will not open Developer Mode.
3. Enable Developer Mode, enter the Mac's Host PC IP shown in Apps2Samsung, then
   fully restart the TV. A brief power off/on may only enter standby.
4. Select **Settings → Installing → Signing → Tizen certificate** in Apps2Samsung.
   Reuse the certificate that signed the previous installation when updating.
5. Start installing, choose **Select a source → File**, and select the new
   `build/tizen/Moonfin-TV.wgt`. Apps2Samsung signs it locally and transfers it.
6. Open **Moonfin TV**. A configured reachable server is selected automatically;
   sign in if the app does not already have a saved session.

A local rebuild does not require pushing Git changes. The generated `.wgt` contains
the current workspace code. Updating source files alone does not update the app
already installed on the TV; rebuild and install the package again.

Do not uninstall first: uninstalling clears the app's saved settings/login.
An author-certificate mismatch means the installer must use the original signing
certificate. Back it up through Apps2Samsung. Other TVs can reject a generic Tizen
certificate; an unsigned package does not bypass Samsung's signing checks.

Apps2Samsung 3.3.1 could crash after certificate preparation with a missing `SignIn`
key; the certificate could already have been saved before the crash. This was
[fixed by its maintainer](https://github.com/Apps2Samsung/Apps2Samsung/pull/1144).
Its [FAQ](https://github.com/Apps2Samsung/Apps2Samsung/wiki/FAQ) and
[signing settings](https://github.com/Apps2Samsung/Apps2Samsung/wiki/Configuration#installing)
cover discovery, Developer Mode and certificate troubleshooting.

## Verification

```sh
python3 test/tizen-tv/build_test.py
npm ci --prefix test/tv-browser --ignore-scripts
npm test --prefix test/tv-browser
```

The package checks validate the manifest, launch assets, icon, configured addresses,
unsigned contents and reproducibility. The Chrome suite loads the actual extracted
package and tests login, discovery, library actions, live TV, remote input,
screensaver transitions, native playback, retry behavior, resume, cancellation and
cleanup. It also exercises the independent browser frontend. Tests require Python
3, Node 22+ and Chrome; they do not emulate Samsung firmware or its decoder.

On the physical TV check: automatic server selection, remote navigation, a movie
with pause/resume/seek, another audio track, a subtitle, and Back/TV Home during
playback. Leave a movie running beyond the usual screensaver timeout. Use Live TV
only if it is already configured on Jellyfin.
