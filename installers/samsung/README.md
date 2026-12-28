# Samsung TV installer

Select [Moonfin-TV.wgt](Moonfin-TV.wgt) in Apps2Samsung to sign and install
**Moonfin TV 0.2.178** over the existing app using its existing signing certificate.

Home refreshes the background when a title disappears and preserves your
scroll position when a card stays partly visible. If the selected card
disappears, the remote selects a visible replacement as soon as one is available.

Home keeps your scroll position even when no card is selected or a card
is near the screen edge. Closing the exit dialog restores your selection.
Continue watching keeps rewatches available when the library reports a
shorter runtime than the video.

When the app wakes on Home, Continue watching and Up next refresh
without reloading the rest of the page. Finished episodes stay out of Up next.

Both Samsung app themes use a pure black background.

The TV preserves your resume position if you skip a title
before it starts and stop while the next one loads. During a skip,
the Play/Pause button shows what you can do to the incoming title.

The TV sends queued Stop reports in playback order on exit
so earlier titles keep their resume positions after a skip. Pressing Next
during an audio change at startup keeps the skipped title silent while
the destination loads.

The TV keeps a skipped title silent when you press Next
while Jellyfin or the TV is preparing playback. If you cancel the skip
or the next title fails to load, the original title follows your last
Play or Pause command.

The TV keeps a skipped episode silent while the next title
loads during cast startup. If you cancel a skip during an audio change,
the current title follows your last Play or Pause command even if the
audio change fails.

The TV sends the final playback position on exit while an
episode is finishing, even if an earlier progress update is pending.
When a cast loads, the TV keeps audio and subtitle changes separate
for each version of the title.

The TV sends a queued Stop on exit even if the player is
already hidden. Rapid skips during cast startup keep the last available
title when the queue ends with a deleted item. The TV checks overlapping
audio lists before choosing direct play.

The TV drops queued playback updates when the app sends Stop
on exit. Rapid skips still reach a playable title if the last entry was
deleted. The TV keeps the original audio track order when Jellyfin returns
a partial list so it can request the preferred soundtrack.

The TV keeps the last reachable title when you press Next or
Previous several times and Jellyfin confirms a skipped episode was deleted.
Pause and Seek still apply to the destination.

The TV sends pending playback updates before reporting Stop or
starting the next title on Jellyfin. The autoplay setting stays in effect
for the current session even when the TV cannot save it.

The TV checks phone track changes against the playing movie
even when the library lists outdated tracks. Resume restores commentary
and forced subtitles confirmed during playback setup and avoids guessing
between replacements with missing language tags.

The TV keeps a movie playing if a requested audio or subtitle
track number now belongs to a different type of stream. When an untagged
recording track disappears, the TV only switches to a unique match.

The TV leaves subtitles off when a recording loses an untagged
forced subtitle and several replacements are available. Resume keeps
the original track when it is still present or uses a unique match.

The TV keeps manually selected forced subtitles when you
resume a recording or open its episode card, even if Jellyfin omits the
language tag. If the track moves, the TV uses a unique forced match.

The TV retries a failed episode lookup when you press Next
or Previous. If the server is still unavailable, the current episode
keeps playing and you can try again.

The TV keeps your audio and subtitle choices when you start
a recording from its episode card. The TV checks for matching tracks
when Jellyfin opens the active stream.

The TV follows forced subtitles, commentary and audio
description when Jellyfin renumbers tracks as a recording resumes.
Default audio checks the account language even when Jellyfin lists
only one track and reports a different default.

The TV keeps forced subtitles selected when resuming a recording
whose tracks have moved. Phone audio changes follow the selected region
and commentary track when Jellyfin renumbers the recording’s streams.

The TV offers a retry when Jellyfin temporarily fails to
load an existing episode’s stream. Rapid skips during startup count
only titles still in the library. You can select forced subtitles on
recordings even when the language tag is missing.

The TV checks intermediate titles during rapid skips and
finishes normally when only deleted titles remain. If you change audio
and subtitles together on a recording, the TV verifies both choices
before switching streams.

The TV accounts for late reports of deleted titles when
you press Next or Previous twice. Recording track changes keep the chosen
language through playback setup. If the TV cannot confirm a requested
track, it leaves the current stream playing.

The TV counts playable titles when you press Next or Previous
several times. A skip during cast startup can pass multiple deleted titles.
Recording track changes follow matching audio and subtitles even when
Jellyfin leaves the previous track number unused.

The TV skips deleted titles in the cast queue and checks
that phone track changes belong to the selected version. If a recording
renumbers its tracks, the TV looks for the matching language and role
before switching. If the track is gone, playback continues.

The TV checks availability before restarting the current version
of a title. With an updated phone app, changing audio or subtitles uses
the TV’s playback position and keeps the pause state and queue intact.

The TV opens its own live stream when the phone sends a
tuner ID that only works on the phone. Recasting the same title without
a version checks availability before stopping playback. Track labels now
follow Jellyfin’s corrections to language regions and scripts.

The TV checks that a Next Up cast is available before stopping
the current video. Default audio now honors the file’s default track flag
when choosing how to play your preferred language. During track changes,
Fast Forward and Rewind start from the latest seek on your phone.

The TV checks the requested version before interrupting the
current video for a new cast. You can also cast Live TV channels from
the phone. Playback starts at the live edge and Stop releases the tuner.

The TV remembers corrected audio regions and subtitle scripts
across consecutive episodes. Default audio checks all known tracks on the
same file for your preferred language when Jellyfin sends partial lists.

The TV keeps audio and subtitle choices on Next when Jellyfin
returns a partial track list. It prefers the selected script or region
when available. Resume now uses its single automatic retry even if the
initial file lookup fails temporarily.

The TV retries Resume once after a temporary server failure
or an unavailable saved conversion. If a new cast fails, Play resumes
the original video. Codec-only labels such as “AAC Stereo” no longer
hide the library’s English audio selection.

The TV keeps seeks before and after Next on the correct titles
while checking a cast queue. Default audio uses the library’s English track
label when Jellyfin leaves it out during playback setup.

The TV keeps each title’s resume position separate when you skip
after a failed audio change or start another cast while the change is loading.

The TV saves your latest seek when you stop playback, return
Home or switch apps while audio and subtitle changes are still loading.

The TV remembers audio and subtitle choices when you replay an
episode from the grid after casting a movie and episode together. Home
keeps Continue watching at the top as shelves load until you navigate.

The TV saves your latest seek if you stop during an audio
change. While the TV checks a new cast queue, Fast Forward, Rewind and
timeline clicks wait for the correct title before moving playback.

The TV drops subtitles that disappear from a recording before
playback. Changing audio during a skip leaves the old title paused.
If the skip fails, Play resumes the original title.

The TV enables seeking when you pause HTML video after metadata
loads. Pausing while skipping an unavailable title preserves the next
episode’s resume point. Canceling a skip honors your last Play or Pause.

The TV checks cast positions against the runtime reported by
PlaybackInfo or the player. Repeated skips keep the latest Play or Pause
command, and retrying a failed audio switch keeps the latest seek.

The TV keeps the original cast queue if the series lookup fails
during an audio change. Pressing Play while skipping leaves the old
video paused. The HTML player also enables seeking and reports a paused
cast to Jellyfin as soon as the video metadata is available.

The TV keeps queued skips, seeks and track selections when
you change audio or subtitles while a cast is loading. If the first
lookup fails, Previous retries the version you selected.

The TV keeps pending skips and seeks when the first title
lookup fails. After a title finishes, Fast Forward and Rewind also
work while the requested episode loads.

The TV stops requesting a subtitle track when Jellyfin assigns
its number to another stream. If an episode you selected on the TV
fails to load, a pending Next or Previous command still takes effect.

The TV uses the corrected audio track for playback reports and
subtitle changes. If the decoder rejects a seek, playback retries at the
requested time. Back restores the cursor as soon as the selected library
card loads.

The TV removes obsolete audio choices when Jellyfin reassigns
a track number to video. Resume uses the corrected audio track on
the first request.

The TV keeps incoming casts active when you switch seasons.
Next and Previous from your phone also work while an episode you
selected on the TV is still loading.

The TV applies seeks to the incoming cast and preserves the
previous movie’s resume point. Automatic audio selection skips indexes
that Jellyfin has reassigned to subtitles or other streams.

The TV keeps corrected audio labels when episode details arrive
late and remembers audio and subtitle choices when you retry the next
episode. Fast Forward and Rewind now apply to an incoming cast while
Up next is on screen.

The TV checks for reassigned audio and subtitle tracks on Next
and matches manual selections when resuming an active recording. Fast
Forward and Rewind work while a cast or its next episode is loading.

The TV keeps the next episode’s resume point through Pause and
Play, and sends timeline clicks to the episode that’s loading. Next up
refreshes after a delayed watched edit without moving the grid cursor.
Audio and subtitle choices follow corrected track information while
retaining known languages and track roles when Jellyfin omits them.

The TV shows a red FREDFLIX wordmark on black during startup.

The TV keeps your seek position during decoder recovery. While
the next episode loads, Forward and Rewind apply to that episode. The TV
also remembers which tracks contain commentary when Jellyfin omits those
labels during playback setup.

The TV gives a new cast priority over an earlier Next request.
Episodes keep the selected subtitle language when Jellyfin swaps track
numbers. Default audio recognizes commentary and audio description even
when only the shorter track list identifies them.

The TV keeps Next and Previous commands while checking a new cast
queue. Episodes keep the selected language when Jellyfin corrects track
numbers. If Jellyfin identifies a track as commentary, Default audio checks
the other known soundtracks on the same file for regular English audio.

The TV applies Pause and Seek to the right title while checking a
replacement cast queue. Next keeps forced subtitles and checks the file
for commentary labels. Default audio uses the preferred language even
when Jellyfin lists only some of the file’s audio tracks.

The TV keeps your audio and subtitle choices when you resume a
recording and Jellyfin initially lists only the default track. Default audio
also checks the selected file’s language tags when the source omits them.

Resume checks recording track numbers again before playback.
Next turns subtitles off if only full subtitles remain after you selected
forced subtitles. Next and Default audio let Jellyfin choose the soundtrack
if the only matching track turns out to be commentary.

The TV follows forced subtitles across episodes and corrects
the English audio selection when Jellyfin changes track numbers. If a
recording reassigns a track and the selected language is gone, the TV
uses the server’s default audio or turns subtitles off.

The TV updates playback options when a recording changes track
numbers. Next follows your audio and subtitle choices, including audio
description and forced subtitles. Default audio skips known commentary
even when Jellyfin omits its label during playback setup.

The TV uses known file languages when Jellyfin omits audio
tags. Next follows the selected language when a recording changes
track numbers during playback setup.

The TV checks for commentary when Jellyfin confirms the
available tracks. Default audio and Next keep the regular soundtrack
when available. You can still select commentary manually.

The TV remembers audio description and commentary that Jellyfin
identifies during playback. The TV checks your preferred language even
when Jellyfin returns a partial track list. If the decoder retries a phone
track change, Jellyfin still counts one play.

The TV keeps audio description across episodes when Jellyfin
identifies the track during playback setup. Changing audio or subtitles
from your phone no longer counts as another play.

The TV keeps the newest cast queue even if the previous cast
starts while the TV checks the queue. Finishing a movie takes priority
over an earlier Mark unwatched request. The TV also checks your preferred
audio language when Jellyfin reports only the default track for a file.

The TV honors a new cast queue or start time while another title
is loading. A partial rewatch keeps an unsaved movie completion, and
finishing an episode takes priority over an earlier Mark unwatched request.

The TV starts a new cast at the requested position even while
an audio change is pending. Next keeps your audio and subtitle languages
when Jellyfin returns incomplete track details for the same file.

The TV keeps your new cast queue when you change tracks during setup.
You can cast a different queue immediately after Stop. Next keeps your
audio and subtitle languages when Jellyfin lists the matching tracks
only during playback setup.

The TV resumes playback when you press Play while the TV checks a
track change and the current stream stays open. Next keeps your audio
and subtitle languages when Jellyfin supplies the tags during playback
setup for an in-progress recording.

The TV honors shorter episode queues sent from your phone.
If a track lookup fails, Next, Pause and Seek still take effect. Resync audio
keeps a pending track choice, and a later TV seek takes priority over an
earlier phone seek.

The TV keeps your queue and pause state when you change
audio and subtitles quickly. Previous and Next still work while the TV
checks the queue. A late track change cannot restart a finished episode.
If the check fails, the TV keeps your current playback settings.

The TV keeps your new queue when you recast at the same
position and respects a new start time when you also change tracks.
Movies and Search keep the watched badge and clear old progress when
you mark a title watched while results are loading.

The TV uses the latest start time and queue when you recast
while the first title is loading. Next keeps your audio and subtitle
languages when Jellyfin lists track numbers before it supplies language tags.

The TV uses the new queue and start time when you recast
an episode with a different track. Next keeps your audio and subtitle
languages when Jellyfin first lists them during playback setup. Home
refreshes Continue watching and Up next when a watched edit finishes.

The TV honors your preferred audio language even when
Jellyfin first lists it during playback setup. **Mark watched** clears
earlier resume points and preserves newer progress. A delayed episode
completion no longer undoes **Mark unwatched**.

The TV recognizes playback positions Jellyfin calculates
between TV updates. A delayed track selection no longer reopens a skipped
episode or resets the queue. If a late stop clears the phone’s controls
after an audio switch, the TV immediately reports the active stream again.

The TV ignores delayed audio changes for the previous title
when you seek as the next episode starts. If **Mark watched** fails
while Jellyfin is saving episode completion, the TV keeps the successful
automatic update and any newer rewatch progress.

The TV keeps your **Mark unwatched** choice when a delayed save
overlaps a new stop. A failed manual edit no longer cancels automatic
episode completion. Reselecting a subtitle during startup preserves your
cast even when the phone leaves the media version for the TV to choose.

The TV preserves your latest playback position, pause state,
audio track and queue when you reselect a subtitle while a cast loads.
Audio and subtitle choices remain in **Playback options** even if Jellyfin
omits them when the TV requests your preferred audio track.

The TV keeps your position and queue when you reselect a
subtitle before your phone receives the first playback update. Home,
library and search cards show your latest progress during the session
even if Jellyfin cannot save it.

The TV keeps your cast paused and preserves its queue when you
reselect audio during startup. Casting the same subtitle at a new position
now starts playback there. If Jellyfin rejects a movie's final stop report,
the TV retries saving both the watched status and the resume point.

The TV retries the save if Jellyfin rejects a stop report.
Your resume point remains available for this session even if the retry
fails. When Jellyfin omits a cut's runtime, the TV uses the player's
duration for the title and progress bar.

The TV lets you cast the same movie at a new position with
the same audio track. You can pause an episode while it loads. Leaving
the app cancels a pending episode selection even without a remote connection.

The TV keeps your queue, pause state and resume point when
you reselect default audio or Subtitles Off while a cast starts. Next
remembers the audio language even if a recording's track moves to a
new index and loses its language tag.

The TV keeps your choice of soundtrack when a recording's tracks
change indexes without language tags. The TV remembers your audio and
subtitle languages when Jellyfin temporarily reports them as unknown.

The TV keeps your choice of main audio, commentary or audio
description when Jellyfin renumbers a recording's tracks. Next uses the
saved audio and subtitle languages if a replay omits the language tags.

The TV uses the episode's track list when Jellyfin confirms a
single file without listing its tracks. Next keeps your audio and subtitle
languages when available and distinguishes the main soundtrack from
commentary and audio description.

The TV clears the resume point when you finish an episode or
mark it watched, even if an earlier audio change reports its stop late.

The TV keeps your latest resume position when a delayed audio
change reports an earlier stop. If you stop while the TV is still seeking,
the TV saves the position you selected on the timeline.

The TV uses the playback duration to handle seeks during cast
startup, even when the library lists a shorter runtime. When Jellyfin
confirms the same file without listing its tracks, the next episode
keeps your audio and subtitle languages if they are available.

The TV checks that a recording is available before stopping
the current video. If you change audio and pause while the next episode
loads, the TV keeps your saved position. Default audio checks your Jellyfin
language preference even when the track list is empty for that version.
Playback options include additional tracks Jellyfin finds during playback.

After Next, playback options show the tracks Jellyfin found even
when episode details are incomplete. Recordings remember your language
choices through temporary gaps in the track list. Changing subtitles
from your phone preserves audio, and changing audio preserves subtitles.

If Jellyfin cannot stream the preferred audio track, Default audio
tries the server's choice once so the file can play directly.
Recordings keep your selections when language tags change spelling
and turn subtitles off when the last subtitle track disappears.

Resume, episode cards and Previous keep your selected audio and
subtitle languages when Jellyfin renumbers a recording's tracks.
If the original languages disappear, playback falls back to default
audio and turns off unavailable subtitles.

Default audio follows your Jellyfin language preference and falls
back to English when available. Choosing a track yourself takes
priority. The app checks the track order again for each episode.

Episode cards and paused skips keep saved progress when Jellyfin
confirms a longer runtime than the library shows. Previous matches
your audio and subtitle choices to the recording’s current tracks.

Pausing while switching titles preserves the destination's saved
position. Resume keeps the runtime confirmed by the player and
checks for new footage when a recording is still growing.

Episode cards and Next open the active recording unless you chose
a specific version. If a cast requests an unavailable recording
file, the current video keeps playing. Up next checks the latest
audio and subtitle tracks before playback.

Resume checks whether a recording has finished even after you
leave it with Next and return with Previous. If a movie ends
during a skip and a new cast fails, the TV restores Up next.

When advancing to a recording, the TV uses the active stream's
track list to match audio and subtitles. If a track change fails
and the queued recording also disappears, Try again lets you
restart the original video.

The TV keeps the current video playing if a queued episode is
unavailable or a recording disappears after loading the queue.
It only switches to a replacement file that Jellyfin confirms is
available. Repeating Subtitles Off during startup preserves the
cast queue, selected audio and pause state.

Next and Previous retry a queue lookup after a temporary server or
network error. If a recording ends while you watch another title,
the TV switches to the saved file when you play that recording.

When your phone sends only a title and the library lists no usable
source, the TV checks Jellyfin before stopping the current video.
Next and Previous look up active recordings in the cast queue.
If a recording ends while its details are open, Resume plays the
saved file with its default tracks.

Resume uses the selected cut's duration even when the library omits
it. Back restores the latest stop position when you return to a
previously opened episode.

If Jellyfin rejects a track change from your phone, the TV preserves
queued commands. Resume, episode cards and Previous keep the last
working audio and subtitles.

Episode cards can play a replacement if a previously watched version
has been removed.

When you switch cuts at the same playback position, delayed phone
commands for tracks unique to the previous cut are ignored.

Selecting Subtitles Off twice keeps your audio track, pause state and
queue, even while the first change is still loading. Back also works
when the phone sends a delayed track change at the original start time
and the TV started at a different position.

After you switch cuts, a delayed subtitle selection from the previous
cut no longer changes the new cut's subtitles or restarts playback.

You can now cast music videos. A late phone track change no longer
undoes Back after a TV remote seek during startup or overrides your
track selection while a different cut loads.

If you seek from your phone during startup or while the next title loads,
a delayed track change can no longer undo Back or Next.

If you stop before playback starts, a delayed audio change from your phone
can no longer restart the episode. If you change audio and skip ahead,
a late subtitle selection leaves the queue intact.

After several seeks, a delayed phone track change no longer undoes Next.
When you play from the episode grid, pressing Previous while Next is
loading keeps you on the current episode.

Delayed phone track changes no longer undo rapid skips. Pausing and
resuming while the next title loads keeps its saved playback position.

After Next or Stop, a delayed track change from your phone no longer
reopens the previous title. Previous keeps your audio and subtitles even
if the server changes the capitalization of a media source ID.

Resume keeps the audio you chose while episode details were loading.
Late track changes from your phone leave Up next and new casts intact.
Back keeps your place on Home when a card sits at the screen edge.

You can navigate Home as soon as the first titles appear. Changing audio
from your phone keeps your streaming quality while episode details load.
A late track change during Up next leaves the queue in place.

Previous remembers which audio track you picked when several share a
language. The Previous episode link also keeps your version and tracks
when you go Back. Changing audio from your phone keeps your place in the
episode grid, and retrying a paused cast leaves it paused.

After you resume on the TV, changing audio on your phone keeps your
position, subtitles and pause state. Previous restores your track choices
for that episode and version even when language tags are missing.

Back now restores the episode's version, audio and subtitles even after
you change the season filter.

Tapping the active default audio track on your phone keeps the queue,
subtitles and pause state. Back restores the tracks you selected for that
episode and version.

A delayed track change can no longer restart a finished episode. The remote
Home command closes the exit dialog and returns control to Home.

Changing audio or subtitles on your phone keeps the TV's current position
even as playback advances. If the track lookup fails, the TV still applies
any seek you sent while waiting.

Back and Previous remember the selected episode version. You can change
audio while Jellyfin prepares playback without losing your latest seek.

Episode cards remember the selected cut when you return from another episode.
Changing audio while a cast loads preserves your seek. If a rewatch save
fails, the TV warns you and keeps your position for the current session.
It retries temporary failures once.

During a cast handoff, Play/Pause targets the incoming title and changing
audio keeps the queue and subtitles. Previous uses the selected version's
tracks. A delayed rewatch save preserves the latest stop position.

Resume preserves cast audio and subtitle choices even when the library
omits the tracks. Next checks PlaybackInfo for matching languages when
the destination has no track list.

Holding Down in Movies keeps the cursor in its column as new rows load.
Selecting the active audio track again preserves the queue, subtitles and
pause state. Episode cards resume the selected cut, and the next episode
uses the current audio language when the library omits track details.

Previous and Resume keep the version selected on the phone, even when the
library omits the version list. Tapping the active subtitle again leaves
the current audio, pause state and queue intact.

When a title omits its media versions, the TV checks Jellyfin's PlaybackInfo
before accepting or rejecting the cast. Pressing Play while a paused skip
loads keeps the destination's resume point. Previous remembers where you
stopped even if the TV loaded the episode before Jellyfin saved the position.

Replay starts at the beginning while Jellyfin saves an episode's completion.
Skipping while paused keeps the next episode's saved position. During a cast
handoff, Play on the remote starts only the incoming video.

The TV remote can pause an incoming cast before the player opens. If playback
stalls on resume before the first frame, the TV retries. Mark watched clears
stale resume points in the queue. An unavailable cast version leaves the
current video playing.

Reopening a series keeps your rewatch position while Jellyfin saves it.
Pausing from the phone or TV during a cast pauses both the current video
and the incoming title. The detail page shows the selected version's runtime.

With autoplay off, press Play/Pause on Up next to start the next episode.
Next and Previous work during phone track changes. Pausing during an initial
seek now sends Jellyfin the correct playback state.

Previous restores the selected cut even if you skipped before playback started.
A delayed Mark unwatched save keeps the episode card and Resume button in sync.
A failed phone audio change keeps pending skips and seeks. Casts with a null
start position use saved progress, while zero starts from the beginning.
Previous cancels a pending Next and still works if playback ends during the lookup.
If a multi-title skip fails, adjacent titles remain available.

Episode OK/click starts playback directly. Focus and hover leave the title header
alone. The smaller episode grids fit six cards across at 1080p and five at 720p;
text sizes are unchanged. Home, category and episode grids retain normal scrolling.

This build also preserves cast queue order, cancels stale season selections,
protects newer remote Play commands, and confirms watched saves before caching
completion. It fixes playback focus behind the exit dialog, series progress bars,
and remote-connection cleanup when switching servers.

Newer casts take priority over autoplay and survive player recovery and delayed
watched saves. Back and Stop cancel pending playback. Rewatches use the saved
position even when a previous save is still pending. Resuming a cast keeps its
media version and tracks. Remote Pause works during lookup and startup, and
local Play resumes playback. Seeking during a cast lookup applies to the
incoming title, even during player startup. A missing episode leaves the current
title playing. Next and Previous load independently. Back closes the audio menu
when returning to the episode grid.

Changing audio or subtitles from your phone keeps the cast queue. Pause
suspends the autoplay countdown and stays in effect during decoder recovery.
Casting from the end of a title starts it from the beginning.

A new cast with both track indexes replaces the old queue and pause state.
Next, Previous and autoplay keep the episode filter. Saved positions of ten
seconds or less start from the beginning on both episode cards and title pages.

Pause works during startup and survives seek failures. Rapid track changes
keep both selections. Next and Previous wait for the requested title, and
advancing episodes preserves the grid and remote cursor.

Pause and Seek follow a pending Next or Previous request. The updated phone
player sends the media source on a fresh cast so the TV can distinguish it
from a track change. Delayed watched saves preserve rewatch progress.

Pause silences the first title while the next one loads. Decoder recovery
and audio resync retain queued playback commands. A quick replay still
marks the completed episode watched and saves the new resume position.

The episode card now resumes at the same position as the Resume button after
a delayed watched save. TV Play and Pause carry over while a queue item loads.
New casts reset omitted tracks, and opening a cast title uses a single lookup.

Pausing and stopping before local playback starts preserves your resume point.
Skipping while paused keeps playback paused. Changing tracks from the phone
respects Pause on either device and keeps a pending skip and its seek position.

Automatic episode starts request a larger Samsung playback buffer to reduce
early stalls. Direct starts keep their usual buffer. Paused skips retain the
destination's resume point, rapid skips advance through the queue, and
Previous works on Up next. Home keeps the selected card in view as titles load.

This unsigned package embeds no server address, credentials or signing keys.
The SHA-256 is recorded in [Moonfin-TV.wgt.sha256](Moonfin-TV.wgt.sha256).
It was built from source base `932bee56edcfaa17eb137de4a9d491e5ad3be3b0`
plus the current local TV changes, including the existing playback and remote-control
fixes. The app ID remains `MnfTV2016x.MoonfinTV` (Tizen 2.4+).

From the repository root, rebuild and refresh the checksum with:

```sh
python3 scripts/build-tizen-tv.py --output installers/samsung/Moonfin-TV.wgt
(cd installers/samsung && shasum -a 256 Moonfin-TV.wgt > Moonfin-TV.wgt.sha256)
```

Update the package, checksum and source together. Keep the checked-in package
unsigned; Apps2Samsung signs a working copy when installing it. See the
[installation guide](../../docs/samsung-tv-install.md) for setup and compatibility.
