# TV browser client

The TV browser client is a lightweight Jellyfin frontend independent of Flutter.
It uses buildless ES5 JavaScript, XMLHttpRequest, system fonts and ordinary HTML
controls. It does not require WebAssembly, a service worker, an app-store account,
or a TV developer-mode installation. No new backend service is needed.

This entry is specifically for TV browsers. The separate
[installed Samsung TV app](samsung-tv-install.md) shares its API/browsing engine
and adds native AVPlay, automatic server selection and Live TV.
Those installed-only modules are not loaded by this browser page.
Both clients use the same Red theme, left sidebar, focus styling and shared
title-page stylesheet, while keeping the browser entry lightweight.

## Opening it

With the usual Moonbase deployment, open:

```text
https://your-server/Moonfin/Web/tv/index.html
```

The main web entry redirects recognizable TV user agents before loading Flutter.
You can also open the normal entry with `?tv=1`. `?tv=0` opens the full app and
remembers that choice for the browser session. TV clients have no link out to the full web app.
The dedicated TV URL always works without user-agent detection.

The page reads `../config.json`, including `brandingName`, `defaultServerUrl` and
`forcedServerUrl`. In plugin deployments it can infer the Jellyfin server from the
`/Moonfin/Web/` prefix, preserving a Jellyfin base path. A standalone static preview
asks for the server address. A forced server hides the server-change action.

## Signing in

- **Phone sign-in:** enable Jellyfin Quick Connect. On the TV choose **Sign in with
  your phone**. Sign in on the phone using Moonfin or Jellyfin, open the account
  menu's **Quick Connect** action, and approve the six-character TV code. Existing
  phone Google/OIDC sign-in can be used to get that authenticated session; the TV
  itself does not run OAuth redirects.
- **Password:** choose **Use a password** to authenticate a Jellyfin account.
- **Remember me:** optional. The client stores only its own server-scoped access
  token, user ID and display name, never the password. Sign out invalidates the
  current TV session and removes its saved login. Expired sessions return to login.

The API endpoint must be accessible from the browser. Keep HTTPS server URLs on an
HTTPS page. A different server origin needs Jellyfin CORS support, and a proxy
must let the TV reach Jellyfin API requests without an interactive browser-only
login wall. Google sign-in is not added to other clients by this frontend.

## Browsing and remote controls

Home shows Continue watching, Up next, recent movies and recent series together,
with regular wrapping card grids. When you return to the tab, Continue watching
and Up next refresh in place. Finished episodes with a saved rewatch position
remain available in Continue watching. An empty section does not hide the
titles in other sections. Libraries and search use the same grids and vertical scrolling.
Large categories and episode lists load 24 items at a time and append the next
batch as remote focus approaches the end or the viewer scrolls down. If you
press Down before the next row arrives, the cursor waits on the current card,
then moves down one row in the same column. Moving elsewhere cancels that
step. You can also select Load more. Layouts are checked at 960×540, 1280×648
and 1920×1080.

Title pages show artwork, a title/overview header and resume/start-over actions.
Series, season and episode pages combine season buttons (**All**, **Season 1**,
and so on) above one scrollable episode grid, including watched markers. There
are no separate Seasons/Episodes tabs, season dropdown or Choose episode button.
Season selection filters the grid in place without fetching the title again or
resetting focus. Selecting an episode starts playback directly while retaining
the episode grid, selected season and scroll position for returning after playback.

Both TV clients omit Favorites. The installed client retains watched/unwatched
actions. **Playback options** expands audio, subtitles, quality and automatic-next
controls when needed. Episode OK/click starts playback directly; focus and hover
only move the cursor and do not replace the detail header or request episode
details. Full titles remain in accessible text and tooltips. Episode grids show
six cards per row at 1080p and five at 720p, with the existing text sizes.

Both this browser client and the installed Samsung app support next-episode
playback. Finishing an episode reports its final position and saves it as watched
in Jellyfin before offering the following episode, including across seasons.
Home and series **Up next** then read the updated server progress. A five-second
countdown starts the next episode automatically. The countdown pauses while
the browser tab is hidden and resumes when you return. **Stop** or Back cancels it.
Progress reads bypass cached responses so Home cards and episode resume actions
reflect the saved watched status, including on older TV browsers.
Uncheck **Play next episode automatically** on an episode page to keep manual
next-episode playback instead. If the TV cannot save the preference, it still
applies for the current session. Playback
keeps the selected quality and matches audio/subtitle languages when available,
without reusing stream indexes from a different episode. A failed progress save
or next-episode lookup offers a retry; stopping an unfinished episode does not
mark it watched. The final episode finishes without looping back to the start.

Home uses a small artwork tint near the top right, following the focused title and
fading into the near-black background behind the rows.

- Arrow keys move between visible controls; focused controls have a red outline.
- OK/Enter activates buttons. Up/down move between form fields; left/right edit
  text. On a dropdown, arrows navigate to other controls until you press OK to
  open a visible choice list. While choosing, arrows move between choices, OK confirms, and Back
  restores the previous value without leaving the title screen.
- Back/Escape, Samsung Return (`10009`) and LG Back (`461`) return to the previous
  screen. During playback they stop the movie first.
- Media play/pause/stop/rewind/fast-forward keys are handled when the browser
  delivers them. When playback controls are hidden, left/right seek 30 seconds.
- Up focuses the timeline; Left/Right seek 30 seconds per press (or repeat while
  held). Down returns to the playback buttons. The focused timeline stays visible
  and also supports pointer seeking. It is disabled for non-seekable/live media.
- Previous/Next episode buttons are available in both TV players. Boundaries are
  disabled; skipping an unfinished episode does not mark it watched. Title pages
  omit Next episode, View series and More about this title shortcuts.
- Playback controls hide after four seconds without input while playing. Repeated
  playback events and stationary TV-pointer jitter do not keep them open. OK/Up
  brings them back; OK on hidden controls does not pause the movie. Down or
  **Hide controls** hides them immediately. Pause and buffering keep controls visible
  unless explicitly hidden. Back still stops playback.
- **Watch full screen** on title details requests fullscreen from the initial
  remote click, before asynchronous stream negotiation can lose browser permission.
  The player's **Full screen / Exit full screen** button (or F on a keyboard)
  toggles it without stopping playback. Standard and prefixed element APIs fall
  back to native WebKit video fullscreen when available. Some TV browsers reserve
  toolbar hiding; if every API is unavailable or rejected, playback still fills
  the browser page and an explanation appears. True screen fullscreen must be
  checked on the physical TV. Stop, Back, playback errors
  and completion exit the player's standard, WebKit or Mozilla fullscreen before
  hiding/unloading it, including native WebKit video fullscreen. An unrelated
  fullscreen element is left alone.

## Playback contract and limits

Playback is negotiated with Jellyfin's `PlaybackInfo` API. The direct-play profile
is intentionally limited to MP4/M4V, 8-bit H.264 up to level 4.1, SDR, and stereo
AAC/MP3. Quality choices cap bitrate and resolution at 1080p/8 Mbps, 720p/4 Mbps,
or 480p/2 Mbps. Unsupported files use a server-negotiated H.264/AAC HLS stream.
**Compatibility playback** disables direct play/stream copy to request conversion.
The user's Jellyfin account must allow the required transcoding, and the server
must have working FFmpeg/encoding resources.

Tizen/webOS and Safari try native HLS where available. Chromium uses the existing
locally hosted hls.js dependency when needed; it is loaded only for HLS playback.
If native HLS fails, **Try alternate streaming player** retries through hls.js
using Media Source Extensions (MSE). This keeps the selected media source, quality,
audio, subtitles, compatibility choice and resume position. The alternate player
loads HLS through JavaScript and feeds MP4 fragments to the browser's media buffers
instead of using its native HLS loader. It still uses Jellyfin's negotiated stream
and existing server conversion. Player selection applies to the retry, not a saved
device preference.

The alternate action is offered only when the browser reports support for separate
H.264 video and AAC audio buffers. Otherwise the error explains that the alternate
player is unavailable. Missing JavaScript built-ins are restored with the locally
bundled, pinned core-js compatibility library before loading hls.js; that additional
258 KiB bundle is downloaded only when needed. Browsing and successful native
playback load neither dependency. Script downloads time out after 20 seconds;
Stop/Back during loading cancels startup, and a late response cannot reopen playback.
These checks do not guarantee playback on a physical TV or add missing codecs,
MSE support or TLS capabilities.

Text VTT subtitles can be external tracks;
other supported subtitle formats are negotiated for server burning. Selected
tracks are requested before playback. If a cast title has no track names,
the controls show the selected track numbers so Resume keeps both choices.
When the next episode's library entry omits the tracks, the player checks
PlaybackInfo for the matching languages before starting playback.

**Resync audio** in the player controls reopens playback at the current position,
preserving pause state, quality and track selections. Live TV rejoins the live
edge. Recovery keeps document fullscreen active without another entry request,
and attempts to restore native video fullscreen if a source reload drops it.
Stop/Back and the fullscreen exit control cancel any pending restoration.
A watchdog can also recover a clock stalled for eight seconds with buffered
data, or a persistent discrepancy between frame timestamps and the media clock
when the browser exposes those timestamps. It ignores pauses, seeks, buffering,
suspension and playback near the end. Automatic recovery is limited to two
attempts per viewing session and a one-minute cooldown. This does not measure
actual sound output or guarantee detection of every lip-sync problem; the manual
action remains available when timing information is insufficient.

Track choices are pinned to the media source shown in title details. If those
details omit sources, the client discovers one before playback negotiation. An
explicit audio selection requests a server-remuxed/converted stream rather than
playing the unmodified file; video/audio stream copy remains allowed unless
Compatibility playback is enabled. External subtitle loading uses anonymous CORS
mode on the video element, so another server origin must also allow CORS for its
media and subtitle responses.

The profile also rejects direct playback of secondary audio, including when
**Default audio** resolves to the user's preferred track on the server. The server
then supplies that track in a remuxed/converted stream. On stop, the open detail
screen updates its resume position immediately while keeping quality and track
choices. Restart begins at zero, completion clears the resume point, and cancelling
before playback starts preserves the original position.

Playback start, pause, seeks, periodic progress and stop are reported to Jellyfin.
Stopping/error/cancellation tears down the video and releases the associated
transcode session. Tab close sends a best-effort stopped beacon; a browser crash
cannot guarantee delivery. Stream, subtitle and image URLs, and stop beacons use
Jellyfin's `ApiKey` query parameter, which also works with legacy authorization
disabled. Native media elements cannot set authorization headers. The TV page sends
no referrer.
Server-provided media URLs are restricted to the configured Jellyfin server.

This first version targets movies and episodic video. It does not claim universal
TV support: old TLS stores, broken HTML video/HLS implementations and browser
memory limits still need testing on real hardware. ES5 parsing checks do not prove
that a particular TV can decode a stream. Native TV app playback APIs are not
available simply by visiting this page.

### Diagnosing a playback failure

Playback errors include a persistent **TV player diagnostics v2** block. It records
the media error code before unloading the video, the selected player (native file,
native HLS or hls.js), playback method, quality, compatibility choice, page/server
protocols, alternate-player availability and media readiness. hls.js failures also
report library error identifiers and an HTTP status when available. Raw error
messages, media URLs, responses and access tokens are excluded. Share the block
when reporting a physical-TV failure.

Native media error codes distinguish an aborted load (1), network failure (2),
decode failure (3) and rejected source (4). They do not identify the precise cause:
in particular, a rejected source can involve either its format or media connection.
Native playback does not expose an HTTP status to this client. An unsupported
`play()` error is reported immediately; an autoplay permission rejection still
offers the Play button.

An HTTP server address cannot be used from an HTTPS page. For a local HTTP test,
both the browser address bar and the selected Jellyfin server must use HTTP. The
default server configuration may still select the public HTTPS server even when
the page is opened locally. If the TV upgrades the page to HTTPS, that test cannot
isolate the HTTPS media path.

The TV entry versions its script and stylesheet URLs for this diagnostics update,
so a freshly loaded HTML page requests fresh assets. A cached HTML page can still
need reloading; look for the diagnostics version in the error block to confirm.

## Building and deploying

The web build includes `web/tv/` and `web/tv-router.js` alongside the Flutter
frontend. For local plugin builds, `build-web-plugin.sh` syncs these assets
with the rest of the frontend.

On the NAS, follow the [Homelab deployment steps](../README.md#deploying-this-fork-to-moonbase)
to update the TV browser and PWA together. After deployment, reload
`/Moonfin/Web/tv/index.html`. The [installed Samsung app](samsung-tv-install.md#install-or-update-with-apps2samsung)
bundles its own copy of the TV client and requires a separate update.

For a local UI preview:

```sh
python3 -m http.server 8080 --directory web
```

Open `http://localhost:8080/tv/index.html`. Enter an accessible Jellyfin server
address. If browser CORS rules prevent a local preview from accessing the server,
test from a deployment served by the Jellyfin origin instead.

## Verification

The automated suite requires Python 3, Node 22+ and an installed Google Chrome. Test-only
dependencies stay under `test/tv-browser/`; the frontend has no npm runtime deps.

```sh
npm ci --prefix test/tv-browser --ignore-scripts
npm test --prefix test/tv-browser
```

Set `CHROME_EXECUTABLE` if Chrome is not at the standard macOS path or
`/usr/bin/google-chrome` on Linux. CI runs the suite in the existing web check.
The tests use a simulated Jellyfin API and simulated media events, covering ES5
syntax, routing, authentication, browsing, focus, cancellation, playback negotiation,
reports, cleanup and session expiry. Alternate-player tests cover native-HLS
rejection, missing JavaScript built-ins, unavailable MSE, selected tracks, script
failure and cancellation. Smoke tests record a short H.264 MP4 locally and verify
decoding and position reporting with both the real HTML video element and the
actual hls.js/MSE path after restoring missing legacy built-ins. The MSE smoke
fixture uses fragmented MP4 HLS; physical-TV MPEG-TS playback still needs testing.
The generated `.context/tv-browser-preview.png`
uses fixture titles and artwork, not a live library. Actual decoding and TV remote
key delivery require a physical-device playback test.
