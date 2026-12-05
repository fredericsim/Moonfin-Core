# Installed Samsung TV app

Moonfin TV is a small, locally bundled Jellyfin client for Samsung TVs, targeting
Tizen 2.4 and newer, including the 2016 UN55KS8500. It uses a near-black background,
charcoal surfaces, a left sidebar, poster browsing and title screens with remote
navigation. A small, low-opacity artwork tint follows the focused Home title and
fades into the dark base behind the rows. It uses a bounded 640px image and simple
gradients, with no CSS filters or animation. Missing artwork leaves a plain dark
background. Settings defaults to **Red** (red accent) and also offers **Moonfin** (blue accent),
remembered on this TV. It omits the full theme editor, games and other extras. It runs ES5
JavaScript without Flutter, WebAssembly, service workers or web fonts.

The installed app has its own entry point in `tizen/tv/index.html` and its own
platform, player and feature modules. It shares the tested API/browsing engine
with `web/tv/`, but does not load the [TV browser page](tv-browser.md). Changes to
installed navigation, automatic discovery and AVPlay do not appear in the browser.

## Included features

- Home: Continue watching, Up next, recently added movies and series.
- Libraries, paginated browsing, search, seasons and episodes.
- Title details, resume/start over, audio and subtitle choices, streaming quality.
- Favorites and watched/unwatched actions.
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

A stalled first stream automatically retries after eight seconds; a converted
stream gets twelve seconds. An advancing native buffer can extend these to hard
limits of twelve/twenty seconds respectively. Native playback is only considered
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

The initial package was successfully installed and launched on the UN55KS8500
using Apps2Samsung's account-free Tizen certificate. Version 0.2.8 keeps the same
package ID, `MnfTV2016x.MoonfinTV`, and appears as **Moonfin TV**.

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
