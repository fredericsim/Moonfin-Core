/* Run with Node's test runner. See docs/tv-browser.md for the two QA dependencies. */
const assert = require('node:assert/strict');
const { test, before, after, beforeEach, afterEach } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const moduleDir = process.env.TV_TEST_MODULE_DIR || path.join(__dirname, 'node_modules');
const { chromium } = require(path.join(moduleDir, 'playwright'));
const acorn = require(path.join(moduleDir, 'acorn'));
const C = require('../../web/tv/core.js');
const router = require('../../web/tv-router.js');
const token = 'fixture-token';
let host, browser, context, page, base, fixture, decoderVideo, packageTemp;
const user = { Id: 'viewer', Name: 'Movie night' };
const movie = { Id: 'movie-1', Name: 'The Last Observatory', Type: 'Movie', ProductionYear: 2026, OfficialRating: 'PG', RunTimeTicks: 1800000000, Overview: 'A quiet journey beyond the edge of the known sky.', ImageTags: { Primary: 'poster' }, UserData: { PlaybackPositionTicks: 120000000, PlayedPercentage: 20 }, MediaSources: [{ Id: 'source', MediaStreams: [{ Type: 'Audio', Index: 1, DisplayTitle: 'English · AAC stereo' }, { Type: 'Audio', Index: 3, DisplayTitle: 'French · AAC stereo' }, { Type: 'Subtitle', Index: 2, DisplayTitle: 'English · Subtitles' }] }] };
const series = { Id: 'series-1', Name: 'The Long Way Home', Type: 'Series', ProductionYear: 2025, ImageTags: { Primary: 'series-poster' } };
const season = { Id: 'season-1', SeriesId: series.Id, Name: 'Season 1', Type: 'Season', IsFolder: true, IndexNumber: 1 };
const episode = { ...movie, Id: 'episode-1', Name: 'A New Horizon', Type: 'Episode', SeriesId: series.Id, SeriesName: series.Name, SeasonId: season.Id, ParentIndexNumber: 1, IndexNumber: 1 };
function fixtureEpisodes() {
  const items = fixture.episodes || (fixture.episodeCount ? Array.from({ length: fixture.episodeCount }, (_, i) => ({ ...episode, Id: `episode-${i + 1}`, Name: `Episode ${i + 1}`, IndexNumber: i + 1 })) : [episode]);
  return items.map(item => fixture.watched?.[item.Id] ? { ...item, UserData: { ...item.UserData, Played: true, PlaybackPositionTicks: 0, PlayedPercentage: 100 } } : item);
}
function json(res, data, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); }
function handler(req, res) {
  if (fixture.allowCors) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  const url = new URL(req.url, 'http://localhost');
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    let body = null;
    try { body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null; } catch {}
    fixture.requests.push({ path: url.pathname, method: req.method, query: Object.fromEntries(url.searchParams), body, auth: req.headers.authorization, origin: req.headers.origin });
    if (fixture.cacheProgress && req.method === 'GET' && /^\/(Users\/viewer\/Items|Shows\/)/.test(url.pathname)) {
      res.setHeader('Cache-Control', 'private, max-age=3600');
    }
    if (url.pathname === '/Moonfin/Web/config.json') { json(res, { brandingName: 'Sopolak', defaultServerUrl: fixture.serverBase || base }); return; }
    if (url.pathname === '/System/Info/Public') { json(res, { Id: 'fixture-server', ServerName: 'Fixture Jellyfin', Version: '10.11.0' }); return; }
    if (url.pathname === '/QuickConnect/Initiate') {
      setTimeout(() => json(res, fixture.pairDisabled ? {} : { Code: '123456', Secret: 'pair-secret' }, fixture.pairDisabled ? 404 : 200), fixture.pairDelay || 0); return;
    }
    if (url.pathname === '/QuickConnect/Connect') { json(res, { Authenticated: fixture.pairApproved }); return; }
    if (url.pathname === '/Users/AuthenticateWithQuickConnect' || url.pathname === '/Users/AuthenticateByName') {
      if (fixture.loginFailed) { json(res, {}, 401); return; }
      json(res, { AccessToken: token, User: user }); return;
    }
    if (['/Moonfin/Web/vendor/hls/hls.min.js', '/packaged/vendor/hls/hls.min.js'].includes(url.pathname) && fixture.fakeHls) {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      setTimeout(() => res.end('window.Hls = function (config) { window.__fixtureHls = this; this.config = config; }; Hls.isSupported = function () { return true; }; Hls.Events = { ERROR: "error" }; Hls.ErrorTypes = { NETWORK_ERROR: "networkError" }; Hls.ErrorDetails = { MANIFEST_LOAD_ERROR: "manifestLoadError" }; Hls.prototype.on = function (event, handler) { this.onError = handler; }; Hls.prototype.loadSource = function (url) { this.url = url; }; Hls.prototype.attachMedia = function (video) { video.src = this.url; video.load(); }; Hls.prototype.destroy = function () { window.__fixtureHlsDestroyed = true; };'), fixture.hlsDelay || 0); return;
    }
    if (url.pathname.startsWith('/packaged/')) {
      if (url.pathname.endsWith('/$WEBAPIS/webapis/webapis.js')) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end('/* Samsung supplies this API on the TV. */'); return; }
      const dir = path.join(packageTemp, 'app');
      const file = path.resolve(dir, url.pathname.substring('/packaged/'.length));
      if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { json(res, {}, 404); return; }
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file)); return;
    }
    if (url.pathname === '/Moonfin/Web/vendor/core-js/core-js-bundle.min.js' && fixture.failPolyfills) { json(res, {}, 404); return; }
    if (url.pathname.indexOf('/Moonfin/Web/') === 0) {
      const relative = url.pathname.substring('/Moonfin/Web/'.length) || 'index.html';
      if (relative === 'flutter_bootstrap.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end('window.__flutterFixtureLoaded = true;'); return; }
      const file = path.resolve(root, 'web', relative);
      if (!file.startsWith(path.join(root, 'web') + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { json(res, {}, 404); return; }
      const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
      res.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream' });
      const content = fs.readFileSync(file);
      res.end(relative === 'index.html' ? content.toString().replace('$FLUTTER_BASE_HREF', '/Moonfin/Web/') : content); return;
    }
    // Jellyfin with legacy authorization disabled accepts ApiKey, not api_key.
    if (!req.headers.authorization?.includes(token) && url.searchParams.get('ApiKey') !== token) { json(res, {}, 401); return; }
    if (fixture.expired && req.method === 'GET') { json(res, {}, 401); return; }
    if (url.pathname === '/Videos/movie-1/master.m3u8') {
      if (fixture.masterStatus) { json(res, {}, fixture.masterStatus); return; }
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000' + (fixture.hlsVideo ? ',CODECS="avc1.42001e"' : '') + '\nmain.m3u8?' + url.searchParams + '\n'); return;
    }
    if (url.pathname === '/Videos/movie-1/main.m3u8' && fixture.hlsVideo) {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="init.mp4?' + url.searchParams + '"\n#EXTINF:1.6,\nclip.m4s?' + url.searchParams + '\n#EXT-X-ENDLIST\n'); return;
    }
    if (/\/Videos\/movie-1\/(init\.mp4|clip\.m4s)$/.test(url.pathname) && fixture.hlsVideo) {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(url.pathname.endsWith('/init.mp4') ? fixture.hlsVideo.init : fixture.hlsVideo.segment); return;
    }
    if (/\/Videos\/[^/]+\/stream$/.test(url.pathname) && fixture.video) {
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0, end = range && range[2] ? Number(range[2]) : fixture.video.length - 1;
      const headers = { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' };
      if (range) { headers['Content-Range'] = `bytes ${start}-${end}/${fixture.video.length}`; }
      res.writeHead(range ? 206 : 200, headers); res.end(fixture.video.subarray(start, end + 1)); return;
    }
    if (url.pathname === '/Users/Me') { json(res, user); return; }
    if (url.pathname === '/Users/viewer/Views') { json(res, { Items: [{ Id: 'movies', Name: 'Movies', CollectionType: 'movies' }, { Id: 'shows', Name: 'Series', CollectionType: 'tvshows' }] }); return; }
    if (url.pathname === '/Users/viewer/Items/movie-1') { json(res, fixture.hostileTitle ? { ...movie, Name: '<img src=x onerror=alert(1)>', Overview: '<script>alert(1)</script>' } : fixture.noItemSources ? { ...movie, MediaSources: [] } : { ...movie, UserData: { ...movie.UserData, IsFavorite: !!fixture.isFavorite, Played: !!fixture.isPlayed } }); return; }
    if (url.pathname === '/UserFavoriteItems/movie-1') { fixture.isFavorite = req.method === 'POST'; json(res, { IsFavorite: fixture.isFavorite }); return; }
    if (url.pathname === '/UserPlayedItems/movie-1') {
      fixture.isPlayed = req.method === 'POST';
      json(res, { Played: fixture.isPlayed, PlaybackPositionTicks: 0, PlayedPercentage: fixture.isPlayed ? 100 : 0 }); return;
    }
    if (/^\/UserPlayedItems\/episode-/.test(url.pathname)) {
      if (fixture.failWatched) { json(res, {}, 503); return; }
      const id = url.pathname.split('/').at(-1);
      // A delayed save belongs to the test that sent it, even after teardown.
      const watched = fixture.watched ||= {};
      setTimeout(() => {
        watched[id] = req.method === 'POST';
        json(res, { Played: req.method === 'POST', PlaybackPositionTicks: 0 });
      }, fixture.watchedDelay || 0); return;
    }
    if (url.pathname === '/LiveTv/Channels') { json(res, { Items: [{ Id: 'channel-1', Name: 'News', Type: 'TvChannel', Number: '1', CurrentProgram: { Name: 'Morning headlines' } }], TotalRecordCount: 1 }); return; }
    if (url.pathname === '/LiveStreams/Close') { res.writeHead(204); res.end(); return; }
    if (url.pathname === '/Users/viewer/Items/series-1') { json(res, fixture.longCollections ? {...series, Name: series.Name + ' — The complete adventures across distant worlds'.repeat(8), Overview: 'A long series description. '.repeat(150), OfficialRating: 'TV-14'} : fixture.heroArtwork ? { ...series, Overview: movie.Overview, BackdropImageTags: ['series-backdrop'] } : series); return; }
    if (url.pathname === '/Users/viewer/Items/season-1') { json(res, fixture.longCollections ? {...season, Name: season.Name + ' — A new chapter across distant worlds'.repeat(8), Overview: 'A long season description. '.repeat(150)} : season); return; }
    if (/^\/Users\/viewer\/Items\/episode-/.test(url.pathname)) {
      const item = fixtureEpisodes().find(item => item.Id === url.pathname.split('/').at(-1));
      if (item && fixture.holdEpisodeDetail === item.Id) {
        const snapshot = JSON.parse(JSON.stringify(item));
        fixture.episodeDetailResponse = () => json(res, snapshot); return;
      }
      json(res, item || {}, item ? 200 : 404); return;
    }
    if (url.pathname === '/Shows/series-1/Seasons') {
      // The real seasons endpoint always returns the whole list, ignoring paging.
      const items = fixture.seasons || (fixture.seasonCount ? Array.from({ length: fixture.seasonCount }, (_, i) => ({ ...season, Id: `season-${i + 1}`, Name: `Season ${i + 1}`, IndexNumber: i + 1 })) : [season]);
      json(res, { Items: items, TotalRecordCount: items.length }); return;
    }
    if (url.pathname === '/Shows/series-1/Episodes') {
      let all = fixtureEpisodes();
      if ((url.searchParams.has('StartItemId') || url.searchParams.has('AdjacentTo'))) {
        if (fixture.failNextEpisode) { json(res, {}, 503); return; }
        const index = all.findIndex(item => item.Id === (url.searchParams.get('AdjacentTo') || url.searchParams.get('StartItemId')));
        all = url.searchParams.has('AdjacentTo') ? all.slice(Math.max(0, index - 1), index + 2) : all.slice(Math.max(0, index));
      }
      if (url.searchParams.get('SeasonId')) { all = all.filter(item => item.SeasonId === url.searchParams.get('SeasonId')); }
      if (url.searchParams.get('IsMissing') === 'false') { all = all.filter(item => !item.IsMissing && !item.IsVirtualItem); }
      const start = Number(url.searchParams.get('StartIndex') || 0), limit = Number(url.searchParams.get('Limit') || all.length);
      const respond = () => json(res, { Items: all.slice(start, start + limit), TotalRecordCount: all.length });
      if (fixture.holdNextEpisode && (url.searchParams.has('StartItemId') || url.searchParams.has('AdjacentTo'))) { fixture.nextEpisodeResponses = fixture.nextEpisodeResponses || []; fixture.nextEpisodeResponses.push(respond); }
      else { respond(); } return;
    }
    if (/\/PlaybackInfo$/.test(url.pathname)) {
      if (req.method === 'GET') { json(res, { MediaSources: movie.MediaSources }); return; }
      if (fixture.rejectPlayback) { json(res, {}, 403); return; }
      const scoped = body?.MediaSourceId === 'source';
      const audio = scoped ? body.AudioStreamIndex ?? fixture.defaultAudioIndex ?? 1 : 1;
      const subtitle = scoped ? body.SubtitleStreamIndex ?? -1 : -1;
      const secondaryRestricted = body?.DeviceProfile?.CodecProfiles?.some(profile => profile.Type === 'VideoAudio' && (!profile.Codec || profile.Codec.split(',').includes(fixture.defaultAudioCodec || 'aac')) && profile.Conditions?.some(condition => condition.Property === 'IsSecondaryAudio' && condition.Condition === 'Equals' && condition.Value === 'false'));
      const direct = body?.EnableDirectPlay !== false && (!body?.DeviceProfile?.DirectPlayProfiles || body.DeviceProfile.DirectPlayProfiles.length > 0) && !(audio !== 1 && secondaryRestricted);
      const params = new URLSearchParams({ ApiKey: 'old', PlaySessionId: 'transcode-session', AudioStreamIndex: String(audio), SubtitleStreamIndex: String(subtitle) });
      const streams = subtitle === 2 ? [{ Type: 'Subtitle', Index: 2, DeliveryMethod: 'External', DeliveryUrl: '/Videos/movie-1/source/Subtitles/2/0/Stream.vtt', Language: 'en' }] : [];
      const data = { PlaySessionId: direct ? 'direct-session' : 'transcode-session', MediaSources: [{ Id: 'source', SupportsDirectPlay: direct, TranscodingUrl: '/Videos/movie-1/master.m3u8?' + params, MediaStreams: streams, DefaultAudioStreamIndex: audio }] };
      if (body.AutoOpenLiveStream) { data.MediaSources[0].LiveStreamId = 'live-stream'; }
      if (fixture.holdPlayback) { fixture.playbackResponse = () => json(res, data); }
      else { setTimeout(() => json(res, data), fixture.playbackDelay || 0); }
      return;
    }
    if (/\/Subtitles\/2\/0\/Stream.vtt$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'text/vtt' }); res.end('WEBVTT\n\n00:00.000 --> 00:10.000\nA subtitle from another origin.\n'); return;
    }
    if (/\/Images\/Primary$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      const id = url.pathname.split('/')[2];
      const colors = ['#304e69', '#4a385c', '#38594e', '#644246', '#424e6b', '#625239'];
      const color = colors[Number(id.replace(/\D/g, '')) % colors.length || 0];
      res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="220" height="330"><rect width="220" height="330" fill="${color}"/><circle cx="160" cy="90" r="55" fill="#d2bfa0" opacity=".65"/><path d="M0 270L70 130 150 280 220 170V330H0" fill="#0c1828"/><text x="20" y="310" fill="#fff" font-family="sans-serif" font-size="13">A FILM FROM YOUR LIBRARY</text></svg>`); return;
    }
    if (/\/Images\/Backdrop\/0$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="960" height="540" fill="#304e69"/><circle cx="740" cy="140" r="110" fill="#d2bfa0"/><path d="M0 540L260 160 480 450 720 220 960 540" fill="#0c1828"/></svg>'); return;
    }
    if (url.pathname === '/Users/viewer/Items/Resume') { const items = [movie, ...fixtureEpisodes().filter(item => !item.UserData?.Played).slice(0, 1)]; json(res, { Items: items, TotalRecordCount: items.length }); return; }
    if (url.pathname === '/Shows/NextUp') { const next = fixtureEpisodes().find(item => !item.UserData?.Played); json(res, { Items: next ? [next] : [], TotalRecordCount: next ? 1 : 0 }); return; }
    if (url.pathname === '/Users/viewer/Items') {
      let items;
      if (url.searchParams.get('Filters') === 'IsFavorite') { items = fixture.isFavorite ? [movie] : []; }
      else if (url.searchParams.get('SearchTerm')) { items = url.searchParams.get('SearchTerm') === 'missing' ? [] : [movie, series]; }
      else if (url.searchParams.get('ParentId')) {
        const start = Number(url.searchParams.get('StartIndex') || 0), limit = Number(url.searchParams.get('Limit') || 6);
        items = Array.from({ length: Math.min(limit, (fixture.libraryCount || 26) - start) }, (_, i) => ({ ...movie, Id: `movie-${start + i + 1}`, Name: start + i === 0 ? movie.Name : `Library movie ${start + i + 1}` }));
      }
      else if (url.searchParams.get('IncludeItemTypes') === 'Series') { items = [series]; }
      else { items = Array.from({ length: fixture.recentCount || 6 }, (_, i) => ({ ...movie, Id: `movie-${i + 1}`, Name: ['The Last Observatory', 'Across the Water', 'After the Rain', 'Northern Lights', 'A Place in Time', 'The Quiet Hours'][i] || `Recent movie ${i + 1}` })); }
      json(res, { Items: items, TotalRecordCount: url.searchParams.get('ParentId') ? fixture.libraryCount || 26 : items.length }); return;
    }
    if (url.pathname.startsWith('/Sessions/') || url.pathname === '/Videos/ActiveEncodings') { res.writeHead(204); res.end(); return; }
    json(res, {}, 404);
  });
}
before(async () => {
  host = http.createServer(handler);
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${host.address().port}`;
  packageTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'moonfin-tizen-'));
  const wgt = path.join(packageTemp, 'Moonfin-TV.wgt');
  execFileSync('python3', [path.join(root, 'scripts/build-tizen-tv.py'), '--server', base, '--output', wgt]);
  execFileSync('python3', ['-c', 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', wgt, path.join(packageTemp, 'app')]);
  browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome'), headless: true });
});
after(async () => {
  const closedHost = new Promise(resolve => { host.close(resolve); host.closeAllConnections(); });
  await Promise.all([closedHost, browser.close()]);
  fs.rmSync(packageTemp, { recursive: true, force: true });
}, { timeout: 15000 });
beforeEach(async () => {
  fixture = { requests: [], pairApproved: false };
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 2.4.0) AppleWebKit/538.1 TV Safari/538.1' });
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => {
    // Exercise legacy APIs without requiring a real TV decoder or Jellyfin server.
    window.fetch = undefined; window.WebAssembly = undefined;
    const removeAttribute = HTMLMediaElement.prototype.removeAttribute;
    HTMLMediaElement.prototype.removeAttribute = function (name) { if (name === 'src') { this.__src = ''; } removeAttribute.call(this, name); };
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { get() { return this.__src || ''; }, set(value) { this.__src = value; } });
    Object.defineProperty(HTMLMediaElement.prototype, 'paused', { get() { return this.__paused !== false; } });
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', { get() { return 180; } });
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { get() { return this.__time || 0; }, set(value) { this.__time = value; setTimeout(() => this.dispatchEvent(new Event('seeked')), 0); } });
    HTMLMediaElement.prototype.canPlayType = function (mime) { return /mpegurl|mp4/i.test(mime) ? 'probably' : ''; };
    HTMLMediaElement.prototype.load = function () { this.__time = 0; if (this.__src) { setTimeout(() => { this.dispatchEvent(new Event('loadedmetadata')); this.dispatchEvent(new Event('canplay')); }, 0); } };
    HTMLMediaElement.prototype.play = function () { this.__paused = false; setTimeout(() => { this.dispatchEvent(new Event('playing')); this.dispatchEvent(new Event('timeupdate')); }, 10); };
    HTMLMediaElement.prototype.pause = function () { this.__paused = true; this.dispatchEvent(new Event('pause')); };
  });
  page = await context.newPage();
  page.on('pageerror', error => { (fixture.pageErrors || (fixture.pageErrors = [])).push(error.stack); });
});
afterEach(async () => { await context?.close(); });
async function openLogin() { await page.goto(base + '/Moonfin/Web/tv/index.html'); await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).waitFor(); }
async function openPackagedLogin() { await page.goto(base + '/packaged/index.html'); await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).waitFor(); }
async function mockTizen() {
  await context.addInitScript(() => {
    window.__registeredKeys = []; window.__nativeExits = 0;
    window.__screenSaverCalls = [];
    window.webapis = { appcommon: {
      AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 'OFF', SCREEN_SAVER_ON: 'ON' },
      setScreenSaver(state, done) { window.__screenSaverCalls.push(state); done(); }
    }, network: { getIp() { return ''; } } };
    window.tizen = {
      tvinputdevice: { registerKey(key) { window.__registeredKeys.push(key); if (key === 'MediaPlay') throw new Error('Unsupported key'); } },
      application: { getCurrentApplication() { return { exit() { window.__nativeExits++; } }; } }
    };
  });
}
async function mockAvplay(options = {}) {
  await mockTizen();
  await context.addInitScript(({ failFirst, failOpen, holdPrepare, holdSeek, holdClock, rejectBuffering }) => {
    const state = window.__avplay = { opens: [], closed: 0, stopped: 0, playing: false, time: 0, listener: null, prepared: null };
    window.webapis.avplay = {
      open(url) { state.opens.push(url); state.time = 0; },
      setDisplayRect(...rect) { state.rect = rect; }, setDisplayMethod() {},
      setSilentSubtitle(value) { state.silentSubtitles = value; },
      setBufferingParam(option, unit, amount) {
        if (rejectBuffering) throw new Error('Unsupported buffering setting');
        (state.buffers || (state.buffers = {}))[option] = { unit, amount };
      },
      setTimeoutForBuffering(seconds) { if (rejectBuffering) throw new Error('Unsupported timeout'); state.bufferTimeout = seconds; },
      setListener(listener) { state.listener = listener; },
      prepareAsync(done, failed) {
        state.busy = true;
        state.prepared = () => { state.busy = false; done(); };
        if (holdPrepare) return;
        setTimeout(() => {
          state.busy = false;
          if (state.opens.length === failOpen) return failed();
          if (failFirst && !sessionStorage.getItem('fixture.avplay.failed')) { sessionStorage.setItem('fixture.avplay.failed', 'yes'); failed(); } else done();
        }, 5);
      },
      getDuration() { return 180000; },
      play() {
        state.playing = true; const listener = state.listener;
        if (!holdClock) setTimeout(() => { if (state.playing) { state.time += 10; listener.oncurrentplaytime(state.time); } }, 0);
      }, pause() { state.playing = false; },
      seekTo(ms, done) { state.busy = true; state.seekDone = () => { state.busy = false; state.time = ms; done(); }; if (!holdSeek) setTimeout(state.seekDone, 0); },
      stop() { if (state.busy) throw new Error('Illegal stop during async operation'); state.stopped++; state.playing = false; },
      close() { if (state.busy) throw new Error('Illegal close during async operation'); state.closed++; state.playing = false; }
    };
  }, options);
}
async function samsungBack() { await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 10009, bubbles: true, cancelable: true }))); }
async function remoteReceiver() {
  const receivers = [];
  await page.routeWebSocket(/\/socket\?/, socket => { receivers.push(socket); });
  return receivers;
}
async function login(remember = true, open = openLogin) {
  await open();
  if (!remember) { await page.getByLabel('Remember me on this TV').uncheck(); }
  await page.getByRole('button', { name: 'Use a password', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).fill('viewer');
  await page.getByLabel('Password', { exact: true }).fill('password');
  await page.getByLabel('Password', { exact: true }).press('Enter');
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  await page.locator('main .card').first().waitFor();
}
async function detail() { await page.locator('main .card').first().click(); await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).waitFor(); }
async function showPlaybackOptions() {
  const control = page.getByRole('button', { name: 'Playback options', exact: true });
  await control.waitFor();
  if (await control.getAttribute('aria-expanded') === 'false') await control.click();
}
async function waitRequest(pathname, method, matches = () => true) {
  await page.waitForFunction(() => document.readyState === 'complete');
  for (let i = 0; i < 100; i++) {
    const req = fixture.requests.find(item => item.path === pathname && (!method || item.method === method) && matches(item));
    if (req) return req;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Expected request: ' + pathname);
}
function waitTrackUpdate(audio, subtitle) {
  return waitRequest('/Sessions/Playing/Progress', 'POST', ({ body }) =>
    body.AudioStreamIndex === audio && (subtitle === undefined || body.SubtitleStreamIndex === subtitle));
}
async function waitStarts(count) {
  for (let i = 0; i < 100; i++) {
    const reports = fixture.requests.filter(item => item.path === '/Sessions/Playing');
    if (reports.length >= count) return reports.at(-1);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Expected playback start count: ' + count + '; ' + JSON.stringify({pageErrors:fixture.pageErrors, requests:fixture.requests.slice(-12).map(req=>req.path)}));
}
async function rejectNativeHls() {
  await page.evaluate(() => {
    const video = document.getElementById('video'), load = video.load;
    Object.defineProperty(video, 'error', { configurable: true, get() { return this.__fixtureError || null; } });
    video.load = function () { this.__fixtureError = null; return load.call(this); };
    video.__fixtureError = { code: 4 };
    video.dispatchEvent(new Event('error'));
  });
  await page.locator('.playback-details').waitFor();
}
async function makeDecoderVideo() {
  if (decoderVideo) return decoderVideo;
  const data = await page.evaluate(async () => {
    const mime = 'video/mp4;codecs=avc1.42001E';
    if (!MediaRecorder.isTypeSupported(mime)) { throw new Error('The installed Chrome must support H.264 MediaRecorder for the decoder smoke test.'); }
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
    const drawing = canvas.getContext('2d'), stream = canvas.captureStream(10), chunks = [];
    const recorder = new MediaRecorder(stream, { mimeType: mime });
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    const draw = setInterval(() => { drawing.fillStyle = '#243751'; drawing.fillRect(0, 0, 320, 180); drawing.fillStyle = '#f9d67a'; drawing.fillRect(Date.now() % 220, 70, 30, 30); }, 100);
    recorder.start(); await new Promise(resolve => setTimeout(resolve, 1600)); recorder.stop(); await stopped;
    clearInterval(draw); stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks, { type: mime }).arrayBuffer()));
  });
  decoderVideo = Buffer.from(data); assert.ok(decoderVideo.length > 100); return decoderVideo;
}

test('review: a closed dropdown lets the D-pad return to Play, with explicit choose/commit/cancel', async () => {
  await login(); await detail(); await showPlaybackOptions(); const quality = page.getByRole('combobox', { name: 'Streaming quality', exact: true });
  await quality.focus(); await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BUTTON');
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Play|Resume/);
  await quality.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown');
  assert.equal(await page.getByRole('dialog', { name: 'Streaming quality', exact: true }).getByRole('button', { name: '720p · up to 4 Mbps', exact: true }).evaluate(node => node === document.activeElement), true);
  assert.equal(await quality.inputValue(), '8000000');
  await page.keyboard.press('Enter'); await page.keyboard.press('ArrowRight');
  assert.equal(await page.getByLabel('Audio', { exact: true }).evaluate(node => node === document.activeElement), true);
  await quality.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape');
  assert.equal(await quality.inputValue(), '4000000');
  assert.equal(await page.getByRole('heading', { name: movie.Name, exact: true }).count(), 1);
});
test('review: selected audio and subtitles are scoped to the displayed media source', async () => {
  await login(); await detail(); await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('3');
  await showPlaybackOptions(); await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  const request = await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
  assert.equal(request.body.MediaSourceId, 'source'); assert.equal(request.body.AudioStreamIndex, 3); assert.equal(request.body.SubtitleStreamIndex, 2);
  await waitRequest('/Sessions/Playing');
  assert.equal(new URL(await page.locator('#video').evaluate(node => node.src)).searchParams.get('AudioStreamIndex'), '3');
});
test('review: media-source discovery pins playback even when item details omit sources', async () => {
  fixture.noItemSources = true; await login(); await detail();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  const request = await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
  assert.equal(fixture.requests.some(req => req.path.endsWith('/PlaybackInfo') && req.method === 'GET'), true);
  assert.equal(request.body.MediaSourceId, 'source');
});
test('review: explicit audio never falls through to an unmodified direct-play file', () => {
  const options = { bitrate: 8000000, compatibility: false, audio: 3, subtitle: -1, mediaSourceId: 'source' };
  const body = C.playbackRequest('viewer', options, true);
  assert.equal(body.EnableDirectPlay, false); assert.equal(body.AllowVideoStreamCopy, true); assert.equal(body.MediaSourceId, 'source');
  assert.throws(() => C.playbackRequest('viewer', { ...options, mediaSourceId: undefined }, true));
  const info = { MediaSources: [{ Id: 'source', SupportsDirectPlay: true, TranscodingUrl: '/Videos/id/master.m3u8?AudioStreamIndex=3' }] };
  const result = C.playbackSource(info, 'https://server.example', 'id', token, 'device', options);
  assert.equal(result.method, 'Transcode'); assert.match(result.url, /AudioStreamIndex=3/);
  assert.throws(() => C.playbackSource({ MediaSources: [{ Id: 'other', SupportsDirectPlay: true, TranscodingUrl: '/Videos/id/master.m3u8' }] }, 'https://server.example', 'id', token, 'device', options));
});
for (const codec of ['aac', 'mp3']) {
  test(`review: Default audio honors a preferred secondary ${codec} track`, async () => {
    fixture.defaultAudioIndex = 3; fixture.defaultAudioCodec = codec; await login(); await detail();
    assert.equal(await page.getByLabel('Audio', { exact: true }).inputValue(), '');
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    const report = await waitStarts(1), stream = new URL(await page.locator('#video').evaluate(node => node.src));
    assert.equal(report.body.AudioStreamIndex, 3); assert.equal(stream.searchParams.get('AudioStreamIndex'), '3');
    assert.equal(report.body.PlayMethod, 'Transcode');
    // Default remains automatic so the server can honor the user's preferences.
    assert.equal((await waitRequest('/Items/movie-1/PlaybackInfo', 'POST')).body.AudioStreamIndex, undefined);
  });
}
test('review: Default audio keeps direct play for the primary track', async () => {
  await login(); await detail(); await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  const report = await waitStarts(1); assert.equal(report.body.PlayMethod, 'DirectPlay');
  assert.equal(new URL(await page.locator('#video').evaluate(node => node.src)).pathname, '/Videos/movie-1/stream');
});
for (const [start, language, preferred] of [
  ['Play', 'ita', 'eng'], ['Resume', 'fra', 'en-US'], ['saved login', 'eng', 'fre']
]) {
  test('installed Default audio uses the account language on ' + start, async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: preferred, PlayDefaultAudioTrack: true } };
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: {
      AccessToken: token, User: start === 'saved login' ? user : profile
    } }));
    await page.route('**/Users/Me', route => route.fulfill({ json: profile }));
    const target = preferred === 'fre' ? 'fra' : 'eng';
    const source = { Id: 'source', MediaStreams: [
      { Type: 'Audio', Index: 1, Language: language, IsDefault: true },
      { Type: 'Audio', Index: 2, Language: target, Title: 'Director commentary' },
      { Type: 'Audio', Index: 3, Language: target }
    ] };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
    await login(true, openPackagedLogin);
    if (start === 'saved login') await page.reload();
    await detail();
    await page.getByRole('button', { name: start === 'Resume' ? 'Resume at 0:12' : 'Play from beginning', exact: true }).click();
    const report = (await waitStarts(1)).body;
    const request = (await waitRequest('/Items/movie-1/PlaybackInfo', 'POST')).body;
    assert.deepEqual([request.AudioStreamIndex, request.EnableDirectPlay, request.AllowVideoStreamCopy], [3, false, true]);
    assert.equal(new URL(await page.evaluate(() => window.__avplay.opens[0])).searchParams.get('AudioStreamIndex'), '3');
    assert.deepEqual([report.AudioStreamIndex, report.PositionTicks], [3, start === 'Resume' ? 120000000 : 0]);
  });
}
for (const scenario of ['commentary', 'partial commentary', 'commentary only', 'omitted track', 'manual commentary',
  'swapped languages', 'manual swapped languages', 'index reassigned to subtitles', 'partial list with reassigned index']) {
  test('installed English fallback handles ' + scenario + ' during negotiation', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const french = { Type: 'Audio', Index: 1, Language: 'fra' };
    const english = { Type: 'Audio', Index: 3, Language: 'eng' };
    const other = { ...english, Index: 5 };
    const fallback = scenario === 'commentary only';
    const source = { Id: 'source', MediaStreams: fallback ? [french, english] : [french, english, other] };
    let reported = source.MediaStreams.map(track => track === english ? { ...track, IsCommentary: true } : track);
    if (scenario === 'partial commentary') reported = reported.slice(0, 2);
    if (scenario === 'omitted track') reported = [french, other];
    if (scenario === 'index reassigned to subtitles') reported = [french, { ...english, Type: 'Subtitle' }, { ...english, Index: 4 }];
    if (scenario === 'partial list with reassigned index') reported = [french, { ...english, Type: 'Subtitle' }];
    if (scenario.endsWith('swapped languages')) reported = [{ ...english, Index: 1 }, { ...french, Index: 3 }];
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const index = route.request().postDataJSON().AudioStreamIndex;
      requests.push(index);
      return route.fulfill({ json: { MediaSources: [{
        Id: source.Id, TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + (index ?? 1),
        MediaStreams: reported, DefaultAudioStreamIndex: fallback ? index ?? 1 : undefined
      }] } });
    });
    const cast = { MediaSourceId: source.Id };
    if (scenario.startsWith('manual')) cast.AudioStreamIndex = 3;
    sendCast(socket, [movie.Id], cast);
    let expected = 3;
    if (['commentary', 'partial commentary', 'partial list with reassigned index'].includes(scenario)) expected = 5;
    if (fallback || scenario === 'swapped languages') expected = 1;
    if (scenario === 'index reassigned to subtitles') expected = 4;
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, expected);
    assert.deepEqual(requests, expected === 3 ? [3] : [3, fallback ? undefined : expected]);
    const opened = await page.evaluate(() => window.__avplay.opens);
    assert.deepEqual(opened.map(url => new URL(url).searchParams.get('AudioStreamIndex')), [String(expected)]);
  });
}
for (const scenario of ['automatic audio', 'a sparse retry', 'an explicit cast track']) {
  test('audio picker and Resume drop an index reassigned to video with ' + scenario, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const french = { Type: 'Audio', Index: 1, Language: 'fra' };
    const english = { Type: 'Audio', Index: 3, Language: 'eng' };
    const source = { Id: 'source', MediaStreams: [french, english] };
    const reported = [french, { Type: 'Video', Index: 3 }, { ...english, Index: 4 }];
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const index = route.request().postDataJSON().AudioStreamIndex;
      requests.push(index);
      return route.fulfill({ json: { MediaSources: [{
        Id: source.Id, TranscodingUrl: '/Videos/movie-1/master.m3u8', DefaultAudioStreamIndex: 4,
        MediaStreams: scenario === 'a sparse retry' && requests.length === 2 ? [] : reported
      }] } });
    });
    const explicit = scenario === 'an explicit cast track';
    sendCast(socket, [movie.Id], { MediaSourceId: source.Id, ...(explicit ? { AudioStreamIndex: 3 } : {}) });
    await waitStarts(1); await samsungBack(); await showPlaybackOptions();
    const choices = await page.getByLabel('Audio', { exact: true }).locator('option').evaluateAll(nodes => nodes.map(n => n.value));
    await page.getByRole('button', { name: /^Resume at/ }).click();
    const resumed = (await waitStarts(2)).body;
    assert.deepEqual({ choices, requests, audio: resumed.AudioStreamIndex }, {
      choices: ['', '1', '4'], requests: explicit ? [3, 4] : [3, 4, 4], audio: 4
    });
  });
}
test('a subtitle change and playback reports use the negotiated replacement for an invalid audio index', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  const audio = { Type: 'Audio', Index: 3, Language: 'eng' };
  const subtitle = { Type: 'Subtitle', Index: 2, Language: 'fra' };
  const source = { Id: 'source', MediaStreams: [audio, subtitle] };
  await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
  const requests = [];
  await page.route('**/Items/movie-1/PlaybackInfo', route => {
    requests.push(route.request().postDataJSON().AudioStreamIndex);
    return route.fulfill({ json: { MediaSources: [{
      Id: source.Id, TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=4', DefaultAudioStreamIndex: 4,
      MediaStreams: [{ Type: 'Video', Index: 3 }, { ...audio, Index: 4 }, subtitle]
    }] } });
  });
  sendCast(socket, [movie.Id], { MediaSourceId: source.Id, AudioStreamIndex: 3 });
  const first = (await waitStarts(1)).body;
  sendCast(socket, [movie.Id], { StartPositionTicks: first.PositionTicks, SubtitleStreamIndex: 2 });
  const update = await waitRequest('/Sessions/Playing/Progress', 'POST', req => req.body.SubtitleStreamIndex === 2);
  assert.deepEqual([first.AudioStreamIndex, requests, update.body.AudioStreamIndex], [4, [3, 4], 4]);
});
for (const [scenario, expected] of [['reassigned', -1], ['replaced', 4], ['omitted', 2]]) {
  test('an audio change and playback reports handle subtitle indexes that were ' + scenario, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const requests = [];
    const streams = [{ Type: 'Audio', Index: 1 }, { Type: 'Audio', Index: 3 }, { Type: 'Subtitle', Index: 4 }];
    if (scenario !== 'omitted') streams.push({ Type: 'Video', Index: 2 });
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      requests.push(route.request().postDataJSON().SubtitleStreamIndex);
      return route.fulfill({ json: { MediaSources: [{
        Id: 'source', TranscodingUrl: '/Videos/movie-1/master.m3u8', MediaStreams: streams,
        DefaultSubtitleStreamIndex: scenario === 'replaced' ? 4 : undefined
      }] } });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
    const first = (await waitStarts(1)).body;
    sendCast(socket, [movie.Id], { StartPositionTicks: first.PositionTicks, AudioStreamIndex: 3 });
    const update = (await waitTrackUpdate(3)).body;
    assert.deepEqual([first.SubtitleStreamIndex, requests, update.SubtitleStreamIndex], [expected, [2, expected], expected]);
  });
}
for (const scenario of ['late Italian', 'partial response', 'manual English']) {
  test('installed audio honors the account or manual choice with ' + scenario, async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: 'ita' } };
    const streams = [
      { Type: 'Audio', Index: 1, Language: 'fra' }, { Type: 'Audio', Index: 3, Language: 'eng' },
      { Type: 'Audio', Index: 5, Language: 'ita' }
    ];
    const partial = scenario === 'partial response', requests = [];
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaSources: [{ Id: 'source', MediaStreams: partial ? streams : streams.slice(0, 2) }]
    } }));
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const audio = route.request().postDataJSON().AudioStreamIndex;
      requests.push(audio);
      return route.fulfill({ json: { MediaSources: [{ Id: 'source', DefaultAudioStreamIndex: audio,
        TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + audio,
        MediaStreams: partial ? streams.slice(0, 2) : streams
      }] } });
    });
    await login(true, openPackagedLogin); await detail();
    if (scenario === 'manual English') {
      await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('3');
    }
    await page.getByRole('button', { name: 'Play from beginning' }).click();
    const start = (await waitStarts(1)).body;
    assert.deepEqual(requests, partial ? [5] : scenario === 'manual English' ? [3] : [3, 5]);
    assert.equal(start.AudioStreamIndex, requests.at(-1));
    const opened = await page.evaluate(() => window.__avplay.opens);
    assert.deepEqual(opened.map(url => new URL(url).searchParams.get('AudioStreamIndex')), [String(start.AudioStreamIndex)]);
  });
}
for (const [serverDefault, multiple] of [[1, false], [3, false], [3, true]]) {
  const label = multiple ? 'two tracks without the preferred language' : 'only the server default audio at index ' + serverDefault;
  test('partial playback metadata lists ' + label, async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: 'ita' } };
    const streams = [{ Type: 'Audio', Index: 1, Language: 'ita' }, { Type: 'Audio', Index: 3, Language: 'eng' }];
    if (multiple) streams.push({ Type: 'Audio', Index: 5, Language: 'fra' });
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaSources: [{ Id: 'source', MediaStreams: streams }]
    } }));
    const requested = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const audio = route.request().postDataJSON().AudioStreamIndex;
      requested.push(audio);
      const index = audio ?? serverDefault;
      return route.fulfill({ json: { MediaSources: [{ Id: 'source', DefaultAudioStreamIndex: index,
        TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + index,
        MediaStreams: multiple ? streams.slice(1) : streams.filter(stream => stream.Index === index)
      }] } });
    });
    await login(true, openPackagedLogin); await detail();
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, 1);
    assert.deepEqual(requested, serverDefault === 1 ? [undefined] : [undefined, 1]);
    const opened = await page.evaluate(() => window.__avplay.opens);
    assert.deepEqual(opened.map(url => new URL(url).searchParams.get('AudioStreamIndex')), ['1']);
  });
}

for (const scenario of ['missing tags', 'reordered indexes', 'new commentary flag', 'known commentary', 'updated languages',
  'known commentary with tags', 'known description with tags']) {
  test('installed Default audio reconciles equal track counts with ' + scenario, async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: 'ita' } };
    const first = { Type: 'Audio', Index: 1, Language: 'ita' };
    const knownRole = scenario.startsWith('known');
    const second = { Type: 'Audio', Index: 3, Language: knownRole || scenario === 'new commentary flag' ? 'ita' : 'fra' };
    if (knownRole) first[scenario.includes('commentary') ? 'IsCommentary' : 'IsAudioDescription'] = true;
    const reported = [{ Type: 'Audio', Index: 1 }, { Type: 'Audio', Index: 3, Language: 'und' }];
    if (scenario.endsWith('with tags')) reported.forEach(track => { track.Language = 'ita'; });
    if (scenario === 'reordered indexes') reported.reverse();
    if (scenario === 'new commentary flag') reported[0].IsCommentary = true;
    if (scenario === 'updated languages') {
      reported[0].Language = 'fra';
      reported[1].Language = 'ita';
    }
    const expected = knownRole || scenario === 'new commentary flag' || scenario === 'updated languages' ? 3 : 1;
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaSources: [{ Id: 'source', MediaStreams: [first, second] }]
    } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const audio = route.request().postDataJSON().AudioStreamIndex;
      requests.push(audio);
      const index = audio ?? (expected === 1 ? 3 : 1);
      return route.fulfill({ json: { MediaSources: [{
        Id: 'source', DefaultAudioStreamIndex: index, MediaStreams: reported,
        TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + index
      }] } });
    });
    await login(true, openPackagedLogin); await detail();
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, expected);
    assert.deepEqual(requests, knownRole ? [3] : [undefined, expected]);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
  });
}

for (const role of ['IsCommentary', 'IsAudioDescription']) {
  test('installed Default audio preserves ' + role + ' from a shorter source list', async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: 'eng' } };
    const file = [
      { Type: 'Audio', Index: 1, Language: 'fra' },
      { Type: 'Audio', Index: 3, Language: 'eng' },
      { Type: 'Audio', Index: 5, Language: 'eng' }
    ];
    const source = { Id: 'source', MediaStreams: [file[0], { ...file[1], [role]: true }] };
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaStreams: file, MediaSources: [source]
    } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const audio = route.request().postDataJSON().AudioStreamIndex;
      requests.push(audio);
      return route.fulfill({ json: { MediaSources: [{ Id: 'source', MediaStreams: file, DefaultAudioStreamIndex: audio ?? 1,
        TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + (audio ?? 1) }] } });
    });
    const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { MediaSourceId: source.Id });
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, 5);
    assert.deepEqual(requests, [5]);
  });
}

for (const scenario of ['untagged source', 'different cut', 'conflicting source tags']) {
  test('installed Default audio uses file language tags by index with ' + scenario, async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: 'fra' } };
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
    const file = [{ Type: 'Audio', Index: 3, Language: 'fra' }, { Type: 'Audio', Index: 1, Language: 'eng' }];
    const tracks = [{ Type: 'Audio', Index: 1 }, { Type: 'Audio', Index: 3, Language: 'und' }];
    if (scenario === 'conflicting source tags') { tracks[0].Language = 'fra'; tracks[1].Language = 'eng'; }
    const source = { Id: 'source', MediaStreams: tracks };
    const sources = scenario === 'different cut' ? [{ Id: 'original' }, source] : [source];
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaStreams: file, MediaSources: sources
    } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const audio = route.request().postDataJSON().AudioStreamIndex;
      requests.push(audio);
      return route.fulfill({ json: { MediaSources: [{ ...source, DefaultAudioStreamIndex: audio ?? 1,
        TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + (audio ?? 1) }] } });
    });
    const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { MediaSourceId: source.Id });
    const expected = scenario === 'untagged source' ? 3 : undefined;
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, expected ?? 1);
    assert.deepEqual(requests, [expected]);
  });
}

for (const missing of ['preferred audio', 'commentary', 'index used by video']) {
  test('installed Default audio combines overlapping track lists with ' + missing, async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: 'ita' } };
    const french = { Type: 'Audio', Index: 1, Language: 'fra', IsDefault: true };
    const english = { Type: 'Audio', Index: 3, Language: 'eng' };
    const italian = { Type: 'Audio', Index: 5, Language: 'ita', IsCommentary: missing === 'commentary' };
    const source = { Id: 'source', MediaStreams: [french, english] };
    if (missing === 'index used by video') source.MediaStreams.push({ Type: 'Video', Index: 5 });
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaStreams: [french, italian], MediaSources: [source]
    } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const audio = route.request().postDataJSON().AudioStreamIndex;
      requests.push(audio);
      return route.fulfill({ json: { MediaSources: [{
        Id: source.Id, MediaStreams: [french, english], DefaultAudioStreamIndex: audio ?? 1,
        TranscodingUrl: '/Videos/movie-1/master.m3u8'
      }] } });
    });
    await login(true, openPackagedLogin); await detail();
    await page.getByRole('button', { name: 'Play from beginning' }).click();
    const expected = missing === 'preferred audio' ? 5 : 3;
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, expected);
    assert.deepEqual(requests, [expected]);
  });
}

for (const first of ['file', 'source', 'both']) {
  test('overlapping audio lists put English first on ' + first, async () => {
    await mockAvplay();
    const french = { Type: 'Audio', Index: 1, Language: 'fra' };
    const english = { Type: 'Audio', Index: 3, Language: 'eng' };
    const italian = { Type: 'Audio', Index: 5, Language: 'ita' };
    const file = first === 'source' ? [french, english] : [english, french];
    const source = { Id: 'source', MediaStreams: first === 'file' ? [italian, english] : [english, italian] };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaStreams: file, MediaSources: [source]
    } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const body = route.request().postDataJSON();
      requests.push([body.AudioStreamIndex, body.EnableDirectPlay]);
      return route.fulfill({ json: { MediaSources: [{
        ...source, SupportsDirectPlay: true, TranscodingUrl: '/Videos/movie-1/master.m3u8'
      }] } });
    });
    await login(true, openPackagedLogin); await detail();
    await page.getByRole('button', { name: 'Play from beginning' }).click();
    const start = (await waitStarts(1)).body;
    assert.deepEqual(requests, [first === 'both' ? [undefined, true] : [3, false]]);
    if (first !== 'both') assert.equal(start.AudioStreamIndex, 3);
  });
}

for (const preferredFirst of [false, true]) {
  test('installed Default audio keeps the preferred ' + (preferredFirst ? 'first' : 'second') + ' file track across partial responses', async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: 'ita' } };
    const english = { Type: 'Audio', Index: 1, Language: 'eng' };
    const italian = { Type: 'Audio', Index: 3, Language: 'ita' };
    const file = preferredFirst ? [italian, english] : [english, italian];
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaStreams: file, MediaSources: [{ Id: 'source', MediaStreams: [english] }]
    } }));
    await login(true, openPackagedLogin); await detail();
    await page.getByRole('button', { name: 'Play from beginning' }).click();
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, 3);
    const requests = fixture.requests.filter(req => req.path === '/Items/movie-1/PlaybackInfo' && req.method === 'POST');
    assert.deepEqual(requests.map(req => req.body.AudioStreamIndex), preferredFirst ? [undefined, 3] : [3]);
  });
}

test('installed Default audio keeps source languages when a longer file list has no tags', async () => {
  await mockAvplay();
  const profile = { ...user, Configuration: { AudioLanguagePreference: 'ita' } };
  const tagged = [{ Type: 'Audio', Index: 1, Language: 'ita' }, { Type: 'Audio', Index: 3, Language: 'eng' }];
  const file = [1, 3, 5].map(Index => ({ Type: 'Audio', Index }));
  await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
  await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
    ...movie, MediaStreams: file, MediaSources: [{ Id: 'source', MediaStreams: tagged }]
  } }));
  await page.route('**/Items/movie-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
    Id: 'source', DefaultAudioStreamIndex: 3, TranscodingUrl: '/Videos/movie-1/master.m3u8', MediaStreams: file
  }] } }));
  await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Play from beginning' }).click();
  assert.equal((await waitStarts(1)).body.AudioStreamIndex, 1);
});

for (const englishFirst of [false, true]) {
  test('partial cast discovery keeps English ' + (englishFirst ? 'first' : 'second') + ' in file order', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id]); await waitStarts(1);
    const english = { Type: 'Audio', Index: 1, Language: 'eng' };
    const french = { Type: 'Audio', Index: 5, Language: 'fra' };
    const source = { Id: 'source', MediaStreams: englishFirst ? [english, french] : [french, english] };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        requests.push([body.AudioStreamIndex, body.EnableDirectPlay]);
      }
      return route.fulfill({ json: { MediaSources: [{
        Id: 'source', MediaStreams: [english], SupportsDirectPlay: true, TranscodingUrl: '/Videos/movie-1/master.m3u8'
      }] } });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: source.Id });
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    assert.deepEqual(requests, [englishFirst ? [undefined, true] : [1, false]]);
  });
}

for (const scenario of ['file default', 'matching default', 'source correction']) {
  test('installed Default audio respects a ' + scenario + ' when choosing direct play', async () => {
    await mockAvplay();
    const tracks = [{ Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: 3, Language: 'fra' }];
    const withDefault = index => tracks.map(track => ({ ...track, IsDefault: track.Index === index }));
    const source = { Id: 'source', MediaStreams: scenario === 'source correction' ? withDefault(1) : tracks };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaSources: [source], MediaStreams: withDefault(scenario === 'matching default' ? 1 : 3)
    } }));
    await login(true, openPackagedLogin); await detail();
    await page.getByRole('button', { name: 'Play from beginning' }).click();
    const start = (await waitStarts(1)).body;
    const request = (await waitRequest('/Items/movie-1/PlaybackInfo', 'POST')).body;
    const override = scenario === 'file default';
    assert.deepEqual([request.AudioStreamIndex, request.EnableDirectPlay], [override ? 1 : undefined, !override]);
    assert.deepEqual([start.AudioStreamIndex, start.PlayMethod], [1, override ? 'Transcode' : 'DirectPlay']);
  });
}

test('installed Default audio checks the file language when the source has no tracks and Jellyfin changes the default', async () => {
  await mockAvplay(); fixture.defaultAudioIndex = 3;
  const profile = { ...user, Configuration: { AudioLanguagePreference: 'ita' } };
  const streams = [{ Type: 'Audio', Index: 1, Language: 'ita' }, { Type: 'Audio', Index: 3, Language: 'eng' }];
  await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
  await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
    ...movie, MediaStreams: streams, MediaSources: [{ Id: 'source', MediaStreams: [] }]
  } }));
  await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Play from beginning' }).click();
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.PlayMethod, start.AudioStreamIndex], ['Transcode', 1]);
});
test('installed Default audio follows English across episodes with different track orders', async () => {
  await mockAvplay(); episodeChain();
  fixture.episodes = fixture.episodes.map((item, i) => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: [
    { Type: 'Audio', Index: 1, Language: i ? 'fra' : 'ita' },
    { Type: 'Audio', Index: i ? 5 : 3, Language: i ? 'en' : 'eng' }
  ] }] }));
  const cards = await seriesCards(); await cards.first().click();
  assert.equal((await waitStarts(1)).body.AudioStreamIndex, 3);
  await page.clock.install(); await finishEpisodeFixture(true);
  await page.getByRole('heading', { name: /^Up next:/ }).waitFor();
  await page.clock.runFor(5100); await page.clock.resume();
  assert.equal((await waitStarts(2)).body.AudioStreamIndex, 5);
});
test('installed Default audio checks tracks first disclosed in PlaybackInfo before opening AVPlay', async () => {
  await mockAvplay(); await login(true, openPackagedLogin); await detail();
  const requests = [];
  await page.route('**/Items/movie-1/PlaybackInfo', route => {
    const body = route.request().postDataJSON(); requests.push(body.AudioStreamIndex);
    if (body.AudioStreamIndex === 3) return route.continue();
    return route.fulfill({ json: { MediaSources: [{ Id: 'source', SupportsDirectPlay: true, DefaultAudioStreamIndex: 1,
      MediaStreams: [{ Type: 'Audio', Language: 'ita', Index: 1 }, { Type: 'Audio', Language: 'eng', Index: 3 }]
    }] } });
  });
  await page.getByRole('button', { name: 'Play from beginning' }).click();
  assert.equal((await waitStarts(1)).body.AudioStreamIndex, 3);
  assert.deepEqual(requests, [undefined, 3]);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
});
for (const fallback of [false, true]) {
  test('Playback options keeps tracks from the first negotiation after ' + (fallback ? 'direct play fallback' : 'preferred audio retry'), async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const source = { Id: 'source', SupportsDirectPlay: true, DefaultAudioStreamIndex: 1 };
    const streams = [
      { Type: 'Audio', Index: 1, Language: 'ita' }, { Type: 'Audio', Index: 3, Language: 'eng' },
      { Type: 'Subtitle', Index: 5, Language: 'spa' }
    ];
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaSources: [{ Id: source.Id, MediaStreams: [] }]
    } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      requests.push(route.request().postDataJSON().AudioStreamIndex);
      if (requests.length === 1) return route.fulfill({ json: { MediaSources: [{ ...source, MediaStreams: streams }] } });
      if (!fallback) return route.continue();
      return route.fulfill({ json: { MediaSources: [source] } });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: source.Id });
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, fallback ? 1 : 3);
    assert.deepEqual(requests, fallback ? [undefined, 3, undefined] : [undefined, 3]);
    await samsungBack(); await showPlaybackOptions();
    const choices = name => page.getByLabel(name, { exact: true }).locator('option').allTextContents();
    assert.deepEqual((await choices('Audio')).slice(1), ['ita', 'eng']);
    assert.deepEqual((await choices('Subtitles')).slice(1), ['spa']);
  });
}
for (const scenario of ['direct play only', 'late track list', 'conversion forbidden', 'manual choice', 'no playable source']) {
  test('installed audio fallback respects ' + scenario, async () => {
    await mockAvplay();
    const source = { Id: 'source', SupportsDirectPlay: true, DefaultAudioStreamIndex: 1, MediaStreams: [
      { Type: 'Audio', Index: 1, Language: 'ita', IsDefault: true }, { Type: 'Audio', Index: 3, Language: 'eng' }
    ] };
    if (scenario !== 'late track list') {
      await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
    }
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const body = route.request().postDataJSON();
      requests.push([body.AudioStreamIndex, body.EnableDirectPlay]);
      if (body.EnableDirectPlay && scenario !== 'no playable source') return route.fulfill({ json: { MediaSources: [source] } });
      if (scenario === 'conversion forbidden') return route.fulfill({ status: 403, json: {} });
      return route.fulfill({ json: { ErrorCode: 'NoCompatibleStream', MediaSources: [] } });
    });
    await login(true, openPackagedLogin); await detail();
    if (scenario === 'manual choice') {
      await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('3');
    }
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
    if (scenario === 'manual choice' || scenario === 'no playable source') {
      await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__avplay.opens.length), 0);
    } else {
      const start = (await waitStarts(1)).body;
      assert.deepEqual([start.PlayMethod, start.AudioStreamIndex, start.PositionTicks], ['DirectPlay', 1, 120000000]);
    }
    const expected = [[3, false]];
    if (scenario === 'late track list') expected.unshift([undefined, true]);
    if (scenario !== 'manual choice') expected.push([undefined, true]);
    assert.deepEqual(requests, expected);
  });
}
for (const label of ['Title', 'DisplayTitle']) {
  test('installed Default audio keeps English from the library ' + label + ' when negotiation omits labels', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const tracks = [{ Type: 'Audio', Index: 1 }, { Type: 'Audio', Index: 3 }];
    const source = { Id: 'source', MediaStreams: [
      { ...tracks[0], [label]: 'English · AAC stereo' }, { ...tracks[1], [label]: 'French · AAC stereo' }
    ] };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const requested = route.request().postDataJSON().AudioStreamIndex;
      requests.push(requested);
      const index = requested ?? 3;
      return route.fulfill({ json: { MediaSources: [{
        Id: source.Id, DefaultAudioStreamIndex: index, MediaStreams: tracks,
        TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + index
      }] } });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: source.Id });
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, 1);
    assert.deepEqual(requests, [undefined, 1]);
    assert.equal(new URL(await page.evaluate(() => window.__avplay.opens[0])).searchParams.get('AudioStreamIndex'), '1');
  });
}

for (const origin of ['file', 'source']) {
  test('installed Default audio keeps the English ' + origin + ' label over codec-only track text', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const english = { Type: 'Audio', Index: 1, Title: 'English' };
    const french = { Type: 'Audio', Index: 3, Language: 'fra' };
    const generic = { Type: 'Audio', Index: 1, DisplayTitle: 'AAC Stereo' };
    const source = { Id: 'source', MediaStreams: [origin === 'source' ? english : generic, french] };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaSources: [source], MediaStreams: origin === 'file' ? [english, french] : []
    } }));
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const index = route.request().postDataJSON().AudioStreamIndex ?? 3;
      return route.fulfill({ json: { MediaSources: [{
        Id: source.Id, DefaultAudioStreamIndex: index, MediaStreams: [generic, french],
        TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + index
      }] } });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: source.Id });
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, 1);
    assert.equal(new URL(await page.evaluate(() => window.__avplay.opens[0])).searchParams.get('AudioStreamIndex'), '1');
  });
}

for (const serverDefault of [1, 3]) {
  test('installed Default audio checks a single listed Italian track against server default ' + serverDefault, async () => {
    await mockAvplay();
    const profile = { ...user, Configuration: { AudioLanguagePreference: 'ita' } };
    await page.route('**/Users/AuthenticateByName', route => route.fulfill({ json: { AccessToken: token, User: profile } }));
    const [socket] = await castFromHome();
    const source = { Id: 'source', MediaStreams: [{ Type: 'Audio', Index: 3, Language: 'ita' }] };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const requested = route.request().postDataJSON().AudioStreamIndex;
      requests.push(requested);
      const index = requested ?? serverDefault;
      return route.fulfill({ json: { MediaSources: [{ ...source, DefaultAudioStreamIndex: index,
        TranscodingUrl: '/Videos/movie-1/master.m3u8?AudioStreamIndex=' + index }] } });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: source.Id });
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, 3);
    assert.deepEqual(requests, serverDefault === 3 ? [undefined] : [undefined, 3]);
  });
}

for (const scenario of ['English first', 'no English', 'manual Italian', 'conflicting server default']) {
  test('installed Default audio handles ' + scenario, async () => {
    await mockAvplay();
    const first = scenario === 'manual Italian' || scenario === 'no English' ? 'ita' : 'eng';
    const second = first === 'eng' || scenario === 'no English' ? 'fra' : 'eng';
    const source = { Id: 'source', MediaStreams: [
      { Type: 'Audio', Index: 1, Language: first }, { Type: 'Audio', Index: 3, Language: second }
    ] };
    if (scenario === 'conflicting server default') fixture.defaultAudioIndex = 3;
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [source] } }));
    await login(true, openPackagedLogin); await detail();
    if (scenario === 'manual Italian') {
      await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('1');
    }
    await page.getByRole('button', { name: 'Play from beginning' }).click();
    const start = (await waitStarts(1)).body;
    assert.equal(start.AudioStreamIndex, 1);
    const requests = fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST');
    assert.deepEqual(requests.map(req => req.body.AudioStreamIndex), scenario === 'conflicting server default'
      ? [undefined, 1] : scenario === 'manual Italian' ? [1] : [undefined]);
    if (scenario === 'English first' || scenario === 'no English') assert.equal(start.PlayMethod, 'DirectPlay');
  });
}
test('review: stopping at 42 seconds resumes at 42 and start-over still starts at zero', async () => {
  await login(); await detail(); await showPlaybackOptions(); await page.getByLabel('Streaming quality', { exact: true }).selectOption('4000000');
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
  await page.getByRole('button', { name: 'Forward 30s', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('video').currentTime === 42); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Resume at 0:42', exact: true }).click();
  assert.equal((await waitStarts(2)).body.PositionTicks, 420000000);
  assert.equal(await page.locator('#video').evaluate(node => node.currentTime), 42);
  await page.keyboard.press('Escape');
  assert.equal(await page.getByLabel('Streaming quality', { exact: true }).inputValue(), '4000000');
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  assert.equal((await waitStarts(3)).body.PositionTicks, 0); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Play from beginning', exact: true }).isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Play');
});
test('review: finishing a title clears the old resume point', async () => {
  await login(); await detail(); await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
  await page.evaluate(() => { const video = document.getElementById('video'); video.currentTime = 180; video.dispatchEvent(new Event('ended')); });
  assert.equal((await waitRequest('/Sessions/Playing/Stopped')).body.PositionTicks, 1800000000);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  assert.equal((await waitStarts(2)).body.PositionTicks, 0);
});
async function mockFullscreen(mode, failure) {
  await page.evaluate(({ mode, failure }) => {
    const player = document.getElementById('player'), video = document.getElementById('video');
    const state = window.__fullscreenFixture = { active: false, exits: 0, correctReceiver: false, beforeHide: false };
    const api = {
      standard: ['fullscreenElement', 'requestFullscreen', 'exitFullscreen'],
      webkit: ['webkitFullscreenElement', 'webkitRequestFullscreen', 'webkitExitFullscreen'],
      'webkit-old': ['webkitCurrentFullScreenElement', 'webkitRequestFullScreen', 'webkitCancelFullScreen'],
      mozilla: ['mozFullScreenElement', 'mozRequestFullScreen', 'mozCancelFullScreen'],
      video: ['webkitDisplayingFullscreen', 'webkitEnterFullscreen', 'webkitExitFullscreen'],
      'video-old': ['webkitDisplayingFullscreen', 'webkitEnterFullScreen', 'webkitExitFullScreen']
    }[mode];
    for (const name of ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen', 'mozRequestFullScreen']) { Object.defineProperty(player, name, { configurable: true, value: undefined }); }
    for (const name of ['exitFullscreen', 'webkitExitFullscreen', 'webkitCancelFullScreen', 'mozCancelFullScreen']) { Object.defineProperty(document, name, { configurable: true, value: undefined }); }
    for (const name of ['webkitEnterFullscreen', 'webkitEnterFullScreen', 'webkitExitFullscreen', 'webkitExitFullScreen']) { Object.defineProperty(video, name, { configurable: true, value: undefined }); }
    for (const name of ['fullscreenElement', 'webkitFullscreenElement', 'webkitCurrentFullScreenElement', 'mozFullScreenElement']) {
      Object.defineProperty(document, name, { configurable: true, get: () => name === api[0] && state.active ? player : null });
    }
    Object.defineProperty(video, 'webkitDisplayingFullscreen', { configurable: true, get: () => api[0] === 'webkitDisplayingFullscreen' && state.active });
    const owner = mode.indexOf('video') === 0 ? video : document, entry = owner === video ? video : player;
    Object.defineProperty(entry, api[1], { configurable: true, value: function () { state.active = true; } });
    Object.defineProperty(owner, api[2], { configurable: true, value: function () {
      state.exits++; state.correctReceiver = this === owner; state.beforeHide = !player.hidden && !!video.src;
      if (failure === 'throw') throw new Error('Fullscreen exit denied');
      if (failure === 'reject') return Promise.reject(new Error('Fullscreen exit denied'));
      state.active = false;
    } });
  }, { mode, failure });
}
for (const [mode, trigger] of [['standard', 'stop'], ['webkit', 'back'], ['webkit-old', 'stop'], ['mozilla', 'error'], ['video', 'ended'], ['video-old', 'stop']]) {
  test(`review: ${mode} fullscreen exits before playback cleanup on ${trigger}`, async () => {
    await login(); await detail(); await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
    await mockFullscreen(mode); await page.getByRole('button', { name: 'Full screen', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), true);
    if (trigger === 'stop') { await page.getByRole('button', { name: 'Stop', exact: true }).click(); }
    else if (trigger === 'back') { await page.keyboard.press('Escape'); }
    else { await page.evaluate(event => document.getElementById('video').dispatchEvent(new Event(event)), trigger); }
    await waitRequest('/Sessions/Playing/Stopped');
    assert.deepEqual(await page.evaluate(() => window.__fullscreenFixture), { active: false, exits: 1, correctReceiver: true, beforeHide: true });
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(await page.locator('#video').evaluate(node => node.src), '');
  });
}
for (const failure of ['throw', 'reject']) {
  test(`review: fullscreen exit ${failure} does not interrupt stop cleanup`, async () => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await login(); await detail(); await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
    await mockFullscreen('standard', failure); await page.getByRole('button', { name: 'Full screen', exact: true }).click();
    await page.getByRole('button', { name: 'Stop', exact: true }).click(); await waitRequest('/Sessions/Playing/Stopped');
    assert.equal(await page.evaluate(() => window.__fullscreenFixture.exits), 1);
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(await page.locator('#video').evaluate(node => node.src), '');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Resume at 0:12');
    assert.deepEqual(errors, []);
  });
}
test('review: stopping playback leaves unrelated document fullscreen alone', async () => {
  await login(); await detail(); await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
  await page.evaluate(() => {
    window.__unrelatedFullscreenExits = 0;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => document.getElementById('header') });
    document.exitFullscreen = function () { window.__unrelatedFullscreenExits++; };
  });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__unrelatedFullscreenExits), 0);
});
for (const mode of ['standard', 'video', 'video-old']) {
  for (const automatic of [false, true]) {
    test(`${automatic ? 'automatic' : 'manual'} audio resync preserves ${mode} fullscreen and Stop still exits`, async () => {
      if (automatic) await page.clock.install();
      await login(); await detail();
      await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
      await mockFullscreen(mode); await page.getByRole('button', { name: 'Full screen', exact: true }).click();
      await page.evaluate(mode => {
        const player = document.getElementById('player'), video = document.getElementById('video');
        new MutationObserver(changes => {
          // Browsers leave fullscreen when its element is hidden, even if it
          // is shown again in the same turn. A no-op exit alone is insufficient.
          if (changes.some(change => change.oldValue !== null)) window.__fullscreenFixture.active = false;
        }).observe(player, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
        if (mode !== 'standard') {
          const load = video.load;
          video.load = function () {
            // Some native WebKit players leave video fullscreen on a source reload.
            window.__fullscreenFixture.active = false; load.call(this);
          };
        }
        Object.defineProperty(video, 'buffered', { configurable: true, value: {
          length: 1, start() { return 0; }, end() { return 180; }
        } });
      }, mode);
      if (automatic) await page.clock.runFor(11000);
      else await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
      const report = await waitStarts(2);
      assert.equal(report.body.PositionTicks, 120000000);
      assert.equal(await page.evaluate(() => window.__fullscreenFixture.exits), 0, 'Recovery must not explicitly exit fullscreen');
      assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), true);
      assert.equal(await page.getByRole('button', { name: 'Exit full screen', exact: true }).count(), 1);
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => window.__fullscreenFixture.exits), 1);
      assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
      assert.equal(await page.locator('#player').isVisible(), false);
      assert.deepEqual(fixture.pageErrors || [], []);
    });
  }
}
for (const automatic of [false, true]) {
  test(`${automatic ? 'automatic' : 'manual'} audio resync retains real browser fullscreen without another entry request`, async () => {
    if (automatic) await page.clock.install();
    await login(); await detail();
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
    await page.evaluate(() => {
      const player = document.getElementById('player'), enter = player.requestFullscreen;
      window.__fullscreenRequests = 0;
      player.requestFullscreen = function () { window.__fullscreenRequests++; return enter.call(this); };
      Object.defineProperty(document.getElementById('video'), 'buffered', { configurable: true, value: {
        length: 1, start() { return 0; }, end() { return 180; }
      } });
    });
    await page.getByRole('button', { name: 'Full screen', exact: true }).click();
    await page.waitForFunction(() => document.fullscreenElement === document.getElementById('player'));
    if (automatic) await page.clock.runFor(11000);
    else await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
    await waitStarts(2);
    assert.equal(await page.evaluate(() => document.fullscreenElement === document.getElementById('player')), true);
    assert.equal(await page.evaluate(() => window.__fullscreenRequests), 1, 'Automatic recovery must not need another user activation');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.waitForFunction(() => !document.fullscreenElement);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}
for (const cancel of [false, true]) {
  test(`${cancel ? 'Back cancels recovery' : 'exiting fullscreen during recovery'} prevents a late legacy fullscreen restore`, async () => {
    await login(); await detail();
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
    await mockFullscreen('video-old'); await page.getByRole('button', { name: 'Full screen', exact: true }).click();
    fixture.holdPlayback = true;
    await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
    while (!fixture.playbackResponse) await new Promise(resolve => setTimeout(resolve, 10));
    if (cancel) await page.keyboard.press('Escape');
    else await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
    fixture.playbackResponse();
    if (!cancel) await waitStarts(2);
    await page.evaluate(() => document.getElementById('video').dispatchEvent(new Event('canplay')));
    assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
    assert.equal(await page.evaluate(() => window.__fullscreenFixture.exits), 1);
    assert.equal(await page.locator('#player').isVisible(), !cancel);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}
test('season buttons include the entire server list without paging or a dropdown', async () => {
  fixture.seasonCount = 30; await login(); await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.getByRole('button', { name: 'Season 30', exact: true }).waitFor();
  assert.equal(await page.locator('.season-buttons button').count(), 31);
  assert.equal(await page.getByRole('button', { name: 'All', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByLabel('Season', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Next page', exact: true }).count(), 0);
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/Seasons')).every(req => !('StartIndex' in req.query) && !('Limit' in req.query)), true);
});
test('episode grids append server batches while retaining earlier cards and focus', async () => {
  fixture.episodeCount = 60; await login(); await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.episode-list .card').length === 24);
  await page.evaluate(() => { window.firstEpisode = document.querySelector('.episode-list .card'); });
  await page.locator('.episode-list .card').last().focus();
  await page.getByRole('button', { name: `${series.Name} · Episode 48`, exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.firstEpisode === document.querySelector('.episode-list .card')), true);
  assert.equal(fixture.requests.some(req => req.path.endsWith('/Episodes') && req.query.StartIndex === '24' && req.query.Limit === '24'), true);
  await page.locator('.episode-list .card').last().focus();
  await page.getByRole('button', { name: `${series.Name} · Episode 60`, exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Next page', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Load more episodes', exact: true }).isVisible(), false);
});
function episodeChain() {
  fixture.seasons = [season, { ...season, Id: 'season-2', Name: 'Season 2', IndexNumber: 2 }];
  fixture.episodes = [episode, { ...episode, Id: 'episode-2', Name: 'Another Beginning', SeasonId: 'season-2', ParentIndexNumber: 2, IndexNumber: 1 }];
}
async function openEpisode(open) {
  await login(true, open);
  await page.getByRole('button', { name: series.Name, exact: true }).click();
  // Playback-option regressions open the explicit Next up detail shortcut;
  // episode-card OK/click and cursor behavior are exercised separately.
  await page.getByRole('button', { name: /^Next up:/ }).click();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).waitFor();
}
async function finishEpisodeFixture(native) {
  await page.evaluate(native => {
    if (native) { window.__avplay.time = 179000; window.__avplay.listener.onstreamcompleted(); }
    else { const video = document.getElementById('video'); video.currentTime = 180; video.dispatchEvent(new Event('ended')); }
  }, native);
}
async function changeEpisodeFixture(transition, native = false) {
  if (transition === 'continuation') {
    await finishEpisodeFixture(native);
    await page.getByRole('button', { name: 'Play next episode', exact: true }).click();
  } else {
    await page.waitForFunction(id => !document.getElementById(id).disabled, `${transition}-episode`);
    await page.locator(`#${transition}-episode`).click();
  }
}
for (const transition of ['next', 'previous', 'continuation']) {
  test(`TV episodes browser: alternate HLS player survives ${transition}`, async () => {
    fixture.fakeHls = true; episodeChain(); await openEpisode(openLogin); await showPlaybackOptions();
    await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await rejectNativeHls();
    await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).click(); await waitStarts(2);
    let starts = 2;
    if (transition === 'previous') { await changeEpisodeFixture('next'); await waitStarts(++starts); }
    await page.evaluate(() => { window.__previousHls = window.__fixtureHls; window.__fixtureHlsDestroyed = false; });
    await changeEpisodeFixture(transition);
    const destination = transition === 'previous' ? 'episode-1' : 'episode-2';
    assert.equal((await waitStarts(++starts)).body.ItemId, destination);
    assert.equal(await page.evaluate(() => window.__fixtureHls !== window.__previousHls), true);
    assert.equal(await page.evaluate(() => window.__fixtureHlsDestroyed), true);
    assert.match(new URL(await page.evaluate(() => window.__fixtureHls.url)).pathname, /\/master\.m3u8$/);
    assert.equal(await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).count(), 0);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`TV episodes installed: alternate HLS player survives ${transition}`, async () => {
    await mockAvplay(); fixture.fakeHls = true; episodeChain();
    fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: [
      { Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: 3, Language: 'fra' }
    ] }] }));
    await openEpisode(openPackagedLogin); await showPlaybackOptions();
    await page.getByLabel('Audio', { exact: true }).selectOption('3');
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await page.evaluate(() => window.__avplay.listener.onerror()); await waitStarts(2);
    await page.evaluate(() => window.__avplay.listener.onerror()); await waitStarts(3);
    assert.equal(await page.evaluate(() => !!window.__fixtureHls), true);
    let starts = 3;
    if (transition === 'previous') { await changeEpisodeFixture('next'); await waitStarts(++starts); }
    await page.evaluate(() => { window.__previousHls = window.__fixtureHls; window.__nativeOpenCount = window.__avplay.opens.length; });
    await changeEpisodeFixture(transition);
    assert.equal((await waitStarts(++starts)).body.ItemId, transition === 'previous' ? 'episode-1' : 'episode-2');
    assert.equal(await page.evaluate(() => window.__fixtureHls !== window.__previousHls), true);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length === window.__nativeOpenCount), true);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  for (const mode of ['video', 'video-old']) {
    test(`TV episodes browser: ${mode} fullscreen survives ${transition}`, async () => {
      episodeChain(); await openEpisode(openLogin);
      await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
      let starts = 1;
      if (transition === 'previous') { await changeEpisodeFixture('next'); await waitStarts(++starts); }
      await mockFullscreen(mode); await page.getByRole('button', { name: 'Full screen', exact: true }).click();
      await page.evaluate(() => {
        const video = document.getElementById('video'), load = video.load;
        video.load = function () { window.__fullscreenFixture.active = false; load.call(this); };
      });
      await changeEpisodeFixture(transition);
      assert.equal((await waitStarts(++starts)).body.ItemId, transition === 'previous' ? 'episode-1' : 'episode-2');
      assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), true);
      assert.equal(await page.evaluate(() => window.__fullscreenFixture.exits), 0);
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
      assert.equal(await page.evaluate(() => window.__fullscreenFixture.exits), 1);
      assert.deepEqual(fixture.pageErrors || [], []);
    });
  }
}
for (const cancel of [false, true]) {
  test(`TV episode transition: ${cancel ? 'Stop' : 'fullscreen exit'} prevents a late legacy fullscreen restore`, async () => {
    episodeChain(); await openEpisode(openLogin);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await mockFullscreen('video-old'); await page.getByRole('button', { name: 'Full screen', exact: true }).click();
    fixture.holdPlayback = true; await changeEpisodeFixture('next');
    await waitRequest('/Items/episode-2/PlaybackInfo', 'POST');
    if (cancel) await page.keyboard.press('Escape');
    else await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
    fixture.holdPlayback = false; fixture.playbackResponse();
    if (!cancel) await waitStarts(2);
    await page.evaluate(() => document.getElementById('video').dispatchEvent(new Event('canplay')));
    assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
    if (cancel) assert.equal(await page.locator('#player').isVisible(), false);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}
test('TV episode countdown honors an explicit legacy fullscreen exit', async () => {
  episodeChain(); await openEpisode(openLogin);
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
  await mockFullscreen('video-old'); await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await finishEpisodeFixture(false);
  await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
  await page.keyboard.press('f');
  assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
  await page.getByRole('button', { name: 'Play next episode', exact: true }).click(); await waitStarts(2);
  assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
});
for (const [client, open, native] of [['browser', openLogin, false], ['installed', openPackagedLogin, true]]) {
  test(`TV timeline ${client}: remote focus, repeated seeking, boundaries and return to buttons`, async () => {
    if (native) await mockAvplay(); await login(true, open); await detail();
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    const slider = page.getByRole('slider', { name: 'Playback position' });
    await page.waitForFunction(() => document.getElementById('timeline').tabIndex === 0);
    await page.keyboard.press('ArrowUp');
    assert.equal(await slider.evaluate(node => node === document.activeElement), true);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await page.waitForFunction(native => Math.abs((native ? __avplay.time / 1000 : document.getElementById('video').currentTime) - 90) < 1, native);
    assert.equal(await slider.getAttribute('aria-valuenow'), '90');
    await page.clock.install(); await page.clock.runFor(5100);
    assert.equal(await page.locator('#player-panel').isVisible(), true);
    await page.clock.resume();
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
    // AVPlay coalesces seeks within 100 ms. A seek from the mock's first
    // 10 ms clock tick can therefore finish at 10 ms with the slider at 0.
    await page.waitForFunction(native => native ? !__avplay.busy && __avplay.time >= 0 && __avplay.time <= 100
      : document.getElementById('video').currentTime === 0, native);
    assert.equal(await slider.getAttribute('aria-valuenow'), '0');
    for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
    await page.waitForFunction(native => (native ? __avplay.time / 1000 : document.getElementById('video').currentTime) === 179, native);
    await page.screenshot({ path: path.join(root, `.context/tv-timeline-${client}.png`) });
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('#toggle-play').evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('Escape'); assert.equal(await page.locator('#player').isVisible(), false);
  });
  test(`TV episodes ${client}: player Previous/Next buttons skip without marking unfinished episodes watched`, async () => {
    if (native) await mockAvplay(); episodeChain(); await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await page.locator('#next-episode').waitFor(); await page.waitForFunction(() => !document.getElementById('next-episode').disabled);
    assert.equal(await page.locator('#previous-episode').isDisabled(), true);
    await page.locator('#next-episode').click(); assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    await page.waitForFunction(() => !document.getElementById('previous-episode').disabled);
    assert.equal(await page.locator('#next-episode').isDisabled(), true);
    await page.locator('#player-panel').screenshot({ path: path.join(root, `.context/tv-episode-controls-${client}.png`) });
    await page.locator('#previous-episode').click(); assert.equal((await waitStarts(3)).body.ItemId, 'episode-1');
    assert.equal(fixture.requests.some(req => req.path.indexOf('/UserPlayedItems/') === 0), false);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await page.getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).click();
    await waitStarts(4); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: `Previous episode: S1 E1 · ${episode.Name}`, exact: true }).click();
    await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`TV episodes ${client}: audio resync preserves episode navigation, seeking, fullscreen and automatic continuation`, async () => {
    if (native) await mockAvplay(); episodeChain();
    fixture.episodes.push({ ...fixture.episodes[1], Id: 'episode-3', Name: 'The Journey Continues', IndexNumber: 2 });
    await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    if (!native) { await mockFullscreen('standard'); await page.getByRole('button', { name: 'Full screen', exact: true }).click(); }
    await page.waitForFunction(() => !document.getElementById('next-episode').disabled);
    await page.locator('#next-episode').click(); assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    await page.evaluate(native => {
      if (native) { window.__avplay.time = 42000; window.__avplay.listener.oncurrentplaytime(42000); }
      else document.getElementById('video').currentTime = 42;
    }, native);
    await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
    const recovered = await waitStarts(3);
    assert.equal(recovered.body.ItemId, 'episode-2'); assert.equal(recovered.body.PositionTicks, 420000000);
    await page.waitForFunction(() => !document.getElementById('previous-episode').disabled && !document.getElementById('next-episode').disabled);
    assert.equal(fixture.requests.some(req => req.path.startsWith('/UserPlayedItems/')), false);
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowRight');
    await page.waitForFunction(native => Math.abs((native ? __avplay.time / 1000 : document.getElementById('video').currentTime) - 72) < 1, native);
    if (!native) assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), true);
    await page.clock.install(); await finishEpisodeFixture(native);
    await page.getByRole('heading', { name: 'Up next: S2 E2 · The Journey Continues', exact: true }).waitFor();
    assert.equal(fixture.watched['episode-2'], true);
    await page.clock.runFor(5100); await page.clock.resume();
    const next = await waitStarts(4);
    assert.equal(next.body.ItemId, 'episode-3'); assert.equal(next.body.PositionTicks, 0);
    if (!native) assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), true);
    await page.waitForFunction(() => !document.getElementById('previous-episode').disabled);
    await page.locator('#previous-episode').click(); assert.equal((await waitStarts(5)).body.ItemId, 'episode-2');
    await page.keyboard.press('Escape');
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  for (const transition of ['next', 'previous', 'continuation']) {
    test(`TV episodes ${client}: delayed ${transition} details retain stopped progress and playback choices`, async () => {
      if (native) await mockAvplay(); episodeChain();
      fixture.episodes = fixture.episodes.map((item, i) => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: [
        { Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: i ? 5 : 3, Language: 'fra' },
        { Type: 'Subtitle', Index: i ? 8 : 2, Language: 'eng' }
      ] }] }));
      await openEpisode(open); await showPlaybackOptions();
      await page.getByLabel('Streaming quality', { exact: true }).selectOption('4000000');
      await page.getByLabel('Audio', { exact: true }).selectOption('3');
      await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
      if (!native) await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
      await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
      let starts = 1;
      if (transition === 'previous') {
        await page.waitForFunction(() => !document.getElementById('next-episode').disabled);
        await page.locator('#next-episode').click(); await waitStarts(++starts);
        await page.getByRole('heading', { name: 'Another Beginning', exact: true }).waitFor({ state: 'attached' });
      }
      const destination = transition === 'previous' ? 'episode-1' : 'episode-2';
      fixture.holdEpisodeDetail = destination;
      if (transition === 'continuation') {
        await finishEpisodeFixture(native);
        await page.getByRole('button', { name: 'Play next episode', exact: true }).click();
      } else {
        await page.waitForFunction(id => !document.getElementById(id).disabled, `${transition}-episode`);
        await page.locator(`#${transition}-episode`).click();
      }
      assert.equal((await waitStarts(++starts)).body.ItemId, destination);
      assert.equal(typeof fixture.episodeDetailResponse, 'function');
      await page.evaluate(native => {
        if (native) { window.__avplay.time = 42000; window.__avplay.listener.oncurrentplaytime(42000); }
        else document.getElementById('video').currentTime = 42;
      }, native);
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      assert.equal(await page.locator('main .play-actions').count(), 0, 'Details are still pending when playback stops');
      fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
      await page.getByRole('button', { name: 'Resume at 0:42', exact: true }).waitFor();
      await showPlaybackOptions();
      const audio = transition === 'previous' ? 3 : 5, subtitle = transition === 'previous' ? 2 : 8;
      assert.equal(await page.getByLabel('Streaming quality', { exact: true }).inputValue(), '4000000');
      assert.equal(await page.getByLabel('Audio', { exact: true }).inputValue(), String(audio));
      assert.equal(await page.getByLabel('Subtitles', { exact: true }).inputValue(), String(subtitle));
      if (!native) assert.equal(await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).isChecked(), true);
      await page.getByRole('button', { name: 'Resume at 0:42', exact: true }).click();
      const resumed = await waitStarts(++starts);
      assert.equal(resumed.body.ItemId, destination); assert.equal(resumed.body.PositionTicks, 420000000);
      assert.equal(resumed.body.AudioStreamIndex, audio); assert.equal(resumed.body.SubtitleStreamIndex, subtitle);
      const negotiation = fixture.requests.filter(req => req.path === `/Items/${destination}/PlaybackInfo` && req.method === 'POST').at(-1);
      assert.equal(negotiation.body.MaxStreamingBitrate, 4000000);
      const stopped = fixture.requests.find(req => req.path === '/Sessions/Playing/Stopped' && req.body.ItemId === destination && req.body.PositionTicks === 420000000);
      assert.ok(stopped); assert.deepEqual(fixture.pageErrors || [], []);
    });
  }
}
for (const transition of ['next', 'previous', 'continuation']) {
  test(`TV episodes installed: watched actions clear resume after ${transition}`, async () => {
    await mockAvplay(); episodeChain(); await openEpisode(openPackagedLogin);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    let starts = 1;
    if (transition === 'previous') {
      await page.waitForFunction(() => !document.getElementById('next-episode').disabled);
      await page.locator('#next-episode').click(); await waitStarts(++starts);
    }
    if (transition === 'continuation') {
      await finishEpisodeFixture(true);
      await page.getByRole('button', { name: 'Play next episode', exact: true }).click();
    } else {
      await page.waitForFunction(id => !document.getElementById(id).disabled, `${transition}-episode`);
      await page.locator(`#${transition}-episode`).click();
    }
    const destination = transition === 'previous' ? episode : fixture.episodes[1];
    assert.equal((await waitStarts(++starts)).body.ItemId, destination.Id);
    await page.getByRole('heading', { name: destination.Name, exact: true }).waitFor({ state: 'attached' });
    for (const played of [true, false]) {
      await page.evaluate(() => { window.__avplay.time = 42000; window.__avplay.listener.oncurrentplaytime(42000); });
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await page.getByRole('button', { name: 'Resume at 0:42', exact: true }).waitFor();
      await page.getByRole('button', { name: played ? 'Mark watched' : 'Mark unwatched', exact: true }).click();
      await page.getByRole('button', { name: played ? 'Mark unwatched' : 'Mark watched', exact: true }).waitFor();
      assert.equal(fixture.watched[destination.Id], played);
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      const resumed = await waitStarts(++starts);
      assert.equal(resumed.body.ItemId, destination.Id); assert.equal(resumed.body.PositionTicks, 0);
    }
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}
test('TV timeline supports pointer seeking and skips non-seekable media', async () => {
  await login(); await detail(); await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
  await page.waitForFunction(() => document.getElementById('timeline').tabIndex === 0);
  const box = await page.locator('#timeline').boundingBox(); await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => Math.abs(document.getElementById('video').currentTime - 90) < 1);
  await page.evaluate(() => { Object.defineProperty(document.getElementById('video'), 'duration', { configurable: true, value: Infinity }); document.getElementById('video').dispatchEvent(new Event('timeupdate')); });
  assert.equal(await page.locator('#timeline').getAttribute('aria-disabled'), 'true');
  assert.equal(await page.locator('#timeline').getAttribute('tabindex'), '-1');
});
for (const [client, open, native] of [['browser', openLogin, false], ['installed', openPackagedLogin, true]]) {
  test(`TV episodes ${client}: season buttons filter in place and episode selection preserves the scrollable list`, async () => {
    if (native) await mockAvplay(); episodeChain(); fixture.heroArtwork = true;
    fixture.episodes = [...Array.from({ length: 7 }, (_, i) => ({ ...episode, Id: `episode-${i + 1}`, Name: `Episode ${i + 1}`, IndexNumber: i + 1 })),
      { ...episode, Id: 'episode-8', Name: 'Season two premiere', SeasonId: 'season-2', ParentIndexNumber: 2, IndexNumber: 1 }];
    fixture.watched = { 'episode-1': true };
    await login(true, open); await page.getByRole('button', { name: series.Name, exact: true }).click();
    await page.getByRole('button', { name: `${series.Name} · Episode 1`, exact: true }).waitFor();
    assert.equal(await page.locator('.episode-list .card').count(), 8);
    assert.equal(await page.locator('.detail-hero').evaluate(node => getComputedStyle(node).backgroundColor),
      native ? 'rgb(0, 0, 0)' : 'rgb(27, 27, 27)');
    assert.equal(await page.getByRole('button', { name: 'Choose episode', exact: true }).count(), 0);
    assert.equal(await page.getByRole('group', { name: 'Title sections', exact: true }).count(), 0);
    assert.equal(await page.getByLabel('Season', { exact: true }).count(), 0);
    assert.equal(await page.locator('.watched-badge').textContent(), 'Watched');
    await page.evaluate(() => { window.seriesHero = document.querySelector('.detail-hero'); });
    const before = fixture.requests.filter(r => r.path === '/Users/viewer/Items/series-1').length;
    await page.getByRole('button', { name: 'Season 2', exact: true }).click();
    await page.locator('.episode-list[aria-busy="true"]').waitFor({state:'detached'});
    await page.getByRole('button', { name: `${series.Name} · Season two premiere`, exact: true }).waitFor();
    assert.equal(await page.locator('.episode-list .card').count(), 1);
    assert.equal(await page.evaluate(() => window.seriesHero === document.querySelector('.detail-hero')), true);
    assert.equal(fixture.requests.filter(r => r.path === '/Users/viewer/Items/series-1').length, before);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Season 2');
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await page.getByRole('button', { name: `${series.Name} · Episode 1`, exact: true }).waitFor();
    await page.evaluate(() => { window.episodeGrid = document.querySelector('.episode-list .cards'); });
    const selectedCard = page.getByRole('button', { name: `${series.Name} · Season two premiere`, exact: true });
    await selectedCard.scrollIntoViewIfNeeded(); await selectedCard.focus();
    const selectedTop = (await selectedCard.boundingBox()).y;
    await selectedCard.press('Enter');
    await waitStarts(1); await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: 'Season two premiere', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.episodeGrid === document.querySelector('.episode-list .cards')), true);
    assert.equal(await selectedCard.evaluate(node => node === document.activeElement), true);
    assert.equal(await page.getByRole('button', { name: 'All', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.play-options').isVisible(), false);
    await page.screenshot({ path: path.join(root, `.context/tv-grid-episodes-${client}.png`) });
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`TV episodes ${client}: completion saves watched status, auto-plays across seasons and refreshes Next Up`, async () => {
    if (native) await mockAvplay(); episodeChain();
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [
      { Type: 'Audio', Index: 1, Language: 'eng', DisplayTitle: 'English' }, { Type: 'Audio', Index: 3, Language: 'fra', DisplayTitle: 'French' },
      { Type: 'Subtitle', Index: 2, Language: 'eng', DisplayTitle: 'English subtitles' }
    ] }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: [
      { Type: 'Audio', Index: 0, Language: 'eng', DisplayTitle: 'English' }, { Type: 'Audio', Index: 5, Language: 'fra', DisplayTitle: 'French' },
      { Type: 'Subtitle', Index: 8, Language: 'eng', DisplayTitle: 'English subtitles' }
    ] }] };
    await openEpisode(open);
    await showPlaybackOptions(); await page.getByLabel('Streaming quality', { exact: true }).selectOption('4000000');
    await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('3');
    await showPlaybackOptions(); await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    if (!native) { await mockFullscreen('standard'); await page.getByRole('button', { name: 'Full screen', exact: true }).click(); }
    await page.clock.install(); await finishEpisodeFixture(native);
    await page.getByRole('heading', { name: 'Up next: S2 E1 · Another Beginning', exact: true }).waitFor();
    assert.equal(fixture.watched['episode-1'], true);
    const stopped = fixture.requests.find(req => req.path === '/Sessions/Playing/Stopped' && req.body.ItemId === 'episode-1');
    assert.equal(stopped.body.PositionTicks, 1800000000);
    await page.clock.runFor(5100); await page.clock.resume();
    const next = await waitStarts(2);
    assert.equal(next.body.ItemId, 'episode-2'); assert.equal(next.body.PositionTicks, 0);
    const request = fixture.requests.find(req => req.path === '/Items/episode-2/PlaybackInfo' && req.method === 'POST');
    assert.equal(request.body.MaxStreamingBitrate, 4000000);
    assert.equal(request.body.AudioStreamIndex, 5); assert.equal(request.body.SubtitleStreamIndex, 8);
    const stopIndex = fixture.requests.indexOf(stopped), watchedIndex = fixture.requests.findIndex(req => req.path === '/UserPlayedItems/episode-1');
    assert.ok(stopIndex < watchedIndex && watchedIndex < fixture.requests.indexOf(request));
    if (!native) assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), true);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('heading', { name: 'Up next', exact: true }).click();
    await page.locator('[data-shelf="Up next"]').getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true }).count(), 0);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`TV episodes ${client}: stopping the next-episode countdown prevents automatic playback`, async () => {
    if (native) await mockAvplay(); episodeChain(); await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await page.clock.install(); await finishEpisodeFixture(native);
    await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.clock.runFor(6100);
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
    assert.equal(fixture.watched['episode-1'], true);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing/Stopped').length, 1);
    await page.clock.resume();
    await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    await page.getByRole('button', { name: 'Next up: S2 E1 · Another Beginning', exact: true }).waitFor();
  });
  test(`TV episodes ${client}: automatic next can be disabled while keeping manual next available`, async () => {
    if (native) await mockAvplay(); episodeChain(); await openEpisode(open);
    await showPlaybackOptions(); await page.getByLabel('Play next episode automatically').focus(); await page.keyboard.press('Enter');
    assert.equal(await page.getByLabel('Play next episode automatically').isChecked(), false);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await page.clock.install(); await finishEpisodeFixture(native);
    await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
    await page.clock.runFor(6100);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
    await page.clock.resume(); await page.getByRole('button', { name: 'Play next episode', exact: true }).click();
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await showPlaybackOptions(); await page.getByLabel('Play next episode automatically').waitFor();
    assert.equal(await page.getByLabel('Play next episode automatically').isChecked(), false);
  });
  test(`TV episodes ${client}: the series finale finishes without looping to an earlier episode`, async () => {
    if (native) await mockAvplay(); fixture.episodes = [episode]; await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await finishEpisodeFixture(native);
    await page.getByText('Finished playing. No more episodes.', { exact: true }).waitFor();
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(fixture.watched['episode-1'], true);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.locator('[data-shelf="Up next"][hidden]').waitFor({state:'attached'});
    assert.equal(await page.locator('[data-shelf="Up next"] .card').count(), 0);
  });
  test(`TV episodes ${client}: a late next-episode response cannot restart playback after Back`, async () => {
    if (native) await mockAvplay(); episodeChain(); fixture.holdNextEpisode = true; await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await page.clock.install(); await finishEpisodeFixture(native);
    await waitRequest('/UserPlayedItems/episode-1');
    await page.keyboard.press('Escape');
    fixture.nextEpisodeResponses.forEach(respond => respond());
    await page.clock.runFor(6100);
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`TV episodes ${client}: watched-status failures offer a retry before advancing`, async () => {
    if (native) await mockAvplay(); episodeChain(); fixture.failWatched = true; await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await finishEpisodeFixture(native);
    await page.getByRole('alert').filter({ hasText: 'Could not save watched status.' }).waitFor();
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
    fixture.failWatched = false; await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByRole('button', { name: 'Play next episode', exact: true }).click();
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
  });
  test(`TV episodes ${client}: stopping an unfinished episode keeps it in Next Up`, async () => {
    if (native) await mockAvplay(); episodeChain(); await openEpisode(open);
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
    await page.keyboard.press('Escape');
    assert.equal(fixture.requests.some(req => req.path === '/UserPlayedItems/episode-1'), false);
    await page.getByRole('button', { name: 'Home', exact: true }).click(); await page.getByRole('heading', { name: 'Up next', exact: true }).click();
    await page.locator('[data-shelf="Up next"]').getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true }).waitFor();
  });
  test(`TV episodes ${client}: a failed next-episode lookup can be retried without losing completion`, async () => {
    if (native) await mockAvplay(); episodeChain(); fixture.failNextEpisode = true; await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await finishEpisodeFixture(native);
    await page.getByRole('alert').filter({ hasText: 'Could not load the next episode.' }).waitFor();
    assert.equal(fixture.watched['episode-1'], true);
    fixture.failNextEpisode = false; await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByRole('button', { name: 'Play next episode', exact: true }).click();
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    assert.equal(fixture.requests.filter(req => req.path === '/UserPlayedItems/episode-1').length, 1);
  });
  test(`TV episodes ${client}: Next Up refreshes when a watched save finishes after returning Home`, async () => {
    if (native) await mockAvplay(); episodeChain(); fixture.watchedDelay = 350; await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await finishEpisodeFixture(native); await waitRequest('/UserPlayedItems/episode-1');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Home', exact: true }).click(); await page.getByRole('heading', { name: 'Up next', exact: true }).click();
    await page.locator('[data-shelf="Up next"]').getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).waitFor();
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`TV episodes ${client}: cached watch progress cannot keep a finished episode in Continue watching or Next Up`, async () => {
    if (native) await mockAvplay(); episodeChain(); fixture.cacheProgress = true; await openEpisode(open);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await finishEpisodeFixture(native);
    await page.getByRole('button', { name: 'Play next episode', exact: true }).click();
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByRole('heading', { name: 'Another Beginning', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    for (const shelf of ['Continue watching', 'Up next']) {
      await page.getByRole('heading', { name: shelf, exact: true }).click();
      const section = page.locator(`[data-shelf="${shelf}"]`);
      await section.getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).waitFor();
      assert.equal(await section.getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true }).count(), 0);
    }
    await page.locator('[data-shelf="Up next"]').getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).click();
    await waitStarts(3); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Previous episode: S1 E1 · A New Horizon', exact: true }).click();
    await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).count(), 0);
  });
}
for (const [client, open] of [['browser', openLogin], ['installed', openPackagedLogin]]) {
  for (const viewport of [{ width: 960, height: 540 }, { width: 1280, height: 648 }]) {
    test(`TV episode picker ${client} fits ${viewport.width}x${viewport.height}`, async () => {
      if (client === 'installed') await mockTizen();
      fixture.episodeCount = 30; await page.setViewportSize(viewport); await login(true, open);
      await page.getByRole('heading', { name: 'Recently added series', exact: true }).click();
      await page.getByRole('button', { name: series.Name, exact: true }).click();
      await page.locator('.episode-list .card').first().waitFor();
      const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight }));
      assert.ok(size.scrollWidth <= size.width + 1, JSON.stringify(size));
      await page.screenshot({ path: path.join(root, `.context/tv-episodes-${client}-${viewport.width}.png`) });
    });
  }
}
test('review: cross-origin VTT subtitles load on the real video element', async () => {
  await context.close(); context = await browser.newContext(); context.setDefaultTimeout(8000); page = await context.newPage();
  const mediaHost = http.createServer(handler); await new Promise(resolve => mediaHost.listen(0, '127.0.0.1', resolve));
  try {
    fixture.allowCors = true; fixture.serverBase = `http://127.0.0.1:${mediaHost.address().port}`;
    await openLogin(); fixture.video = await makeDecoderVideo(); await login(); await detail();
    await showPlaybackOptions(); await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
    await page.evaluate(() => { document.getElementById('video').loop = true; });
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    await page.waitForFunction(() => { const track = document.querySelector('#video track'); return track && track.readyState === 2 && track.track.cues.length === 1; }, null, { timeout: 4000 });
    assert.equal(await page.locator('#video').evaluate(node => node.crossOrigin), 'anonymous');
    assert.equal((await waitRequest('/Videos/movie-1/source/Subtitles/2/0/Stream.vtt')).origin, base);
    await page.keyboard.press('Escape');
  } finally { await context.close(); await new Promise(resolve => mediaHost.close(resolve)); }
});

test('server URLs retain base paths and reject credentials, queries and non-HTTP schemes', () => {
  assert.equal(C.normalizeServer(' https://server.example/jellyfin/Moonfin/Web/ '), 'https://server.example/jellyfin');
  assert.equal(C.normalizeServer('http://192.168.1.2:8096/web/index.html'), 'http://192.168.1.2:8096');
  assert.equal(C.normalizeServer('HTTPS://SERVER.example/jellyfin/'), 'https://server.example/jellyfin');
  assert.equal(C.normalizeServer('http://[::1]:8096'), 'http://[::1]:8096');
  for (const value of ['javascript:alert(1)', 'https://user:pass@server.example', 'https://server.example?api_key=secret', '//server.example', 'https://server.example:99999', 'https://server.example\\evil']) { assert.throws(() => C.normalizeServer(value)); }
});
test('stream authentication stays on the server and replaces all existing token parameters', () => {
  const value = C.mediaUrl('https://server.example/jellyfin', '/Videos/id/master.m3u8?token=old&api_key=old2&ApiKey=old3&x=1', 'new token');
  assert.equal(value, 'https://server.example/jellyfin/Videos/id/master.m3u8?x=1&ApiKey=new%20token');
  assert.equal(C.mediaUrl('https://server.example/jellyfin', '/jellyfin/Videos/id/stream', 'new'), 'https://server.example/jellyfin/Videos/id/stream?ApiKey=new');
  for (const value of ['https://evil.example/video', '//evil.example/video', 'javascript:alert(1)', '/a/../video', '\\evil.example\\video', 'https://server.example/outside/video']) { assert.throws(() => C.mediaUrl('https://server.example/jellyfin', value, token)); }
});
test('negotiation restricts direct playback, negotiates HLS and honors compatibility and selected tracks', () => {
  const options = { bitrate: 4000000, compatibility: true, audio: 3, subtitle: 4, mediaSourceId: 'good' };
  const request = C.playbackRequest('viewer', options, true);
  assert.equal(request.EnableDirectPlay, false); assert.equal(request.AllowVideoStreamCopy, false);
  assert.equal(request.SubtitleStreamIndex, 4); assert.equal(request.AudioStreamIndex, 3);
  assert.equal(request.DeviceProfile.DirectPlayProfiles.length, 0);
  assert.equal(request.DeviceProfile.TranscodingProfiles[0].Protocol, 'hls');
  assert.equal(C.deviceProfile(false, false, 8000000).TranscodingProfiles.length, 0);
  assert.equal(C.deviceProfile(true, false, 8000000).DirectPlayProfiles[0].VideoCodec, 'h264');
  const info = { PlaySessionId: 'play', MediaSources: [{ Id: 'bad' }, { Id: 'good', TranscodingUrl: '/Videos/id/master.m3u8' }] };
  assert.equal(C.playbackSource(info, 'https://server.example', 'id', token, 'device', options).source.Id, 'good');
  assert.throws(() => C.playbackSource({ ErrorCode: 'NotAllowed' }, 'https://server.example', 'id', token, 'device', options));
});
test('playback reports represent zero, resumed and paused positions in Jellyfin ticks', () => {
  const state = { source: { Id: 'source' }, playSessionId: 'play', method: 'DirectPlay', audio: 1, subtitle: -1 };
  assert.equal(C.report('id', state, 12.25, true).PositionTicks, 122500000);
  assert.equal(C.report('id', state, 0, false).PositionTicks, 0);
  assert.equal(C.report('id', state, -20, false).PositionTicks, 0);
  assert.equal(C.formatTime(3661), '1:01:01');
});
test('remote focus prefers aligned controls over a nearer diagonal control', () => {
  const current = { left: 0, top: 0, right: 100, bottom: 100 };
  const rects = [{ left: 110, top: 110, right: 210, bottom: 210 }, { left: 200, top: 0, right: 300, bottom: 100 }];
  assert.equal(C.nextFocus(current, rects, 'right'), 1);
  assert.equal(C.nextFocus(current, rects, 'left'), -1);
});
test('TV detection supports explicit overrides and avoids ordinary Samsung phone browsers', () => {
  assert.equal(router.shouldUseTv('SMART-TV Tizen 2.4', '', null), true);
  assert.equal(router.shouldUseTv('Web0S SmartTV', '?tv=0', null), false);
  assert.equal(router.shouldUseTv('desktop', '?tv=1', 'full'), true);
  assert.equal(router.shouldUseTv('Tizen', '', 'full'), false);
  assert.equal(router.isTvBrowser('Android SamsungBrowser/24 Chrome/120'), false);
});
test('all TV entry scripts parse as ES5, including scripts running before Flutter', () => {
  function legacyFunctions(node, parent, grandparent, file) {
    // Acorn and modern Chrome accept block functions even in ES5 mode. The
    // 2016 TV's WebKit rejects them in strict code before executing the app.
    if (node.type === 'FunctionDeclaration') {
      assert.ok(parent.type === 'Program' || (parent.type === 'BlockStatement' &&
        /^Function/.test(grandparent?.type || '') && grandparent.body === parent),
      `${file}:${node.loc.start.line}: legacy TV WebKit rejects block function ${node.id.name}`);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) { for (const child of value) { if (child?.type) legacyFunctions(child, node, parent, file); } }
      else if (value?.type) legacyFunctions(value, node, parent, file);
    }
  }
  for (const file of ['web/tv/core.js', 'web/tv/app.js', 'tizen/tv/platform.js', 'tizen/tv/avplay.js', 'tizen/tv/discovery.js', 'tizen/tv/installed.js', 'web/tv-router.js', 'web/vendor/hls/hls.min.js', 'web/vendor/core-js/core-js-bundle.min.js']) {
    legacyFunctions(acorn.parse(fs.readFileSync(path.join(root, file), 'utf8'), { ecmaVersion: 5, locations: true }), null, null, file);
  }
  const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
  for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) { acorn.parse(match[1], { ecmaVersion: 5 }); }
});
test('built Tizen package launches locally, registers media keys and confirms root exit', async () => {
  await mockTizen(); await login(true, openPackagedLogin);
  assert.deepEqual(await page.evaluate(() => window.__registeredKeys), ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop', 'MediaRewind', 'MediaFastForward']);
  assert.match((await waitRequest('/Users/AuthenticateByName')).auth, /Client="Moonfin TV", Device="Samsung TV"/);
  assert.equal(await page.getByRole('link', { name: 'Open full Moonfin' }).count(), 0);
  assert.equal(fixture.requests.some(req => /flutter|Moonfin\/Web/.test(req.path)), false);
  await detail(); await samsungBack();
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  assert.equal(await page.getByRole('dialog').isVisible(), false);
  await samsungBack();
  const dialog = page.getByRole('dialog', { name: 'Exit Moonfin?' }); await dialog.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep watching');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Exit Moonfin');
  await samsungBack(); assert.equal(await dialog.count(), 0);
  await samsungBack(); await dialog.getByRole('button', { name: 'Exit Moonfin', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__nativeExits), 1);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('late Home shelves preserve exit-dialog focus and OK cancels the dialog', async () => {
  await mockTizen(); await login(true, openPackagedLogin); await detail();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(url => ['/Users/viewer/Items', '/Users/viewer/Items/Resume', '/Shows/NextUp'].includes(url.pathname), async route => {
    await gate; await route.continue();
  });
  try {
    await samsungBack();
    await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
    await samsungBack();
    const dialog = page.getByRole('dialog', { name: 'Exit Moonfin?' }); await dialog.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep watching');
    release();
    await page.waitForFunction(() => document.querySelectorAll('main .cards').length === 4);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep watching');
    await page.keyboard.press('Enter');
    assert.equal(await dialog.count(), 0);
    assert.equal(await page.evaluate(() => location.hash), '#home');
    assert.equal(await page.evaluate(() => window.__nativeExits), 0);
    assert.deepEqual(fixture.pageErrors || [], []);
  } finally { release(); }
});
test('packaged server entry can exit and Back from a password screen returns to sign-in', async () => {
  await mockTizen();
  await page.route('**/packaged/config.json', route => route.fulfill({ json: { brandingName: 'Moonfin' } }));
  await page.goto(base + '/packaged/index.html');
  await page.getByLabel('Jellyfin server address').waitFor();
  await samsungBack(); await page.getByRole('button', { name: 'Keep watching' }).click();
  await page.getByLabel('Jellyfin server address').fill(base);
  await page.getByRole('button', { name: 'Connect to library' }).click();
  await page.getByRole('button', { name: 'Use a password', exact: true }).click();
  await samsungBack();
  await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).waitFor();
  assert.equal(await page.getByRole('dialog', { name: 'Exit Moonfin?' }).count(), 0);
  await samsungBack(); await page.getByRole('dialog', { name: 'Exit Moonfin?' }).waitFor();
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('packaged launch tolerates unavailable native APIs and explains failed exit', async () => {
  await openPackagedLogin();
  await page.locator('#footer').getByRole('button', { name: 'Exit Moonfin' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Exit Moonfin' }).click();
  assert.match(await page.locator('#notice').textContent(), /Hold the remote Back button/);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('leaving the installed app stops video and releases its transcode before suspension', async () => {
  await mockTizen(); await login(true, openPackagedLogin); await detail();
  await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('1');
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await waitRequest('/Sessions/Playing');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const stopped = await waitRequest('/Sessions/Playing/Stopped');
  assert.equal(stopped.body.PositionTicks, 120000000);
  assert.equal((await waitRequest('/Videos/ActiveEncodings', 'DELETE')).query.playSessionId, 'transcode-session');
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(await page.evaluate(() => document.getElementById('video').getAttribute('src')), null);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('installed screensaver follows play, pause, resume, error and app suspension', async () => {
  await mockTizen(); await login(true, openPackagedLogin); await detail();
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await waitRequest('/Sessions/Playing');
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'OFF');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForFunction(() => window.__screenSaverCalls.at(-1) === 'OFF');
  fixture.rejectPlayback = true;
  await page.evaluate(() => document.getElementById('video').dispatchEvent(new Event('error')));
  await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
  fixture.rejectPlayback = false;
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await page.waitForFunction(() => window.__screenSaverCalls.at(-1) === 'OFF');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('screensaver callbacks serialize rapid changes so the final stopped state wins', async () => {
  await mockTizen(); await openPackagedLogin();
  const calls = await page.evaluate(() => {
    const callbacks = [], calls = [];
    webapis.appcommon.setScreenSaver = (state, done) => { calls.push(state); callbacks.push(done); };
    const p = window.MoonfinTVPlatform;
    p.setPlaybackActive(true); p.setPlaybackActive(false);
    callbacks.shift()(); callbacks.shift()();
    return calls;
  });
  assert.deepEqual(calls, ['OFF', 'ON']);
});
test('a pending screensaver OFF never delays restoration on app hide or exit', async () => {
  await mockTizen(); await openPackagedLogin();
  const calls = await page.evaluate(() => {
    const callbacks = [], calls = [];
    webapis.appcommon.setScreenSaver = (state, done) => { calls.push(state); callbacks.push(done); };
    const p = window.MoonfinTVPlatform;
    p.setPlaybackActive(true);
    p.exit();
    if (calls.at(-1) !== 'ON') throw new Error('Exit waited for the OFF callback');
    callbacks[1](); // ON completes first.
    callbacks[0](); // A late OFF completion must cause another ON.
    callbacks[2]();
    return calls;
  });
  assert.deepEqual(calls, ['OFF', 'ON', 'ON']);
  assert.equal(await page.evaluate(() => window.__nativeExits), 1);
});
test('Samsung AVPlay drives playback, resume, remote seek and stop without HTML video or hls.js', async () => {
  await mockAvplay(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  const start = await waitRequest('/Sessions/Playing');
  assert.equal(start.body.PositionTicks, 120000000);
  assert.equal(await page.locator('#av-player').isVisible(), true);
  assert.equal(await page.locator('#video').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => window.__avplay.rect), [0, 0, 1920, 1080]);
  assert.equal(await page.evaluate(() => window.__avplay.silentSubtitles), true);
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'OFF');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  await page.getByRole('button', { name: 'Forward 30s', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('player-time').textContent.indexOf('0:42') === 0);
  await page.waitForFunction(() => window.__avplay.time >= 42000);
  await samsungBack();
  assert.equal(Math.floor((await waitRequest('/Sessions/Playing/Stopped')).body.PositionTicks / 10000000), 42);
  assert.equal(await page.evaluate(() => window.__avplay.closed), 1);
  assert.equal(await page.getByRole('button', { name: 'Resume at 0:42', exact: true }).count(), 1);
  assert.equal(fixture.requests.some(req => /hls\.min|core-js-bundle/.test(req.path)), false);
  assert.deepEqual(fixture.pageErrors || [], []);
});
for (const native of [false, true]) {
  for (const paused of [false, true]) {
    test(`Resync audio reopens ${native ? 'AVPlay' : 'HTML video'} at the same position and preserves ${paused ? 'pause' : 'play'} and track choices`, async () => {
      if (native) await mockAvplay();
      await login(true, native ? openPackagedLogin : openLogin); await detail();
      await showPlaybackOptions();
      await page.getByLabel('Streaming quality', { exact: true }).selectOption('4000000');
      await page.getByLabel('Audio', { exact: true }).selectOption('3');
      await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
      await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
      await page.evaluate(native => {
        if (native) window.__avplay.listener.oncurrentplaytime(42000);
        else document.getElementById('video').currentTime = 42;
      }, native);
      if (paused) await page.getByRole('button', { name: 'Pause', exact: true }).click();
      await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
      const report = await waitStarts(2);
      assert.ok(Math.abs(report.body.PositionTicks / 10000000 - 42) < 0.1);
      assert.equal(report.body.IsPaused, paused);
      assert.equal(await page.getByRole('slider', { name: 'Playback position' }).getAttribute('aria-disabled'), 'false');
      assert.equal(report.body.AudioStreamIndex, 3); assert.equal(report.body.SubtitleStreamIndex, 2);
      const negotiations = fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST');
      assert.equal(negotiations.length, 2);
      assert.deepEqual(negotiations[1].body, negotiations[0].body, 'Quality, media source and playback strategy survive recovery');
      if (native) {
        assert.equal(await page.evaluate(() => window.__avplay.opens.length), 2);
        assert.equal(await page.evaluate(() => window.__avplay.playing), !paused);
      } else assert.equal(await page.locator('#video').evaluate(video => video.paused), paused);
      assert.equal(await page.getByRole('button', { name: 'Resync audio', exact: true }).isEnabled(), true);
      const stopped = await waitRequest('/Sessions/Playing/Stopped');
      assert.equal(stopped.body.PositionTicks, 420000000);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Resume at 0:42', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Play from beginning', 'Focus returns to the original playback button');
      assert.deepEqual(fixture.pageErrors || [], []);
    });
  }
  test(`paused audio resync at the beginning keeps the ${native ? 'AVPlay' : 'HTML video'} timeline seekable`, async () => {
    if (native) await mockAvplay();
    await login(true, native ? openPackagedLogin : openLogin); await detail();
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await page.evaluate(native => {
      if (native) { window.__avplay.time = 0; window.__avplay.listener.oncurrentplaytime(0); }
      else document.getElementById('video').__time = 0;
    }, native);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
    assert.equal((await waitStarts(2)).body.IsPaused, true);
    assert.equal(await page.getByRole('slider', { name: 'Playback position' }).getAttribute('aria-disabled'), 'false');
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowRight');
    await page.waitForFunction(native => Math.abs((native ? __avplay.time / 1000 : document.getElementById('video').currentTime) - 30) < 1, native);
    await page.keyboard.press('Escape'); assert.deepEqual(fixture.pageErrors || [], []);
  });
}
test('automatic playback recovery has a cooldown, a two-attempt budget, and leaves manual resync available', async () => {
  await page.clock.install(); await login(); await detail();
  await page.evaluate(() => Object.defineProperty(document.getElementById('video'), 'buffered', {
    configurable: true, value: { length: 1, start() { return 0; }, end() { return 180; } }
  }));
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
  await page.clock.runFor(11000); await waitStarts(2);
  assert.equal((await waitStarts(2)).body.PositionTicks, 120000000);
  await page.clock.runFor(40000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 2);
  await page.clock.runFor(40000); await waitStarts(3);
  await page.clock.runFor(120000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 3, 'Recovery cannot loop forever');
  await page.keyboard.press('ArrowUp'); await page.getByRole('button', { name: 'Resync audio', exact: true }).click(); await waitStarts(4);
  await page.keyboard.press('Escape'); await page.clock.runFor(120000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 4, 'Stopped playback stays stopped');
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('automatic recovery ignores paused, seeking and buffering playback', async () => {
  await page.clock.install(); await login(); await detail();
  await page.evaluate(() => Object.defineProperty(document.getElementById('video'), 'buffered', {
    configurable: true, value: { length: 1, start() { return 0; }, end() { return 180; } }
  }));
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
  await page.getByRole('button', { name: 'Pause', exact: true }).click(); await page.clock.runFor(15000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.evaluate(() => Object.defineProperty(document.getElementById('video'), 'seeking', { configurable: true, value: true }));
  await page.clock.runFor(15000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  await page.evaluate(() => {
    const video = document.getElementById('video'); Object.defineProperty(video, 'seeking', { configurable: true, value: false });
    video.dispatchEvent(new Event('seeked')); video.dispatchEvent(new Event('waiting'));
  });
  await page.clock.runFor(15000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
});
test('an AVPlay clock frozen after startup is recovered at the last known position', async () => {
  await mockAvplay(); await page.clock.install(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
  await page.clock.runFor(11000);
  const report = await waitStarts(2);
  assert.ok(Math.abs(report.body.PositionTicks / 10000000 - 42) < 0.1);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 2);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('observable persistent video frame drift triggers a resync while media time is advancing', async () => {
  await page.clock.install(); await login(); await detail();
  await page.evaluate(() => {
    const video = document.getElementById('video');
    video.requestVideoFrameCallback = callback => setTimeout(() => {
      const now = performance.now(); callback(now, { expectedDisplayTime: now, mediaTime: video.currentTime - 0.8 });
    }, 10);
    video.cancelVideoFrameCallback = clearTimeout;
    setInterval(() => { if (!video.paused) video.__time = (video.__time || 0) + 0.5; }, 500);
  });
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
  await page.clock.runFor(11000); await waitStarts(2);
  assert.ok((await waitStarts(2)).body.PositionTicks >= 90000000, 'Recovery resumes where the advancing stream was');
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('Back cancels a resync in a pending native seek and late callbacks cannot reopen it', async () => {
  await mockAvplay({ holdSeek: true }); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
  await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
  await page.waitForFunction(() => !!window.__avplay.seekDone);
  assert.equal(await page.getByRole('button', { name: 'Resync audio', exact: true }).isDisabled(), true);
  await samsungBack(); await page.evaluate(() => window.__avplay.seekDone());
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('Resync audio on live TV releases the old stream and rejoins the live edge', async () => {
  await mockAvplay(); await login(true, openPackagedLogin);
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.getByRole('button', { name: /News/ }).click(); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
  await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
  assert.ok((await waitStarts(2)).body.PositionTicks < 1000000, 'The replacement live stream has its own timeline');
  await waitRequest('/LiveStreams/Close');
  assert.equal(fixture.requests.filter(req => req.path === '/LiveStreams/Close').length, 1);
  await samsungBack();
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('Back cancels resync during negotiation and does not reopen playback', async () => {
  await login(); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
  fixture.holdPlayback = true;
  await page.getByRole('button', { name: 'Resync audio', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('resync-audio').disabled);
  while (!fixture.playbackResponse) await new Promise(resolve => setTimeout(resolve, 10));
  await page.keyboard.press('Escape'); fixture.playbackResponse();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).waitFor();
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('Resync audio remains usable without frame timing APIs and fits compact TV controls', async () => {
  await page.addInitScript(() => { HTMLVideoElement.prototype.requestVideoFrameCallback = undefined; HTMLVideoElement.prototype.cancelVideoFrameCallback = undefined; });
  await login(); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
  for (const width of [960, 1280, 1920]) {
    await page.setViewportSize({ width, height: Math.round(width * 9 / 16) });
    const bounds = await page.locator('#player-actions button').evaluateAll(buttons => buttons.filter(button => !button.hidden).map(button => {
      const box = button.getBoundingClientRect(); return { label: button.textContent, x: box.x, y: box.y, right: box.right, bottom: box.bottom };
    }));
    for (const box of bounds) assert.ok(box.x >= 0 && box.y >= 0 && box.right <= width && box.bottom <= Math.round(width * 9 / 16), JSON.stringify(box));
  }
  await page.getByRole('button', { name: 'Resync audio', exact: true }).focus();
  await page.screenshot({ path: path.join(root, '.context/tv-audio-resync-controls.png') });
  await page.getByRole('button', { name: 'Resync audio', exact: true }).click(); await waitStarts(2);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('AVPlay failure automatically retries a converted stream with the same selected tracks', async () => {
  await mockAvplay({ failFirst: true }); await login(true, openPackagedLogin); await detail();
  await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('3');
  await showPlaybackOptions(); await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  const start = await waitRequest('/Sessions/Playing');
  const negotiations = fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST');
  assert.equal(negotiations.length, 2);
  assert.equal(negotiations[0].body.AllowVideoStreamCopy, true);
  assert.equal(negotiations[1].body.AllowVideoStreamCopy, false);
  assert.equal(negotiations[1].body.AudioStreamIndex, 3);
  assert.equal(negotiations[1].body.SubtitleStreamIndex, 2);
  assert.ok(negotiations[1].body.DeviceProfile.SubtitleProfiles.every(p => p.Method === 'Encode'));
  assert.equal(start.body.PositionTicks, 120000000);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 2);
  assert.equal(await page.getByRole('button', { name: 'Try alternate streaming player' }).count(), 0);
  assert.equal(await page.getByLabel('Compatibility playback (convert video on the server)').count(), 0);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('Back during AVPlay preparation closes the native player and a late callback cannot restart it', async () => {
  await mockAvplay({ holdPrepare: true }); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await page.waitForFunction(() => !!window.__avplay.prepared);
  await samsungBack();
  assert.equal(await page.evaluate(() => window.__avplay.closed), 0);
  await page.evaluate(() => window.__avplay.prepared());
  assert.equal(await page.evaluate(() => window.__avplay.closed), 1);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
  assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
  assert.equal((await waitRequest('/Videos/ActiveEncodings', 'DELETE')).query.playSessionId, 'direct-session');
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('a Samsung screensaver API error does not interrupt playback and can recover', async () => {
  await mockTizen(); await login(true, openPackagedLogin); await detail();
  await page.evaluate(() => {
    const set = webapis.appcommon.setScreenSaver; let first = true;
    webapis.appcommon.setScreenSaver = (state, done, failed) => {
      if (first && state === 'OFF') { first = false; failed({ name: 'UnknownError' }); return; }
      set(state, done);
    };
  });
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await waitRequest('/Sessions/Playing');
  await page.waitForFunction(() => window.__screenSaverCalls.at(-1) === 'OFF');
  assert.equal(await page.locator('#player').isVisible(), true);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
  assert.deepEqual(fixture.pageErrors || [], []);
});
for (const [client, entry] of [['browser', '/Moonfin/Web/tv/index.html'], ['installed', '/packaged/index.html']]) {
  test('FREDFLIX fills the startup screen before configuration loads on ' + client, async () => {
    await page.setViewportSize({ width: 1280, height: 720 });
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/config.json', async route => { await pending; await route.continue(); });
    await page.goto(base + entry);
    const splash = page.locator('#startup');
    try {
      const logo = splash.getByRole('img', { name: 'FREDFLIX' });
      await logo.evaluate(img => img.decode());
      assert.equal(await splash.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(0, 0, 0)');
      assert.deepEqual(await splash.boundingBox(), { x: 0, y: 0, width: 1280, height: 720 });
      const box = await logo.boundingBox();
      assert.ok(Math.abs(box.x + box.width / 2 - 640) < 1 && Math.abs(box.y + box.height / 2 - 360) < 1);
      await page.screenshot({ path: path.join(root, `.context/fredflix-startup-${client}.png`) });
    } finally { release(); }
    await page.getByRole('button', { name: 'Sign in with your phone' }).waitFor();
    assert.equal(await splash.count(), 0);
  });
}

test('a slow Samsung connection reveals manual server entry after the startup screen', async () => {
  await mockTizen();
  await page.clock.install();
  await page.route('**/System/Info/Public', () => {});
  const checking = page.waitForRequest('**/System/Info/Public');
  await page.goto(base + '/packaged/index.html');
  await checking;
  await page.clock.fastForward(2000);
  await page.locator('#startup').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Enter server manually' }).click();
  await page.getByLabel('Jellyfin server address').waitFor();
});

test('TV remote input dismisses FREDFLIX during a saved login', async () => {
  await mockTizen(); await login(true, openPackagedLogin);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/Users/Me', async route => { await pending; await route.continue(); });
  const restoring = page.waitForRequest('**/Users/Me');
  await page.reload(); await restoring;
  try {
    await page.locator('#startup').waitFor();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('#startup').count(), 0);
  } finally { release(); }
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
});

test('the installed app automatically validates and remembers its configured server without credentials', async () => {
  await mockTizen(); await openPackagedLogin();
  assert.equal(await page.getByLabel('Jellyfin server address').count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('moonfin.tv.server')), base);
  assert.equal((await waitRequest('/System/Info/Public')).auth, undefined);
  assert.equal(await page.evaluate(() => typeof window.WebAssembly), 'undefined');
  assert.equal(await page.evaluate(() => typeof window.fetch), 'undefined');
  assert.equal(await page.getByRole('link', { name: 'Open full Moonfin' }).count(), 0);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('an unavailable preferred server falls back to the configured secondary address', async () => {
  await page.route('**/packaged/config.json', route => route.fulfill({ json: { defaultServerUrl: base + '/missing', serverCandidates: [base] } }));
  await openPackagedLogin();
  assert.equal(await page.evaluate(() => localStorage.getItem('moonfin.tv.server')), base);
  assert.equal((await waitRequest('/System/Info/Public')).auth, undefined);
});
test('discovery reaches a server late in the subnet when other probes time out', () => {
  let now = 0, serial = 0, timers = [], running = 0, peak = 0, done = false;
  const probes = [], found = [];
  function later(fn, delay = 0) {
    const timer = { id: ++serial, time: now + delay, fn }; timers.push(timer); return timer.id;
  }
  function clear(id) { timers = timers.filter(timer => timer.id !== id); }
  class Probe {
    open(method, url) { this.url = url; }
    send() {
      probes.push(this.url); peak = Math.max(peak, ++running);
      const reachable = this.url === 'http://192.168.50.200:8096/System/Info/Public';
      this.timer = later(() => {
        running--; this.timer = null;
        this.status = reachable ? 200 : 0;
        this.readyState = 4;
        this.responseText = JSON.stringify({ Id: 'late-server', ServerName: 'Jellyfin', Version: '10.11' });
        if (reachable) { this.onreadystatechange(); } else { this.ontimeout(); }
      }, reachable ? 10 : this.timeout);
    }
    abort() { if (this.timer) { clear(this.timer); this.timer = null; running--; } }
  }
  const environment = { window: { MoonfinTV: C }, XMLHttpRequest: Probe, setTimeout: later, clearTimeout: clear };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'tizen/tv/discovery.js'), 'utf8'), environment);
  const discovery = environment.window.MoonfinTVDiscovery;
  const candidates = discovery.candidates('192.168.50.20', []);
  discovery.scan(candidates, server => found.push(server.address), () => { done = true; });
  while (timers.length) {
    timers.sort((a, b) => a.time - b.time || a.id - b.id);
    const timer = timers.shift(); now = timer.time; timer.fn();
  }
  assert.deepEqual(found, ['http://192.168.50.200:8096']);
  assert.equal(probes.length, candidates.length);
  assert.equal(done, true);
  assert.equal(running, 0);
  assert.ok(peak <= 8);
  assert.ok(now < 70000);
});
test('editing the server address cancels discovery and permits another scan', async () => {
  await mockTizen();
  await context.addInitScript(() => { webapis.network.getIp = () => '192.168.50.20'; });
  await page.route('**/packaged/config.json', route => route.fulfill({ json: {} }));
  let probes = 0;
  await page.route('**/System/Info/Public', () => { probes++; });
  await page.goto(base + '/packaged/index.html');
  await page.getByText('Looking for Jellyfin servers…', { exact: true }).waitFor();
  await page.getByLabel('Jellyfin server address').fill(base);
  const find = page.getByRole('button', { name: 'Find servers on this network', exact: true });
  assert.equal(await find.isEnabled(), true);
  await page.getByText('Discovery cancelled. Enter an address or find servers again.', { exact: true }).waitFor();
  const previous = probes;
  const nextProbe = page.waitForRequest('**/System/Info/Public');
  await find.click();
  await page.getByText('Looking for Jellyfin servers…', { exact: true }).waitFor();
  await nextProbe;
  assert.ok(probes > previous);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('discovery keeps multiple servers as choices and never sends login tokens to probes', async () => {
  await mockTizen();
  await context.addInitScript(() => { webapis.network.getIp = () => '192.168.50.20'; });
  await page.route('**/packaged/config.json', route => route.fulfill({ json: {} }));
  const probes = [];
  await page.route('**/System/Info/Public', async route => {
    const req = route.request(), endpoint = new URL(req.url()), host = endpoint.hostname;
    probes.push({ host, headers: req.headers() });
    // Advertise only HTTP: duplicate HTTPS endpoints with the same server ID
    // could otherwise win discovery and make the selected address nondeterministic.
    const valid = endpoint.protocol === 'http:' && endpoint.port === '8096' && (host === '192.168.50.30' || host === '192.168.50.31');
    await route.fulfill({ status: valid ? 200 : 404, json: valid ? { Id: host, ServerName: 'Server ' + host, Version: '10.11.0' } : {} });
  });
  await page.goto(base + '/packaged/index.html');
  await page.getByText('Choose your server.', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.server-results button').count(), 2);
  assert.equal(await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).count(), 0);
  assert.ok(probes.length > 0);
  assert.ok(probes.every(p => p.host.startsWith('192.168.50.') && !p.headers.authorization));
  await page.getByRole('button', { name: 'Server 192.168.50.30 — http://192.168.50.30:8096', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('moonfin.tv.server')), 'http://192.168.50.30:8096');
});
test('installed watched actions persist while Favorites is absent', async () => {
  await mockTizen(); await login(true, openPackagedLogin); await detail();
  assert.equal(await page.getByRole('button', { name: /favorites/i }).count(), 0);
  await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
  await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
  assert.equal((await waitRequest('/UserPlayedItems/movie-1', 'POST')).query.UserId, 'viewer');
  assert.equal(fixture.requests.some(req => req.path.startsWith('/UserFavoriteItems/') || req.query.Filters === 'IsFavorite'), false);
  assert.deepEqual(fixture.pageErrors || [], []);
});
for (const played of [false, true]) {
  test('marking a resumable title ' + (played ? 'unwatched' : 'watched') + ' updates Play to start from zero', async () => {
    fixture.isPlayed = played;
    await mockTizen(); await login(true, openPackagedLogin); await detail();
    await showPlaybackOptions(); await page.getByLabel('Streaming quality', { exact: true }).selectOption('4000000');
    await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('3');
    await showPlaybackOptions(); await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
    await page.getByRole('button', { name: played ? 'Mark unwatched' : 'Mark watched', exact: true }).click();
    await page.getByRole('button', { name: played ? 'Mark watched' : 'Mark unwatched', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Play', exact: true }).count(), 1);
    assert.equal(await page.getByRole('button', { name: 'Play from beginning', exact: true }).isVisible(), false);
    assert.equal(fixture.requests.filter(req => req.path === '/Users/viewer/Items/movie-1').length, 1);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    assert.equal((await waitRequest('/Sessions/Playing')).body.PositionTicks, 0);
    const negotiation = await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
    assert.equal(negotiation.body.MaxStreamingBitrate, 4000000);
    assert.equal(negotiation.body.AudioStreamIndex, 3);
    assert.equal(negotiation.body.SubtitleStreamIndex, 2);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}
test('installed playback defaults are saved and applied to newly opened titles', async () => {
  await login(true, openPackagedLogin);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Default streaming quality').selectOption('4000000');
  await page.getByRole('button', { name: 'Save playback settings' }).click();
  await page.getByRole('button', { name: 'Home', exact: true }).click(); await detail();
  assert.equal(await page.getByLabel('Streaming quality', { exact: true }).inputValue(), '4000000');
  assert.equal(await page.getByLabel('Compatibility playback (convert video on the server)').count(), 0);
  assert.deepEqual(fixture.pageErrors || [], []);
});
for (const scenario of ['explicit source', 'discovered source', 'phone-only source', 'queue']) {
  test('casting Live TV opens at the live edge and releases the tuner with ' + scenario, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const channel = { Id: 'channel-1', Name: 'News', Type: scenario === 'discovered source' ? 'LiveTvChannel' : 'TvChannel',
      MediaType: 'Video', MediaSources: scenario === 'discovered source' ? [] : [{ Id: 'source' }] };
    await page.route('**/Users/viewer/Items/channel-1?**', route => route.fulfill({ json: channel }));
    if (scenario === 'queue') {
      sendCast(socket, [movie.Id, channel.Id]); await waitStarts(1);
      sendRemote(socket, 'NextTrack');
    } else {
      sendCast(socket, [channel.Id], { StartPositionTicks: 900000000,
        ...(scenario === 'explicit source' ? { MediaSourceId: 'source' } : {}),
        ...(scenario === 'phone-only source' ? { MediaSourceId: 'phone-tuner', AudioStreamIndex: 9 } : {}) });
    }
    const start = (await waitStarts(scenario === 'queue' ? 2 : 1)).body;
    const request = (await waitRequest('/Items/channel-1/PlaybackInfo', 'POST')).body;
    assert.equal(request.MediaSourceId, 'source');
    if (scenario === 'phone-only source') assert.equal(request.AudioStreamIndex, undefined);
    assert.deepEqual([request.AutoOpenLiveStream, request.EnableDirectPlay, request.AllowVideoStreamCopy], [true, false, false]);
    assert.deepEqual([start.ItemId, start.LiveStreamId, start.PositionTicks, start.CanSeek], [channel.Id, 'live-stream', 0, false]);
    sendRemote(socket, 'Stop');
    assert.equal((await waitRequest('/LiveStreams/Close', 'POST')).query.LiveStreamId, 'live-stream');
    await page.locator('#player').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.play-actions').count(), 0);
  });
}

test('a radio channel cast leaves the current movie playing', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id]); await waitStarts(1);
  await page.route('**/Users/viewer/Items/channel-1?**', route => route.fulfill({ json: {
    Id: 'channel-1', Type: 'TvChannel', ChannelType: 'Radio', MediaSources: [{ Id: 'source' }]
  } }));
  sendCast(socket, ['channel-1']);
  await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  await assertNoStopReport();
});

test('installed Live TV opens a server-managed stream and closes it when stopped', async () => {
  await mockTizen(); await login(true, openPackagedLogin);
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.getByText('Now: Morning headlines', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Watch News', exact: true }).click();
  const start = await waitRequest('/Sessions/Playing');
  const negotiation = fixture.requests.find(req => req.path === '/Items/channel-1/PlaybackInfo' && req.method === 'POST');
  assert.equal(negotiation.body.AutoOpenLiveStream, true);
  assert.equal(negotiation.body.EnableDirectPlay, false);
  assert.equal(start.body.LiveStreamId, 'live-stream');
  await samsungBack();
  assert.equal((await waitRequest('/LiveStreams/Close', 'POST')).query.LiveStreamId, 'live-stream');
  assert.equal((await waitRequest('/Videos/ActiveEncodings', 'DELETE')).query.playSessionId, 'transcode-session');
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.deepEqual(fixture.pageErrors || [], []);
});
for (const switchServer of [false, true]) {
  test('cancelled Live TV startup closes its late stream' + (switchServer ? ' on the original server after switching' : ''), async () => {
    await mockTizen(); await login(true, openPackagedLogin);
    fixture.holdPlayback = true;
    await page.getByRole('button', { name: 'Live TV', exact: true }).click();
    await page.getByRole('button', { name: 'Watch News', exact: true }).click();
    await waitRequest('/Items/channel-1/PlaybackInfo', 'POST');
    await samsungBack();
    if (switchServer) {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByRole('button', { name: 'Switch server', exact: true }).click();
      await page.getByLabel('Jellyfin server address').fill(base + '/missing');
      await page.getByRole('button', { name: 'Connect to library', exact: true }).click();
      await waitRequest('/missing/System/Info/Public');
    }
    fixture.playbackResponse();
    const close = await waitRequest('/LiveStreams/Close', 'POST');
    assert.equal(close.query.LiveStreamId, 'live-stream');
    assert.ok(close.auth.includes(token));
    assert.equal((await waitRequest('/Videos/ActiveEncodings', 'DELETE')).query.playSessionId, 'transcode-session');
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}
test('installed-only navigation is absent from the TV browser frontend', async () => {
  await login();
  for (const name of ['Favorites', 'Live TV', 'Settings']) {
    assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0);
  }
  assert.equal(await page.evaluate(() => typeof window.MoonfinTVInstalled), 'undefined');
  assert.equal(await page.getByRole('link', { name: 'Open full Moonfin' }).count(), 0);
});
test('TV browsers redirect before downloading Flutter, with an explicit full-app escape hatch', async () => {
  await context.setExtraHTTPHeaders({});
  await context.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 SMART-TV Tizen 2.4' }));
  await page.goto(base + '/Moonfin/Web/');
  await page.waitForURL('**/tv/index.html');
  await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).waitFor();
  assert.equal(fixture.requests.some(req => req.path.endsWith('flutter_bootstrap.js')), false);
  assert.equal(await page.getByRole('link', { name: 'Open full Moonfin' }).count(), 0);
  await page.goto(base + '/Moonfin/Web/?tv=0');
  await page.waitForFunction(() => window.__flutterFixtureLoaded === true);
  assert.match(page.url(), /tv=0/);
});
test('password sign-in works with Enter and remembering the TV is optional', async () => {
  await login(false);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('moonfin.tv.session.'))), false);
  assert.equal((await waitRequest('/Users/AuthenticateByName')).body.Username, 'viewer');
  await page.reload();
  await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).waitFor();
});
test('the TV frontend signs in without fetch, Promise, URL or WebAssembly', async () => {
  await context.addInitScript(() => { window.Promise = undefined; window.URL = undefined; });
  await login();
  assert.equal(await page.locator('main .card').count() > 0, true);
});
test('Quick Connect completes phone approval and cancel ignores a late response', async () => {
  await openLogin(); await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).click();
  await page.getByText('123456', { exact: true }).waitFor(); fixture.pairApproved = true;
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  assert.deepEqual((await waitRequest('/Users/AuthenticateWithQuickConnect')).body, { Secret: 'pair-secret' });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  fixture.pairDelay = 150;
  await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.waitForTimeout(250);
  assert.equal(await page.getByText('123456', { exact: true }).count(), 0);
});
test('library grids append batches without replacing cards, and search opens the series episode browser', async () => {
  await login(); await page.getByRole('button', { name: 'Movies', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('main .card').length === 24);
  await page.evaluate(() => { window.firstLibraryCard = document.querySelector('main .card'); });
  await page.locator('main .card').last().focus();
  await page.getByRole('button', { name: 'Library movie 26', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.firstLibraryCard === document.querySelector('main .card')), true);
  assert.equal(fixture.requests.some(req => req.query.ParentId === 'movies' && req.query.StartIndex === '24' && req.query.Limit === '24'), true);
  await page.getByRole('button', { name: 'Search', exact: true }).first().click();
  await page.getByRole('searchbox').fill('horizon'); await page.getByRole('searchbox').press('Enter');
  await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.getByRole('button', { name: 'Season 1', exact: true }).click();
  await page.getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true }).click();
  await waitStarts(1); await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
});
test('holding Down after finishing a movie waits for the next row without losing the column', async () => {
  fixture.libraryCount = 96;
  await page.setViewportSize({ width: 1280, height: 720 });
  await mockAvplay(); await login(true, openPackagedLogin);
  await page.getByRole('button', { name: 'Movies', exact: true }).click();
  await page.locator('main .card').first().click();
  await page.getByRole('button', { name: 'Play from beginning' }).click();
  await waitStarts(1); await finishEpisodeFixture(true);
  await page.locator('#player').waitFor({ state: 'hidden' });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Users/viewer/Items?**', async route => {
    if (new URL(route.request().url()).searchParams.get('StartIndex') === '24') await gate;
    await route.continue();
  });
  await samsungBack();
  await page.waitForFunction(() => document.activeElement.dataset.focusKey === 'movie-1');
  const cursor = () => page.evaluate(() => document.activeElement.dataset.focusKey);
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  const before = await cursor();
  const scroll = await page.evaluate(() => window.pageYOffset);
  release();
  await page.locator('[data-focus-key="movie-29"]').waitFor();
  assert.equal(before, 'movie-22');
  assert.equal(await cursor(), 'movie-29');
  assert.ok(scroll > 0 && await page.evaluate(() => window.pageYOffset) >= scroll);
});

test('Back restores the first library card before later batches arrive', async () => {
  fixture.libraryCount = 96;
  await login(); await page.getByRole('button', { name: 'Movies', exact: true }).click();
  const cards = page.locator('main .card');
  await cards.nth(23).focus(); await cards.nth(47).focus(); await cards.nth(71).waitFor();
  await cards.first().click(); await page.locator('.play-actions').waitFor();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Users/viewer/Items?**', async route => {
    if (new URL(route.request().url()).searchParams.get('StartIndex') === '24') await gate;
    await route.continue();
  });
  try {
    await page.keyboard.press('Escape'); await cards.first().waitFor();
    assert.equal(await cards.first().evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('ArrowRight');
    assert.equal(await cards.nth(1).evaluate(node => node === document.activeElement), true);
  } finally { release(); }
});

test('returning to a library restores an appended card and its remote cursor', async () => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(); await page.getByRole('button', { name: 'Movies', exact: true }).click();
  await page.locator('main .card').last().focus();
  const last = page.getByRole('button', { name: 'Library movie 26', exact: true });
  await last.waitFor(); await last.focus(); await last.press('Enter');
  await page.locator('main .error').waitFor(); await page.keyboard.press('Escape');
  await last.waitFor();
  await page.waitForFunction(() => document.activeElement.getAttribute('data-focus-key') === 'movie-26');
  assert.equal(await page.locator('main .card').count(), 26);
  assert.ok(await page.evaluate(() => window.pageYOffset > 0));
});
test('remote navigation moves focus out of inputs and follows card geometry', async () => {
  await openLogin(); await page.getByRole('button', { name: 'Use a password', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).focus(); await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'password');
  await login();
  await page.locator('main .card').first().focus(); await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-focus-key')), episode.Id);
});
test('new library batches do not restore a stale cursor after returning from a title', async () => {
  fixture.libraryCount = 96;
  await login(); await page.getByRole('button', { name: 'Movies', exact: true }).click();
  await page.locator('main .card').last().focus();
  await page.getByRole('button', { name: 'Library movie 48', exact: true }).waitFor();
  const saved = page.getByRole('button', { name: 'Library movie 12', exact: true });
  await saved.focus(); await saved.press('Enter');
  await page.locator('main .error').waitFor(); await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement.getAttribute('data-focus-key') === 'movie-12');
  const later = page.getByRole('button', { name: 'Library movie 48', exact: true });
  await later.focus();
  const scroll = await page.evaluate(() => window.pageYOffset);
  await page.getByRole('button', { name: 'Library movie 72', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-focus-key')), 'movie-48');
  assert.equal(await page.evaluate(() => window.pageYOffset), scroll);
});
test('Load more keeps the remote cursor during loading and moves it to the appended batch', async () => {
  let release;
  await page.route('**/Users/viewer/Items?**', async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('ParentId') === 'movies' && query.get('StartIndex') === '24') {
      await new Promise(resolve => { release = resolve; });
    }
    await route.continue();
  });
  await login(); await page.getByRole('button', { name: 'Movies', exact: true }).click();
  const more = page.getByRole('button', { name: 'Load more titles', exact: true });
  await more.focus();
  await page.waitForFunction(() => document.querySelector('main [aria-busy="true"]'));
  assert.equal(await more.evaluate(node => node.disabled), false);
  assert.equal(await more.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('ArrowUp');
  assert.notEqual(await page.evaluate(() => document.activeElement.getAttribute('data-focus-key')), 'movie-1');
  await more.focus();
  assert.equal(typeof release, 'function'); release();
  await page.waitForFunction(() => document.activeElement.getAttribute('data-focus-key') === 'movie-25');
});
test('failed season requests can be retried without rebuilding the title hero', async () => {
  let calls = 0;
  await page.route('**/Shows/series-1/Seasons?**', route => ++calls === 1 ? route.fulfill({ status: 503, json: {} }) : route.continue());
  await login(); await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await page.getByRole('button', { name: 'Season 1', exact: true }).waitFor();
  await page.locator('.episode-list .card').first().waitFor();
  assert.equal(calls, 2);
  assert.equal(fixture.requests.filter(req => req.path === '/Users/viewer/Items/series-1').length, 1);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('returning to a rebuilt episode grid restores later batches, selected season and cursor', async () => {
  fixture.episodeCount = 72;
  await login(); await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.locator('.episode-list .card').first().waitFor();
  await page.evaluate(() => { window.oldEpisodeGrid = document.querySelector('.episode-list .cards'); });
  await page.getByRole('button', { name: 'Season 1', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.episode-list .cards') !== window.oldEpisodeGrid);
  await page.locator('.episode-list .card').last().focus();
  const saved = page.getByRole('button', { name: `${series.Name} · Episode 40`, exact: true });
  await saved.waitFor(); await saved.focus();
  const scroll = await page.evaluate(() => window.pageYOffset);
  // Invoke navigation without moving the saved card cursor to the sidebar.
  await page.getByRole('button', { name: 'Home', exact: true }).evaluate(node => node.click());
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement.getAttribute('data-focus-key') === 'episode-40');
  assert.ok(await page.locator('.episode-list .card').count() >= 48);
  assert.equal(await page.getByRole('button', { name: 'Season 1', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.pageYOffset), scroll);
});
for (const packaged of [false, true]) {
  test(`language choices are visible and remote-selectable in the ${packaged ? 'installed app' : 'browser'}`, async () => {
    if (packaged) await mockTizen();
    await login(true, packaged ? openPackagedLogin : openLogin); await detail(); await showPlaybackOptions();
    const audio = page.getByLabel('Audio', { exact: true });
    await audio.focus(); await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Audio', exact: true });
    await dialog.waitFor();
    if (packaged) await page.screenshot({ path: path.join(root, '.context/tv-language-choices.png') });
    assert.equal(await dialog.getByRole('button', { name: 'French · AAC stereo', exact: true }).isVisible(), true);
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    assert.equal(await audio.inputValue(), '3');
    assert.equal(await audio.evaluate(node => node === document.activeElement), true);
    await audio.click(); await page.keyboard.press('ArrowUp'); await samsungBack();
    assert.equal(await audio.inputValue(), '3');
    const subtitles = page.getByLabel('Subtitles', { exact: true });
    await subtitles.click();
    await page.getByRole('dialog', { name: 'Subtitles', exact: true }).getByRole('button', { name: 'English · Subtitles', exact: true }).click();
    assert.equal(await subtitles.inputValue(), '2');
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
    const request = await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
    assert.equal(request.body.AudioStreamIndex, 3); assert.equal(request.body.SubtitleStreamIndex, 2);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`removed title-page buttons stay absent in the ${packaged ? 'installed app' : 'browser'}`, async () => {
    if (packaged) await mockTizen();
    episodeChain();
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, Overview: 'A longer description of this movie. '.repeat(12) } }));
    await login(true, packaged ? openPackagedLogin : openLogin); await detail();
    assert.equal(await page.getByRole('button', { name: 'More about this title', exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('[data-shelf="Up next"] .card').first().click();
    await waitStarts(1); await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: /^Next episode:/ }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'View series', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'More about this title', exact: true }).count(), 0);
  });
}
test('resume, selected tracks, pause, seek, stop and transcode cleanup reach Jellyfin', async () => {
  await login(); await detail(); await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('1');
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  const started = await waitRequest('/Sessions/Playing');
  assert.equal(started.body.PositionTicks, 120000000); assert.equal(started.body.AudioStreamIndex, 1);
  assert.equal(started.body.SubtitleStreamIndex, -1);
  await page.getByRole('button', { name: 'Stop', exact: true }).focus(); await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'timeline');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'toggle-play');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('toggle-play').textContent === 'Play');
  const paused = fixture.requests.filter(req => req.path === '/Sessions/Playing/Progress').at(-1);
  assert.equal(paused.body.IsPaused, true);
  await page.getByRole('button', { name: 'Forward 30s', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('video').currentTime === 42);
  await page.keyboard.press('Escape');
  assert.equal((await waitRequest('/Sessions/Playing/Stopped')).body.PositionTicks, 420000000);
  assert.equal((await waitRequest('/Videos/ActiveEncodings', 'DELETE')).query.playSessionId, 'transcode-session');
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Resume at 0:42');
});
test('failed playback offers a real transcode retry and sends its own stopped session', async () => {
  await login(); await detail(); await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitRequest('/Sessions/Playing');
  await page.evaluate(() => { const video = document.getElementById('video'); video.currentTime = 42; video.dispatchEvent(new Event('error')); });
  await page.getByRole('button', { name: 'Try Compatibility playback', exact: true }).click();
  await page.waitForFunction(() => !document.getElementById('player').hidden && document.getElementById('video').src.indexOf('master.m3u8') >= 0);
  assert.equal(await page.locator('.playback-details').count(), 0);
  const negotiations = fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo'));
  assert.equal(negotiations.at(-1).body.EnableDirectPlay, false);
  assert.equal(negotiations.at(-1).body.DeviceProfile.DirectPlayProfiles.length, 0);
  assert.equal((await waitStarts(2)).body.PositionTicks, 420000000);
  await page.waitForTimeout(30);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.waitForTimeout(30);
  assert.equal(fixture.requests.some(req => req.path === '/Videos/ActiveEncodings' && req.method === 'DELETE' && req.query.playSessionId === 'transcode-session'), true);
});
for (const [code, name, explanation] of [
  [1, 'MEDIA_ERR_ABORTED', 'aborted video loading'],
  [2, 'MEDIA_ERR_NETWORK', 'could not download'],
  [3, 'MEDIA_ERR_DECODE', 'could not decode'],
  [4, 'MEDIA_ERR_SRC_NOT_SUPPORTED', 'rejected the video source']
]) {
  test(`native playback preserves ${name} diagnostics before unloading without exposing tokens`, async () => {
    await login(); await detail();
    await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
    await showPlaybackOptions(); await page.getByLabel('Streaming quality', { exact: true }).selectOption('2000000');
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    await waitStarts(1);
    await page.evaluate(code => {
      const video = document.getElementById('video');
      Object.defineProperty(video, 'error', { configurable: true, get() { return this.__error; } });
      video.__error = { code, message: 'Secret URL: https://example/videos/master.m3u8?ApiKey=fixture-token' };
      const load = video.load;
      video.load = function () { this.__error = null; load.call(this); };
      video.dispatchEvent(new Event('error'));
    }, code);
    const details = await page.locator('.playback-details').innerText();
    assert.match(details, new RegExp(`${name} \\(${code}\\)`));
    assert.match(details, /Player: Native HLS \/ Transcode/);
    assert.match(details, /Compatibility: on \/ Quality: 2 Mbps/);
    assert.match(details, /Connection: page http: \/ server http:/);
    assert.doesNotMatch(await page.getByRole('alert').innerText(), /fixture-token|ApiKey|Secret URL|master\.m3u8/);
    assert.match(await page.getByRole('alert').innerText(), new RegExp(explanation));
    assert.equal(await page.locator('#video').evaluate(video => video.error), null);
    assert.equal(await page.locator('#player').isVisible(), false);
    await waitRequest('/Videos/ActiveEncodings', 'DELETE');
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
    assert.equal(await page.locator('.playback-details').count(), 0);
  });
}
for (const synchronous of [false, true]) {
  test(`unsupported video ${synchronous ? 'throws' : 'rejects'} with useful details instead of an autoplay prompt`, async () => {
    await login(); await detail();
    await page.evaluate(synchronous => {
      HTMLMediaElement.prototype.play = function () {
        const error = new DOMException('Secret URL: ?ApiKey=fixture-token', 'NotSupportedError');
        if (synchronous) throw error;
        return Promise.reject(error);
      };
    }, synchronous);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    await page.locator('.playback-details').waitFor();
    assert.match(await page.getByRole('alert').innerText(), /Play: NotSupportedError/);
    assert.doesNotMatch(await page.getByRole('alert').innerText(), /fixture-token|ApiKey/);
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
    await waitRequest('/Videos/ActiveEncodings', 'DELETE');
  });
}
test('the first Play click retries blocked autoplay before metadata loads', async () => {
  await login(); await detail();
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.load = function () {};
    HTMLMediaElement.prototype.play = function () {
      this.play = play;
      return Promise.reject(new DOMException('Gesture required', 'NotAllowedError'));
    };
  });
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
  assert.match(await page.locator('#player-state').innerText(), /Press Play/);
  assert.equal(await page.locator('#player').isVisible(), true);
  assert.equal(await page.locator('.playback-details').count(), 0);
  assert.equal(await page.locator('#video').evaluate(video => video.readyState), 0);
  await page.locator('#toggle-play').click();
  assert.equal((await waitStarts(1)).body.IsPaused, false);
  assert.equal(await page.locator('#toggle-play').textContent(), 'Pause');
});
test('fatal hls.js errors show library identifiers and HTTP status without raw responses or URLs', async () => {
  fixture.fakeHls = true;
  await context.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 Chrome/150 Safari/537.36' }));
  await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1);
  await page.evaluate(() => window.__fixtureHls.onError('error', {
    fatal: true, type: 'networkError', details: 'manifestLoadError',
    response: { code: 401, url: '?ApiKey=fixture-token', text: 'fixture-token' },
    error: { message: 'fixture-token' }
  }));
  const details = await page.locator('.playback-details').innerText();
  assert.match(details, /HLS: networkError \/ manifestLoadError \/ HTTP 401/);
  assert.match(details, /Player: HLS via hls.js/);
  assert.doesNotMatch(details, /fixture-token|ApiKey/);
  assert.equal(await page.evaluate(() => window.__fixtureHlsDestroyed), true);
});
test('native HLS, artwork and subtitles authenticate with legacy authorization disabled', async () => {
  await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
  await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1);
  // The legacy media shim doesn't fetch video. Exercise its actual assigned
  // URLs without Authorization headers, just like native media requests.
  const result = await page.evaluate(async () => {
    function getStatus(url) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest(); xhr.open('GET', url);
        xhr.onload = () => resolve(xhr.status); xhr.onerror = reject; xhr.send();
      });
    }
    const urls = [document.getElementById('video').src, document.querySelector('#video track').src, document.querySelector('.detail-art img').src];
    const resources = await Promise.all(urls.map(async url => ({status:await getStatus(url), key:new URL(url).searchParams.get('ApiKey')})));
    const url = new URL(document.getElementById('video').src);
    url.searchParams.delete('ApiKey'); url.searchParams.set('api_key', 'fixture-token');
    return {resources, legacyStatus:await getStatus(url)};
  });
  assert.deepEqual(result.resources, Array.from({ length:3 }, () => ({status:200,key:token})));
  assert.equal(result.legacyStatus, 401);
});
for (const hideBeforeEnd of [true, false]) {
  test('browser suspends autoplay when hidden ' + (hideBeforeEnd ? 'before completion' : 'during the countdown'), async () => {
    episodeChain(); await openEpisode(openLogin);
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    await waitStarts(1); await page.clock.install();
    const setHidden = hidden => page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    if (hideBeforeEnd) await setHidden(true);
    await finishEpisodeFixture(false);
    const next = page.getByRole('button', { name: 'Play next episode', exact: true });
    await next.waitFor();
    if (!hideBeforeEnd) { await page.clock.runFor(2100); await setHidden(true); }
    await page.clock.runFor(7000);
    assert.equal(await next.isVisible(), true);
    assert.equal(fixture.requests.filter(r => r.path === '/Sessions/Playing').length, 1);
    await setHidden(false);
    await page.clock.runFor(hideBeforeEnd ? 4100 : 1100);
    assert.equal(await next.isVisible(), true);
    await page.clock.runFor(2200);
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
  });
}

test('autoplay stays disabled for the session when storage rejects the change', async () => {
  await context.addInitScript(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'moonfin.tv.autoplay-next') throw new Error('Storage full');
      return save.call(this, key, value);
    };
  });
  episodeChain(); await openEpisode(openLogin); await showPlaybackOptions();
  const autoplay = page.getByLabel('Play next episode automatically');
  await autoplay.uncheck();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1); await page.clock.install(); await finishEpisodeFixture(false);
  const next = page.getByRole('button', { name: 'Play next episode', exact: true });
  await next.waitFor(); await page.clock.runFor(6500);
  assert.equal(await page.locator('#player-state').textContent(), 'Episode finished.');
  await page.clock.resume();
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 10252, cancelable: true })));
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await showPlaybackOptions();
  assert.equal(await autoplay.isChecked(), false);
});

test('browser cache restoration keeps episode navigation and autoplay', async () => {
  episodeChain(); await openEpisode(openLogin);
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1);
  await page.waitForFunction(() => !document.getElementById('next-episode').disabled);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  assert.equal(await page.locator('#next-episode').evaluate(node => !node.hidden && !node.disabled), true);
  await finishEpisodeFixture(false);
  await page.locator('.episode-transition').waitFor();
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing/Stopped').length, 1);
  await page.locator('.episode-transition').waitFor({ state: 'detached' });
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
});

test('tab-close stop beacon authenticates with legacy authorization disabled', async () => {
  await login(); await detail(); await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  const stopped = await waitRequest('/Sessions/Playing/Stopped', 'POST');
  assert.equal(stopped.auth, undefined);
  assert.equal(stopped.query.ApiKey, token);
  assert.equal(stopped.body.ItemId, movie.Id);
});
test('cancelling a pending playback request cannot reopen the player', async () => {
  fixture.playbackDelay = 200; await login(); await detail();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitRequest('/Items/movie-1/PlaybackInfo'); await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
  assert.equal(await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).isVisible(), true);
});
test('Chromium loads HLS lazily instead of trusting a native-HLS claim', async () => {
  fixture.fakeHls = true;
  await context.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 Chrome/150 Safari/537.36' }));
  await login();
  assert.equal(fixture.requests.some(req => req.path.endsWith('/hls.min.js')), false);
  await detail(); await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitRequest('/Sessions/Playing');
  assert.equal(fixture.requests.some(req => req.path.endsWith('/hls.min.js')), true);
  assert.equal(await page.evaluate(() => !!window.__fixtureHls), true);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__fixtureHlsDestroyed), true);
});
test('a native HLS failure offers an alternate player while preserving tracks, quality and resume', async () => {
  fixture.fakeHls = true; await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Streaming quality', { exact: true }).selectOption('4000000');
  await showPlaybackOptions(); await page.getByLabel('Audio', { exact: true }).selectOption('3');
  await showPlaybackOptions(); await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await waitStarts(1);
  assert.equal(fixture.requests.some(req => /hls\.min\.js|core-js-bundle/.test(req.path)), false);
  await page.evaluate(() => { document.getElementById('video').currentTime = 42; });
  await rejectNativeHls();
  assert.match(await page.locator('.playback-details').innerText(), /Alternate player: available/);
  await page.getByRole('alert').screenshot({ path: path.join(root, '.context/tv-alternate-player.png') });
  await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).click();
  const started = await waitStarts(2);
  assert.equal(started.body.PositionTicks, 420000000);
  const negotiations = fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST');
  assert.deepEqual(negotiations.at(-1).body, negotiations[0].body);
  assert.equal(started.body.AudioStreamIndex, 3); assert.equal(started.body.SubtitleStreamIndex, 2);
  const state = await page.evaluate(() => ({ url: window.__fixtureHls.url, config: window.__fixtureHls.config, subtitle: document.querySelector('#video track').src }));
  assert.equal(new URL(state.url).searchParams.get('ApiKey'), token);
  assert.equal(new URL(state.subtitle).searchParams.get('ApiKey'), token);
  assert.equal(state.config.enableWorker, false);
  assert.equal(await page.locator('.playback-details').count(), 0);
  assert.equal(fixture.requests.some(req => req.path.includes('core-js-bundle')), false);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__fixtureHlsDestroyed), true);
});
test('the alternate player restores legacy built-ins before loading hls.js', async () => {
  fixture.fakeHls = true; await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1); await rejectNativeHls();
  await page.evaluate(() => {
    const alternate = Array.from(document.querySelectorAll('button')).find(node => node.textContent === 'Try alternate streaming player');
    // Keep native Symbol consistent with the engine's built-in iterators.
    window.Promise = window.Map = window.Set = undefined;
    Object.assign = Object.entries = Array.from = Number.isFinite = Number.isNaN = undefined;
    delete Array.prototype.find; delete Array.prototype.findIndex; delete Array.prototype.includes;
    delete String.prototype.includes; delete String.prototype.startsWith; delete String.prototype.endsWith;
    alternate.click();
  });
  await waitStarts(2);
  assert.deepEqual(await page.evaluate(() => ({ map: new Map([[1, 2]]).get(1), set: new Set([1, 1]).size, symbol: typeof Symbol, promise: typeof Promise, entries: Object.entries({a: 1}), find: [1, 2].find(x => x === 2), finite: Number.isFinite(1), includes: 'abc'.includes('b') })), {map: 2, set: 1, symbol: 'function', promise: 'function', entries: [['a', 1]], find: 2, finite: true, includes: true});
  const scripts = fixture.requests.filter(req => /core-js-bundle\.min\.js|hls\.min\.js/.test(req.path)).map(req => req.path);
  assert.deepEqual(scripts, ['/Moonfin/Web/vendor/core-js/core-js-bundle.min.js', '/Moonfin/Web/vendor/hls/hls.min.js']);
  await page.keyboard.press('Escape');
});
for (const unavailable of ['missing MSE', 'unsupported AAC', 'throwing capability probe']) {
  test(`native HLS failure explains why the alternate player is unavailable: ${unavailable}`, async () => {
    await context.addInitScript(unavailable => {
      if (unavailable === 'missing MSE') { window.MediaSource = window.WebKitMediaSource = undefined; }
      else {
        MediaSource.isTypeSupported = type => {
          if (unavailable === 'throwing capability probe') throw new Error('Unsupported probe');
          return !type.startsWith('audio/');
        };
      }
    }, unavailable);
    await login(); await detail();
    await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    await waitStarts(1); await rejectNativeHls();
    assert.equal(await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).count(), 0);
    assert.match(await page.getByRole('alert').innerText(), /Alternate player: unavailable/);
    assert.match(await page.getByRole('alert').innerText(), /alternate streaming player is unavailable/);
    assert.equal(fixture.requests.some(req => /hls\.min\.js|core-js-bundle/.test(req.path)), false);
  });
}
test('separate audio and video support enables the alternate player even if a combined query is rejected', async () => {
  await context.addInitScript(() => {
    const supported = MediaSource.isTypeSupported.bind(MediaSource);
    MediaSource.isTypeSupported = type => !type.includes(',') && supported(type);
  });
  fixture.fakeHls = true; await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1); await rejectNativeHls();
  await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).click();
  await waitStarts(2);
});
test('stopping while the alternate player script loads ignores a late response', async () => {
  fixture.fakeHls = true; fixture.hlsDelay = 300; await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1); await rejectNativeHls();
  await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).click();
  await waitRequest('/Moonfin/Web/vendor/hls/hls.min.js');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.waitForTimeout(450);
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(await page.evaluate(() => !!window.__fixtureHls), false);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  assert.equal(await page.getByRole('button', { name: 'Play', exact: true }).isVisible(), true);
});
test('a failed compatibility bundle shows an error and releases the pending transcode', async () => {
  fixture.failPolyfills = true; await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1); await rejectNativeHls();
  await page.evaluate(() => { window.Promise = undefined; });
  await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).click();
  await page.locator('.playback-details').waitFor();
  assert.match(await page.getByRole('alert').innerText(), /streaming player could not load/);
  assert.match(await page.locator('.playback-details').innerText(), /HLS via hls.js/);
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(fixture.requests.filter(req => req.path === '/Videos/ActiveEncodings' && req.method === 'DELETE').length, 2);
  assert.equal(fixture.requests.some(req => req.path.endsWith('/hls.min.js')), false);
});
test('hls.js initializes with restored legacy built-ins and decodes real H.264 through MSE', async () => {
  await context.close();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, userAgent: 'Mozilla/5.0 SMART-TV Tizen 2.4' });
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => {
    const canPlayType = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (mime) { return /mpegurl/i.test(mime) ? 'probably' : canPlayType.call(this, mime); };
  });
  page = await context.newPage(); await openLogin();
  const video = await makeDecoderVideo();
  let offset = 0;
  while (offset < video.length && video.toString('ascii', offset + 4, offset + 8) !== 'moof') {
    const length = video.readUInt32BE(offset);
    assert.ok(length >= 8 && offset + length <= video.length, 'Invalid MP4 box in recorded fixture'); offset += length;
  }
  assert.ok(offset > 0 && offset < video.length, 'Recorded MP4 needs init and fragmented media boxes');
  fixture.hlsVideo = {init: video.subarray(0, offset), segment: video.subarray(offset)};
  fixture.masterStatus = 404;
  await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', { exact: true }).check();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).waitFor();
  fixture.masterStatus = 0;
  await page.evaluate(() => {
    const alternate = Array.from(document.querySelectorAll('button')).find(node => node.textContent === 'Try alternate streaming player');
    window.Promise = undefined; Object.entries = undefined; document.getElementById('video').loop = true; alternate.click();
  });
  await waitStarts(1);
  await page.waitForFunction(() => { const video = document.getElementById('video'); return video.currentTime > 0.1 && video.videoWidth === 320; }, null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => Hls.version), '1.5.17');
  assert.match(await page.locator('#video').evaluate(video => video.src), /^blob:/);
  for (const file of ['master.m3u8', 'main.m3u8', 'init.mp4', 'clip.m4s']) {
    const req = await waitRequest('/Videos/movie-1/' + file);
    assert.equal(req.query.ApiKey, token);
    assert.equal(req.auth, undefined);
  }
  assert.equal(fixture.requests.some(req => req.path.includes('core-js-bundle')), true);
  await page.keyboard.press('Escape');
  assert.ok((await waitRequest('/Sessions/Playing/Stopped')).body.PositionTicks > 0);
});
test('real HTML video decodes an H.264 MP4 and reports its actual played position', async () => {
  await context.close();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); context.setDefaultTimeout(8000);
  page = await context.newPage(); await openLogin();
  fixture.video = await makeDecoderVideo();
  await login(); await detail(); await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitRequest('/Sessions/Playing');
  await page.waitForFunction(() => document.getElementById('video').currentTime > 0.1 && document.getElementById('video').videoWidth === 320);
  await page.keyboard.press('Escape');
  assert.ok((await waitRequest('/Sessions/Playing/Stopped')).body.PositionTicks > 0);
});
test('expired sessions return to sign-in and server metadata is rendered as text', async () => {
  fixture.hostileTitle = true; await login(); await page.locator('main .card').first().click();
  await page.getByRole('heading', { name: '<img src=x onerror=alert(1)>', exact: true }).waitFor();
  assert.equal(await page.locator('main script, main img[src="x"]').count(), 0);
  fixture.expired = true; await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in with your phone', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('moonfin.tv.session.'))), false);
});
test('home is readable at 1080p and captures a fixture-only preview', async () => {
  await page.setViewportSize({ width: 1920, height: 1080 }); await login();
  await page.getByRole('heading', { name: 'Recently added series', exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('main .card').length >= 10);
  const errors = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth, focused: document.activeElement.getAttribute('data-focus-key'), flutter: !!window._flutter }));
  assert.equal(errors.overflow, false); assert.equal(errors.flutter, false);
  await page.screenshot({ path: path.join(root, '.context/tv-browser-preview.png'), fullPage: false });
});


test('alternate playback hides controls despite repeated playing events and TV pointer jitter', async () => {
  fixture.fakeHls = true;
  await login(); await detail();
  await showPlaybackOptions(); await page.getByLabel('Compatibility playback (convert video on the server)', {exact: true}).check();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click(); await waitStarts(1);
  await rejectNativeHls(); await page.getByRole('button', { name: 'Try alternate streaming player', exact: true }).click(); await waitStarts(2);
  await page.clock.install(); await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowDown');
  await page.evaluate(() => document.getElementById('player').dispatchEvent(new MouseEvent('mousemove', {clientX: 100, clientY: 100})));
  for (let i = 0; i < 5; i++) {
    await page.clock.runFor(1000);
    await page.evaluate(() => {
      document.getElementById('video').dispatchEvent(new Event('playing'));
      document.getElementById('player').dispatchEvent(new MouseEvent('mousemove', {clientX: 101, clientY: 100}));
    });
  }
  assert.equal(await page.locator('#player-panel').isVisible(), false);
  assert.equal(await page.locator('#video').evaluate(v => v.paused), false);
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#player-panel').isVisible(), true);
  assert.equal(await page.locator('#video').evaluate(v => v.paused), false, 'OK reveals controls without pausing');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#video').evaluate(v => v.paused), true);
  await page.clock.runFor(5000);
  assert.equal(await page.locator('#player-panel').isVisible(), true, 'paused controls stay visible');
  await page.getByRole('button', {name: 'Hide controls', exact: true}).click();
  assert.equal(await page.locator('#player-panel').isVisible(), false);
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.locator('#player-panel').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#player').isVisible(), false);
});

test('fullscreen falls back to legacy video fullscreen when container entry is rejected', async () => {
  await login(); await detail(); await page.getByRole('button', {name: 'Resume at 0:12', exact: true}).click(); await waitStarts(1);
  await mockFullscreen('video-old');
  await page.evaluate(() => {
    Object.defineProperty(document.getElementById('player'), 'requestFullscreen', {configurable: true, value: function () {window.__rejectedContainer = true; return Promise.reject(new Error('container unsupported'));}});
  });
  await page.getByRole('button', {name: 'Full screen', exact: true}).click();
  await page.waitForFunction(() => window.__fullscreenFixture.active);
  await page.getByRole('button', {name: 'Exit full screen', exact: true}).click();
  assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
  assert.equal(await page.locator('#player').isVisible(), true);
  assert.equal(await page.locator('#video').evaluate(v => v.paused), false);
});

test('Watch full screen requests fullscreen during the remote click, before negotiation finishes', async () => {
  fixture.playbackDelay = 200;
  await login(); await detail(); await mockFullscreen('standard');
  await page.evaluate(() => {
    const player = document.getElementById('player'), enter = player.requestFullscreen;
    Object.defineProperty(player, 'requestFullscreen', {configurable: true, value: function () {window.__enteredWithGesture = navigator.userActivation.isActive; return enter.call(this);}});
  });
  await showPlaybackOptions(); await page.getByRole('button', {name: 'Watch full screen', exact: true}).click();
  assert.equal(await page.evaluate(() => window.__enteredWithGesture), true);
  assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), true);
  await waitStarts(1); await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
});

for (const viewport of [{width: 960, height: 540}, {width: 1280, height: 648}, {width: 1920, height: 1080}]) {
  test(`TV grids wrap and scroll at ${viewport.width}x${viewport.height}`, async () => {
    fixture.recentCount = 12; await page.setViewportSize(viewport); await login();
    const grid = page.locator('[data-shelf="Recently added movies"] .cards');
    await grid.locator('.card').last().waitFor();
    const layout = await grid.evaluate(node => {
      const cards = node.querySelectorAll('.card');
      return { first: cards[0].getBoundingClientRect().toJSON(), last: cards[11].getBoundingClientRect().toJSON(),
        width: innerWidth, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight, height: innerHeight };
    });
    assert.ok(layout.last.top > layout.first.top, 'cards wrap onto multiple rows');
    assert.ok(layout.scrollHeight > layout.height, 'normal vertical scrolling');
    assert.ok(layout.scrollWidth <= layout.width + 1, 'no offscreen horizontal row');
    assert.equal(await page.locator('.shelf-tabs').count(), 0);
    await page.getByRole('button', { name: 'Movies', exact: true }).click();
    await page.locator('main .card').first().waitFor();
    await page.locator('main .card').last().focus();
    await page.getByRole('button', { name: 'Library movie 26', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Next page', exact: true }).count(), 0);
    assert.ok(await page.evaluate(() => document.activeElement.getBoundingClientRect().bottom <= innerHeight));
    await page.keyboard.press('ArrowDown');
    assert.ok(await page.evaluate(() => document.activeElement.getBoundingClientRect().bottom <= innerHeight));
    await page.screenshot({path:path.join(root, `.context/tv-grid-library-${viewport.width}.png`)});
  });
}
async function setHomeHidden(hidden) {
  await page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('waking the Samsung app refreshes Home from episode 8 to 13 without moving the library cursor', async () => {
  await mockTizen();
  fixture.episodeCount = 13;
  fixture.watched = {};
  for (let i = 1; i <= 7; i++) fixture.watched['episode-' + i] = true;
  await login(true, openPackagedLogin);
  const shelves = ['Continue watching', 'Up next'];
  const card = (shelf, n) => page.locator(`[data-shelf="${shelf}"] [data-focus-key="episode-${n}"]`);
  for (const shelf of shelves) await card(shelf, 8).waitFor();
  const cursor = page.locator('[data-shelf="Recently added movies"] .card').nth(2);
  await cursor.focus();
  const original = await cursor.elementHandle();
  await setHomeHidden(true);
  for (let i = 8; i <= 12; i++) fixture.watched['episode-' + i] = true;
  await setHomeHidden(false);
  for (const shelf of shelves) {
    await card(shelf, 13).waitFor();
    assert.equal(await card(shelf, 8).count(), 0);
  }
  assert.equal(await original.evaluate(node => node === document.activeElement), true);
});

test('Home hides finished episodes supplied by the server but keeps a resumable rewatch', async () => {
  await mockTizen();
  const finished = { ...episode, UserData: { Played: true, PlaybackPositionTicks: 0 } };
  const rewatch = { ...episode, Id: 'rewatch', UserData: { Played: true, PlaybackPositionTicks: 450000000 } };
  const current = { ...episode, Id: 'episode-13', IndexNumber: 13 };
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({ json: { Items: [finished, rewatch] } }));
  await page.route('**/Shows/NextUp?**', route => route.fulfill({ json: { Items: [finished, rewatch, current] } }));
  await login(true, openPackagedLogin);
  await page.locator('[data-shelf="Continue watching"] [data-focus-key="rewatch"] .progress').waitFor();
  await page.locator('[data-shelf="Up next"] [data-focus-key="episode-13"]').waitFor();
  assert.equal(await page.locator('.home-section [data-focus-key="episode-1"]').count(), 0);
  assert.equal(await page.locator('[data-shelf="Up next"] .card').count(), 1);
});

test('Home keeps a rewatch beyond the library runtime until playback confirms the duration', async () => {
  await mockAvplay();
  const rewatch = { ...episode, RunTimeTicks: 1200000000,
    MediaSources: [{ ...movie.MediaSources[0], RunTimeTicks: 1200000000 }],
    UserData: { Played: true, PlaybackPositionTicks: 1500000000 } };
  fixture.episodes = [rewatch];
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({ json: { Items: [rewatch, movie] } }));
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: {
    MediaSources: [{ Id: 'source', RunTimeTicks: 1800000000, SupportsDirectPlay: true }]
  } }));
  await login(true, openPackagedLogin);
  const shelf = page.locator('[data-shelf="Continue watching"]');
  await shelf.locator('.card').first().waitFor();
  assert.equal(await shelf.locator('.episode-card').count(), 1);
  await shelf.locator('.episode-card').click();
  assert.equal((await waitStarts(1)).body.PositionTicks, 1500000000);
});

test('Home refresh preserves manual scrolling past the focused watch card', async () => {
  fixture.recentCount = 24;
  await login();
  await page.waitForFunction(() => document.querySelectorAll('main .cards').length === 4);
  const cursor = page.locator('[data-shelf="Continue watching"] [data-focus-key="movie-1"]');
  await cursor.focus();
  const scroll = await page.evaluate(() => {
    // Older TV browsers ignore focus options.
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function () { focus.call(this); };
    window.scrollTo(0, 1200);
    return window.scrollY;
  });
  assert.ok(await cursor.evaluate(node => node.getBoundingClientRect().bottom < 0));
  await setHomeHidden(true);
  const other = { ...movie, Id: 'another-movie' };
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({ json: { Items: [other, movie] } }));
  await setHomeHidden(false);
  await page.locator('[data-shelf="Continue watching"] .card:nth-child(2):focus').waitFor();
  assert.equal(await page.evaluate(() => window.scrollY), scroll);
});

for (const atEdge of [false, true]) {
  test('Home refresh preserves scroll ' + (atEdge ? 'with a card near the viewport edge' : 'after clicking a section heading'), async () => {
    await page.setViewportSize({ width: 1280, height: 620 });
    fixture.recentCount = 24;
    await login();
    await page.waitForFunction(() => document.querySelectorAll('main .cards').length === 4);
    const card = page.locator('[data-shelf="Up next"] .card').first();
    if (atEdge) {
      await card.focus();
      await card.evaluate(node => window.scrollBy(0, Math.ceil(node.getBoundingClientRect().bottom - innerHeight) + 7));
      assert.ok(await card.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight && rect.bottom > innerHeight - 30;
      }));
    } else {
      await page.getByRole('heading', { name: 'Recently added series' }).click();
      assert.ok(await page.evaluate(() => document.activeElement.id === 'main'));
    }
    const scroll = await page.evaluate(() => window.pageYOffset);
    assert.ok(scroll > 0);
    await setHomeHidden(true);
    fixture.episodes = [{ ...episode, Name: 'Updated title' }];
    await setHomeHidden(false);
    for (const shelf of ['Continue watching', 'Up next']) {
      await page.locator(`[data-shelf="${shelf}"] .card`).filter({ hasText: 'Updated title' }).waitFor();
    }
    assert.equal(await page.evaluate(() => window.pageYOffset), scroll);
    if (atEdge) {
      assert.ok(await card.evaluate(node => document.activeElement === node));
      await page.keyboard.press('ArrowDown');
      assert.ok(await page.evaluate(() => {
        const selected = document.activeElement;
        return selected.closest('[data-shelf="Recently added movies"]') && selected.getBoundingClientRect().bottom <= innerHeight;
      }));
    } else {
      assert.ok(await page.evaluate(() => document.activeElement.id === 'main'));
    }
  });
}

test('Home refresh preserves a partially visible card after manual scrolling', async () => {
  await page.setViewportSize({ width: 1280, height: 620 });
  fixture.recentCount = 24;
  await login();
  await page.waitForFunction(() => document.querySelectorAll('main .cards').length === 4);
  const card = page.locator('[data-shelf="Up next"] .card').first();
  await card.focus();
  const scroll = await card.evaluate(node => {
    window.scrollBy(0, Math.ceil(node.getBoundingClientRect().top) + 40);
    return window.pageYOffset;
  });
  assert.ok(await card.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.top < 0 && rect.bottom > 0;
  }));
  await setHomeHidden(true);
  fixture.episodes = [{ ...episode, Name: 'Updated title' }];
  await setHomeHidden(false);
  await card.filter({ hasText: 'Updated title' }).waitFor();
  assert.ok(await card.evaluate(node => node === document.activeElement));
  assert.equal(await page.evaluate(() => window.pageYOffset), scroll);
});

test('Home refresh keeps the remote on a visible card when Up next disappears', async () => {
  await page.setViewportSize({ width: 1280, height: 620 });
  await mockTizen();
  const items = Array.from({ length: 12 }, (_, i) => ({ ...movie, Id: 'resume-' + i }));
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({ json: { Items: items } }));
  await login(true, openPackagedLogin);
  await page.waitForFunction(() => document.querySelectorAll('main .cards').length === 4);
  await page.locator('[data-shelf="Continue watching"] .card').first().focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.locator('[data-shelf="Up next"] .card:focus').waitFor();
  await setHomeHidden(true);
  fixture.watched = { [episode.Id]: true };
  await setHomeHidden(false);
  await page.locator('[data-shelf="Up next"][hidden]').waitFor({ state: 'attached' });
  assert.ok(await page.evaluate(() => {
    const node = document.activeElement, rect = node.getBoundingClientRect();
    return node.matches('main .card') && rect.top >= -1 && rect.bottom <= innerHeight + 1;
  }));
});

test('Home refresh keeps a selected title in view when it moves to an earlier row', async () => {
  await page.setViewportSize({ width: 1280, height: 620 });
  const items = Array.from({ length: 12 }, (_, i) => ({ ...movie, Id: 'resume-' + i }));
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({ json: { Items: items } }));
  await login();
  await page.waitForFunction(() => document.querySelectorAll('main .cards').length === 4);
  const selected = page.locator('[data-focus-key="resume-11"]');
  await selected.evaluate(node => { node.focus(); node.scrollIntoView({ block: 'start' }); });
  await setHomeHidden(true);
  items.reverse();
  await setHomeHidden(false);
  await page.locator('[data-focus-key="resume-11"]:first-child').waitFor();
  assert.ok(await selected.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return node === document.activeElement && rect.top >= -1 && rect.bottom <= innerHeight + 1;
  }));
});

test('Home refresh recovers remote focus when the watch sections are briefly empty', async () => {
  await mockTizen();
  fixture.watched = { [episode.Id]: true };
  await page.route('**/Users/viewer/Items?**', route => route.fulfill({ json: { Items: [] } }));
  await login(true, openPackagedLogin);
  await page.waitForFunction(() => document.querySelectorAll('main [data-shelf][hidden]').length === 3);
  await page.locator('[data-shelf="Continue watching"] .card').focus();
  await setHomeHidden(true);
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({ json: { Items: [] } }));
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/Shows/NextUp?**', async route => {
    await pending;
    await route.fulfill({ json: { Items: [episode, { ...episode, Id: 'another' }] } });
  });
  try {
    await setHomeHidden(false);
    await page.locator('[data-shelf="Continue watching"][hidden]').waitFor({ state: 'attached' });
    assert.equal(await page.locator('main .card').count(), 0);
  } finally { release(); }
  const cards = page.locator('[data-shelf="Up next"] .card');
  await cards.first().waitFor();
  assert.ok(await cards.first().evaluate(node => document.activeElement === node));
  await page.keyboard.press('ArrowRight');
  assert.ok(await cards.last().evaluate(node => document.activeElement === node));
});

test('Home refresh behind the Samsung exit dialog restores the selected watch card', async () => {
  await mockTizen();
  await login(true, openPackagedLogin);
  const cursor = page.locator('[data-shelf="Up next"] [data-focus-key="episode-1"]');
  await cursor.focus();
  await samsungBack();
  const cancel = page.getByRole('button', { name: 'Keep watching' });
  await cancel.waitFor();
  await setHomeHidden(true);
  await page.route('**/Shows/NextUp?**', route => route.fulfill({ json: { Items: [
    { ...episode, Id: 'other', SeriesId: 'other-series' }, episode
  ] } }));
  await setHomeHidden(false);
  await page.locator('[data-shelf="Up next"] .card').nth(1).waitFor();
  assert.equal(await cancel.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Enter');
  await cancel.waitFor({ state: 'detached' });
  assert.equal(await cursor.evaluate(node => node === document.activeElement), true);
});

test('returning to TV browser Home keeps focus on a reordered watch card and reveals a new Up next', async () => {
  fixture.watched = { [episode.Id]: true };
  await login();
  const next = page.locator('[data-shelf="Up next"]');
  await page.locator('[data-shelf="Up next"][hidden]').waitFor({ state: 'attached' });
  const cursor = page.locator('[data-shelf="Continue watching"] [data-focus-key="movie-1"]');
  await cursor.focus();
  await setHomeHidden(true);
  fixture.watched[episode.Id] = false;
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({ json: { Items: [episode, movie] } }));
  await setHomeHidden(false);
  await next.locator('.card').waitFor();
  await page.locator('[data-shelf="Continue watching"] .card:nth-child(2):focus').waitFor();
  assert.equal(await cursor.evaluate(node => node === document.activeElement), true);
});

test('Home shows populated sections when Continue watching is empty', async () => {
  await page.route('**/Users/viewer/Items/Resume?*', route => route.fulfill({json:{Items:[],TotalRecordCount:0}}));
  await page.setViewportSize({width:1280,height:720}); await login();
  await page.locator('[data-shelf="Recently added movies"] .card').first().waitFor();
  for (const title of ['Up next','Recently added movies','Recently added series']) {
    assert.equal(await page.locator(`[data-shelf="${title}"]`).isVisible(),true);
    assert.ok(await page.locator(`[data-shelf="${title}"] .card`).count()>0);
  }
  await page.screenshot({path:path.join(root,'.context/tv-grid-home.png'),fullPage:true});
});
test('Home retains every fetched title in its card grid and restores its cursor after Back', async () => {
  fixture.recentCount = 12; await login();
  const grid = page.locator('[data-shelf="Recently added movies"]');
  await grid.getByRole('button',{name:'Recent movie 7',exact:true}).click();
  await page.locator('main .error').waitFor(); await page.keyboard.press('Escape');
  await grid.getByRole('button',{name:'Recent movie 7',exact:true}).waitFor();
  assert.equal(await grid.locator('.card').count(),12);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-focus-key')),'movie-7');
});
for (const packaged of [false, true]) {
  test(`Back restores a duplicate Home title in its original section in the ${packaged ? 'installed app' : 'browser'}`, async () => {
    if (packaged) await mockTizen();
    let returning = false, release;
    await page.route('**/Users/viewer/Items?**', async route => {
      const query = new URL(route.request().url()).searchParams;
      if (returning && query.get('IncludeItemTypes') === 'Movie' && query.get('SortBy') === 'DateCreated') {
        await new Promise(resolve => { release = resolve; });
      }
      await route.continue();
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    await login(true, packaged ? openPackagedLogin : openLogin);
    const original = page.locator('[data-shelf="Recently added movies"]').getByRole('button', { name: movie.Name, exact: true });
    const upNext = page.locator('[data-shelf="Up next"] .card').first();
    await upNext.waitFor();
    await page.locator('[data-shelf="Continue watching"] .card').first().waitFor();
    await original.focus();
    const scroll = await original.evaluate(card => {
      // Native focus can align a fractional card edge with a whole-pixel scroll position.
      window.scrollBy(0, Math.floor(card.getBoundingClientRect().bottom - window.innerHeight));
      return window.pageYOffset;
    });
    await original.press('Enter'); await page.getByRole('heading', { name: movie.Name, exact: true }).waitFor();
    returning = true; await page.keyboard.press('Escape');
    const duplicate = page.locator('[data-shelf="Continue watching"]').getByRole('button', { name: movie.Name, exact: true });
    await duplicate.waitFor();
    assert.equal(await duplicate.evaluate(node => node === document.activeElement), false);
    await upNext.waitFor();
    await page.waitForFunction(() => document.querySelector('[data-shelf="Recently added series"] .card'));
    assert.equal(typeof release, 'function'); release();
    await page.waitForFunction(() => document.activeElement.closest('[data-shelf]')?.getAttribute('data-shelf') === 'Recently added movies');
    assert.equal(await original.evaluate(node => node === document.activeElement), true);
    assert.equal(await page.evaluate(() => window.pageYOffset), scroll);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  for (const savedSeason of ['', 'season-1']) {
    test(`Back restores the saved ${savedSeason || 'All'} episode filter in the ${packaged ? 'installed app' : 'browser'}`, async () => {
      if (packaged) await mockTizen(); episodeChain();
      await login(true, packaged ? openPackagedLogin : openLogin);
      await page.getByRole('button', { name: series.Name, exact: true }).click();
      await page.locator('.episode-list .card').first().waitFor();
      if (savedSeason) {
        await page.getByRole('button', { name: 'Season 1', exact: true }).click();
        await page.locator('.episode-list[aria-busy="true"]').waitFor({ state: 'detached' });
      }
      const original = page.locator('.episode-list').getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true });
      await original.focus(); await original.press('Enter');
      await waitStarts(1); await page.keyboard.press('Escape');
      await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
      await page.getByRole('button', { name: 'Season 2', exact: true }).click();
      await page.locator('.episode-list').getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
      const filter = page.getByRole('button', { name: savedSeason ? 'Season 1' : 'All', exact: true });
      assert.equal(await filter.getAttribute('aria-pressed'), 'true');
      await original.waitFor();
      assert.equal(await page.locator('.episode-list .card').count(), savedSeason ? 1 : 2);
      await page.waitForFunction(() => document.activeElement.getAttribute('data-focus-key') === 'episode-1');
      assert.equal(await page.evaluate(() => history.state.route.seasonId), savedSeason);
      await page.goForward();
      await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Season 2', exact: true }).getAttribute('aria-pressed'), 'true');
      assert.deepEqual(fixture.pageErrors || [], []);
    });
  }
}
test('watched actions update retained episode badges without replacing the grid', async () => {
  await mockTizen(); episodeChain();
  await login(true, openPackagedLogin);
  await page.getByRole('button', { name: series.Name, exact: true }).click();
  const card = page.locator('.episode-list').getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true });
  await card.waitFor();
  await page.evaluate(() => { window.retainedCard = document.querySelector('.episode-list .card'); window.retainedGrid = document.querySelector('.episode-list .cards'); });
  await card.press('Enter'); await waitStarts(1); await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
  const requests = fixture.requests.filter(req => req.path.endsWith('/Episodes')).length;
  for (const played of [true, false]) {
    await page.getByRole('button', { name: played ? 'Mark watched' : 'Mark unwatched', exact: true }).click();
    await page.getByRole('button', { name: played ? 'Mark unwatched' : 'Mark watched', exact: true }).waitFor();
    assert.equal(await card.locator('.watched-badge').count(), played ? 1 : 0);
    assert.equal(await card.locator('.progress').count(), 0);
    assert.equal(await page.evaluate(() => window.retainedCard === document.querySelector('.episode-list .card') && window.retainedGrid === document.querySelector('.episode-list .cards')), true);
  }
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/Episodes')).length, requests);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('installed TV registers an authenticated remote receiver and handles phone playback controls', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin);
  const capabilities = await waitRequest('/Sessions/Capabilities/Full', 'POST');
  assert.equal(capabilities.body.SupportsMediaControl, true);
  assert.deepEqual(capabilities.body.PlayableMediaTypes, ['Video']);
  assert.ok(capabilities.body.SupportedCommands.includes('SetAudioStreamIndex'));
  assert.ok(capabilities.body.SupportedCommands.includes('SetSubtitleStreamIndex'));
  assert.ok(capabilities.auth.includes(token));
  const socket = receivers[0], url = new URL(socket.url());
  assert.equal(url.pathname, '/socket'); assert.equal(url.searchParams.get('ApiKey'), token);
  assert.equal(url.searchParams.get('deviceId'), await page.evaluate(() => localStorage.getItem('moonfin.tv.device')));
  socket.send(JSON.stringify({ MessageType: 'Play', Data: { ItemIds: [movie.Id], PlayCommand: 'PlayNow', StartPositionTicks: 420000000 } }));
  assert.equal((await waitStarts(1)).body.ItemId, movie.Id);
  socket.send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'Pause' } }));
  await page.waitForFunction(() => !window.__avplay.playing);
  socket.send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'Seek', SeekPositionTicks: 900000000 } }));
  await page.waitForFunction(() => window.__avplay.time === 90000);
  socket.send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'Unpause' } }));
  await page.waitForFunction(() => window.__avplay.playing);
  socket.send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'Stop' } }));
  await page.waitForFunction(() => document.getElementById('player').hidden);
  await waitRequest('/Sessions/Playing/Stopped');
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('installed receiver reconnects, re-registers capabilities and disconnects on sign-out', async () => {
  await mockTizen(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
  await receivers[0].close();
  for (let i = 0; i < 100 && receivers.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(receivers.length, 2);
  await page.waitForFunction(() => document.readyState === 'complete');
  for (let i = 0; i < 100 && fixture.requests.filter(req => req.path === '/Sessions/Capabilities/Full').length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Capabilities/Full').length, 2);
  let closed = false; receivers[1].onClose(() => { closed = true; });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Use a password', exact: true }).waitFor();
  assert.equal(closed, true);
});
test('remote Stop cancels a Play whose item details have not arrived', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
  let release, signal; const requested = new Promise(resolve => { signal = resolve; });
  await page.route('**/Users/viewer/Items/movie-1?**', async route => {
    await new Promise(resolve => { release = resolve; signal(); });
    await route.fulfill({ json: movie }).catch(() => {});
  });
  receivers[0].send(JSON.stringify({ MessageType: 'Play', Data: { ItemIds: [movie.Id] } }));
  await requested;
  const cancelled = page.waitForEvent('requestfailed', { predicate: req => req.url().includes('/Items/movie-1?') });
  receivers[0].send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'Stop' } }));
  await cancelled; release();
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(fixture.requests.some(req => req.path.endsWith('/PlaybackInfo')), false);
});
for (const native of [false, true]) {
  test(`Home episode activation starts playback directly in the ${native ? 'installed app' : 'browser'}`, async () => {
    if (native) await mockAvplay(); episodeChain();
    await login(true, native ? openPackagedLogin : openLogin);
    await page.locator('[data-shelf="Up next"] .card').first().click();
    assert.equal((await waitStarts(1)).body.ItemId, episode.Id);
    assert.equal(await page.locator('#player').isVisible(), true);
  });
  test(`episode focus and hover keep the series header until OK starts playback in the ${native ? 'installed app' : 'browser'}`, async () => {
    if (native) await mockAvplay(); episodeChain();
    await login(true, native ? openPackagedLogin : openLogin);
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    const cards = page.locator('.episode-list .card'); await cards.first().waitFor();
    await page.clock.install();
    await cards.first().focus(); await page.clock.runFor(600);
    await cards.last().hover(); await page.clock.runFor(600);
    await cards.last().focus(); await page.clock.runFor(600);
    assert.equal(await page.getByRole('heading', { name: series.Name, exact: true }).count(), 1);
    assert.equal(fixture.requests.some(req => /^\/Users\/viewer\/Items\/episode-/.test(req.path)), false);
    assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
    await page.clock.resume();
    await cards.last().press('Enter');
    assert.equal((await waitStarts(1)).body.ItemId, 'episode-2');
    assert.equal(await page.locator('#player').isVisible(), true);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`Back cancels pending episode activation in the ${native ? 'installed app' : 'browser'}`, async () => {
    if (native) await mockTizen(); episodeChain(); fixture.holdEpisodeDetail = 'episode-1';
    await login(true, native ? openPackagedLogin : openLogin);
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    await page.locator('.episode-list .card').first().click();
    await waitRequest('/Users/viewer/Items/episode-1', 'GET');
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
    fixture.episodeDetailResponse();
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(fixture.requests.some(req => req.path.endsWith('/PlaybackInfo')), false);
  });
  test(`clicking an episode starts playback and retains the grid on return in the ${native ? 'installed app' : 'browser'}`, async () => {
    if (native) await mockAvplay(); episodeChain();
    await login(true, native ? openPackagedLogin : openLogin);
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    const cards = page.locator('.episode-list .card'); await cards.first().waitFor();
    await page.evaluate(() => { window.activationGrid = document.querySelector('.episode-list .cards'); });
    await cards.last().click();
    assert.equal((await waitStarts(1)).body.ItemId, 'episode-2');
    assert.equal(await page.locator('#player').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.activationGrid === document.querySelector('.episode-list .cards')), true);
    assert.equal(await cards.last().evaluate(node => node === document.activeElement), true);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}
for (const native of [false, true]) {
  test(`stopping mid-episode updates retained progress in the ${native ? 'installed app' : 'browser'}`, async () => {
    if (native) await mockAvplay(); episodeChain();
    await login(true, native ? openPackagedLogin : openLogin);
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    const card = page.locator('.episode-list').getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true });
    await card.waitFor();
    await card.evaluate(node => { window.progressCard = node; window.progressGrid = node.parentNode; });
    await card.press('Enter'); await waitStarts(1);
    await page.evaluate(native => {
      if (native) { window.__avplay.time = 42000; window.__avplay.listener.oncurrentplaytime(42000); }
      else { document.getElementById('video').currentTime = 42; }
    }, native);
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
    const percentage = await card.locator('.progress').evaluate(node => parseFloat(node.style.width));
    assert.ok(Math.abs(percentage - 42 / 180 * 100) < 0.001, 'the retained card reflects the stopped position');
    assert.equal(await card.locator('.watched-badge').count(), 0);
    assert.equal(await card.evaluate(node => node === window.progressCard && node.parentNode === window.progressGrid), true);
    await page.goForward();
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(2);
    await page.evaluate(native => {
      if (native) { window.__avplay.time = 0; window.__avplay.listener.oncurrentplaytime(0); }
      else { document.getElementById('video').currentTime = 0; }
    }, native);
    await page.keyboard.press('Escape');
    assert.equal(await card.locator('.progress').count(), 0, 'stopping after starting over clears old progress');
    assert.equal(fixture.requests.some(req => req.path === '/UserPlayedItems/episode-1'), false);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
  test(`cancelled season grids can be collected before leaving the ${native ? 'installed app' : 'browser'} title`, async () => {
    if (native) await mockAvplay(); episodeChain();
    await login(true, native ? openPackagedLogin : openLogin);
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    await page.locator('.episode-list .card').first().waitFor();
    await page.evaluate(() => { window.oldGridRefs = []; });
    for (const season of ['Season 1', 'Season 2', 'All', 'Season 2', 'Season 1', 'All']) {
      await page.evaluate(() => { window.oldGridRefs.push(new WeakRef(document.querySelector('.episode-list .cards'))); });
      await page.getByRole('button', { name: season, exact: true }).click();
      await page.waitForFunction(() => {
        const grid = document.querySelector('.episode-list .cards');
        return grid && grid !== window.oldGridRefs.at(-1).deref() && !document.querySelector('.episode-list[aria-busy="true"]');
      });
    }
    // This uses the suite's own headless browser, not the user's browser.
    const devtools = await context.newCDPSession(page);
    async function assertGridsReleased() {
      // Let Chromium paint the replacement before checking the detached grid.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await devtools.send('HeapProfiler.collectGarbage');
      assert.equal(await page.evaluate(() => window.oldGridRefs.filter(ref => ref.deref()).length), 0);
    }
    await assertGridsReleased();
    // The player's return-focus target must not keep the last grid alive after Stop.
    await page.locator('.episode-list .card').first().click(); await waitStarts(1);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.oldGridRefs.push(new WeakRef(document.querySelector('.episode-list .cards'))); });
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
    await assertGridsReleased();
    await devtools.detach();
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}
for (const native of [false, true]) {
  for (const save of ['confirmed', 'delayed', 'retry']) {
    test(`completion updates retained episode badges after a ${save} save in the ${native ? 'installed app' : 'browser'}`, async () => {
      if (native) await mockAvplay(); episodeChain();
      let release, signalSave;
      const saveStarted = new Promise(resolve => { signalSave = resolve; });
      if (save === 'delayed') {
        await page.route('**/UserPlayedItems/episode-1?**', async route => {
          await new Promise(resolve => { release = resolve; signalSave(); });
          await route.continue();
        });
      }
      fixture.failWatched = save === 'retry';
      await login(true, native ? openPackagedLogin : openLogin);
      await page.getByRole('button', { name: series.Name, exact: true }).click();
      const card = page.locator('.episode-list').getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true });
      await card.waitFor();
      await card.evaluate(node => { window.completedCard = node; window.completedGrid = node.parentNode; });
      await card.press('Enter'); await waitStarts(1);
      await finishEpisodeFixture(native);
      if (save === 'retry') {
        await page.getByRole('alert').filter({ hasText: 'Could not save watched status.' }).waitFor();
        assert.equal(await card.locator('.watched-badge').count(), 0);
        fixture.failWatched = false;
        await page.getByRole('button', { name: 'Try again', exact: true }).click();
      }
      if (save !== 'delayed') { await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor(); }
      else {
        await saveStarted;
        await page.waitForFunction(() => document.getElementById('player-actions').hidden);
        assert.equal(await card.locator('.watched-badge').count(), 0);
      }
      await page.keyboard.press('Escape'); // Stop the completion screen.
      await page.keyboard.press('Escape'); // Return to the retained series list.
      await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
      if (save === 'delayed') {
        assert.equal(typeof release, 'function'); release();
      }
      await page.getByRole('button', { name: 'Next up: S2 E1 · Another Beginning', exact: true }).waitFor();
      assert.equal(fixture.watched['episode-1'], true);
      assert.equal(await card.locator('.watched-badge').count(), 1);
      assert.equal(await card.locator('.progress').count(), 0);
      assert.equal(await card.evaluate(node => node === window.completedCard && node.parentNode === window.completedGrid), true);
      assert.deepEqual(fixture.pageErrors || [], []);
    });
  }
}

test('unavailable fullscreen leaves playback running with a readable explanation', async () => {
  await login(); await detail(); await page.getByRole('button', {name: 'Resume at 0:12', exact: true}).click(); await waitStarts(1);
  await page.evaluate(() => {
    for (const node of [document.getElementById('player'), document.getElementById('video')]) {
      for (const key of ['requestFullscreen','webkitRequestFullscreen','webkitRequestFullScreen','mozRequestFullScreen','msRequestFullscreen','webkitEnterFullscreen','webkitEnterFullScreen']) {
        Object.defineProperty(node, key, {configurable: true, value: undefined});
      }
    }
  });
  await page.getByRole('button', {name: 'Full screen', exact: true}).click();
  assert.match(await page.locator('#notice').textContent(), /cannot hide its toolbar/);
  assert.equal(await page.locator('#video').evaluate(v => v.paused), false);
  assert.equal(await page.locator('#player').isVisible(), true);
});

test('a rejected fullscreen request cannot open a native fallback after Stop', async () => {
  await login(); await detail(); await page.getByRole('button', {name: 'Resume at 0:12', exact: true}).click(); await waitStarts(1);
  await mockFullscreen('video-old');
  await page.evaluate(() => {
    Object.defineProperty(document.getElementById('player'), 'requestFullscreen', {configurable: true, value: () => new Promise((resolve, reject) => {window.__rejectFullscreen = reject;})});
  });
  await page.getByRole('button', {name: 'Full screen', exact: true}).click();
  await page.getByRole('button', {name: 'Stop', exact: true}).click();
  await page.evaluate(() => window.__rejectFullscreen(new Error('late denial')));
  assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.deepEqual(fixture.pageErrors || [], []);
});

test('legacy fullscreen error events retry native video fullscreen', async () => {
  await login(); await detail(); await page.getByRole('button', {name: 'Resume at 0:12', exact: true}).click(); await waitStarts(1);
  await mockFullscreen('video-old');
  await page.evaluate(() => {
    Object.defineProperty(document.getElementById('player'), 'webkitRequestFullScreen', {configurable: true, value: function () {
      setTimeout(() => document.dispatchEvent(new Event('webkitfullscreenerror')), 0);
    }});
  });
  await page.getByRole('button', {name: 'Full screen', exact: true}).click();
  await page.waitForFunction(() => window.__fullscreenFixture.active);
  await page.getByRole('button', {name: 'Stop', exact: true}).click();
  assert.equal(await page.evaluate(() => window.__fullscreenFixture.active), false);
});

for (const viewport of [{width:960,height:540},{width:1280,height:648}]) {
  test(`long series titles and season buttons remain navigable at ${viewport.width}`, async () => {
    fixture.longCollections = true; fixture.seasonCount = 30; fixture.episodeCount = 30;
    await page.setViewportSize(viewport); await login();
    await page.getByRole('button',{name:series.Name,exact:true}).click();
    await page.getByRole('button',{name:'Season 30',exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.getByRole('button',{name:'Season 30',exact:true}).focus();
    assert.ok(await page.evaluate(()=>document.activeElement.getBoundingClientRect().bottom<=innerHeight));
    await page.getByRole('button',{name:'All',exact:true}).click();
    await page.locator('.episode-list .card').first().waitFor();
    await page.screenshot({path:path.join(root,`.context/tv-grid-seasons-${viewport.width}.png`)});
    assert.equal(await page.getByRole('button',{name:'Next page',exact:true}).count(),0);
  });
}
test('the installed Moonfin layout fits TV resolutions and captures an app preview', async () => {
  await mockTizen(); await page.setViewportSize({ width: 1920, height: 1080 }); await login(true, openPackagedLogin);
  await page.getByRole('heading', { name: 'Recently added series', exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('main .card').length >= 10);
  for (const width of [1920, 1280]) {
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 720 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(0, 0, 0)');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('header')).backgroundColor), 'rgb(0, 0, 0)');
    assert.equal(await page.getByRole('button', { name: 'Favorites', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Settings', exact: true }).isVisible(), true);
    if (width === 1920) await page.screenshot({ path: path.join(root, '.context/installed-tv-preview.png'), fullPage: false });
  }
});
test('stopping during an AVPlay resume seek defers native cleanup until the callback', async () => {
  await mockAvplay({ holdSeek: true }); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await page.waitForFunction(() => !!window.__avplay.seekDone);
  await samsungBack();
  assert.equal(await page.evaluate(() => window.__avplay.closed), 0);
  await page.evaluate(() => window.__avplay.seekDone());
  assert.equal(await page.evaluate(() => window.__avplay.closed), 1);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  assert.equal(await page.locator('#player').isVisible(), false);
  assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
  assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
});

test('AVPlay uses a small supported startup buffer and optional tuning failures remain playable', async () => {
  await mockAvplay(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await waitStarts(1);
  assert.deepEqual(await page.evaluate(() => window.__avplay.buffers), {
    PLAYER_BUFFER_FOR_PLAY: { unit: 'PLAYER_BUFFER_SIZE_IN_SECOND', amount: 4 },
    PLAYER_BUFFER_FOR_RESUME: { unit: 'PLAYER_BUFFER_SIZE_IN_SECOND', amount: 4 }
  });
  assert.equal(await page.evaluate(() => window.__avplay.bufferTimeout), 5);
  const negotiation = fixture.requests.find(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST');
  assert.equal(negotiation.body.DeviceProfile.TranscodingProfiles[0].SegmentLength, 2);
  assert.equal(negotiation.body.DeviceProfile.TranscodingProfiles[0].MinSegments, 2);
});
test('older AVPlay implementations can reject buffer tuning without losing playback', async () => {
  await mockAvplay({ rejectBuffering: true }); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await waitStarts(1);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('a hung native preparation falls back after eight seconds without waiting for its late callback', async () => {
  await mockAvplay({ holdPrepare: true });
  await context.addInitScript(() => { window.MediaSource = undefined; window.WebKitMediaSource = undefined; });
  await page.clock.install(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await page.waitForFunction(() => !!window.__avplay.prepared);
  await page.clock.runFor(8100);
  await waitStarts(1);
  const negotiations = fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST');
  assert.equal(negotiations.length, 2);
  assert.equal(negotiations[1].body.AllowVideoStreamCopy, false);
  assert.equal(await page.locator('#video').isVisible(), true);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
  await page.evaluate(() => window.__avplay.prepared());
  assert.equal(await page.evaluate(() => window.__avplay.closed), 1);
  assert.equal(await page.locator('#player').isVisible(), true);
  assert.equal(await page.locator('#video').isVisible(), true);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('accepted native play without an advancing clock cannot suppress automatic startup fallback', async () => {
  await mockAvplay({ holdClock: true });
  await context.addInitScript(() => { window.MediaSource = undefined; window.WebKitMediaSource = undefined; });
  await page.clock.install(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await page.waitForFunction(() => window.__avplay.playing);
  assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
  await page.clock.runFor(8100);
  await page.waitForFunction(() => window.__avplay.opens.length === 2 && window.__avplay.playing);
  assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
  await page.clock.runFor(12100);
  await waitStarts(1);
  assert.equal(await page.locator('#video').isVisible(), true);
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST').length, 3);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('a stable successful fallback is remembered for the same file and tracks across launches', async () => {
  await mockAvplay({ failFirst: true }); await page.clock.install();
  await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await waitStarts(1);
  // A brief play() acceptance is insufficient: require real progress and time.
  assert.equal(await page.evaluate(() => localStorage.getItem('moonfin.tv.stream-strategies.1')), '[]');
  await page.clock.runFor(3100);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(16000));
  const remembered = await page.evaluate(() => JSON.parse(localStorage.getItem('moonfin.tv.stream-strategies.1')));
  assert.equal(remembered.length, 1);
  assert.equal(remembered[0].convert, true);
  assert.equal(remembered[0].html, false);
  assert.equal(JSON.stringify(remembered).includes('fixture-token'), false);
  await samsungBack(); await page.reload();
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/packaged/index.html');
  await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await waitStarts(2);
  let negotiations = fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST');
  assert.equal(negotiations.length, 3);
  assert.equal(negotiations[2].body.AllowVideoStreamCopy, false);
  await samsungBack();
  await showPlaybackOptions(); await page.getByLabel('Streaming quality', { exact: true }).selectOption('4000000');
  await page.getByRole('button', { name: /^Resume at/ }).click(); await waitStarts(3);
  negotiations = fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST');
  assert.equal(negotiations.at(-1).body.AllowVideoStreamCopy, true);
  assert.deepEqual(fixture.pageErrors || [], []);
});
test('Resume at recovers when a previously working conversion is no longer available', async () => {
  await mockAvplay({ failFirst: true }); await page.clock.install();
  await login(true, openPackagedLogin); await detail();
  const resume = page.getByRole('button', { name: 'Resume at 0:12', exact: true });
  await resume.click(); await waitStarts(1);
  await page.clock.runFor(3100);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(16000));
  await samsungBack(); await page.reload(); await detail();
  const attempts = [];
  await page.route('**/Items/movie-1/PlaybackInfo', route => {
    const direct = route.request().postDataJSON().EnableDirectPlay;
    attempts.push(direct);
    return direct ? route.continue() : route.fulfill({ json: { ErrorCode: 'NoCompatibleStream', MediaSources: [] } });
  });
  await resume.click();
  const start = (await waitStarts(2)).body;
  assert.deepEqual(attempts, [false, true]);
  assert.deepEqual([start.PlayMethod, start.PositionTicks], ['DirectPlay', 120000000]);
  assert.equal(await page.locator('.playback-details').count(), 0);
});

for (const outcome of ['success', 'failed negotiation', 'denied']) {
  test('Resume at shares one retry across discovery and negotiation with ' + outcome, async () => {
    fixture.noItemSources = true;
    await mockAvplay(); await login(true, openPackagedLogin); await detail();
    const attempts = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const method = route.request().method();
      attempts.push(method);
      if (outcome === 'denied') return route.fulfill({ status: 403, json: {} });
      if (attempts.length === 1 || (method === 'POST' && outcome === 'failed negotiation')) {
        return route.fulfill({ status: 503, json: {} });
      }
      return route.continue();
    });
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
    if (outcome === 'success') {
      assert.equal((await waitStarts(1)).body.PositionTicks, 120000000);
    } else {
      await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__avplay.opens.length), 0);
    }
    assert.deepEqual(attempts, outcome === 'denied' ? ['GET'] : ['GET', 'GET', 'POST']);
  });
}

for (const outcome of ['success', 'repeated failure', 'Back']) {
  test('Resume at retries a temporary playback setup failure once with ' + outcome, async () => {
    await mockAvplay(); await login(true, openPackagedLogin); await detail();
    await showPlaybackOptions();
    await page.getByLabel('Audio', { exact: true }).selectOption('3');
    await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
    const attempts = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      attempts.push(route.request().postDataJSON());
      return attempts.length > 1 && outcome === 'success' ? route.continue() : route.fulfill({ status: 503, json: {} });
    });
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
    if (outcome === 'Back') {
      await page.locator('#player-state').filter({ hasText: 'Retrying resume' }).waitFor({ timeout: 1500 });
      await samsungBack();
      await page.waitForTimeout(800);
      assert.equal(attempts.length, 1);
      assert.equal(await page.locator('#player').isHidden(), true);
      assert.equal(await page.evaluate(() => window.__avplay.opens.length), 0);
      return;
    }
    if (outcome === 'success') {
      const start = (await waitStarts(1)).body;
      assert.deepEqual([start.PositionTicks, start.AudioStreamIndex, start.SubtitleStreamIndex], [120000000, 3, 2]);
      assert.equal(await page.locator('.playback-details').count(), 0);
    } else {
      await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__avplay.opens.length), 0);
    }
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[1], attempts[0]);
  });
}

test('server negotiation failures do not repeat the same request for each player', async () => {
  await mockAvplay(); await login(true, openPackagedLogin); await detail(); fixture.rejectPlayback = true;
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST').length, 1);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 0);
});

test('an advancing native buffer gets bounded extra startup time but cannot postpone fallback indefinitely', async () => {
  await mockAvplay({ holdPrepare: true });
  await context.addInitScript(() => { window.MediaSource = undefined; window.WebKitMediaSource = undefined; });
  await page.clock.install(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await page.waitForFunction(() => !!window.__avplay.prepared);
  for (let second = 1; second <= 11; second++) {
    await page.clock.runFor(950);
    await page.evaluate(percent => window.__avplay.listener.onbufferingprogress(percent), second * 5);
    await page.clock.runFor(50);
    assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST').length, 1);
  }
  await page.clock.runFor(1100); await waitStarts(1);
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST').length, 2);
});

for (const phase of ['prepare', 'resume seek']) {
  test('pausing during native ' + phase + ' prevents automatic startup fallback until Play', async () => {
    await mockAvplay({ holdPrepare: phase === 'prepare', holdSeek: phase === 'resume seek' });
    await page.clock.install(); await login(true, openPackagedLogin); await detail();
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
    await page.waitForFunction(phase => phase === 'prepare' ? !!window.__avplay.prepared : !!window.__avplay.seekDone, phase);
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 19, bubbles: true, cancelable: true })));
    await page.clock.runFor(8100);
    assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST').length, 1);
    assert.equal(await page.getByRole('button', { name: 'Play', exact: true }).count(), 1);
    await page.evaluate(phase => {
      if (phase === 'prepare') { window.__avplay.prepared(); } else { window.__avplay.seekDone(); }
    }, phase);
    await page.clock.runFor(8100);
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
    assert.equal(await page.evaluate(() => window.__screenSaverCalls.at(-1)), 'ON');
    assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await waitStarts(1);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}

test('resume buffering after preparation reaches 100 percent still receives bounded startup time', async () => {
  await mockAvplay({ holdPrepare: true, holdSeek: true });
  await page.clock.install(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).click();
  await page.waitForFunction(() => !!window.__avplay.prepared);
  await page.evaluate(() => {
    window.__avplay.listener.onbufferingprogress(100);
    window.__avplay.prepared();
    window.__avplay.listener.onbufferingstart();
  });
  for (let second = 1; second <= 9; second++) {
    await page.clock.runFor(950);
    await page.evaluate(percent => window.__avplay.listener.onbufferingprogress(percent), second * 10);
    await page.clock.runFor(50);
    assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST').length, 1);
  }
  await page.evaluate(() => window.__avplay.seekDone());
  await waitStarts(1);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
  assert.deepEqual(fixture.pageErrors || [], []);
});

test('Red theme commits through the TV remote, persists across launches, and can return to Moonfin', async () => {
  // An existing explicit choice must survive the new Red default.
  await context.addInitScript(() => { if (!localStorage.getItem('moonfin.tv.theme')) localStorage.setItem('moonfin.tv.theme', 'moonfin'); });
  await mockTizen(); await page.setViewportSize({ width: 1920, height: 1080 });
  await login(true, openPackagedLogin);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const theme = page.getByLabel('App theme', { exact: true });
  assert.equal(await theme.inputValue(), 'moonfin');
  await theme.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'moonfin');
  await theme.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'red');
  assert.equal(await page.evaluate(() => localStorage.getItem('moonfin.tv.theme')), 'red');
  await page.reload();
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'red');
  assert.equal(await page.locator('.progress').first().evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(229, 9, 20)');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(0, 0, 0)');
  await page.screenshot({ path: path.join(root, '.context/red-tv-preview.png'), fullPage: false });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('App theme', { exact: true }).selectOption('moonfin');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'moonfin');
  await page.reload(); await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'moonfin');
  assert.equal(await page.locator('html').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(0, 0, 0)');
  assert.deepEqual(fixture.pageErrors || [], []);
});

for (const [entry, open] of [['TV browser', openLogin], ['installed TV app', openPackagedLogin]]) {
  const installed = open === openPackagedLogin;
  test(entry + ' defaults to Red with a ' + (installed ? 'black' : 'near-black') + ' background', async () => {
    await mockTizen();
    await login(true, open);
    await page.getByRole('button', { name: 'Movies', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), installed ? 'rgb(0, 0, 0)' : 'rgb(20, 20, 20)');
    assert.equal(await page.locator('.progress').first().evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(229, 9, 20)');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'red');
    await page.waitForFunction(() => document.querySelector('.brand-logo').naturalWidth > 0);
    assert.equal(await page.locator('#header').evaluate(node => getComputedStyle(node).position), 'fixed');
    assert.equal(await page.locator('#header').evaluate(node => getComputedStyle(node).backgroundColor), installed ? 'rgb(0, 0, 0)' : 'rgb(11, 11, 11)');
    assert.equal(await page.getByRole('button', { name: 'Home', exact: true }).getAttribute('aria-current'), 'page');
    await page.getByRole('button', { name: 'Home', exact: true }).focus();
    assert.deepEqual(await page.getByRole('button', { name: 'Home', exact: true }).evaluate(node => ({ foreground: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor })), { foreground: 'rgb(20, 20, 20)', background: 'rgb(255, 255, 255)' });
    if (open === openPackagedLogin) {
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'red');
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      assert.equal(await page.getByLabel('App theme', { exact: true }).inputValue(), 'red');
    }
  });
}

test('the theme editor starts with Red and can restore it after selecting another preset', async () => {
  await page.goto(base + '/Moonfin/Web/theme/index.html');
  const background = page.locator('#hex_c_colors_background'), accent = page.locator('#hex_c_colors_accent');
  assert.equal(await background.inputValue(), '#FF141414');
  assert.equal(await accent.inputValue(), '#FFE50914');
  await page.getByRole('button', { name: 'Moonfin', exact: true }).click();
  assert.equal(await accent.inputValue(), '#FF00A4DC');
  await page.getByRole('button', { name: 'Red', exact: true }).click();
  assert.equal(await background.inputValue(), '#FF141414');
  assert.equal(await accent.inputValue(), '#FFE50914');
  assert.deepEqual(fixture.pageErrors || [], []);
});

for (const entry of ['browser', 'installed']) {
  test(entry + ' Home uses a bounded artwork tint that follows focus and disappears on navigation', async () => {
    if (entry === 'installed') await mockTizen();
    await login(true, entry === 'installed' ? openPackagedLogin : openLogin);
    const image = page.locator('.home-ambient img');
    await image.waitFor({ state: 'visible' });
    let url = new URL(await image.getAttribute('src'));
    assert.equal(url.searchParams.get('maxWidth'), '640');
    assert.equal(url.searchParams.get('quality'), '50');
    assert.equal(url.searchParams.get('ApiKey'), token);
    const layout = await page.locator('.home-ambient').evaluate(node => {
      const rect = node.getBoundingClientRect();
      return { bottom: rect.bottom, height: rect.height, pointer: getComputedStyle(node).pointerEvents };
    });
    assert.ok(layout.height <= 440);
    assert.equal(layout.pointer, 'none');
    assert.equal(await image.evaluate(node => getComputedStyle(node).filter), 'none');
    const fade = await page.locator('.ambient-bottom').evaluate(node => getComputedStyle(node).backgroundImage);
    assert.ok(fade.includes(entry === 'installed' ? 'rgb(0, 0, 0)' : 'rgb(20, 20, 20)'));
    await page.getByRole('heading', { name: 'Recently added series', exact: true }).click();
    const seriesCard = page.getByRole('button', { name: 'The Long Way Home', exact: true });
    await seriesCard.focus();
    await page.waitForFunction(() => {
      const img = document.querySelector('.home-ambient img'); return img && img.src.includes('/Items/series-1/Images/Primary');
    });
    url = new URL(await image.getAttribute('src'));
    assert.ok(url.pathname.includes('/Items/series-1/'));
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    assert.equal(await page.locator('.home-ambient').count(), 0);
    assert.deepEqual(fixture.pageErrors || [], []);
  });
}

test('Home refresh replaces removed episode artwork without moving sidebar focus', async () => {
  await mockTizen();
  fixture.episodeCount = 2;
  await login(true, openPackagedLogin);
  await page.waitForFunction(() => document.querySelectorAll('main .cards').length === 4);
  await page.locator('[data-shelf="Up next"] .card').focus();
  await page.locator('.home-ambient img[src*="/Items/episode-1/"]').waitFor();
  const sidebar = page.locator('#navigation button').first();
  await sidebar.focus();
  await setHomeHidden(true);
  fixture.watched = { [episode.Id]: true };
  await setHomeHidden(false);
  await page.locator('[data-shelf="Up next"] [data-focus-key="episode-2"]').waitFor();
  await page.locator('.home-ambient img[src*="/Items/episode-2/"]').waitFor();
  assert.ok(await sidebar.evaluate(node => node === document.activeElement));
});

test('Home refresh clears the artwork when the last title disappears', async () => {
  await page.route('**/Users/viewer/Items?**', route => route.fulfill({ json: { Items: [] } }));
  await login();
  await page.locator('[data-shelf="Up next"] .card').focus();
  await page.locator('.home-ambient img[src*="/Items/episode-1/"]').waitFor();
  await setHomeHidden(true);
  fixture.watched = { [episode.Id]: true };
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({ json: { Items: [] } }));
  await setHomeHidden(false);
  await page.getByText('No titles are available in your library yet.').waitFor();
  assert.ok(await page.locator('.home-ambient').isHidden());
  assert.equal(await page.locator('.home-ambient img').count(), 0);
});

test('unavailable decorative artwork leaves Home usable without a playback or connection error', async () => {
  await page.route('**/Images/**', route => {
    const url = new URL(route.request().url());
    return url.searchParams.get('maxWidth') === '640' ? route.fulfill({ status: 404, body: '' }) : route.continue();
  });
  await login();
  await page.locator('main .card').first().focus();
  await page.waitForFunction(() => document.querySelector('.home-ambient').hidden);
  assert.equal(await page.getByRole('heading', { name: 'What are we watching?' }).isVisible(), true);
  assert.equal(await page.locator('main .error').count(), 0);
  await detail();
  assert.equal(await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).isVisible(), true);
});

for (const automatic of [false, true]) {
  test(`review fixes: casting preserves queue order for ${automatic ? 'completion' : 'Next and Previous'}`, async () => {
    await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
    await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
    receivers[0].send(JSON.stringify({ MessageType: 'Play', Data: { ItemIds: ['episode-2', episode.Id, movie.Id], StartIndex: 1 } }));
    assert.equal((await waitStarts(1)).body.ItemId, episode.Id);
    await page.waitForFunction(() => !document.getElementById('next-episode').disabled);
    if (automatic) {
      await finishEpisodeFixture(true);
      await page.getByRole('button', { name: 'Play next title', exact: true }).click();
    } else {
      receivers[0].send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'NextTrack' } }));
    }
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    await page.waitForFunction(() => !document.getElementById('previous-episode').disabled);
    assert.equal(await page.locator('#next-episode').isDisabled(), true);
    receivers[0].send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'PreviousTrack' } }));
    assert.equal((await waitStarts(3)).body.ItemId, episode.Id);
    await page.waitForFunction(() => !document.getElementById('previous-episode').disabled);
    await page.locator('#previous-episode').click();
    assert.equal((await waitStarts(4)).body.ItemId, 'episode-2');
  });
}

test('review fixes: delayed title rendering cannot cancel a newer remote Play', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
  let releaseTitle, releasePlay, titleRequested, playRequested;
  const titleStarted = new Promise(resolve => { titleRequested = resolve; });
  const playStarted = new Promise(resolve => { playRequested = resolve; });
  await page.route('**/Users/viewer/Items/series-1?**', async route => {
    await new Promise(resolve => { releaseTitle = resolve; titleRequested(); }); await route.continue();
  });
  await page.route('**/Users/viewer/Items/movie-1?**', async route => {
    await new Promise(resolve => { releasePlay = resolve; playRequested(); }); await route.continue().catch(() => {});
  });
  await page.getByRole('button', { name: series.Name, exact: true }).click(); await titleStarted;
  receivers[0].send(JSON.stringify({ MessageType: 'Play', Data: { ItemIds: [movie.Id] } })); await playStarted;
  releaseTitle(); await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
  releasePlay(); assert.equal((await waitStarts(1)).body.ItemId, movie.Id);
});

for (const item of [movie, episode]) {
  test('changing seasons keeps an incoming ' + item.Type.toLowerCase() + ' cast', async () => {
    await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
    const cards = await seriesCards();
    await waitRequest('/Sessions/Capabilities/Full');
    const [socket] = receivers;
    const url = '**/Users/viewer/Items/' + item.Id + '?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(url, async route => { await gate; await route.continue(); });
    const requested = page.waitForRequest(url);
    sendCast(socket, [item.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    try {
      await requested;
      await page.getByRole('button', { name: 'Season 2', exact: true }).click();
      await cards.filter({ hasText: fixture.episodes[1].Name }).waitFor();
    } finally { release(); }
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks], [item.Id, 200000000]);
  });
}

for (const pending of [false, true]) {
  test(`review fixes: season switching retires ${pending ? 'pending episode selections' : 'old episode actions'}`, async () => {
    episodeChain(); await login();
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    const card = page.locator('.episode-list .card').first(); await card.waitFor();
    let release, started;
    const requested = new Promise(resolve => { started = resolve; });
    if (pending) {
      await page.route('**/Users/viewer/Items/episode-1?**', async route => {
        await new Promise(resolve => { release = resolve; started(); }); await route.continue().catch(() => {});
      });
      await card.click(); await requested;
    } else {
      await page.route('**/Shows/series-1/Episodes?**', async route => {
        await new Promise(resolve => { release = resolve; started(); }); await route.continue();
      });
    }
    await page.getByRole('button', { name: 'Season 2', exact: true }).click();
    if (!pending) {
      await requested; assert.equal(await card.isDisabled(), true);
      await card.evaluate(node => node.click());
    }
    release();
    await page.locator('.episode-list .card').filter({ hasText: 'Another Beginning' }).waitFor();
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(fixture.requests.some(req => req.path.endsWith('/PlaybackInfo')), false);
  });
}

test('review fixes: a failed completion save cannot poison a cached episode', async () => {
  await mockAvplay(); episodeChain(); fixture.failWatched = true;
  await login(true, openPackagedLogin);
  await page.getByRole('button', { name: series.Name, exact: true }).click();
  const card = page.locator('.episode-list .card').first(); await card.click(); await waitStarts(1);
  await finishEpisodeFixture(true);
  await page.getByRole('alert').filter({ hasText: 'Could not save watched status.' }).waitFor();
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
  await card.click(); await waitStarts(2);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Mark watched', exact: true }).waitFor();
  assert.equal(await card.locator('.watched-badge').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).isVisible(), true);
});

test('review fixes: remote Play dismisses exit confirmation and focuses the player', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
  await samsungBack(); await page.getByRole('dialog', { name: 'Exit Moonfin?' }).waitFor();
  receivers[0].send(JSON.stringify({ MessageType: 'Play', Data: { ItemIds: [movie.Id] } }));
  await waitStarts(1);
  assert.equal(await page.getByRole('dialog', { name: 'Exit Moonfin?' }).count(), 0);
  assert.equal(await page.evaluate(() => document.getElementById('player').contains(document.activeElement)), true);
});

test('review fixes: series cards preserve aggregate progress when playback ticks are zero', async () => {
  await page.route('**/Users/viewer/Items?**', async route => {
    if (new URL(route.request().url()).searchParams.get('IncludeItemTypes') === 'Series') {
      await route.fulfill({ json: { Items: [{ ...series, RunTimeTicks: movie.RunTimeTicks, UserData: { PlaybackPositionTicks: 0, PlayedPercentage: 40 } }] } });
    } else await route.continue();
  });
  await login();
  const progress = page.locator('[data-shelf="Recently added series"] .progress');
  await progress.waitFor(); assert.equal(await progress.evaluate(node => node.style.width), '40%');
});

test('review fixes: switching servers closes the previous remote receiver', async () => {
  await mockTizen(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
  const closed = new Promise(resolve => receivers[0].onClose(resolve));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Switch server', exact: true }).click();
  await closed;
  await page.getByRole('heading', { name: 'Your library. Your remote.', exact: true }).waitFor();
});

function sendCast(socket, ids, extra = {}) {
  socket.send(JSON.stringify({ MessageType: 'Play', Data: { ItemIds: ids, ...extra } }));
}
function sendRemote(socket, command) {
  socket.send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: command } }));
}

test('selection fixes: an old autoplay countdown waits for a newer cast selection', async () => {
  await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
  await openEpisode(openPackagedLogin); await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
  await page.clock.install(); await finishEpisodeFixture(true);
  await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
  let release, started; const requested = new Promise(resolve => { started = resolve; });
  await page.route('**/Users/viewer/Items/movie-1?**', async route => {
    await new Promise(resolve => { release = resolve; started(); }); await route.continue().catch(() => {});
  });
  sendCast(receivers[0], [movie.Id]); await requested;
  await page.clock.runFor(7000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  release(); assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

for (const stop of ['Back', 'Stop button']) {
  test(`selection fixes: local ${stop} cancels a pending cast`, async () => {
    await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
    await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
    sendCast(receivers[0], [episode.Id]); await waitStarts(1);
    let release, started; const requested = new Promise(resolve => { started = resolve; });
    await page.route('**/Users/viewer/Items/movie-1?**', async route => {
      await new Promise(resolve => { release = resolve; started(); }); await route.continue().catch(() => {});
    });
    sendCast(receivers[0], [movie.Id]); await requested;
    const cancelled = page.waitForEvent('requestfailed', { predicate: request => request.url().includes('/Items/movie-1?') });
    if (stop === 'Back') await page.keyboard.press('Escape'); else await page.locator('#stop-playback').click();
    await cancelled; release();
    await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
    assert.equal(await page.locator('#player').isVisible(), false);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  });
}

for (const native of [false, true]) {
  test(`selection fixes: ${native ? 'installed' : 'browser'} replay revalidates newly watched progress`, async () => {
    if (native) await mockAvplay(); episodeChain();
    await login(true, native ? openPackagedLogin : openLogin);
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    const card = page.locator('.episode-list .card').first(); await card.click(); await waitStarts(1);
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
    fixture.watched = { [episode.Id]: true };
    await card.click();
    assert.equal((await waitStarts(2)).body.PositionTicks, 0);
    await page.keyboard.press('Escape');
    assert.equal(await card.locator('.watched-badge').count(), 1);
    assert.equal(await card.locator('.progress').count(), 0);
  });
}

for (const previous of [false, true]) {
  const direction = previous ? 'previous' : 'next';
  test('local ' + direction + ' retries a failed episode lookup without restarting playback', async () => {
    await mockAvplay(); episodeChain();
    const receivers = await remoteReceiver();
    const cards = await seriesCards();
    await waitRequest('/Sessions/Capabilities/Full', 'POST');
    const from = previous ? 1 : 0;
    fixture.failNextEpisode = true;
    await cards.nth(from).click(); await waitStarts(1);
    const lookups = () => fixture.requests.filter(req => req.query.AdjacentTo === fixture.episodes[from].Id).length;
    await page.waitForFunction(() => !document.getElementById('next-episode').disabled &&
      !document.getElementById('previous-episode').disabled, null, { timeout: 2000 });
    if (previous) {
      const failed = page.waitForResponse(res => res.url().includes('AdjacentTo=') && res.status() === 503);
      await page.locator('#previous-episode').click();
      await (await failed).finished();
      await page.locator('#notice').filter({ hasText: '503' }).waitFor({ timeout: 2000 });
      assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
      await assertNoStopReport();
    }
    const before = lookups();
    fixture.failNextEpisode = false;
    if (previous) await page.locator('#previous-episode').click();
    else sendRemote(receivers[0], 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, fixture.episodes[1 - from].Id);
    assert.equal(lookups(), before + 1);
    await page.waitForFunction(id => !document.getElementById(id).disabled, (previous ? 'next' : 'previous') + '-episode');
    assert.equal(await page.locator('#' + direction + '-episode').isDisabled(), true);
  });
}

for (const direction of ['previous', 'next']) {
  test(`cast ${direction} retries a transient prefetch failure on demand`, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    let lookups = 0;
    await page.route('**/Users/viewer/Items/episode-1?**', route => {
      if (++lookups === 1) return route.fulfill({ status: 503, json: {} });
      return route.continue();
    });
    const previous = direction === 'previous';
    sendCast(socket, previous ? [episode.Id, movie.Id] : [movie.Id, episode.Id], { StartIndex: previous ? 1 : 0 });
    await waitStarts(1);
    await page.waitForFunction(id => !document.getElementById(id).disabled, direction + '-episode');
    assert.equal(lookups, 1);
    sendRemote(socket, previous ? 'PreviousTrack' : 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
    assert.ok(lookups >= 2);
  });
}

for (const unavailable of ['previous', 'next']) {
  test(`selection fixes: unavailable ${unavailable} queue item leaves the other direction usable`, async () => {
    await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
    await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
    const ids = unavailable === 'previous' ? ['episode-missing', episode.Id, movie.Id] : [movie.Id, episode.Id, 'episode-missing'];
    sendCast(receivers[0], ids, { StartIndex: 1 }); await waitStarts(1);
    const direction = unavailable === 'previous' ? 'next' : 'previous';
    await page.waitForFunction(id => !document.getElementById(id).disabled, direction + '-episode');
    assert.equal(await page.locator('#' + unavailable + '-episode').isDisabled(), true);
    sendRemote(receivers[0], direction === 'next' ? 'NextTrack' : 'PreviousTrack');
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
  });
}

test('selection fixes: a delayed title render preserves playback retry controls', async () => {
  await mockTizen(); episodeChain(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
  let release, started; const requested = new Promise(resolve => { started = resolve; });
  let requests = 0;
  await page.route('**/Users/viewer/Items/episode-1?**', async route => {
    if (++requests === 2) await new Promise(resolve => { release = resolve; started(); });
    await route.continue();
  });
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ status: 503, json: {} }));
  // A prefetched queue neighbor still gets a fresh detail view on transition.
  sendCast(receivers[0], [movie.Id, episode.Id]); await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  sendRemote(receivers[0], 'NextTrack'); await requested;
  const retry = page.getByRole('button', { name: 'Try again', exact: true }); await retry.waitFor();
  await retry.evaluate(node => { window.savedRetry = node; });
  release(); await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
  assert.equal(await retry.isVisible(), true);
  assert.equal(await retry.evaluate(node => node === window.savedRetry && node === document.activeElement), true);
  await page.unroute('**/Items/episode-1/PlaybackInfo');
  await retry.click(); assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

test('selection fixes: cast transitions match audio language in the selected media source', async () => {
  await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
  const streams = (english, french) => [{ Type: 'Audio', Index: english, Language: 'eng' }, { Type: 'Audio', Index: french, Language: 'fra' }];
  fixture.episodes[0] = { ...episode, MediaSources: [
    { Id: 'wrong-source', MediaStreams: streams(3, 1) }, { Id: 'source', MediaStreams: streams(1, 3) }
  ] };
  fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: streams(4, 5) }] };
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full', 'POST');
  sendCast(receivers[0], ['episode-1', 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3 }); await waitStarts(1);
  await page.waitForFunction(() => !document.getElementById('next-episode').disabled);
  sendRemote(receivers[0], 'NextTrack'); await waitStarts(2);
  const negotiation = fixture.requests.filter(req => req.path === '/Items/episode-2/PlaybackInfo' && req.method === 'POST').at(-1);
  assert.equal(negotiation.body.AudioStreamIndex, 5);
});

test('selection fixes: replay keeps history, quality and tracks on the current title', async () => {
  episodeChain(); await openEpisode(openLogin); await showPlaybackOptions();
  await page.getByLabel('Streaming quality', { exact: true }).selectOption('4000000');
  await page.getByLabel('Audio', { exact: true }).selectOption('3');
  await page.getByLabel('Subtitles', { exact: true }).selectOption('2');
  const before = await page.evaluate(() => ({ length: history.length, state: history.state }));
  const card = page.locator('.episode-list .card').first(); await card.click(); await waitStarts(1);
  await page.keyboard.press('Escape'); await card.click(); await waitStarts(2);
  const after = await page.evaluate(() => ({ length: history.length, state: history.state }));
  assert.deepEqual(after, before);
  const negotiation = fixture.requests.filter(req => req.path === '/Items/episode-1/PlaybackInfo' && req.method === 'POST').at(-1);
  assert.equal(negotiation.body.MaxStreamingBitrate, 4000000);
  assert.equal(negotiation.body.AudioStreamIndex, 3); assert.equal(negotiation.body.SubtitleStreamIndex, 2);
});

test('selection fixes: stopping a Home episode returns focus to a usable control', async () => {
  episodeChain(); await login();
  await page.locator('[data-shelf="Up next"] .card').first().click(); await waitStarts(1);
  await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BUTTON');
  assert.equal(await page.evaluate(() => document.getElementById('main').contains(document.activeElement)), true);
  await page.keyboard.press('ArrowRight');
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'brand');
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  await page.locator(`[data-shelf="Up next"] [data-focus-key="${episode.Id}"]:focus`).waitFor();
});

async function seriesCards(open = openPackagedLogin) {
  await login(true, open);
  await page.getByRole('button', { name: series.Name, exact: true }).click();
  const list = page.locator('.episode-list .card');
  await list.first().waitFor();
  return list;
}

test('Back restores the latest stop position when Previous and Next reuse cached episode details', async () => {
  await mockAvplay(); episodeChain();
  const cards = await seriesCards();
  await cards.first().click(); await waitStarts(1); await samsungBack();
  await cards.nth(1).click(); await waitStarts(2);
  await page.locator('#previous-episode').click(); await waitStarts(3);
  await page.locator('.detail-hero h1').filter({ hasText: episode.Name }).waitFor();
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(77000));
  const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
  await page.locator('#next-episode').click(); await waitStarts(4);
  const report = (await stopped).request().postDataJSON();
  assert.deepEqual([report.ItemId, report.PositionTicks], [episode.Id, 770000000]);
  fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: report.PositionTicks } };
  await page.locator('.detail-hero h1').filter({ hasText: 'Another Beginning' }).waitFor();
  await samsungBack(); await samsungBack();
  await page.locator('.detail-hero h1').filter({ hasText: episode.Name }).waitFor();
  const resume = page.locator('.play-actions .primary');
  assert.equal(await resume.textContent(), 'Resume at 1:17');
  await resume.click();
  assert.equal((await waitStarts(5)).body.PositionTicks, report.PositionTicks);
});

test('a previously watched episode resumes an in-progress rewatch', async () => {
  fixture.episodes = [{ ...episode, UserData: { Played: true, PlaybackPositionTicks: 600000000 } }];
  const cards = await seriesCards(openLogin);
  await cards.first().click();
  assert.equal((await waitStarts(1)).body.PositionTicks, 600000000);
});

test('browser history Back cancels a pending selection within the retained episode grid', async () => {
  episodeChain();
  const cards = await seriesCards(openLogin);
  await cards.first().click(); await waitStarts(1); await page.keyboard.press('Escape');
  fixture.holdEpisodeDetail = 'episode-2';
  await cards.last().click(); await waitRequest('/Users/viewer/Items/episode-2');
  const aborted = page.waitForEvent('requestfailed', { predicate: req => req.url().includes('/Items/episode-2?') });
  await page.goBack(); await aborted; fixture.episodeDetailResponse();
  await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
  assert.equal(await page.locator('#player').isVisible(), false);
});

for (const [origin, command] of [['cast queue', 'NextTrack'], ['episode grid', 'NextTrack'], ['episode grid', 'PreviousTrack']]) {
  test('a failed initial title lookup keeps ' + command + ' and Seek from the ' + origin, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const cast = origin === 'cast queue';
    const from = command === 'PreviousTrack' ? 1 : 0;
    if (!cast) await page.getByRole('button', { name: series.Name, exact: true }).click();
    const path = '**/Users/viewer/Items/' + fixture.episodes[from].Id + '?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => { await gate; await route.fulfill({ status: 503, json: {} }); });
    const requested = page.waitForRequest(path);
    if (cast) sendCast(socket, [episode.Id, movie.Id, 'episode-2'], { StartPositionTicks: 200000000 });
    else await page.locator('.episode-list .card').nth(from).click();
    await requested;
    try {
      sendRemote(socket, command); remoteSeek(socket, 45); await flushRemote(socket);
    } finally { release(); }
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks], [cast ? movie.Id : fixture.episodes[1 - from].Id, 450000000]);
    if (cast) {
      sendRemote(socket, 'NextTrack');
      assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    }
  });
}

for (const previous of [false, true]) {
  const command = previous ? 'PreviousTrack' : 'NextTrack';
  test('two startup ' + command + ' presses skip a deleted intermediate title after a failed cast', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const ids = [movie.Id, 'episode-missing', episode.Id, 'episode-2'];
    const first = '**/Users/viewer/Items/movie-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(first, async route => { await gate; await route.fulfill({ status: 503, json: {} }); }, { times: 1 });
    const lookup = page.waitForRequest(first);
    sendCast(socket, previous ? ids.reverse() : ids, { StartIndex: previous ? 3 : 0 });
    await lookup;
    try {
      sendRemote(socket, command); sendRemote(socket, command);
      sendRemote(socket, 'Pause'); remoteSeek(socket, 74); await flushRemote(socket);
    } finally { release(); }
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], ['episode-2', true, 740000000]);
    assert.equal(fixture.requests.some(req => req.path === '/Items/episode-1/PlaybackInfo' && req.method === 'POST'), false);
    sendRemote(socket, previous ? 'NextTrack' : 'PreviousTrack');
    assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
  });

  for (const removed of [1, 2]) {
    test('startup ' + command + ' keeps the last playable title after ' + (removed === 1 ? 'one deletion' : 'two deletions'), async () => {
      await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
      const ids = [movie.Id, episode.Id, 'episode-missing'];
      if (removed === 2) ids.push('episode-gone');
      const first = '**/Users/viewer/Items/movie-1?**';
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      await page.route(first, async route => { await gate; await route.fulfill({ status: 503, json: {} }); }, { times: 1 });
      const lookup = page.waitForRequest(first);
      sendCast(socket, previous ? ids.reverse() : ids, { StartIndex: previous ? ids.length - 1 : 0 });
      await lookup;
      try {
        sendRemote(socket, command); sendRemote(socket, command);
        sendRemote(socket, 'Pause'); remoteSeek(socket, 72); await flushRemote(socket);
      } finally { release(); }
      const start = (await waitStarts(1)).body;
      assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], [episode.Id, true, 720000000]);
      sendRemote(socket, previous ? 'NextTrack' : 'PreviousTrack');
      assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    });
  }

  test('initial cast ' + command + ' keeps Pause and Seek across consecutive deleted titles', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const ids = ['episode-missing', 'episode-gone', movie.Id];
    const first = '**/Users/viewer/Items/episode-missing?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(first, async route => { await gate; await route.fulfill({ status: 404, json: {} }); });
    const lookup = page.waitForRequest(first);
    sendCast(socket, previous ? ids.reverse() : ids, { StartIndex: previous ? 2 : 0 });
    await lookup;
    try {
      sendRemote(socket, command); sendRemote(socket, 'Pause'); remoteSeek(socket, 72);
      await flushRemote(socket);
    } finally { release(); }
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], [movie.Id, true, 720000000]);
  });
}

for (const [action, seconds, paused] of [
  ['Pause during lookup', 90, true],
  ['Pause during negotiation', 90, true],
  ['Pause then Play', 90, false],
  ['seek to zero then Pause', 0, true],
  ['no pause', 0, false],
]) {
  test('skipping an unavailable cast starts the destination at ' + seconds + 's with ' + action, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: 900000000 } };
    const negotiating = action === 'Pause during negotiation';
    if (negotiating) fixture.holdPlayback = true;
    else fixture.holdEpisodeDetail = episode.Id;
    const path = '**/Users/viewer/Items/missing?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => { await gate; await route.fulfill({ status: 404, json: {} }); });
    const lookup = page.waitForRequest(path);
    sendCast(socket, ['missing', episode.Id]); await lookup;
    try {
      sendRemote(socket, 'NextTrack'); await flushRemote(socket, 'Skip queued');
    } finally { release(); }
    if (negotiating) await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
    else await waitRequest('/Users/viewer/Items/episode-1');
    if (action === 'seek to zero then Pause') remoteSeek(socket, 0);
    if (action !== 'no pause') sendRemote(socket, 'Pause');
    if (action === 'Pause then Play') sendRemote(socket, 'Unpause');
    await flushRemote(socket);
    if (negotiating) { fixture.holdPlayback = false; fixture.playbackResponse(); }
    else { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks, start.IsPaused], [episode.Id, seconds * 10000000, paused]);
  });
}

for (const ids of [[episode.Id], [episode.Id, 'episode-2']]) {
  test('an audio edit during initial cast lookup keeps Next and Seek on failure with ' + (ids.length === 1 ? 'one ID' : 'an expanded queue'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 120000000, SubtitleStreamIndex: 2 });
    await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, 'NextTrack'); remoteSeek(socket, 84); await flushRemote(socket);
    fixture.holdEpisodeDetail = null;
    fixture.episodes = [];
    sendCast(socket, ids, { StartPositionTicks: 120000000, AudioStreamIndex: 3 });
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks], [movie.Id, 840000000]);
  });
}

test('a subtitle edit during initial cast lookup carries both languages into a fast skip', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const streams = [{ Type: 'Audio', Index: 3, Language: 'fre' }, { Type: 'Subtitle', Index: 2, Language: 'en' }];
  fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: streams }] }));
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 120000000, AudioStreamIndex: 3 });
  await waitRequest('/Users/viewer/Items/episode-1');
  fixture.holdEpisodeDetail = null;
  fixture.holdPlayback = true;
  sendCast(socket, [episode.Id], { StartPositionTicks: 120000000, SubtitleStreamIndex: 2 });
  await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
  fixture.holdPlayback = false;
  sendRemote(socket, 'NextTrack');
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.ItemId, start.AudioStreamIndex, start.SubtitleStreamIndex], ['episode-2', 3, 2]);
});

test('Previous restores the requested cut after skipping a transient lookup failure', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.noItemSources = true;
  await mockPlaybackVersions(movie.Id);
  const path = '**/Users/viewer/Items/movie-1?**';
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => { await gate; await route.fulfill({ status: 503, json: {} }); }, { times: 1 });
  const requested = page.waitForRequest(path);
  sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'extended', StartPositionTicks: 1500000000 });
  await requested;
  try {
    sendRemote(socket, 'NextTrack'); await flushRemote(socket);
  } finally { release(); }
  assert.equal((await waitStarts(1)).body.ItemId, episode.Id);
  await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
  sendRemote(socket, 'PreviousTrack');
  const back = (await waitStarts(2)).body;
  assert.deepEqual([back.ItemId, back.MediaSourceId], [movie.Id, 'extended']);
});

for (const available of [true, false]) {
  test('failed local episode startup with Next pending ' + (available ? 'advances to the destination' : 'offers retry if there is no destination'), async () => {
    await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
    if (!available) fixture.episodes = [episode];
    const cards = await seriesCards();
    await waitRequest('/Sessions/Capabilities/Full');
    fixture.holdNextEpisode = true;
    const path = '**/Items/episode-1/PlaybackInfo';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => { await gate; await route.fulfill({ status: 503, json: {} }); });
    const requested = page.waitForRequest(path);
    await cards.first().click(); await requested;
    await waitRequest('/Shows/series-1/Episodes', 'GET', req => req.query.AdjacentTo === episode.Id);
    sendRemote(receivers[0], 'NextTrack'); remoteSeek(receivers[0], 45); await flushRemote(receivers[0]);
    release();
    await page.waitForFunction(() => document.querySelector('.playback-details') ||
      document.getElementById('player-state').textContent.includes('Loading queued title'));
    fixture.holdNextEpisode = false;
    fixture.nextEpisodeResponses.forEach(respond => respond());
    if (available) {
      const start = (await waitStarts(1)).body;
      assert.deepEqual([start.ItemId, start.PositionTicks], ['episode-2', 450000000]);
      assert.equal(await page.locator('.playback-details').count(), 0);
    } else {
      await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
      assert.equal(await page.locator('#player').isVisible(), false);
    }
  });
}

for (const [command, from, seek] of [['NextTrack', 0, 0], ['PreviousTrack', 1, 45]]) {
  test('remote ' + command + ' during episode card lookup reaches the adjacent episode', async () => {
    await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
    const cards = await seriesCards();
    await waitRequest('/Sessions/Capabilities/Full');
    const [socket] = receivers;
    const destination = fixture.episodes[1 - from].Id;
    fixture.holdEpisodeDetail = fixture.episodes[from].Id;
    await cards.nth(from).click();
    await waitRequest('/Users/viewer/Items/' + fixture.holdEpisodeDetail);
    try {
      sendRemote(socket, command);
      if (seek) remoteSeek(socket, seek);
      await flushRemote(socket);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const start = await waitRequest('/Sessions/Playing', 'POST', req => req.body.ItemId === destination);
    assert.equal(start.body.PositionTicks, seek * 10000000);
  });
}

for (const phone of [false, true]) {
  test((phone ? 'Phone' : 'TV') + ' Pause during episode card lookup holds playback until Play', async () => {
    await mockAvplay(); episodeChain();
    const receivers = phone && await remoteReceiver();
    const cards = await seriesCards();
    if (phone) await waitRequest('/Sessions/Capabilities/Full');
    fixture.holdEpisodeDetail = episode.Id;
    await cards.first().click(); await waitRequest('/Users/viewer/Items/episode-1');
    if (phone) {
      sendRemote(receivers[0], 'Pause'); await flushRemote(receivers[0]);
    } else {
      await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 19, cancelable: true })));
    }
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    await page.waitForFunction(() => window.__avplay.opens.length && !window.__avplay.busy);
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 415, cancelable: true })));
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.ItemId, start.IsPaused], [episode.Id, false]);
  });
}

test('hiding the installed app without WebSocket cancels an episode lookup', async () => {
  await mockAvplay(); episodeChain();
  await context.addInitScript(() => { window.WebSocket = undefined; });
  const cards = await seriesCards();
  fixture.holdEpisodeDetail = episode.Id;
  await cards.first().click(); await waitRequest('/Users/viewer/Items/episode-1');
  const aborted = page.waitForEvent('requestfailed', { predicate: req => req.url().includes('/Items/episode-1?') });
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await aborted; fixture.episodeDetailResponse();
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 0);
});

test('hardware Stop cancels the initial cast lookup before the player opens', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(receivers[0], [episode.Id]); await waitRequest('/Users/viewer/Items/episode-1');
  const aborted = page.waitForEvent('requestfailed', { predicate: req => req.url().includes('/Items/episode-1?') });
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 413, cancelable: true })));
  await aborted; fixture.episodeDetailResponse();
  assert.equal(await page.locator('#player').isVisible(), false);
  fixture.holdEpisodeDetail = null;
  sendCast(receivers[0], [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: 0 });
  await flushRemote(receivers[0]);
  sendCast(receivers[0], [movie.Id], { MediaSourceId: 'source' });
  assert.equal((await waitStarts(1)).body.ItemId, movie.Id);
  assert.equal(fixture.requests.filter(req => req.path === '/Users/viewer/Items/episode-1').length, 1);
});

test('casting the open title closes Audio and clears tracks scoped to a different source', async () => {
  await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
  fixture.episodes[0] = { ...episode, MediaSources: [
    { Id: 'other', MediaStreams: [{ Type: 'Audio', Index: 7 }, { Type: 'Subtitle', Index: 8 }] }, ...episode.MediaSources
  ] };
  await openEpisode(openPackagedLogin); await showPlaybackOptions();
  const audio = page.getByLabel('Audio', { exact: true });
  await audio.selectOption('7'); await page.getByLabel('Subtitles', { exact: true }).selectOption('8');
  await audio.press('Enter'); await page.getByRole('dialog', { name: 'Audio' }).waitFor();
  sendCast(receivers[0], [episode.Id], { MediaSourceId: 'source' }); await waitStarts(1);
  const { body } = await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
  assert.equal(body.MediaSourceId, 'source'); assert.equal(body.AudioStreamIndex, undefined);
  assert.equal(body.SubtitleStreamIndex, -1);
  assert.equal(await page.getByRole('dialog', { name: 'Audio' }).count(), 0);
  assert.equal(await page.evaluate(() => document.getElementById('player').contains(document.activeElement)), true);
  await samsungBack(); assert.equal(await page.locator('#player').isVisible(), false);
});

test('a newer cast survives automatic AVPlay recovery', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  sendCast(receivers[0], [movie.Id]); await waitStarts(1);
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(receivers[0], [episode.Id]); await waitRequest('/Users/viewer/Items/episode-1');
  await page.evaluate(() => window.__avplay.listener.onerror());
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  assert.equal((await waitStarts(3)).body.ItemId, episode.Id);
});

for (const casting of [false, true]) {
  test('a late manual Mark watched refreshes Home ' + (casting ? 'during a new cast lookup' : 'before Up next plays'), async () => {
    await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const path = '**/UserPlayedItems/episode-1?**';
    await page.route(path, async route => { await gate; await route.continue(); });
    await openEpisode(openPackagedLogin);
    const saving = page.waitForRequest(path);
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click(); await saving;
    await page.locator('#navigation').getByRole('button', { name: 'Home', exact: true }).click();
    const old = page.locator('[data-shelf="Continue watching"] [data-focus-key="episode-1"]');
    const next = page.locator('[data-shelf="Up next"] .card').first();
    await old.waitFor(); await next.waitFor();
    const cursor = page.locator('[data-shelf="Recently added movies"] .card').nth(3);
    await cursor.focus();
    if (casting) {
      fixture.holdEpisodeDetail = episode.Id;
      const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
      sendCast(receivers[0], [episode.Id], { StartPositionTicks: 400000000 }); await lookup;
    }
    release();
    await page.locator('[data-shelf="Up next"] [data-focus-key="episode-2"]').waitFor();
    await page.locator('[data-shelf="Recently added movies"] .card:focus').waitFor();
    assert.equal(await cursor.evaluate(node => node === document.activeElement), true);
    assert.equal(await old.count(), 0);
    if (casting) {
      fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
      const start = (await waitStarts(1)).body;
      assert.deepEqual([start.ItemId, start.PositionTicks], [episode.Id, 400000000]);
    } else {
      await next.click();
      assert.equal((await waitStarts(1)).body.ItemId, 'episode-2');
    }
  });
}

test('a delayed Mark watched updates Next up after Back without replacing the series grid', async () => {
  await mockTizen(); episodeChain(); await openEpisode(openPackagedLogin);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/UserPlayedItems/episode-1?**', async route => { await gate; await route.continue(); });
  const saving = page.waitForRequest('**/UserPlayedItems/episode-1?**');
  const card = page.locator('.episode-list .card').first();
  try {
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
    await saving; await samsungBack();
    await page.getByRole('button', { name: /^Next up: S1 E1/ }).waitFor();
    await card.focus();
  } finally { release(); }
  await page.getByRole('button', { name: /^Next up: S2 E1/ }).waitFor();
  assert.equal(await card.evaluate(node => node === document.activeElement), true);
  assert.equal(await card.locator('.watched-badge').count(), 1);
});

test('a delayed watched save refreshes Home without cancelling a newer cast', async () => {
  await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/UserPlayedItems/episode-1?**', async route => { await gate; await route.continue(); });
  await page.locator('[data-shelf="Up next"] .card').first().click(); await waitStarts(1);
  const saving = page.waitForRequest('**/UserPlayedItems/episode-1?**');
  await finishEpisodeFixture(true); await saving; await samsungBack(); await samsungBack();
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  fixture.holdEpisodeDetail = 'episode-2';
  sendCast(receivers[0], ['episode-2']); await waitRequest('/Users/viewer/Items/episode-2');
  release(); await page.locator('[data-shelf="Up next"] .card').filter({ hasText: 'Another Beginning' }).waitFor();
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
});

test('a paused HTML cast at zero reports and enables seeking with metadata alone', async () => {
  await mockTizen(); const [socket] = await castFromHome();
  await page.evaluate(() => {
    const video = document.getElementById('video');
    video.load = function () {
      if (this.src) setTimeout(() => this.dispatchEvent(new Event('loadedmetadata')), 0);
    };
  });
  fixture.holdPlayback = true;
  sendCast(socket, [movie.Id], { StartPositionTicks: 0 });
  await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.playbackResponse();
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.IsPaused, start.PositionTicks], [true, 0]);
  assert.equal(await page.locator('#timeline').getAttribute('aria-disabled'), 'false');
  assert.equal(await page.locator('#player-state').textContent(), '');
  remoteSeek(socket, 45); await flushRemote(socket, 'Seek received');
  await waitRequest('/Sessions/Playing/Progress', 'POST', req => req.body.IsPaused && req.body.PositionTicks === 450000000);
  await page.evaluate(() => document.getElementById('video').dispatchEvent(new Event('canplay')));
  sendRemote(socket, 'Unpause');
  await waitRequest('/Sessions/Playing/Progress', 'POST', req => !req.body.IsPaused);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
});

test('HTML Pause after metadata but before playing reports once and enables seeking', async () => {
  await mockTizen(); const [socket] = await castFromHome();
  await page.evaluate(() => {
    const video = document.getElementById('video');
    Object.defineProperty(video, 'readyState', { get() { return this.__metadata ? 1 : 0; } });
    video.load = function () {
      if (this.src) setTimeout(() => {
        this.__metadata = true;
        this.dispatchEvent(new Event('loadedmetadata'));
      }, 0);
    };
    video.play = function () { this.__paused = false; };
  });
  sendCast(socket, [movie.Id], { StartPositionTicks: 0 });
  await page.waitForFunction(() => document.getElementById('video').readyState === 1);
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  assert.equal(await page.locator('#timeline').getAttribute('aria-disabled'), 'false');
  assert.equal((await waitStarts(1)).body.IsPaused, true);
  remoteSeek(socket, 45);
  await waitRequest('/Sessions/Playing/Progress', 'POST', req => req.body.IsPaused && req.body.PositionTicks === 450000000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
});

test('remote Pause during negotiation starts paused and Unpause resumes', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  fixture.holdPlayback = true;
  sendCast(receivers[0], [episode.Id]); await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
  sendRemote(receivers[0], 'Pause');
  await page.waitForFunction(() => document.querySelector('#toggle-play').textContent === 'Play');
  fixture.playbackResponse();
  assert.equal((await waitStarts(1)).body.IsPaused, true);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  sendRemote(receivers[0], 'Unpause'); await page.waitForFunction(() => window.__avplay.playing);
});

test('remote NextTrack advances the completed episode to a movie with no episode numbering', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  await page.evaluate(() => localStorage.setItem('moonfin.tv.autoplay-next', 'false'));
  sendCast(receivers[0], [episode.Id, movie.Id]); await waitStarts(1); await finishEpisodeFixture(true);
  await page.getByRole('button', { name: 'Play next title', exact: true }).waitFor();
  assert.equal(await page.locator('.episode-transition h3').textContent(), 'Up next: ' + movie.Name);
  sendRemote(receivers[0], 'NextTrack'); assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
  assert.equal(await page.locator('#previous-episode').textContent(), 'Previous');
  await finishEpisodeFixture(true); await page.locator('#player').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#notice').textContent(), 'Finished playing.');
});

test('watched controls and cached details agree after revalidation, manual changes and history navigation', async () => {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  await cards.first().click(); await waitStarts(1); await samsungBack();
  fixture.watched = { [episode.Id]: true };
  await cards.first().click(); await waitStarts(2); await samsungBack();
  await page.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
  await waitRequest('/UserPlayedItems/episode-1', 'DELETE');
  await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
  await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
  await samsungBack(); await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
  await page.goForward(); await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
  assert.equal(await page.locator('.item-actions button').textContent(), 'Mark unwatched');
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Play');
  assert.equal(await cards.first().locator('.watched-badge').count(), 1);
});

test('a delayed episode grid preserves completion confirmed after the request started', async () => {
  await mockAvplay(); episodeChain(); await login(true, openPackagedLogin);
  let release, captured;
  const held = new Promise(resolve => { captured = resolve; });
  await page.route('**/Shows/series-1/Episodes?**', async route => {
    if (new URL(route.request().url()).searchParams.has('AdjacentTo')) return route.continue();
    const response = await route.fetch();
    await new Promise(resolve => { release = resolve; captured(); });
    await route.fulfill({ response });
  });
  await page.locator('[data-shelf="Up next"] .card').first().click(); await waitStarts(1); await held;
  await finishEpisodeFixture(true); await page.getByRole('button', { name: 'Play next episode' }).waitFor();
  await samsungBack(); release();
  const first = page.locator('.episode-list .card').first(); await first.waitFor();
  assert.equal(await first.locator('.watched-badge').count(), 1);
  assert.equal(await first.locator('.progress').count(), 0);
  assert.equal(await page.locator('.item-actions button').textContent(), 'Mark unwatched');
});

test('returning to the retained series removes the failed episode retry controls', async () => {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  fixture.rejectPlayback = true;
  await cards.first().click(); await page.locator('.playback-details').waitFor(); await samsungBack();
  await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
  assert.equal(await page.locator('.playback-details').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Try again' }).count(), 0);
});

// Commands on one socket arrive in order. The notice confirms the TV processed
// the preceding command before the test releases an outstanding request.
async function flushRemote(socket, message = 'Commands received') {
  socket.send(JSON.stringify({ MessageType: 'GeneralCommand', Data: { Name: 'DisplayMessage', Arguments: { Text: message } } }));
  await page.locator('#notice').filter({ hasText: message }).waitFor();
}

test('remote Pause during the initial cast lookup starts the requested title paused', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(receivers[0], [episode.Id]); await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(receivers[0], 'Pause'); await flushRemote(receivers[0]);
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  assert.equal((await waitStarts(1)).body.IsPaused, true);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  await page.locator('#toggle-play').click();
  await page.waitForFunction(() => window.__avplay.playing);
});

test('local Play resumes AVPlay paused remotely before the first clock update', async () => {
  await mockAvplay({ holdClock: true }); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  sendCast(receivers[0], [movie.Id], { StartPositionTicks: 0 });
  await page.waitForFunction(() => window.__avplay.playing);
  sendRemote(receivers[0], 'Pause'); await page.waitForFunction(() => !window.__avplay.playing);
  assert.equal((await waitStarts(1)).body.IsPaused, true);
  assert.equal(await page.locator('#timeline').getAttribute('aria-disabled'), 'false');
  receivers[0].send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'Seek', SeekPositionTicks: 900000000 } }));
  await page.waitForFunction(() => window.__avplay.time === 90000);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  await page.locator('#toggle-play').click();
  await page.waitForFunction(() => window.__avplay.playing);
  const resumed = page.waitForRequest(req => req.url().endsWith('/Sessions/Playing/Progress') && !req.postDataJSON().IsPaused);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(91000));
  await resumed; await samsungBack();
  assert.equal((await waitRequest('/Sessions/Playing/Stopped')).body.PositionTicks, 910000000);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
});

for (const count of [1, 3]) {
  test('completed queue closes normally after ' + count + ' deleted final entries', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const deleted = Array.from({ length: count }, (_, i) => 'episode-gone-' + i);
    sendCast(socket, [movie.Id, ...deleted]); await waitStarts(1);
    await finishEpisodeFixture(true);
    await page.locator('#notice').filter({ hasText: 'Finished playing.' }).waitFor({ timeout: 2500 });
    assert.equal(await page.locator('#player').isHidden(), true);
    assert.equal(await page.locator('.episode-transition .error').count(), 0);
    await waitRequest('/Users/viewer/Items/' + deleted.at(-1));
  });
}

test('Next retries a PlaybackInfo 404 without skipping an existing episode', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, Status: 'InProgress' };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ status: 404, json: {} }), { times: 1 });
  sendCast(socket, [movie.Id, episode.Id, 'episode-2']); await waitStarts(1);
  await page.waitForFunction(() => !document.getElementById('next-episode').disabled);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

test('a middle PlaybackInfo 404 offers retry instead of advancing past an existing episode', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, Status: 'InProgress' };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ status: 404, json: {} }), { times: 1 });
  sendCast(socket, [movie.Id, episode.Id, 'episode-2']); await waitStarts(1);
  await finishEpisodeFixture(true);
  await page.getByRole('button', { name: 'Try again', exact: true }).click({ timeout: 2500 });
  await page.getByRole('button', { name: 'Play next episode' }).click();
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

test('completed queue keeps retry available when only PlaybackInfo returns 404', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, Status: 'InProgress' };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ status: 404, json: {} }), { times: 1 });
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1); await finishEpisodeFixture(true);
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await page.getByRole('button', { name: 'Play next episode' }).click();
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

test('completed queue rejects NextTrack for an unplayable series', async () => {
  await mockAvplay(); const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  sendCast(receivers[0], [movie.Id, series.Id]); await waitStarts(1); await finishEpisodeFixture(true);
  const error = page.locator('.episode-transition .error'); await error.waitFor();
  sendRemote(receivers[0], 'NextTrack'); await flushRemote(receivers[0]);
  assert.equal(await error.isVisible(), true);
  assert.equal(fixture.requests.some(req => req.path === '/Items/series-1/PlaybackInfo'), false);
});

for (const alreadyOpen of [false, true]) {
  test('resuming a cast keeps its media version and language with the title ' + (alreadyOpen ? 'already open' : 'opened by casting'), async () => {
    await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
    const streams = (english, french) => [
      { Type: 'Audio', Index: english, DisplayTitle: 'English', Language: 'eng' },
      { Type: 'Audio', Index: french, DisplayTitle: 'French', Language: 'fra' }
    ];
    fixture.episodes[0] = { ...episode, MediaSources: [
      { Id: 'other', MediaStreams: streams(3, 1) }, { Id: 'source', MediaStreams: streams(1, 3) }
    ] };
    if (alreadyOpen) await openEpisode(openPackagedLogin); else await login(true, openPackagedLogin);
    await waitRequest('/Sessions/Capabilities/Full');
    sendCast(receivers[0], [episode.Id], { MediaSourceId: 'source', AudioStreamIndex: 3 });
    await waitStarts(1); await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000)); await samsungBack();
    await showPlaybackOptions();
    assert.equal(await page.getByLabel('Audio', { exact: true }).evaluate(node => node.selectedOptions[0].textContent), 'French');
    await page.getByRole('button', { name: 'Resume at 1:30' }).click(); await waitStarts(2);
    const { body } = fixture.requests.filter(req => req.path === '/Items/episode-1/PlaybackInfo' && req.method === 'POST').at(-1);
    assert.deepEqual([body.MediaSourceId, body.AudioStreamIndex], ['source', 3]);
  });
}

test('immediate replay uses the local position before the stopped report reaches Jellyfin', async () => {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Sessions/Playing/Stopped', async route => { await gate; await route.continue(); });
  await cards.first().click(); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
  const stopping = page.waitForRequest('**/Sessions/Playing/Stopped');
  await samsungBack(); await stopping;
  try {
    await cards.first().press('Enter');
    assert.equal((await waitStarts(2)).body.PositionTicks, 900000000);
  } finally { release(); }
  await waitRequest('/Sessions/Playing/Stopped');
});

test('phone track switches count as one play, while a replay starts a new view', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 400000000 });
  const first = (await waitStarts(1)).body;
  sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
  const audio = (await waitTrackUpdate(3)).body;
  assert.notEqual(audio.PlaySessionId, first.PlaySessionId);
  assert.equal((await waitRequest('/Videos/ActiveEncodings', 'DELETE')).query.playSessionId, first.PlaySessionId);
  sendCast(socket, [movie.Id], { SubtitleStreamIndex: 2, StartPositionTicks: first.PositionTicks });
  const subtitle = (await waitTrackUpdate(3, 2)).body;
  assert.deepEqual([subtitle.ItemId, Math.floor(subtitle.PositionTicks / 10000000)], [movie.Id, 40]);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing/Stopped'), false);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(77000));
  await samsungBack();
  const stop = (await waitRequest('/Sessions/Playing/Stopped')).body;
  assert.deepEqual([stop.PlaySessionId, stop.PositionTicks, stop.AudioStreamIndex, stop.SubtitleStreamIndex],
    [subtitle.PlaySessionId, 770000000, 3, 2]);
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  assert.equal((await waitStarts(2)).body.PositionTicks, 0);
});

for (const outcome of ['success', 'rejection', 'cancellation']) {
  test('a phone track switch keeps one viewing session through decoder retry and ' + outcome, async () => {
    await mockAvplay({ failOpen: 2 }); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000 });
    const first = (await waitStarts(1)).body;
    const path = '**/Items/movie-1/PlaybackInfo';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      if (route.request().postDataJSON().AllowVideoStreamCopy) return route.continue();
      await gate;
      if (outcome === 'rejection') return route.fulfill({ status: 503, json: {} });
      await route.continue();
    });
    const retry = page.waitForRequest(req => req.url().endsWith('/PlaybackInfo') &&
      req.postDataJSON().AllowVideoStreamCopy === false);
    sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
    try {
      assert.equal((await retry).postDataJSON().AudioStreamIndex, 3);
      assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing/Stopped'), false);
      if (outcome === 'cancellation') await samsungBack();
    } finally { release(); }
    if (outcome === 'success') {
      const progress = (await waitTrackUpdate(3)).body;
      assert.equal(Math.floor(progress.PositionTicks / 10000000), 30);
      assert.equal(await page.evaluate(() => window.__avplay.opens.length), 3);
      await samsungBack();
    }
    const stopped = (await waitRequest('/Sessions/Playing/Stopped')).body;
    assert.equal(stopped.AudioStreamIndex, outcome === 'success' ? 3 : first.AudioStreamIndex);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing/Stopped').length, 1);
  });
}

for (const action of ['rejected', 'cancelled']) {
  test('a ' + action + ' track switch closes the last reported stream once', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 400000000 });
    const first = (await waitStarts(1)).body;
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(45000));
    fixture.rejectPlayback = action === 'rejected';
    fixture.holdPlayback = !fixture.rejectPlayback;
    const lookup = page.waitForRequest('**/Items/movie-1/PlaybackInfo');
    sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
    await lookup;
    if (fixture.holdPlayback) {
      await samsungBack();
      fixture.playbackResponse();
    }
    const stop = (await waitRequest('/Sessions/Playing/Stopped')).body;
    assert.deepEqual([stop.PlaySessionId, stop.PositionTicks, stop.AudioStreamIndex],
      [first.PlaySessionId, 450000000, first.AudioStreamIndex]);
    assert.equal((await waitRequest('/Videos/ActiveEncodings', 'DELETE')).query.playSessionId, first.PlaySessionId);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing/Stopped').length, 1);
    assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 1);
  });
}

for (const [command, failed] of [['Stop', false], ['NextTrack', false], ['NextTrack', true]]) {
  test('delayed Pause reports ' + (failed ? 'can fail without blocking ' : 'cannot arrive after ') + command, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const progress = '**/Sessions/Playing/Progress';
    await page.route(progress, async route => {
      if (route.request().postDataJSON().ItemId === movie.Id) {
        await gate;
        if (failed) return route.fulfill({ status: 503, json: {} });
      }
      await route.continue();
    });
    const paused = page.waitForRequest(progress);
    sendRemote(socket, 'Pause');
    assert.equal((await paused).postDataJSON().IsPaused, true);
    try {
      sendRemote(socket, command);
      if (command === 'NextTrack') await page.waitForFunction(() => window.__avplay.opens.length === 2);
      else await page.locator('#player').waitFor({ state: 'hidden' });
      await assertNoStopReport();
      assert.equal(fixture.requests.filter(r => r.path === '/Sessions/Playing').length, 1);
    } finally { release(); }
    // A prior tab's pagehide beacon may arrive after the shared log resets.
    const stopped = await waitRequest('/Sessions/Playing/Stopped', 'POST', r => r.auth && r.body.ItemId === movie.Id);
    const reports = fixture.requests.filter(r => r.path === '/Sessions/Playing/Progress' && r.body.ItemId === movie.Id);
    if (!failed) assert.ok(reports.some(r => r.body.IsPaused));
    assert.ok(reports.every(r => fixture.requests.indexOf(r) < fixture.requests.indexOf(stopped)));
    if (command === 'NextTrack') {
      const next = await waitStarts(2);
      assert.equal(next.body.ItemId, episode.Id);
      assert.ok(fixture.requests.indexOf(stopped) < fixture.requests.indexOf(next));
    }
  });
}

test('a late stop during a recast restores the active session with current progress', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/Sessions/Playing/Stopped';
  await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
  sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
  const first = (await waitStarts(1)).body;
  const stopping = page.waitForRequest(path);
  sendCast(socket, [movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
  await stopping;
  const replacement = (await waitStarts(2)).body;
  assert.notEqual(replacement.PlaySessionId, first.PlaySessionId);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(44000));
  const restored = page.waitForRequest(req => req.url().endsWith('/Sessions/Playing/Progress') &&
    req.postDataJSON().PositionTicks === 440000000, { timeout: 2500 });
  release();
  const report = (await restored).postDataJSON();
  assert.deepEqual([report.ItemId, report.PlaySessionId, report.AudioStreamIndex], [movie.Id, replacement.PlaySessionId, 3]);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, 2);
});

for (const [before, after] of [[22, 91], [91, 22]]) {
  test('a late recast stop at ' + before + 's cannot replace a newer stop at ' + after + 's', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const stopped = '**/Sessions/Playing/Stopped', repair = '**/UserItems/episode-1/UserData?**';
    const writes = [];
    function save(ticks) {
      writes.push(ticks / 10000000);
      fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: ticks } };
    }
    await page.route(stopped, async route => {
      const ticks = route.request().postDataJSON().PositionTicks;
      if (ticks === before * 10000000) await held;
      save(ticks);
      await route.fulfill({ status: 204 });
    });
    await page.route(repair, async route => {
      save(route.request().postDataJSON().PlaybackPositionTicks);
      await route.fulfill({ status: 204 });
    });
    sendCast(socket, [episode.Id], { MediaSourceId: 'source', StartPositionTicks: 0 });
    await waitStarts(1);
    await page.evaluate(seconds => window.__avplay.listener.oncurrentplaytime(seconds * 1000), before);
    sendCast(socket, [episode.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, StartPositionTicks: 0 });
    await waitStarts(2);
    await page.evaluate(seconds => window.__avplay.listener.oncurrentplaytime(seconds * 1000), after);
    const latest = page.waitForResponse(stopped);
    await samsungBack(); await (await latest).finished();
    const repaired = page.waitForResponse(repair);
    release(); await (await repaired).finished();
    assert.deepEqual(writes, [after, before, after]);
    await page.locator('.episode-list .card').first().click();
    assert.equal((await waitStarts(3)).body.PositionTicks, after * 10000000);
  });
}

test('failed completion stays watched on Home, in the library and in search', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  await page.route('**/Sessions/Playing/Stopped', route => route.fulfill({ status: 503, json: {} }));
  await page.route('**/UserItems/movie-1/UserData?**', route => route.fulfill({ status: 400, json: {} }));
  sendCast(socket, [movie.Id], { MediaSourceId: 'source' });
  await waitStarts(1); await finishEpisodeFixture(true);
  await page.locator('#notice').filter({ hasText: /could not save/i }).waitFor();
  await samsungBack();
  const key = '.card[data-focus-key="movie-1"]';
  async function checkCard(card) {
    await card.waitFor();
    assert.equal(await card.locator('.watched-badge').count(), 1);
    assert.equal(await card.locator('.progress').count(), 0);
  }
  await checkCard(page.locator('[data-shelf="Recently added movies"] ' + key));
  const resume = page.locator('[data-shelf="Continue watching"]');
  await resume.locator('[data-focus-key="episode-1"]').waitFor();
  assert.equal(await resume.locator(key).count(), 0);
  await page.getByRole('button', { name: 'Movies', exact: true }).click();
  await checkCard(page.locator('main ' + key));
  await page.getByRole('button', { name: 'Search', exact: true }).first().click();
  await page.getByRole('searchbox').fill('Observatory');
  await page.getByRole('searchbox').press('Enter');
  const result = page.locator('main ' + key);
  await checkCard(result);
  await result.click();
  await page.locator('.detail-hero .watched-badge').waitFor();
});

for (const action of ['successful stop', 'failed stop', 'Mark unwatched']) {
  test('a failed movie completion reconciles the latest progress after ' + action, async () => {
    await mockAvplay(); await page.clock.install(); const [socket] = await castFromHome();
    const path = '**/UserItems/movie-1/UserData?**', stop = '**/Sessions/Playing/Stopped';
    const writes = [];
    await page.route(stop, route => route.fulfill({ status: 503, json: {} }), { times: action === 'failed stop' ? 2 : 1 });
    await page.route(path, route => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: writes.length === 1 ? 503 : 200, json: {} });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: 'source' });
    await waitStarts(1); await finishEpisodeFixture(true);
    await page.locator('#notice').filter({ hasText: /could not save/i }).waitFor();
    if (action === 'Mark unwatched') {
      await page.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
      await page.getByRole('button', { name: 'Mark watched', exact: true }).waitFor();
      await page.clock.runFor(2500);
      assert.deepEqual(writes, [{ PlaybackPositionTicks: 0, Played: true }]);
      return;
    }
    await page.locator('.play-actions .primary').click(); await waitStarts(2);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
    const stopped = page.waitForResponse(stop), saved = page.waitForResponse(path);
    await samsungBack(); await (await stopped).finished();
    if (action === 'successful stop') {
      await samsungBack();
      await page.locator('[data-shelf="Recently added movies"] [data-focus-key="movie-1"] .watched-badge').waitFor();
    }
    await page.clock.runFor(2500);
    await (await saved).finished();
    assert.deepEqual(writes, [{ PlaybackPositionTicks: 0, Played: true }, { PlaybackPositionTicks: 420000000, Played: true }]);
  });
}

test('a late Home shelf keeps the position that was saving when it loaded', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { MediaSourceId: 'source' }); await waitStarts(1);
  const stopped = '**/Sessions/Playing/Stopped';
  let finishStop, finishShelf;
  const stopGate = new Promise(resolve => { finishStop = resolve; });
  const shelfGate = new Promise(resolve => { finishShelf = resolve; });
  await page.route(stopped, async route => { await stopGate; await route.fulfill({ status: 204 }); });
  const shelf = '**/Users/viewer/Items/Resume?**';
  await page.route(shelf, async route => { await shelfGate; await route.continue(); });
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
  const saving = page.waitForRequest(stopped);
  await samsungBack(); await saving;
  const loading = page.waitForRequest(shelf);
  await samsungBack(); await loading;
  const saved = page.waitForResponse(stopped);
  finishStop(); await (await saved).finished();
  finishShelf();
  const progress = page.locator('[data-shelf="Continue watching"] [data-focus-key="movie-1"] .progress');
  assert.equal(await progress.evaluate(node => node.style.width), '50%');
});

for (const replay of [false, true]) {
  test('a failed movie completion respects Mark unwatched' + (replay ? ' after a later stop' : ''), async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const path = '**/UserItems/movie-1/UserData?**';
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const writes = [];
    await page.route('**/Sessions/Playing/Stopped', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await page.route(path, async route => {
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) await held;
      await route.fulfill({ status: 204 });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    await waitStarts(1);
    const first = page.waitForRequest(path);
    await finishEpisodeFixture(true);
    let correction;
    try {
      assert.deepEqual((await first).postDataJSON(), { PlaybackPositionTicks: 0, Played: true });
      await page.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
      await page.getByRole('button', { name: 'Mark watched', exact: true }).waitFor();
      if (replay) {
        await page.locator('.play-actions .primary').click(); await waitStarts(2);
        await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
        const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
        await samsungBack(); await (await stopped).finished();
      }
      correction = page.waitForResponse(res => res.url().includes('/UserItems/movie-1/UserData') && writes.length === 2);
    } finally { release(); }
    await correction;
    assert.deepEqual(writes, [{ PlaybackPositionTicks: 0, Played: true }, { PlaybackPositionTicks: replay ? 420000000 : 0, Played: false }]);
  });
}

for (const repair of ['pending', 'rejected']) {
  test('episode card retains a failed stop position while the repair is ' + repair, async () => {
    await mockAvplay(); episodeChain(); const cards = await seriesCards();
    const path = '**/UserItems/episode-1/UserData?**';
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/Sessions/Playing/Stopped', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await page.route(path, async route => {
      if (repair === 'pending') await held;
      await route.fulfill({ status: repair === 'pending' ? 204 : 503 });
    });
    await cards.first().click(); await waitStarts(1);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
    const write = page.waitForRequest(path);
    await samsungBack();
    try {
      assert.equal((await write).postDataJSON().PlaybackPositionTicks, 900000000);
      if (repair === 'rejected') await page.locator('#notice').filter({ hasText: /could not save.*position/i }).waitFor();
      assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
      await cards.first().click();
      assert.equal((await waitStarts(2)).body.PositionTicks, 900000000);
    } finally { release(); }
  });
}

for (const action of ['episode completion', 'Mark watched']) {
  test('a delayed stop cannot restore progress after ' + action, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const writes = [];
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const repair = '**/UserItems/episode-1/UserData?**';
    await page.route('**/Sessions/Playing/Stopped', async route => {
      const ticks = route.request().postDataJSON().PositionTicks;
      if (ticks === 900000000) await held;
      writes.push(ticks);
      await route.fulfill({ status: 204 });
    });
    await page.route('**/UserPlayedItems/episode-1?**', route => {
      writes.push(0);
      return route.fulfill({ json: { Played: true, PlaybackPositionTicks: 0 } });
    });
    await page.route(repair, route => {
      writes.push(route.request().postDataJSON().PlaybackPositionTicks);
      return route.fulfill({ status: 204 });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 0 });
    await waitStarts(1);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
    const pending = page.waitForRequest('**/Sessions/Playing/Stopped');
    if (action === 'episode completion') {
      sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, StartPositionTicks: 0 });
      await pending; await waitStarts(2); await finishEpisodeFixture(true);
      await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
    } else {
      await samsungBack(); await pending;
      await page.getByRole('button', { name: action, exact: true }).click();
      await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
    }
    const repaired = page.waitForResponse(repair);
    release(); await (await repaired).finished();
    assert.deepEqual(writes.slice(-3), [0, 900000000, 0]);
  });
}

test('a delayed watched acknowledgement cannot clear the newer rewatch position', async () => {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  let release, captured;
  const held = new Promise(resolve => { captured = resolve; });
  await page.route('**/UserPlayedItems/episode-1?**', async route => {
    const response = await route.fetch();
    await new Promise(resolve => { release = resolve; captured(); });
    await route.fulfill({ response });
  });
  await cards.first().click(); await waitStarts(1); await finishEpisodeFixture(true); await held;
  await samsungBack(); await cards.first().click(); await waitStarts(2);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
  const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
  await samsungBack(); await stopped;
  const resume = page.getByRole('button', { name: 'Resume at 1:30', exact: true });
  await resume.waitFor();
  const saved = page.waitForResponse('**/UserPlayedItems/episode-1?**');
  release(); await (await saved).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await resume.isVisible(), true);
  await resume.click(); assert.equal((await waitStarts(3)).body.PositionTicks, 900000000);
});

test('seeking a pending cast changes the incoming title only', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id]); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id]); await waitRequest('/Users/viewer/Items/episode-1');
  socket.send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'Seek', SeekPositionTicks: 900000000 } }));
  await flushRemote(socket);
  // A closing tab from the preceding test can still send a Stopped beacon
  // to the shared server. Only inspect the handoff from this page.
  const stopped = page.waitForRequest('**/Sessions/Playing/Stopped');
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  const next = (await waitStarts(2)).body;
  const previous = (await stopped).postDataJSON();
  assert.deepEqual([previous.ItemId, previous.PositionTicks], [movie.Id, 420000000]);
  assert.deepEqual([next.ItemId, next.PositionTicks], [episode.Id, 900000000]);
});

async function castFromHome() {
  const receivers = await remoteReceiver();
  await login(true, openPackagedLogin); await waitRequest('/Sessions/Capabilities/Full');
  return receivers;
}

test('grid replay retains episode tracks after Next from a movie in a mixed cast queue', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const tracks = [{ Type: 'Audio', Index: 3, Language: 'fra' }, { Type: 'Subtitle', Index: 2, Language: 'eng' }];
  const file = { Id: 'moviefile', MediaStreams: tracks, TranscodingUrl: '/Videos/movie-1/master.m3u8' };
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: tracks }] };
  await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [file] } }));
  await page.route('**/Items/movie-1/PlaybackInfo', route => route.fulfill({ json: { PlaySessionId: 'movie-session', MediaSources: [file] } }));
  sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: file.Id, AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
  await waitStarts(1);
  sendRemote(socket, 'NextTrack');
  const first = (await waitStarts(2)).body;
  assert.deepEqual([first.ItemId, first.AudioStreamIndex, first.SubtitleStreamIndex], [episode.Id, 3, 2]);
  await page.locator('.episode-list .card').first().waitFor();
  await samsungBack();
  await page.locator('[data-season=""]').click();
  await page.locator('.episode-list .card[data-focus-key="episode-2"]').click();
  await waitStarts(3); await samsungBack();
  await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
  const replay = (await waitStarts(4)).body;
  assert.deepEqual([replay.ItemId, replay.AudioStreamIndex, replay.SubtitleStreamIndex], [episode.Id, 3, 2]);
});

test('casting a missing episode leaves the active movie playing', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id]); await waitStarts(1);
  fixture.episodes[0] = { ...episode, IsMissing: true, LocationType: 'Virtual', MediaSources: [] };
  sendCast(socket, [episode.Id, movie.Id]);
  await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  assert.equal(await page.locator('#player-title').textContent(), movie.Name);
  await assertNoStopReport();
  assert.equal(fixture.requests.some(req => req.path === '/Items/episode-1/PlaybackInfo'), false);
});

test('a confirmed Mark watched supersedes the pending stopped position on replay', async () => {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  await cards.first().click(); await waitStarts(1);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Sessions/Playing/Stopped', async route => { await gate; await route.continue(); });
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
  const stopping = page.waitForRequest('**/Sessions/Playing/Stopped');
  await samsungBack(); await stopping;
  try {
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
    await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
    await cards.first().click();
    assert.equal((await waitStarts(2)).body.PositionTicks, 0);
  } finally { release(); }
  await waitRequest('/Sessions/Playing/Stopped');
});

test('a failed series detail replaces stale episode actions and can retry in place', async () => {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  await cards.first().click(); await waitStarts(1); await samsungBack();
  await page.route('**/Users/viewer/Items/series-1?**', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await samsungBack();
  const error = page.getByRole('alert').filter({ hasText: '503' }); await error.waitFor();
  assert.equal(await page.locator('.play-actions, .item-actions').count(), 0);
  assert.equal(await cards.count(), 2);
  await error.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
  assert.equal(await error.count(), 0);
  assert.equal(await cards.count(), 2);
});

for (const extra of [0, 10000000]) {
  test('episode activation restarts when the saved position is ' + (extra ? 'past' : 'at') + ' the runtime', async () => {
    await mockAvplay();
    fixture.episodes = [{ ...episode, UserData: { Played: true, PlaybackPositionTicks: episode.RunTimeTicks + extra } }];
    const cards = await seriesCards(); await cards.first().click();
    assert.equal((await waitStarts(1)).body.PositionTicks, 0);
    await samsungBack();
    assert.equal(await page.locator('.play-actions .primary').textContent(), 'Play');
  });
}

test('a newly selected season shows rewatch progress while the stop is pending', async () => {
  await mockAvplay();
  fixture.episodes = [{ ...episode, UserData: { Played: true, PlaybackPositionTicks: 600000000 } }];
  const card = (await seriesCards()).first();
  let releaseStop;
  const stop = new Promise(resolve => { releaseStop = resolve; });
  await page.route('**/Sessions/Playing/Stopped', async route => { await stop; await route.continue(); });
  await card.click(); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
  const stopping = page.waitForRequest('**/Sessions/Playing/Stopped');
  await samsungBack(); await stopping;
  try {
    assert.equal(await card.locator('.watched-badge').count(), 1);
    assert.equal(await card.locator('.progress').evaluate(node => node.style.width), '50%');
    const loaded = page.waitForResponse(res => res.url().includes('/Episodes?') && res.url().includes('SeasonId=season-1'));
    await page.getByRole('button', { name: 'Season 1', exact: true }).click(); await loaded;
    await page.locator('.episode-list[aria-busy="true"]').waitFor({ state: 'detached' });
    assert.equal(await card.locator('.watched-badge').count(), 1);
    assert.equal(await card.locator('.progress').evaluate(node => node.style.width), '50%');
  } finally { releaseStop(); }
  await waitRequest('/Sessions/Playing/Stopped');
});

function remoteSeek(socket, seconds) {
  socket.send(JSON.stringify({ MessageType: 'Playstate', Data: { Command: 'Seek', SeekPositionTicks: seconds * 10000000 } }));
}

for (const phase of ['cast lookup', 'negotiation', 'queued Next', 'decoder fallback', 'past the end']) {
  test('a startup seek uses the confirmed runtime during ' + phase, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000,
      MediaSources: [{ ...episode.MediaSources[0], RunTimeTicks: 1200000000 }] };
    const queued = phase === 'queued Next', lookup = queued || phase === 'cast lookup';
    const path = '**/Items/episode-1/PlaybackInfo';
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      await pending;
      const runtime = phase === 'decoder fallback' ? undefined : 1800000000;
      await route.fulfill({ json: { MediaSources: [{ Id: 'source', RunTimeTicks: runtime, SupportsDirectPlay: true }] } });
    });
    if (lookup) fixture.holdEpisodeDetail = episode.Id;
    const request = page.waitForRequest(lookup ? '**/Users/viewer/Items/episode-1?**' : path);
    sendCast(socket, queued ? [movie.Id, episode.Id] : [episode.Id], { MediaSourceId: 'source', StartPositionTicks: 0 });
    try {
      await request;
      if (queued) { await waitStarts(1); sendRemote(socket, 'NextTrack'); }
      remoteSeek(socket, phase === 'past the end' ? 200 : 150); await flushRemote(socket);
    } finally {
      release();
      if (lookup) { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    }
    const start = (await waitStarts(queued ? 2 : 1)).body;
    assert.equal(start.ItemId, episode.Id);
    assert.equal(Math.floor(start.PositionTicks / 10000000), phase === 'past the end' ? 179 : 150);
  });
}

test('the last remote seek during negotiation replaces the starting position', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  fixture.holdPlayback = true;
  sendCast(socket, [episode.Id]); await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
  remoteSeek(socket, 40); remoteSeek(socket, 90); await flushRemote(socket);
  fixture.playbackResponse();
  assert.equal((await waitStarts(1)).body.PositionTicks, 900000000);
});

for (const target of [91, 0]) {
  test('Stop during an AVPlay seek saves the latest target of ' + target + 's locally and on Jellyfin', async () => {
    await mockAvplay({ holdSeek: true }); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { StartPositionTicks: 0 }); await waitStarts(1);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(22000));
    remoteSeek(socket, 60); await page.waitForFunction(() => window.__avplay.busy);
    remoteSeek(socket, target);
    const stopped = page.waitForRequest('**/Sessions/Playing/Stopped');
    sendRemote(socket, 'Stop');
    assert.equal((await stopped).postDataJSON().PositionTicks, target * 10000000);
    await page.locator('#player').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.play-actions .primary').textContent(), target ? 'Resume at 1:31' : 'Play');
    await page.evaluate(() => window.__avplay.seekDone());
  });
}

test('remote seek during native resume waits for the final seek before playing', async () => {
  await mockAvplay({ holdSeek: true }); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id]);
  await page.waitForFunction(() => !!window.__avplay.seekDone);
  remoteSeek(socket, 90); await flushRemote(socket);
  await page.evaluate(() => window.__avplay.seekDone());
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  await page.evaluate(() => window.__avplay.seekDone());
  assert.equal((await waitStarts(1)).body.PositionTicks, 900000000);
});

for (const slow of ['previous', 'next']) {
  test('cast queue controls work with a pending ' + slow + ' lookup', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = 'episode-2';
    const ids = slow === 'previous' ? ['episode-2', episode.Id, movie.Id] : [movie.Id, episode.Id, 'episode-2'];
    sendCast(socket, ids, { StartIndex: 1 });
    await waitRequest('/Users/viewer/Items/episode-2'); await waitStarts(1);
    const direction = slow === 'previous' ? 'next' : 'previous';
    try {
      await page.waitForFunction(id => !document.getElementById(id).disabled, direction + '-episode');
      assert.equal(await page.locator('#' + slow + '-episode').isDisabled(), true);
      sendRemote(socket, direction === 'next' ? 'NextTrack' : 'PreviousTrack');
      assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    } finally { fixture.episodeDetailResponse(); }
  });
}

for (const installed of [false, true]) {
  test('browser history Back closes Audio on the retained ' + (installed ? 'installed' : 'browser') + ' grid', async () => {
    if (installed) await mockAvplay();
    episodeChain(); const cards = await seriesCards(installed ? openPackagedLogin : openLogin);
    await cards.first().click(); await waitStarts(1); await page.keyboard.press('Escape'); await showPlaybackOptions();
    await page.getByLabel('Audio', { exact: true }).press('Enter');
    await page.getByRole('dialog', { name: 'Audio' }).waitFor();
    await page.goBack(); await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
    assert.equal(await page.locator('.select-dialog').count(), 0);
    await cards.first().focus(); await page.keyboard.press('ArrowRight');
    assert.equal(await cards.last().evaluate(node => document.activeElement === node), true);
  });
}

async function stoppedEpisodeCards() {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  await cards.first().click(); await waitStarts(1);
  const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
  await samsungBack(); await (await stopped).finished();
  return cards;
}

test('a confirmed watched edit wins over an earlier episode snapshot during replay', async () => {
  const cards = await stoppedEpisodeCards();
  let release, captured;
  const held = new Promise(resolve => { captured = resolve; });
  await page.route('**/Users/viewer/Items/episode-1?**', async route => {
    const response = await route.fetch();
    await new Promise(resolve => { release = resolve; captured(); });
    await route.fulfill({ response });
  });
  await cards.first().click(); await held;
  await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
  await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
  release();
  assert.equal((await waitStarts(2)).body.PositionTicks, 0);
  await samsungBack();
  assert.equal(await cards.first().locator('.watched-badge').count(), 1);
  assert.equal(await page.locator('.item-actions button').textContent(), 'Mark unwatched');
});

for (const pending of [true, false]) {
  test('a late watched edit preserves a newer ' + (pending ? 'pending' : 'acknowledged') + ' stop', async () => {
    const cards = await stoppedEpisodeCards();
    let releaseEdit, releaseStop, captured;
    const held = new Promise(resolve => { captured = resolve; });
    await page.route('**/UserPlayedItems/episode-1?**', async route => {
      const response = await route.fetch();
      await new Promise(resolve => { releaseEdit = resolve; captured(); });
      await route.fulfill({ response });
    });
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click(); await held;
    await cards.first().click(); await waitStarts(2);
    const gate = new Promise(resolve => { releaseStop = resolve; });
    if (pending) await page.route('**/Sessions/Playing/Stopped', async route => { await gate; await route.continue(); });
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
    const stopping = pending ? page.waitForRequest('**/Sessions/Playing/Stopped') : page.waitForResponse('**/Sessions/Playing/Stopped');
    await samsungBack(); await stopping;
    try {
      const resume = page.getByRole('button', { name: 'Resume at 1:30', exact: true }); await resume.waitFor();
      releaseEdit();
      await page.locator('.item-actions button:enabled').waitFor();
      assert.equal(await resume.isVisible(), true);
      assert.equal(await cards.first().locator('.watched-badge').count(), 1);
      assert.equal(await cards.first().locator('.progress').evaluate(node => node.style.width), '50%');
      if (pending) await cards.first().click(); else await resume.click();
      assert.equal((await waitStarts(3)).body.PositionTicks, 900000000);
    } finally { releaseStop(); }
  });
}

test('phone audio and subtitle changes retain both neighbors in the cast queue', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, ['episode-2', episode.Id, movie.Id], { StartIndex: 1 }); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(20000));
  sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
  assert.equal((await waitTrackUpdate(3)).body.AudioStreamIndex, 3);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(24000));
  sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, SubtitleStreamIndex: 2 });
  const changed = (await waitTrackUpdate(3, 2)).body;
  assert.deepEqual([changed.AudioStreamIndex, changed.SubtitleStreamIndex, changed.PositionTicks], [3, 2, 240000000]);
  await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled && !document.querySelector('#next-episode').disabled);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

test('an ordinary single-title cast of the same movie replaces the previous queue', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  sendCast(socket, [movie.Id], { StartPositionTicks: 0 }); await waitStarts(2);
  assert.equal(await page.locator('#next-episode').isHidden(), true);
});

for (const ticks of [10000000, episode.RunTimeTicks]) {
  test('Back ignores an audio command at the original cast time of ' + ticks + ' ticks', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id], { MediaSourceId: 'source', StartPositionTicks: ticks });
    assert.equal((await waitStarts(1)).body.PositionTicks, 0);
    await samsungBack(); await waitRequest('/Sessions/Playing/Stopped');
    sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: ticks });
    await flushRemote(socket);
    sendCast(socket, [movie.Id], { MediaSourceId: 'source' });
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    assert.equal(fixture.requests.filter(req => req.path === '/Users/viewer/Items/episode-1').length, 1);
  });
}

test('the original cast time expires independently of a later stop', async () => {
  await mockAvplay(); episodeChain(); await page.clock.install();
  const [socket] = await castFromHome();
  sendCast(socket, [episode.Id], { MediaSourceId: 'source', StartPositionTicks: episode.RunTimeTicks });
  await waitStarts(1);
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  await page.clock.runFor(11000);
  await samsungBack(); await waitRequest('/Sessions/Playing/Stopped');
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: episode.RunTimeTicks });
  assert.equal((await waitStarts(2)).body.AudioStreamIndex, 3);
});

test('casting a position at or beyond the runtime restarts playback', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { StartPositionTicks: movie.RunTimeTicks });
  assert.equal((await waitStarts(1)).body.PositionTicks, 0);
  sendCast(socket, [episode.Id], { StartPositionTicks: episode.RunTimeTicks + 10000000 });
  assert.equal((await waitStarts(2)).body.PositionTicks, 0);
});

for (const duringSetup of [false, true]) {
  test('decoder recovery honors a cast paused ' + (duringSetup ? 'during setup' : 'after startup'), async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    fixture.holdPlayback = duringSetup;
    sendCast(socket, [movie.Id]);
    if (duringSetup) await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
    else await waitStarts(1);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    if (duringSetup) {
      fixture.holdPlayback = false; fixture.playbackResponse();
      assert.equal((await waitStarts(1)).body.IsPaused, true);
    }
    await page.evaluate(() => window.__avplay.listener.onerror());
    assert.equal((await waitStarts(2)).body.IsPaused, true);
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    sendRemote(socket, 'Unpause'); await page.waitForFunction(() => window.__avplay.playing);
  });
}

test('remote Pause suspends the cast countdown until Unpause', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id]); await waitStarts(1);
  await page.clock.install(); await finishEpisodeFixture(true);
  await page.getByRole('button', { name: 'Play next title', exact: true }).waitFor();
  await page.clock.runFor(2100);
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  await page.clock.runFor(6500);
  assert.equal(await page.locator('#player-state').textContent(), 'Autoplay paused.');
  assert.equal(fixture.requests.filter(r => r.path === '/Sessions/Playing').length, 1);
  sendRemote(socket, 'Unpause'); await flushRemote(socket, 'Unpause received');
  await page.clock.runFor(3500);
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

test('moving the library cursor during a delayed Back restore keeps the new selection', async () => {
  fixture.libraryCount = 96; await login();
  await page.getByRole('button', { name: 'Movies', exact: true }).click();
  await page.locator('main .card').last().focus();
  const saved = page.getByRole('button', { name: 'Library movie 40', exact: true });
  await saved.click(); await page.locator('main .error').waitFor();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Users/viewer/Items?**', async route => {
    if (new URL(route.request().url()).searchParams.get('StartIndex') === '24') await gate;
    await route.continue();
  });
  await page.keyboard.press('Escape');
  await page.locator('main .card').first().focus(); await page.keyboard.press('ArrowRight');
  const cursor = () => page.evaluate(() => document.activeElement.dataset.focusKey);
  assert.equal(await cursor(), 'movie-2');
  release(); await saved.waitFor();
  assert.equal(await cursor(), 'movie-2');
});

test('finishing a resumed movie clears its poster progress and marks it watched', async () => {
  await mockAvplay(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Play from beginning' }).click(); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000)); await samsungBack();
  const poster = page.locator('.detail-art .poster');
  assert.equal(await poster.locator('.progress').count(), 1);
  await page.getByRole('button', { name: 'Resume at 1:30' }).click(); await waitStarts(2);
  await finishEpisodeFixture(true); await page.locator('#player').waitFor({ state: 'hidden' });
  assert.equal(await poster.locator('.progress').count(), 0);
  assert.equal(await poster.locator('.watched-badge').count(), 1);
});

test('a fresh phone handoff with both track indexes replaces a paused queue', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  sendCast(socket, [movie.Id], { StartPositionTicks: 700000000, AudioStreamIndex: 1, SubtitleStreamIndex: -1 });
  const report = (await waitStarts(2)).body;
  assert.deepEqual([report.IsPaused, report.PositionTicks], [false, 700000000]);
  assert.equal(await page.locator('#next-episode').isHidden(), true);
});

test('Back keeps the focused Home card visible after Continue watching loses a row', async () => {
  let count = 8;
  await page.setViewportSize({ width: 1280, height: 648 });
  await page.route('**/Users/viewer/Items/Resume?**', route => route.fulfill({
    json: { Items: Array.from({ length: count }, (_, i) => ({ ...movie, Id: 'watch-' + i })) }
  }));
  fixture.recentCount = 24; await login();
  const shelf = page.locator('[data-shelf="Recently added movies"]');
  const card = shelf.locator('.card').first();
  await page.locator('[data-shelf="Continue watching"] .card').nth(7).waitFor();
  await card.evaluate(node => { node.focus(); node.scrollIntoView({ block: 'start' }); });
  await card.press('Enter'); await page.locator('.detail-hero').waitFor();
  count = 7; await page.keyboard.press('Escape');
  await shelf.locator('.card:focus').waitFor();
  assert.equal(await card.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return document.activeElement === node && rect.top >= 0 && rect.bottom <= window.innerHeight;
  }), true);
});

for (const seconds of [9, 10, 11]) {
  test('episode cards and detail controls agree on a saved position of ' + seconds + ' seconds', async () => {
    fixture.episodes = [{ ...episode, UserData: { PlaybackPositionTicks: seconds * 10000000 } }];
    const cards = await seriesCards(openLogin);
    await cards.first().click();
    assert.equal((await waitStarts(1)).body.PositionTicks, seconds > 10 ? seconds * 10000000 : 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.play-actions .primary').textContent(), seconds > 10 ? 'Resume at 0:11' : 'Play');
  });
}

for (const paused of [false, true]) {
  test('two PlayPause commands during an AVPlay seek keep playback ' + (paused ? 'paused' : 'playing'), async () => {
    await mockAvplay({ holdSeek: true }); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { StartPositionTicks: 0 }); await waitStarts(1);
    if (paused) { sendRemote(socket, 'Pause'); await flushRemote(socket, 'Paused before seek'); }
    remoteSeek(socket, 90); await page.waitForFunction(() => window.__avplay.busy);
    sendRemote(socket, 'PlayPause'); await flushRemote(socket);
    sendRemote(socket, 'PlayPause'); await flushRemote(socket, 'Both toggles received');
    await page.evaluate(() => window.__avplay.seekDone());
    assert.equal(await page.evaluate(() => window.__avplay.playing), !paused);
    assert.equal(await page.locator('#toggle-play').textContent(), paused ? 'Play' : 'Pause');
  });
}

for (const transition of ['next', 'autoplay', 'previous']) {
  test(transition + ' preserves the selected episode filter across seasons', async () => {
    episodeChain(); const cards = await seriesCards(openLogin);
    const previous = transition === 'previous';
    if (previous) {
      await page.getByRole('button', { name: 'Season 2', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.episode-list .card')?.dataset.focusKey === 'episode-2');
    }
    await cards.first().click(); await waitStarts(1);
    if (transition === 'autoplay') {
      await page.clock.install(); await finishEpisodeFixture(false);
      await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
      await page.clock.runFor(5100); await page.clock.resume();
    } else await changeEpisodeFixture(transition);
    assert.equal((await waitStarts(2)).body.ItemId, previous ? episode.Id : 'episode-2');
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: previous ? episode.Name : 'Another Beginning', exact: true }).waitFor();
    await cards.first().waitFor();
    assert.equal(await page.locator('.season-buttons [aria-pressed=true]').textContent(), previous ? 'Season 2' : 'All');
    assert.equal(await cards.count(), previous ? 1 : 2);
  });
}

for (const phase of ['negotiation', 'prepare', 'resume seek']) {
  test('local Pause during cast ' + phase + ' stays paused until remote PlayPause', async () => {
    await mockAvplay({ holdPrepare: phase === 'prepare', holdSeek: phase === 'resume seek' });
    const [socket] = await castFromHome();
    fixture.holdPlayback = phase === 'negotiation';
    sendCast(socket, [movie.Id], { StartPositionTicks: 420000000 });
    if (phase === 'negotiation') await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
    else await page.waitForFunction(key => !!window.__avplay[key], phase === 'prepare' ? 'prepared' : 'seekDone');
    await page.locator('#toggle-play').click();
    assert.equal(await page.locator('#toggle-play').textContent(), 'Play');
    if (phase === 'negotiation') fixture.playbackResponse();
    else await page.evaluate(key => window.__avplay[key](), phase === 'prepare' ? 'prepared' : 'seekDone');
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.IsPaused, start.PositionTicks], [true, 420000000]);
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    assert.equal(await page.locator('#timeline').getAttribute('tabindex'), '0');
    sendRemote(socket, 'PlayPause');
    await page.waitForFunction(() => window.__avplay.playing);
  });
}

test('decoder recovery keeps the requested position during an AVPlay seek', async () => {
  await mockAvplay({ holdSeek: true }); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 0 });
  await waitStarts(1);
  remoteSeek(socket, 90);
  await page.waitForFunction(() => window.__avplay.busy);
  await page.evaluate(() => {
    window.__avplay.listener.onerror();
    window.__avplay.seekDone();
  });
  assert.equal((await waitStarts(2)).body.PositionTicks, 900000000);
});

test('decoder recovery retries a rejected AVPlay seek at the requested position', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { StartPositionTicks: 0 }); await waitStarts(1);
  await page.evaluate(() => {
    const api = window.webapis.avplay, original = api.seekTo;
    api.seekTo = (ms, done, fail) => { api.seekTo = original; setTimeout(fail, 0); };
  });
  remoteSeek(socket, 90);
  const recovered = (await waitStarts(2)).body;
  const stopped = (await waitRequest('/Sessions/Playing/Stopped')).body;
  assert.deepEqual([stopped.PositionTicks, recovered.PositionTicks], [900000000, 900000000]);
  assert.equal(Math.floor(await page.evaluate(() => window.__avplay.time / 1000)), 90);
});

test('failed AVPlay seek preserves a queued Pause during recovery', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { StartPositionTicks: 0 }); await waitStarts(1);
  await page.evaluate(() => {
    const api = window.webapis.avplay, original = api.seekTo;
    api.seekTo = (ms, done, fail) => { api.seekTo = original; window.failSeek = fail; };
  });
  remoteSeek(socket, 90); await page.waitForFunction(() => !!window.failSeek);
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  await page.evaluate(() => window.failSeek());
  const recovered = (await waitStarts(2)).body;
  assert.deepEqual([recovered.IsPaused, recovered.PositionTicks], [true, 900000000]);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
});

function sendTrackCommand(socket, name, index, id = movie.Id, source = 'source') {
  socket.send(JSON.stringify({ MessageType: 'GeneralCommand', Data: {
    Name: name, Arguments: { Index: String(index), ItemId: id, MediaSourceId: source }
  } }));
}

for (const [type, index, reassigned] of [['Audio', 3, 'Subtitle'], ['Subtitle', 2, 'Video']]) {
  test('movie keeps playing when a requested ' + type + ' index now belongs to ' + reassigned, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 1, SubtitleStreamIndex: -1 });
    await waitStarts(1);
    const source = movie.MediaSources[0];
    const streams = source.MediaStreams.map(track => track.Index === index ? { Type: reassigned, Index: index } : track);
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({
      json: { ...movie, MediaSources: [{ ...source, MediaStreams: streams }] }
    }));
    const rejected = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      rejected.push(route.request().method());
      return route.fulfill({ status: 400, json: {} });
    });
    sendTrackCommand(socket, 'Set' + type + 'StreamIndex', index);
    await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor({ timeout: 2500 });
    assert.deepEqual(rejected, []);
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
    await assertNoStopReport();
  });
}

for (const [type, index] of [['Audio', 3], ['Subtitle', 2]]) {
  test('movie rejects stale library ' + type + ' when the active stream confirms video', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const requests = [];
    await page.route('**/Items/movie-1/PlaybackInfo', route => {
      const selected = route.request().postDataJSON()[type + 'StreamIndex'];
      requests.push(selected);
      if (selected === index) return route.fulfill({ status: 400, json: {} });
      return route.fulfill({ json: { MediaSources: [{
        Id: 'source', TranscodingUrl: '/Videos/movie-1/master.m3u8',
        MediaStreams: [{ Type: 'Audio', Index: 1 }, { Type: 'Video', Index: index }]
      }] } });
    });
    sendCast(socket, [movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 1, SubtitleStreamIndex: -1 });
    await waitStarts(1);
    sendTrackCommand(socket, 'Set' + type + 'StreamIndex', index);
    await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor({ timeout: 2500 });
    assert.equal(requests.length, 1);
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
    await assertNoStopReport();
  });
}

test('dedicated phone track commands use the paused TV position and keep the cast queue', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id, episode.Id], {
    MediaSourceId: 'source', StartPositionTicks: 200000000, AudioStreamIndex: 1, SubtitleStreamIndex: 2
  });
  await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(91000));
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  sendTrackCommand(socket, 'SetAudioStreamIndex', 3);
  const audio = (await waitTrackUpdate(3, 2)).body;
  assert.deepEqual([audio.IsPaused, audio.PositionTicks], [true, 910000000]);
  sendTrackCommand(socket, 'SetSubtitleStreamIndex', -1);
  const subs = (await waitTrackUpdate(3, -1)).body;
  assert.deepEqual([subs.IsPaused, subs.PositionTicks], [true, 910000000]);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

test('dedicated track commands during the initial lookup preserve a pending pause and seek', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source' });
  await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'Pause'); remoteSeek(socket, 75);
  sendTrackCommand(socket, 'SetAudioStreamIndex', 3, episode.Id);
  sendTrackCommand(socket, 'SetSubtitleStreamIndex', 2, episode.Id);
  await flushRemote(socket);
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.AudioStreamIndex, start.SubtitleStreamIndex, start.IsPaused, start.PositionTicks],
    [3, 2, true, 750000000]);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

const mixedCutEdits = [
  ['Audio', 4, 'short'], ['Audio', 3, 'SHORT'], ['Subtitle', -1, 'Short'],
  ['Audio', 5, 'extended'], ['Subtitle', 6, 'extended']
];
for (const [source, edits, audio, subtitle] of [
  ['extended', [['Audio', 3, 'extended']], 1, 2],
  ['short', [['Audio', 3, 'short']], 3, 2],
  ['both cuts', mixedCutEdits, 3, -1],
  ['both cuts followed by an unscoped edit', [...mixedCutEdits, ['Audio', 0, null]], 0, -1]
]) {
  test('a track command for ' + source + ' during a source-free recast applies only to the resolved cut', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    await page.route('**/Items/movie-1/PlaybackInfo', route => route.fulfill({ json: {
      MediaSources: ['short', 'extended'].map(Id => ({ Id, TranscodingUrl: '/Videos/movie-1/master.m3u8' }))
    } }));
    sendCast(socket, [movie.Id], { MediaSourceId: 'extended', AudioStreamIndex: 1 }); await waitStarts(1);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const lookup = '**/Users/viewer/Items/movie-1?**';
    await page.route(lookup, async route => { await gate; await route.continue(); }, { times: 1 });
    const waiting = page.waitForRequest(lookup);
    sendCast(socket, [movie.Id], { AudioStreamIndex: 1, SubtitleStreamIndex: 2, StartPositionTicks: 810000000 });
    await waiting;
    try {
      for (const [type, index, cut] of edits) {
        sendTrackCommand(socket, 'Set' + type + 'StreamIndex', index, movie.Id, cut);
      }
      await flushRemote(socket);
    } finally { release(); }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.MediaSourceId, start.AudioStreamIndex, start.SubtitleStreamIndex, start.PositionTicks],
      ['short', audio, subtitle, 810000000]);
  });
}

test('dedicated track commands cannot reopen a stale title or switch cuts', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { MediaSourceId: 'source' }); await waitStarts(1);
  sendTrackCommand(socket, 'SetAudioStreamIndex', 3, episode.Id);
  sendTrackCommand(socket, 'SetAudioStreamIndex', 3, movie.Id, 'previous-cut');
  sendTrackCommand(socket, 'SetAudioStreamIndex', -1);
  await flushRemote(socket);
  sendRemote(socket, 'Stop'); await waitRequest('/Sessions/Playing/Stopped');
  sendTrackCommand(socket, 'SetAudioStreamIndex', 3);
  await flushRemote(socket, 'After stop');
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo') && req.method === 'POST').length, 1);
});

test('a fresh cast at a different time supersedes a pending audio change', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id, episode.Id], {
    MediaSourceId: 'source', StartPositionTicks: 200000000, AudioStreamIndex: 1, SubtitleStreamIndex: 2
  });
  const first = (await waitStarts(1)).body;
  sendRemote(socket, 'Pause'); await flushRemote(socket, 'Paused');
  const path = '**/Users/viewer/Items/movie-1?**';
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
  try {
    const lookup = page.waitForRequest(path);
    sendCast(socket, [movie.Id], { StartPositionTicks: first.PositionTicks, AudioStreamIndex: 3 });
    await lookup;
    sendCast(socket, [movie.Id], { StartPositionTicks: 1200000000, SubtitleStreamIndex: -1 });
    const replay = (await waitStarts(2)).body;
    assert.deepEqual([replay.PositionTicks, replay.IsPaused, replay.AudioStreamIndex, replay.SubtitleStreamIndex],
      [1200000000, false, 1, -1]);
    assert.equal(await page.locator('#next-episode').isHidden(), true);
  } finally { release(); }
});

test('rapid phone track changes merge while the first lookup is pending', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id]); await waitStarts(1); await page.locator('.detail-hero').waitFor();
  let release, started;
  const held = new Promise(resolve => { started = resolve; });
  await page.route('**/Users/viewer/Items/episode-1?**', async route => {
    await new Promise(resolve => { release = resolve; started(); });
    await route.continue();
  }, { times: 1 });
  sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 }); await held;
  try {
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(24000));
    sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, SubtitleStreamIndex: 2 });
    await flushRemote(socket);
  } finally { release(); }
  const changed = (await waitTrackUpdate(3)).body;
  assert.deepEqual([changed.AudioStreamIndex, changed.SubtitleStreamIndex, changed.PositionTicks], [3, 2, 240000000]);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
});

for (const previous of [false, true]) {
  const command = previous ? 'PreviousTrack' : 'NextTrack';
  test(command + ' waits for the requested queue item to load', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, previous ? [episode.Id, movie.Id] : [movie.Id, episode.Id], { StartIndex: previous ? 1 : 0 });
    await waitStarts(1); await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, command); await flushRemote(socket);
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
  });
}

test('a newer cast cancels NextTrack waiting for a queue item', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1); await waitRequest('/Users/viewer/Items/episode-1');
  // Playback can hide the command notice before the test sees it.
  const replacement = page.waitForRequest('**/Users/viewer/Items/episode-2?**');
  sendRemote(socket, 'NextTrack'); sendCast(socket, ['episode-2']); await replacement;
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
});

test('an immediate movie recast keeps its watched badge while Stopped is pending', async () => {
  await mockAvplay(); const [socket] = await castFromHome(); await detail();
  await page.getByRole('button', { name: 'Play from beginning' }).click(); await waitStarts(1);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Sessions/Playing/Stopped', async route => { await gate; await route.continue(); });
  try {
    await finishEpisodeFixture(true); await page.locator('#player').waitFor({ state: 'hidden' });
    const badge = page.locator('.detail-art .watched-badge'); await badge.waitFor();
    sendCast(socket, [movie.Id]);
    assert.equal((await waitStarts(2)).body.PositionTicks, 0);
    assert.equal(await badge.count(), 1);
    assert.equal(await page.locator('.item-actions button').textContent(), 'Mark unwatched');
  } finally { release(); }
});

for (const native of [false, true]) {
  test('advancing preserves a deep episode grid and cursor in the ' + (native ? 'installed app' : 'browser'), async () => {
    if (native) await mockAvplay();
    fixture.episodeCount = 76;
    const cards = await seriesCards(native ? openPackagedLogin : openLogin);
    await cards.last().focus();
    const chosen = cards.nth(34); await chosen.focus();
    const before = await chosen.evaluate(node => {
      window.originalGrid = node.parentNode;
      return node.getBoundingClientRect().top;
    });
    await chosen.press('Enter'); await waitStarts(1);
    await changeEpisodeFixture(native ? 'continuation' : 'next', native); await waitStarts(2);
    await page.getByRole('heading', { name: 'Episode 36', exact: true }).waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');
    const checkCursor = async () => {
      assert.equal(await chosen.evaluate(node => node.parentNode === window.originalGrid && node === document.activeElement), true);
      assert.ok(Math.abs(await chosen.evaluate(node => node.getBoundingClientRect().top) - before) < 2);
    };
    await checkCursor();
    await page.keyboard.press('Escape'); await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
    await checkCursor();
  });
}

for (const previous of [false, true]) {
  test('Pause and Seek follow a delayed ' + (previous ? 'PreviousTrack' : 'NextTrack'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, previous ? [episode.Id, movie.Id] : [movie.Id, episode.Id], { StartIndex: previous ? 1 : 0 });
    await waitStarts(1); await waitRequest('/Users/viewer/Items/episode-1');
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
    sendRemote(socket, previous ? 'PreviousTrack' : 'NextTrack');
    sendRemote(socket, 'Pause'); remoteSeek(socket, 90); await flushRemote(socket);
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.ItemId, next.IsPaused, next.PositionTicks], [episode.Id, true, 900000000]);
    const stopped = (await waitRequest('/Sessions/Playing/Stopped')).body;
    assert.deepEqual([stopped.ItemId, stopped.PositionTicks], [movie.Id, 420000000]);
  });
}

for (const withSource of [false, true]) {
  test('a single-track handoff replaces the paused queue ' + (withSource ? 'with a source' : 'on the default audio track'), async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const source = movie.MediaSources[0];
    const noSubs = { ...source, MediaStreams: source.MediaStreams.filter(stream => stream.Type !== 'Subtitle') };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: { ...movie, MediaSources: [noSubs] } }));
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    const track = withSource ? { MediaSourceId: source.Id, AudioStreamIndex: 3 } : { AudioStreamIndex: 1 };
    sendCast(socket, [movie.Id], { StartPositionTicks: 600000000, ...track });
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.IsPaused, start.PositionTicks, start.AudioStreamIndex], [false, 600000000, track.AudioStreamIndex]);
    assert.equal(await page.locator('#next-episode').isHidden(), true);
  });
}

async function stopRewatchBeforeCompletionSave() {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/UserPlayedItems/episode-1?**';
  await page.route(path, async route => { await gate; await route.continue(); });
  await cards.first().click(); await waitStarts(1);
  const saving = page.waitForRequest(path);
  await finishEpisodeFixture(true); await saving; await samsungBack();
  try {
    await page.locator('.play-actions .primary').click(); await waitStarts(2);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
    const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
    await samsungBack(); await (await stopped).finished();
    assert.equal(await cards.first().locator('.watched-badge').count(), 0);
  } finally { release(); }
  await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
  return cards;
}

test('late completion confirms the watched badge without clearing rewatch progress', async () => {
  const cards = await stopRewatchBeforeCompletionSave();
  assert.equal(await cards.first().locator('.watched-badge').count(), 1);
  assert.equal(await cards.first().locator('.progress').evaluate(node => node.style.width), '50%');
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
  const repair = await waitRequest('/UserItems/episode-1/UserData', 'POST');
  assert.equal(repair.body.PlaybackPositionTicks, 900000000);
  // Even when the server still returns zero, the card must agree with Resume.
  await cards.first().click();
  assert.equal((await waitStarts(3)).body.PositionTicks, 900000000);
});

test('reopening a series keeps rewatch progress while the position save is pending', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/UserItems/episode-1/UserData?**';
  await page.route(path, async route => { await gate; await route.fulfill({ status: 204 }); });
  const saving = page.waitForRequest(path);
  try {
    const cards = await stopRewatchBeforeCompletionSave();
    await saving;
    await samsungBack(); await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
    await samsungBack(); await page.getByRole('button', { name: series.Name, exact: true }).click();
    await cards.first().waitFor();
    const progress = await cards.first().evaluate(card => card.querySelector('.progress')?.style.width);
    await cards.first().click();
    assert.deepEqual([progress, (await waitStarts(3)).body.PositionTicks], ['50%', 900000000]);
  } finally { release(); }
});

test('a delayed series header closes the outgoing episode audio dialog', async () => {
  const cards = await stoppedEpisodeCards();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/Users/viewer/Items/series-1?**';
  await page.route(path, async route => { await gate; await route.continue(); });
  const requested = page.waitForRequest(path);
  await samsungBack(); await requested;
  try {
    await showPlaybackOptions();
    await page.getByLabel('Audio', { exact: true }).press('Enter');
    await page.getByRole('dialog', { name: 'Audio' }).waitFor();
  } finally { release(); }
  await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
  assert.equal(await page.locator('.select-dialog').count(), 0);
  await cards.first().focus(); await page.keyboard.press('ArrowRight');
  assert.equal(await cards.last().evaluate(node => node === document.activeElement), true);
});

test('delayed episode batches leave the cursor on the newly focused season button', async () => {
  await mockAvplay(); fixture.episodeCount = 70; const cards = await seriesCards();
  await cards.last().focus(); await cards.nth(30).click(); await waitStarts(1); await samsungBack();
  const target = page.getByRole('button', { name: 'Season 1', exact: true });
  await target.click(); await page.locator('.episode-list[aria-busy=true]').waitFor({ state: 'detached' });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/Shows/series-1/Episodes?**StartIndex=24**';
  await page.route(path, async route => { await gate; await route.continue(); });
  const loading = page.waitForRequest(path);
  await samsungBack(); await loading;
  try {
    await page.getByRole('button', { name: 'All', exact: true }).focus(); await page.keyboard.press('ArrowRight');
    assert.equal(await target.evaluate(node => node === document.activeElement), true);
  } finally { release(); }
  await cards.nth(30).waitFor();
  await page.locator('.episode-list[aria-busy=true]').waitFor({ state: 'detached' });
  assert.equal(await target.evaluate(node => node === document.activeElement), true);
});

test('Play then NextTrack then Pause during lookup silences both titles', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, 'episode-2']); await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.holdEpisodeDetail = 'episode-2'; fixture.episodeDetailResponse();
  await waitRequest('/Users/viewer/Items/episode-2');
  await assertSkippedStartup();
  assert.equal(await page.locator('#toggle-play').textContent(), 'Play');
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  const next = (await waitStarts(1)).body;
  assert.deepEqual([next.ItemId, next.IsPaused], ['episode-2', true]);
  sendRemote(socket, 'Unpause'); await page.waitForFunction(() => window.__avplay.playing);
});

for (const recovery of ['decoder recovery', 'audio resync']) {
  test(recovery + ' preserves a pending NextTrack, Pause and Seek', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause'); remoteSeek(socket, 90); await flushRemote(socket);
    const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
    if (recovery === 'decoder recovery') await page.evaluate(() => window.__avplay.listener.onerror());
    else await page.locator('#resync-audio').press('Enter');
    await lookup;
    const resumed = (await waitStarts(2)).body;
    assert.deepEqual([resumed.ItemId, resumed.IsPaused], [movie.Id, true]);
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    const next = (await waitStarts(3)).body;
    assert.deepEqual([next.ItemId, next.IsPaused, next.PositionTicks], [episode.Id, true, 900000000]);
  });
}

test('stopping a rewatch before the original Stopped returns keeps completion and the newer position', async () => {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/Sessions/Playing/Stopped';
  await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
  await cards.first().click(); await waitStarts(1);
  const original = page.waitForRequest(path);
  await finishEpisodeFixture(true); await original; await samsungBack();
  try {
    await page.locator('.play-actions .primary').click(); await waitStarts(2);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
    const rewatch = page.waitForResponse(path);
    await samsungBack(); await (await rewatch).finished();
    assert.equal(fixture.requests.some(req => req.path === '/UserPlayedItems/episode-1'), false);
  } finally { release(); }
  await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
  assert.equal(fixture.requests.filter(req => req.path === '/UserPlayedItems/episode-1').length, 1);
  assert.equal(await cards.first().locator('.watched-badge').count(), 1);
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
});

for (const paused of [false, true]) {
  test('local ' + (paused ? 'Pause' : 'Play') + ' applies to a pending queue transition', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, 'NextTrack');
    if (!paused) sendRemote(socket, 'Pause');
    await flushRemote(socket);
    try {
      await page.locator('#toggle-play').press('Enter');
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, paused]);
  });
}

for (const [track, expected] of [[{ AudioStreamIndex: 1 }, [1, -1]], [{ SubtitleStreamIndex: 2 }, [1, 2]]]) {
  test('fresh cast with only ' + Object.keys(track)[0] + ' resets the omitted track', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { AudioStreamIndex: 3, SubtitleStreamIndex: 2 }); await waitStarts(1);
    sendCast(socket, [episode.Id], { StartPositionTicks: 0, MediaSourceId: 'source', ...track });
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.AudioStreamIndex, start.SubtitleStreamIndex], expected);
  });
}

test('casting from Home reuses the validated title for the detail page', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  let requests = 0;
  await page.route('**/Users/viewer/Items/episode-1?**', route =>
    ++requests === 1 ? route.continue() : route.fulfill({ status: 503, json: {} }));
  sendCast(socket, [episode.Id]); await waitStarts(1);
  await samsungBack();
  assert.equal(await page.locator('.detail-hero h1').textContent(), episode.Name);
  assert.equal(requests, 1);
});

for (const native of [false, true]) {
  test('local Pause before negotiation preserves saved progress on Stop in ' + (native ? 'AVPlay' : 'HTML video'), async () => {
    if (native) await mockAvplay();
    await login(true, native ? openPackagedLogin : openLogin); await detail();
    fixture.holdPlayback = true;
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
    await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
    await page.locator('#toggle-play').press('Enter');
    await page.evaluate(() => {
      document.querySelector('#video').addEventListener('canplay', () => { window.readyWhilePaused = true; }, { once: true });
    });
    fixture.playbackResponse();
    await page.waitForFunction(() => window.readyWhilePaused);
    assert.equal(await page.locator('#toggle-play').textContent(), 'Play');
    if (native) await samsungBack(); else await page.keyboard.press('Escape');
    assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 0:12');
    assert.equal(fixture.requests.some(req => req.path.startsWith('/Sessions/Playing')), false);
  });
}

for (const local of [true, false]) {
  const device = local ? 'TV' : 'phone';
  async function pauseDuringCast(queue, options) {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, queue); await waitStarts(1);
    fixture.holdEpisodeDetail = episode.Id;
    const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
    sendCast(socket, [episode.Id], options); await lookup;
    try {
      if (local) await page.locator('#toggle-play').press('Enter');
      else { sendRemote(socket, 'Pause'); await flushRemote(socket); }
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const start = (options ? await waitTrackUpdate(options.AudioStreamIndex) : await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused], [episode.Id, true]);
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    return start;
  }

  test(device + ' Pause silences both streams during a phone track change', async () => {
    const changed = await pauseDuringCast([episode.Id, movie.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
    assert.equal(changed.AudioStreamIndex, 3);
  });

  test(device + ' Pause silences both streams during a cast handoff', async () => {
    await pauseDuringCast([movie.Id]);
  });
}

for (const initialLookup of [true, false]) {
  test('Pause then Next stays paused ' + (initialLookup ? 'during initial lookup' : 'after playback starts'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    if (initialLookup) fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [episode.Id, movie.Id]);
    if (initialLookup) await waitRequest('/Users/viewer/Items/episode-1');
    else { await waitStarts(1); await page.waitForFunction(() => !document.querySelector('#next-episode').disabled); }
    // A fast skip can reach the destination before the first title starts.
    const destination = page.waitForRequest(req => req.url().endsWith('/Sessions/Playing') && req.postDataJSON().ItemId === movie.Id);
    sendRemote(socket, 'Pause'); sendRemote(socket, 'NextTrack');
    if (initialLookup) { await flushRemote(socket); fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    assert.equal((await destination).postDataJSON().IsPaused, true);
  });
}

async function assertSkippedStartup(opens = 1) {
  await page.waitForFunction(count => window.__avplay.opens.length === count && !window.__avplay.busy, opens);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing'), false);
}

test('Play while a local skip is pending updates the button without resuming the outgoing episode', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdNextEpisode = true;
  await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
  await waitStarts(1);
  sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause'); await flushRemote(socket);
  const button = page.locator('#toggle-play');
  assert.equal(await button.textContent(), 'Play');
  await button.click();
  assert.equal(await button.textContent(), 'Pause');
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  sendRemote(socket, 'PreviousTrack'); await flushRemote(socket, 'Skip canceled');
  assert.equal(await button.textContent(), 'Pause');
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  fixture.holdNextEpisode = false;
  fixture.nextEpisodeResponses.forEach(respond => respond());
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
});

for (const action of ['Stop', 'Pause', 'Play']) {
  test(action + ' during a startup skip respects the pending episode and saved movie position', async () => {
    await mockAvplay({ holdPrepare: true }); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source', StartPositionTicks: 0 });
    await waitRequest('/Users/viewer/Items/episode-1');
    await page.waitForFunction(() => window.__avplay.busy);
    sendRemote(socket, 'NextTrack'); await flushRemote(socket);
    await page.evaluate(() => window.__avplay.prepared());
    const button = page.locator('#toggle-play');
    try {
      if (action === 'Stop') {
        sendRemote(socket, 'Stop');
        await page.locator('#player').waitFor({ state: 'hidden' });
        assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 0:12');
        await assertNoStopReport();
        return;
      }
      assert.equal(await button.textContent(), 'Pause');
      await button.click();
      assert.equal(await button.textContent(), 'Play');
      if (action === 'Play') {
        await button.click();
        assert.equal(await button.textContent(), 'Pause');
      }
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    await page.waitForFunction(() => window.__avplay.opens.length === 2 && window.__avplay.busy);
    await page.evaluate(() => window.__avplay.prepared());
    const next = (await waitStarts(1)).body;
    assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, action === 'Pause']);
    await assertNoStopReport();
  });
}

for (const preparing of [false, true]) for (const outcome of ['advance', 'cancel', 'failure']) {
  const phase = preparing ? 'AVPlay preparation' : 'playback negotiation';
  test('Next during ' + phase + ' keeps startup silent until ' + outcome, async () => {
    await mockAvplay({ holdPrepare: preparing }); episodeChain(); const [socket] = await castFromHome();
    fixture.holdPlayback = !preparing;
    const path = '**/Users/viewer/Items/episode-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      await gate;
      if (outcome === 'failure') await route.fulfill({ status: 503, json: {} });
      else await route.continue();
    }, { times: 1 });
    const lookup = page.waitForRequest(path);
    sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source' });
    await lookup;
    if (preparing) await page.waitForFunction(() => window.__avplay.busy);
    else await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
    try {
      sendRemote(socket, 'NextTrack'); await flushRemote(socket);
      if (preparing) await page.evaluate(() => window.__avplay.prepared());
      else { fixture.holdPlayback = false; fixture.playbackResponse(); }
      await assertSkippedStartup();
      if (outcome === 'cancel') {
        sendRemote(socket, 'PreviousTrack'); await flushRemote(socket, 'Skip canceled');
      }
    } finally { release(); }
    if (outcome === 'advance') {
      if (preparing) {
        await page.waitForFunction(() => window.__avplay.opens.length === 2 && window.__avplay.busy);
        await page.evaluate(() => window.__avplay.prepared());
      }
      const next = (await waitStarts(1)).body;
      assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, false]);
    } else {
      await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
      assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
      assert.equal((await waitStarts(1)).body.ItemId, movie.Id);
      assert.equal(await page.locator('#toggle-play').textContent(), 'Pause');
    }
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  });
}

test('canceling Next during cast startup restores normal playback without an explicit Play', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, 'episode-2']);
  await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'NextTrack'); await flushRemote(socket, 'Skip queued');
  fixture.holdEpisodeDetail = 'episode-2'; fixture.episodeDetailResponse();
  await waitRequest('/Users/viewer/Items/episode-2');
  try {
    await assertSkippedStartup();
    sendRemote(socket, 'PreviousTrack'); await flushRemote(socket);
    assert.equal((await waitStarts(1)).body.ItemId, episode.Id);
    assert.equal(await page.locator('#toggle-play').textContent(), 'Pause');
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
});

for (const device of ['phone', 'TV']) for (const pauseFirst of [true, false]) {
  test(device + ' Play during cast startup targets only the destination after ' +
      (pauseFirst ? 'Pause then Next' : 'Next then Pause'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [episode.Id, 'episode-2']);
    await waitRequest('/Users/viewer/Items/episode-1');
    if (pauseFirst) sendRemote(socket, 'Pause');
    sendRemote(socket, 'NextTrack');
    if (!pauseFirst) sendRemote(socket, 'Pause');
    if (device === 'phone') sendRemote(socket, 'Unpause');
    await flushRemote(socket);
    if (device === 'TV') await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 415 })));
    fixture.holdEpisodeDetail = 'episode-2'; fixture.episodeDetailResponse();
    await waitRequest('/Users/viewer/Items/episode-2');
    try {
      await assertSkippedStartup();
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const next = (await waitStarts(1)).body;
    assert.deepEqual([next.ItemId, next.IsPaused], ['episode-2', false]);
  });
}

for (const outcome of ['audio lookup first', 'original stream first', 'audio lookup fails', 'skip canceled']) {
  test('Next during a startup audio change keeps the skipped title silent with ' + outcome, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdPlayback = true;
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source', StartPositionTicks: 0 });
    await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
    await waitRequest('/Users/viewer/Items/episode-1');
    const path = '**/Users/viewer/Items/movie-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const failed = outcome === 'audio lookup fails';
    await page.route(path, async route => {
      await gate;
      if (failed) await route.fulfill({ status: 503, json: {} });
      else await route.continue();
    }, { times: 1 });
    const lookup = page.waitForRequest(path);
    sendTrackCommand(socket, 'SetAudioStreamIndex', 3); await lookup;
    sendRemote(socket, 'NextTrack'); await flushRemote(socket);
    fixture.holdPlayback = false;
    const originalFirst = outcome === 'original stream first';
    try {
      if (originalFirst) {
        fixture.playbackResponse();
        await assertSkippedStartup();
      }
    } finally { release(); }
    if (failed) {
      await page.locator('#notice').filter({ hasText: '503' }).waitFor();
      fixture.playbackResponse();
    }
    await assertSkippedStartup(originalFirst ? 2 : 1);
    if (!failed) {
      const posts = fixture.requests.filter(req => req.path === '/Items/movie-1/PlaybackInfo' && req.method === 'POST');
      assert.equal(posts.at(-1).body.AudioStreamIndex, 3);
    }
    if (outcome === 'skip canceled') {
      sendRemote(socket, 'PreviousTrack'); await flushRemote(socket, 'Skip canceled');
      assert.equal(await page.evaluate(() => window.__avplay.playing), true);
    }
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    if (outcome === 'skip canceled') {
      await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
      assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    } else {
      const next = (await waitStarts(1)).body;
      assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, false]);
    }
  });
}

for (const device of ['phone', 'TV']) {
  test(device + ' Play during an audio change and Next keeps the outgoing movie paused', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    const path = '**/Users/viewer/Items/movie-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
    const lookup = page.waitForRequest(path);
    sendCast(socket, [movie.Id], { StartPositionTicks: 120000000, AudioStreamIndex: 3 });
    await lookup;
    try {
      sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause');
      if (device === 'phone') sendRemote(socket, 'Unpause');
      await flushRemote(socket);
      if (device === 'TV') await page.locator('#toggle-play').press('Enter');
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    } finally { release(); }
    const changed = (await waitTrackUpdate(3)).body;
    assert.deepEqual([changed.ItemId, changed.IsPaused], [movie.Id, true]);
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, false]);
  });
}

test('a failed skip applies deferred Play to the original movie', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Users/viewer/Items/episode-1?**', async route => {
    await gate; await route.fulfill({ status: 503, json: {} });
  });
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  try {
    sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause'); sendRemote(socket, 'Unpause');
    await flushRemote(socket);
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  } finally { release(); }
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
});

test('a phone track change preserves a pending skip, pause and destination seek', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause'); remoteSeek(socket, 90);
  const reloaded = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
  sendCast(socket, [movie.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
  await reloaded;
  const changed = (await waitTrackUpdate(3)).body;
  assert.deepEqual([changed.ItemId, changed.AudioStreamIndex, changed.IsPaused], [movie.Id, 3, true]);
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  const next = (await waitStarts(2)).body;
  assert.deepEqual([next.ItemId, next.IsPaused, next.PositionTicks], [episode.Id, true, 900000000]);
});

test('stopping a paused skip keeps the destination resume position locally and on Jellyfin', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: 900000000 } };
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  sendRemote(socket, 'Pause'); sendRemote(socket, 'NextTrack');
  const start = (await waitStarts(2)).body;
  assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], [episode.Id, true, 900000000]);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  const stopped = page.waitForRequest(req => req.url().endsWith('/Sessions/Playing/Stopped') && req.postDataJSON().ItemId === episode.Id);
  sendRemote(socket, 'Stop');
  assert.equal((await stopped).postDataJSON().PositionTicks, 900000000);
  await page.locator('#player').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
});

for (const seek of [null, 0, 40]) {
  test('Pause during skip negotiation preserves ' + (seek === null ? 'saved progress' : 'a seek to ' + seek + 's'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: 900000000 } };
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    fixture.holdPlayback = true;
    sendRemote(socket, 'NextTrack'); await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
    if (seek !== null) remoteSeek(socket, seek);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    fixture.holdPlayback = false; fixture.playbackResponse();
    const expected = (seek ?? 90) * 10000000;
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], [episode.Id, true, expected]);
    const stopped = page.waitForRequest(req => req.url().endsWith('/Sessions/Playing/Stopped') && req.postDataJSON().ItemId === episode.Id);
    await samsungBack();
    assert.equal((await stopped).postDataJSON().PositionTicks, expected);
  });
}

for (const seek of [null, 0, 40]) {
  const label = seek === null ? 'saved progress' : 'a seek to ' + seek + 's';
  test('Pause after changing audio during Next preserves ' + label, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    fixture.holdPlayback = true;
    sendRemote(socket, 'NextTrack'); await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
    const changed = page.waitForRequest(req => req.url().endsWith('/Items/episode-1/PlaybackInfo') &&
      req.postDataJSON()?.AudioStreamIndex === 3);
    // Exercise seeks both before and after the replacement negotiation begins.
    const duringLookup = seek === 40;
    if (duringLookup) {
      await page.locator('.detail-hero h1').filter({ hasText: episode.Name }).waitFor();
      fixture.holdEpisodeDetail = episode.Id;
    }
    const ready = duringLookup ? page.waitForRequest('**/Users/viewer/Items/episode-1?**') : changed;
    sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: 0 });
    await ready;
    if (seek !== null) remoteSeek(socket, seek);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    if (duringLookup) {
      fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
      await changed; await flushRemote(socket);
    }
    fixture.holdPlayback = false; fixture.playbackResponse();
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.PositionTicks, start.IsPaused, start.AudioStreamIndex], [(seek ?? 12) * 10000000, true, 3]);
  });
}

for (const track of [{ AudioStreamIndex: 3 }, { SubtitleStreamIndex: -1 }]) {
  test('a fresh mixed cast with only ' + Object.keys(track)[0] + ' replaces a paused episode queue', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 200000000, AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
    await waitStarts(1); sendRemote(socket, 'Pause'); await flushRemote(socket);
    sendCast(socket, [episode.Id, movie.Id], { StartPositionTicks: 800000000, ...track });
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.PositionTicks, start.IsPaused, start.AudioStreamIndex, start.SubtitleStreamIndex],
      [800000000, false, track.AudioStreamIndex ?? 1, -1]);
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
  });
}

for (const duringStartup of [false, true]) {
  test('a mixed recast at the same position replaces the episode queue ' + (duringStartup ? 'during negotiation' : 'while paused'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdPlayback = duringStartup;
    sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 200000000, AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
    if (duringStartup) await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
    else await waitStarts(1);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    fixture.holdPlayback = false;
    sendCast(socket, [episode.Id, movie.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
    const count = duringStartup ? 1 : 2;
    const start = (await waitStarts(count)).body;
    sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(count + 1)).body;
    assert.deepEqual([start.IsPaused, start.AudioStreamIndex, start.SubtitleStreamIndex, next.ItemId], [false, 3, -1, movie.Id]);
  });
}

async function holdExpandedPlay(socket, nextId = 'episode-2') {
  const path = '**/Users/viewer/Items/episode-1?**';
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => {
    const status = await gate;
    if (status) await route.fulfill({ status, json: {} });
    else await route.continue();
  }, { times: 1 });
  const lookup = page.waitForRequest(path);
  sendCast(socket, [episode.Id, nextId], { StartPositionTicks: 300000000, AudioStreamIndex: 3 });
  await lookup;
  return release;
}

test('a recast listing only some remaining episodes replaces the previous queue', async () => {
  await mockAvplay(); episodeChain();
  fixture.episodes.push({ ...fixture.episodes[1], Id: 'episode-3', Name: 'Finale', IndexNumber: 2 });
  const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000, SubtitleStreamIndex: 2 });
  await waitStarts(1);
  sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 300000000, AudioStreamIndex: 3 });
  const recast = (await waitStarts(2)).body;
  sendRemote(socket, 'NextTrack');
  const next = (await waitStarts(3)).body;
  assert.deepEqual([recast.AudioStreamIndex, recast.SubtitleStreamIndex, next.ItemId], [3, -1, 'episode-2']);
  assert.equal(await page.locator('#next-episode').isDisabled(), true);
});

for (const expanded of [true, false]) {
  test('a pending replacement queue survives a ' + (expanded ? 'series-expanded' : 'single-item') + ' subtitle command', async () => {
    await mockAvplay(); episodeChain();
    fixture.episodes.push({ ...fixture.episodes[1], Id: 'episode-3', Name: 'Finale', IndexNumber: 3 });
    const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000 });
    await waitStarts(1);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    const release = await holdExpandedPlay(socket);
    try {
      sendCast(socket, expanded ? [episode.Id, 'episode-2', 'episode-3'] : [episode.Id],
        { StartPositionTicks: 300000000, SubtitleStreamIndex: 2 });
      const changed = (await waitStarts(2)).body;
      assert.deepEqual([changed.IsPaused, changed.AudioStreamIndex, changed.SubtitleStreamIndex], [false, 3, 2]);
    } finally { release(); }
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(3)).body.ItemId, 'episode-2');
    assert.equal(await page.locator('#next-episode').isDisabled(), true);
  });
}

test('failed item lookup during an expanded track change preserves Next, Pause and Seek', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000 });
  await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  const release = await holdExpandedPlay(socket);
  sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause'); remoteSeek(socket, 75);
  await flushRemote(socket);
  release(503);
  const next = (await waitStarts(2)).body;
  assert.deepEqual([next.ItemId, next.PositionTicks, next.IsPaused], [movie.Id, 750000000, true]);
  await page.locator('#notice').filter({ hasText: 'HTTP 503' }).waitFor();
});

test('Resync audio keeps an expanded track change pending on the same episode', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000, SubtitleStreamIndex: 2 });
  await waitStarts(1);
  const release = await holdExpandedPlay(socket);
  await page.locator('#resync-audio').click();
  await waitStarts(2);
  release();
  const changed = (await waitTrackUpdate(3)).body;
  assert.deepEqual([changed.AudioStreamIndex, changed.SubtitleStreamIndex], [3, 2]);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
});

test('TV Forward adds to an earlier phone seek while validating an expanded track change', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000 });
  await waitStarts(1);
  const release = await holdExpandedPlay(socket);
  remoteSeek(socket, 90); await flushRemote(socket);
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 417, cancelable: true })));
  await page.waitForFunction(() => window.__avplay.time >= 120000);
  release();
  const changed = (await waitTrackUpdate(3)).body;
  assert.deepEqual([changed.AudioStreamIndex, Math.floor(changed.PositionTicks / 10000000)], [3, 120]);
});

for (const [action, seconds] of [['Forward', 120], ['Rewind', 60], ['timeline click', 90]]) {
  test('TV ' + action + ' follows a pending phone seek during a track change', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    await waitStarts(1);
    fixture.holdEpisodeDetail = episode.Id;
    const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
    sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
    await lookup;
    try {
      remoteSeek(socket, action === 'timeline click' ? 50 : 90); await flushRemote(socket);
      if (action === 'timeline click') await page.locator('#timeline').click();
      else await page.evaluate(keyCode => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true })),
        action === 'Forward' ? 417 : 412);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const changed = (await waitTrackUpdate(3)).body;
    assert.equal(Math.floor(changed.PositionTicks / 10000000), seconds);
  });
}

for (const recast of [false, true]) {
  test('completion during queue validation ' + (recast ? 'allows a new cast' : 'discards the old track change'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000, SubtitleStreamIndex: 2 });
    await waitStarts(1);
    const release = await holdExpandedPlay(socket, recast ? movie.Id : 'episode-2');
    await finishEpisodeFixture(true);
    await page.getByRole('button', { name: 'Play next title', exact: true }).waitFor();
    const validated = page.waitForResponse(response => response.url().includes('StartItemId=episode-1'));
    release(); await (await validated).finished();
    if (recast) {
      const replay = (await waitStarts(2)).body;
      assert.deepEqual([replay.ItemId, replay.PositionTicks, replay.AudioStreamIndex], [episode.Id, 300000000, 3]);
    } else {
      sendRemote(socket, 'NextTrack');
      assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    }
  });
}

test('overlapping expanded audio and subtitle changes keep the paused cast queue', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000 });
  await waitStarts(1); sendRemote(socket, 'Pause'); await flushRemote(socket);
  const release = await holdExpandedPlay(socket);
  sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 300000000, SubtitleStreamIndex: 2 });
  const changed = (await waitTrackUpdate(3)).body;
  release();
  assert.deepEqual([changed.IsPaused, changed.AudioStreamIndex, changed.SubtitleStreamIndex], [true, 3, 2]);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

for (const previous of [true, false]) {
  test((previous ? 'Previous' : 'Next') + ' during expanded track validation uses the original queue index', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, ['episode-2', episode.Id, movie.Id], {
      StartIndex: 1, MediaSourceId: 'source', StartPositionTicks: 300000000, SubtitleStreamIndex: 2
    });
    await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled && !document.querySelector('#next-episode').disabled);
    const release = await holdExpandedPlay(socket);
    const id = previous ? 'episode-2' : movie.Id;
    const started = page.waitForRequest(req => req.url().endsWith('/Sessions/Playing') && req.postDataJSON().ItemId === id);
    sendRemote(socket, previous ? 'PreviousTrack' : 'NextTrack');
    sendRemote(socket, 'Pause'); remoteSeek(socket, 75); await flushRemote(socket);
    release();
    const next = (await started).postDataJSON();
    assert.deepEqual([next.IsPaused, next.PositionTicks], [true, 750000000]);
  });
}

for (const outcome of ['same track', 'item error', 'series error', 'fresh cast']) {
  test('Unpause during expanded track validation targets the surviving stream after ' + outcome, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const fresh = outcome === 'fresh cast';
    sendCast(socket, [episode.Id, movie.Id], {
      MediaSourceId: 'source', StartPositionTicks: 300000000, AudioStreamIndex: outcome === 'same track' ? 3 : 1
    });
    await waitStarts(1);
    sendRemote(socket, 'Pause'); await flushRemote(socket, 'Paused');
    const release = await holdExpandedPlay(socket, fresh ? movie.Id : 'episode-2');
    if (outcome === 'series error') {
      fixture.failNextEpisode = true;
      await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 415, cancelable: true })));
    } else {
      sendRemote(socket, 'Unpause'); await flushRemote(socket, 'Play requested');
    }
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    release(outcome === 'item error' ? 503 : undefined);
    if (outcome.endsWith('error')) await page.locator('#notice').filter({ hasText: 'HTTP 503' }).waitFor();
    if (fresh) assert.equal((await waitStarts(2)).body.IsPaused, false);
    await page.waitForFunction(() => window.__avplay.playing);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), fresh ? 2 : 1);
  });
}

test('failed episode validation during initial casting keeps the requested title and queue', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000, SubtitleStreamIndex: 2 });
  await waitRequest('/Users/viewer/Items/episode-1');
  fixture.holdEpisodeDetail = null;
  fixture.failNextEpisode = true;
  sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
  await waitRequest('/Shows/series-1/Episodes', 'GET', req => req.query.StartItemId === episode.Id);
  fixture.episodeDetailResponse();
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.ItemId, start.PositionTicks, start.AudioStreamIndex, start.SubtitleStreamIndex],
    [episode.Id, 200000000, 3, 2]);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

test('failed episode validation preserves pause, tracks and queue', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], { StartPositionTicks: 300000000, AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
  await waitStarts(1); sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.failNextEpisode = true;
  sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 300000000, AudioStreamIndex: 3 });
  await page.locator('#notice').filter({ hasText: 'HTTP 503' }).waitFor();
  fixture.failNextEpisode = false;
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  sendRemote(socket, 'NextTrack');
  const next = (await waitStarts(2)).body;
  assert.deepEqual([next.ItemId, next.IsPaused], [movie.Id, true]);
  const stopped = (await waitRequest('/Sessions/Playing/Stopped')).body;
  assert.deepEqual([stopped.AudioStreamIndex, stopped.SubtitleStreamIndex], [1, 2]);
});

test('Jellyfin expanding a phone track change preserves pause, subtitles and original queue order', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, ['episode-2', episode.Id, movie.Id], { StartIndex: 1, SubtitleStreamIndex: 2 });
  await waitStarts(1); sendRemote(socket, 'Pause'); await flushRemote(socket);
  sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
  const start = (await waitTrackUpdate(3)).body;
  assert.deepEqual([start.AudioStreamIndex, start.SubtitleStreamIndex, start.IsPaused], [3, 2, true]);
  await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

test('Pause during negotiation suspends the startup timeout until Play', async () => {
  await mockAvplay({ holdPrepare: true }); const [socket] = await castFromHome();
  await page.clock.install(); fixture.holdPlayback = true;
  sendCast(socket, [movie.Id]); await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.holdPlayback = false; fixture.playbackResponse();
  await page.waitForFunction(() => window.__avplay.busy);
  await page.clock.runFor(21000);
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo')).length, 1);
  sendRemote(socket, 'Unpause'); await flushRemote(socket, 'Resumed');
  await page.evaluate(() => window.__avplay.prepared());
  assert.equal((await waitStarts(1)).body.IsPaused, false);
});

test('late Home shelves keep Continue watching at the top before the viewer navigates', async () => {
  await page.setViewportSize({ width: 1280, height: 648 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  for (const [path, item] of [['Users/viewer/Items/Resume', movie], ['Shows/NextUp', episode]]) {
    await page.route('**/' + path + '?**', async route => {
      await gate;
      await route.fulfill({ json: { Items: Array.from({ length: 12 }, (_, i) => ({ ...item, Id: item.Id + '-' + i })) } });
    });
  }
  fixture.recentCount = 24;
  try {
    await login();
    await page.locator('[data-shelf="Recently added movies"] .card').first().waitFor();
  } finally { release(); }
  await page.locator('[data-shelf="Up next"] .card').first().waitFor();
  const first = page.locator('[data-shelf="Continue watching"] .card').first();
  await first.waitFor();
  assert.deepEqual(await first.evaluate(node => [window.scrollY, node === document.activeElement]), [0, true]);
});

test('a late Home shelf keeps the current remote cursor visible on the same card', async () => {
  await page.setViewportSize({ width: 1280, height: 648 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Users/viewer/Items/Resume?**', async route => {
    await gate;
    await route.fulfill({ json: { Items: Array.from({ length: 12 }, (_, i) => ({ ...movie, Id: 'resume-' + i })) } });
  });
  fixture.recentCount = 24;
  const cards = page.locator('[data-shelf="Recently added movies"] .card');
  try {
    await login(); await cards.first().focus(); await page.keyboard.press('ArrowRight');
    assert.equal(await cards.nth(1).evaluate(node => node === document.activeElement), true);
  } finally { release(); }
  await page.locator('[data-shelf="Continue watching"] .card').nth(11).waitFor();
  assert.equal(await cards.nth(1).evaluate(node => {
    const rect = node.getBoundingClientRect();
    return node === document.activeElement && rect.top >= 0 && rect.bottom <= window.innerHeight;
  }), true);
});

for (const previous of [false, true]) {
  const command = previous ? 'PreviousTrack' : 'NextTrack';
  test('two rapid ' + command + ' commands skip two queue entries while a lookup is pending', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id, 'episode-2'], { StartIndex: previous ? 2 : 0 });
    await waitStarts(1); await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, command); sendRemote(socket, command);
    assert.equal((await waitStarts(2)).body.ItemId, previous ? movie.Id : 'episode-2');
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    sendRemote(socket, previous ? 'NextTrack' : 'PreviousTrack');
    assert.equal((await waitStarts(3)).body.ItemId, episode.Id);
  });
}

test('PreviousTrack on Up next returns to the previous queue item', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  await page.evaluate(() => localStorage.setItem('moonfin.tv.autoplay-next', 'false'));
  sendCast(socket, ['episode-2', episode.Id, movie.Id], { StartIndex: 1 }); await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
  await finishEpisodeFixture(true);
  await page.getByRole('button', { name: 'Play next title', exact: true }).waitFor();
  sendRemote(socket, 'PreviousTrack');
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
});

for (const automatic of [true, false]) {
  test('AVPlay uses the ' + (automatic ? 'longer autoplay' : 'regular manual') + ' buffer after episode completion', async () => {
    await mockAvplay(); episodeChain(); const cards = await seriesCards();
    await cards.first().click(); await waitStarts(1);
    const buffers = () => page.evaluate(() => {
      const { buffers, bufferTimeout } = window.__avplay;
      return [buffers.PLAYER_BUFFER_FOR_PLAY.amount, buffers.PLAYER_BUFFER_FOR_RESUME.amount, bufferTimeout];
    });
    assert.deepEqual(await buffers(), [4, 4, 5]);
    await page.clock.install();
    await page.evaluate(() => {
      window.webapis.avplay.prepareAsync = done => { window.finishNextPrepare = done; };
    });
    await finishEpisodeFixture(true);
    const playNext = page.getByRole('button', { name: 'Play next episode', exact: true });
    await playNext.waitFor();
    if (automatic) await page.clock.runFor(5100); else await playNext.click();
    await page.waitForFunction(() => !!window.finishNextPrepare);
    assert.deepEqual(await buffers(), automatic ? [8, 8, 10] : [4, 4, 5]);
    if (automatic) await page.clock.runFor(9500);
    assert.equal(fixture.requests.filter(req => req.path === '/Items/episode-2/PlaybackInfo').length, 1);
    await page.clock.resume(); await page.evaluate(() => window.finishNextPrepare());
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 2);
  });
}

for (const releaseEarly of [false, true]) {
  test('paused queue return keeps the latest stop ' + (releaseEarly ? 'acknowledged during prefetch' : 'still awaiting acknowledgement'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const path = '**/Sessions/Playing/Stopped';
    await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
    sendCast(socket, [episode.Id, movie.Id]); await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
    const stopped = page.waitForRequest(path);
    if (releaseEarly) fixture.holdEpisodeDetail = episode.Id;
    try {
      sendRemote(socket, 'Pause'); sendRemote(socket, 'NextTrack');
      assert.equal((await stopped).postDataJSON().PositionTicks, 900000000);
      await waitStarts(2);
      if (releaseEarly) {
        const response = page.waitForResponse(path);
        release(); await (await response).finished();
        fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
      }
      await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
      sendRemote(socket, 'PreviousTrack');
      const start = (await waitStarts(3)).body;
      assert.deepEqual([start.ItemId, start.PositionTicks, start.IsPaused], [episode.Id, 900000000, true]);
    } finally { release(); }
  });
}

for (const longer of [true, false]) {
  test('casting a ' + (longer ? 'longer' : 'shorter') + ' cut checks the position against the selected source', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    if (!longer) await page.evaluate(() => { window.webapis.avplay.getDuration = () => 120000; });
    const duration = longer ? 1200000000 : 1800000000;
    fixture.episodes[0] = { ...episode, RunTimeTicks: duration, MediaSources: [
      { Id: 'other', RunTimeTicks: duration }, { Id: 'source', RunTimeTicks: longer ? 1800000000 : 1200000000 }
    ] };
    sendCast(socket, [episode.Id], { MediaSourceId: 'source', StartPositionTicks: 1500000000 });
    assert.equal((await waitStarts(1)).body.PositionTicks, longer ? 1500000000 : 0);
  });
}

for (const longer of [true, false]) {
  for (const discover of [false, true]) {
    test('detail Resume uses the ' + (longer ? 'longer' : 'shorter') + ' cut from ' + (discover ? 'PlaybackInfo' : 'item details'), async () => {
      episodeChain();
      const source = { ...episode.MediaSources[0], RunTimeTicks: longer ? 1800000000 : 1200000000 };
      fixture.episodes[0] = { ...episode, RunTimeTicks: longer ? 1200000000 : 1800000000,
        MediaSources: discover ? [] : [source], UserData: { PlaybackPositionTicks: 1500000000 } };
      if (discover) {
        await page.route('**/Items/episode-1/PlaybackInfo', route => route.request().method() === 'GET'
          ? route.fulfill({ json: { MediaSources: [source] } }) : route.continue());
      }
      await login();
      if (!longer) await page.evaluate(() => Object.defineProperty(document.getElementById('video'), 'duration', { value: 120 }));
      await page.getByRole('button', { name: series.Name, exact: true }).click();
      await page.getByRole('button', { name: /^Next up:/ }).click();
      const primary = page.locator('.play-actions .primary');
      const restart = page.getByRole('button', { name: 'Play from beginning', exact: true });
      if (!discover) {
        assert.equal(await primary.textContent(), longer ? 'Resume at 2:30' : 'Play');
        assert.equal(await restart.isVisible(), longer);
      }
      await primary.click();
      assert.equal((await waitStarts(1)).body.PositionTicks, longer ? 1500000000 : 0);
      assert.equal(await primary.textContent(), longer ? 'Resume at 2:30' : 'Play');
      // Finish reporting here so a pagehide beacon cannot reach the next fixture.
      await page.locator('#stop-playback').click();
      await waitRequest('/Sessions/Playing/Stopped');
    });
  }
}

for (const action of ['episode card', 'paused Next', 'Pause during Next']) {
  test(action + ' keeps progress beyond a stale library runtime until PlaybackInfo confirms it', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000,
      MediaSources: [{ ...movie.MediaSources[0], RunTimeTicks: 1200000000 }],
      UserData: { PlaybackPositionTicks: 1500000000 } };
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const path = '**/Items/episode-1/PlaybackInfo';
    await page.route(path, async route => {
      if (action === 'Pause during Next') await pending;
      await route.fulfill({ json: { MediaSources: [{ Id: 'source', RunTimeTicks: 1800000000, SupportsDirectPlay: true }] } });
    });
    if (action === 'episode card') {
      sendCast(socket, [episode.Id], { MediaSourceId: 'source', StartPositionTicks: 0 }); await waitStarts(1);
      await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(150000));
      await samsungBack(); await waitRequest('/Sessions/Playing/Stopped');
      assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 2:30');
      await page.locator('.episode-list .episode-card').first().click();
    } else {
      sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
      if (action === 'paused Next') sendRemote(socket, 'Pause');
      const requested = page.waitForRequest(path);
      sendRemote(socket, 'NextTrack'); await requested;
      if (action === 'Pause during Next') {
        try { sendRemote(socket, 'Pause'); await flushRemote(socket); } finally { release(); }
      }
    }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], [episode.Id, action !== 'episode card', 1500000000]);
  });
}

test('a late episode detail response keeps the negotiated runtime and Resume button', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[1].MediaSources = [{ ...movie.MediaSources[0], RunTimeTicks: 1200000000 }];
  await page.route('**/Items/episode-2/PlaybackInfo', route => route.fulfill({ json: {
    MediaSources: [{ Id: 'source', RunTimeTicks: 1800000000, SupportsDirectPlay: true }]
  } }));
  sendCast(socket, [episode.Id, 'episode-2']); await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  fixture.holdEpisodeDetail = 'episode-2';
  sendRemote(socket, 'NextTrack'); await waitStarts(2);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(150000));
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  await page.locator('.detail-copy .metadata').waitFor(); await samsungBack();
  assert.match(await page.locator('.detail-copy .metadata').textContent(), /3 min/);
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 2:30');
});

test('detail Resume preserves a saved position until the source ID gets a duration', async () => {
  await mockAvplay(); episodeChain();
  fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000, MediaSources: [{ Id: 'source' }],
    UserData: { PlaybackPositionTicks: 1500000000 } };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [
    { Id: 'source', RunTimeTicks: 1800000000, SupportsDirectPlay: true }
  ] } }));
  await login(true, openPackagedLogin);
  await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.getByRole('button', { name: /^Next up:/ }).click();
  const primary = page.locator('.play-actions .primary');
  assert.equal(await primary.textContent(), 'Resume at 2:30');
  assert.equal(await page.getByRole('button', { name: 'Play from beginning' }).isVisible(), true);
  await primary.click();
  assert.equal((await waitStarts(1)).body.PositionTicks, 1500000000);
  assert.match(await page.locator('.detail-copy .metadata').textContent(), /3 min/);
});

for (const longer of [true, false]) {
  test('cast waits for PlaybackInfo to validate a ' + (longer ? 'longer' : 'shorter') + ' cut with no library duration', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, RunTimeTicks: longer ? 1200000000 : 1800000000,
      MediaSources: [{ Id: 'default' }, { Id: 'selected' }] };
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [
      { Id: 'selected', RunTimeTicks: longer ? 1800000000 : 1200000000, SupportsDirectPlay: true }
    ] } }));
    sendCast(socket, [episode.Id], { MediaSourceId: 'selected', StartPositionTicks: 1500000000 });
    const start = (await waitStarts(1)).body;
    assert.equal(start.PositionTicks, longer ? 1500000000 : 0);
    await samsungBack();
    assert.match(await page.locator('.detail-copy .metadata').textContent(), longer ? /3 min/ : /2 min/);
    assert.equal(await page.locator('.play-actions .primary').textContent(), longer ? 'Resume at 2:30' : 'Play');
  });
}

test('a stale library file duration cannot reset a cast before AVPlay confirms its runtime', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000,
    MediaSources: [{ ...episode.MediaSources[0], RunTimeTicks: 1200000000 }] };
  sendCast(socket, [episode.Id], { MediaSourceId: 'source', StartPositionTicks: 1500000000 });
  assert.equal((await waitStarts(1)).body.PositionTicks, 1500000000);
  await samsungBack();
  assert.match(await page.locator('.detail-copy .metadata').textContent(), /3 min/);
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 2:30');
});

for (const position of [150, 180]) {
  test('a cut without duration metadata checks the ' + position + 's resume point against AVPlay', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000,
      MediaSources: [{ Id: 'short', RunTimeTicks: 1200000000 }, { Id: 'extended' }] };
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: {
      MediaSources: [{ Id: 'extended', SupportsDirectPlay: true }]
    } }));
    sendCast(socket, [episode.Id], { MediaSourceId: 'extended', StartPositionTicks: position * 10000000 });
    const start = (await waitStarts(1)).body;
    const expected = position === 180 ? 0 : position;
    assert.deepEqual([start.MediaSourceId, start.PositionTicks], ['extended', expected * 10000000]);
    assert.equal(await page.locator('#player-time').textContent(), expected ? '2:30 / 3:00' : '0:00 / 3:00');
  });
}

for (const before of [true, false]) {
  test('another Next keeps Unpause after pausing ' + (before ? 'before' : 'during') + ' a pending skip', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id, 'episode-2']); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    if (before) sendRemote(socket, 'Pause');
    sendRemote(socket, 'NextTrack');
    if (!before) sendRemote(socket, 'Pause');
    sendRemote(socket, 'Unpause'); sendRemote(socket, 'NextTrack');
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused], ['episode-2', false]);
  });
}

test('Previous cancels a pending Next without leaving the current queue item', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, ['episode-2', movie.Id, episode.Id], { StartIndex: 1 }); await waitStarts(1);
  await waitRequest('/Users/viewer/Items/episode-1');
  await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
  sendRemote(socket, 'NextTrack'); sendRemote(socket, 'PreviousTrack'); await flushRemote(socket);
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  assert.equal(await page.locator('#player-title').textContent(), movie.Name);
  assert.equal(fixture.requests.some(req => req.path.endsWith('/Stopped') && req.body.ItemId === movie.Id), false);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

for (const failed of [false, true]) for (const play of [true, false]) {
  test('canceling Next keeps ' + (play ? 'Play' : 'Pause') + ' when an audio lookup ' +
      (failed ? 'fails' : 'succeeds'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause');
    if (play) sendRemote(socket, 'Unpause');
    await flushRemote(socket, 'Waiting for next');
    const path = '**/Users/viewer/Items/movie-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      await gate;
      if (failed) await route.fulfill({ status: 503, json: {} });
      else await route.continue();
    }, { times: 1 });
    const lookup = page.waitForRequest(path);
    sendTrackCommand(socket, 'SetAudioStreamIndex', 3); await lookup;
    try {
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
      sendRemote(socket, 'PreviousTrack'); await flushRemote(socket);
    } finally { release(); }
    if (failed) await page.locator('#notice').filter({ hasText: '503' }).waitFor();
    else assert.equal((await waitTrackUpdate(3)).body.IsPaused, !play);
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    assert.equal(await page.evaluate(() => window.__avplay.playing), play);
  });
}

for (const play of [true, false]) {
  test('canceling a pending skip honors the last ' + (play ? 'Play' : 'Pause') + ' on the original movie', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause');
    if (play) sendRemote(socket, 'Unpause');
    await flushRemote(socket, 'Waiting for next');
    assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    sendRemote(socket, 'PreviousTrack'); await flushRemote(socket);
    assert.equal(await page.evaluate(() => window.__avplay.playing), play);
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
  });
}

for (const previous of [false, true]) {
  const command = previous ? 'PreviousTrack' : 'NextTrack';
  test('three rapid ' + command + ' commands count a late deletion in the middle of the jump', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes.push({ ...episode, Id: 'episode-3', Name: 'Third episode', IndexNumber: 3 });
    const ids = [movie.Id, episode.Id, 'episode-missing', 'episode-2', 'episode-3'];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/Users/viewer/Items/episode-1?**', async route => { await gate; await route.continue(); }, { times: 1 });
    await page.route('**/Users/viewer/Items/episode-missing?**', async route => { await gate; await route.continue(); });
    sendCast(socket, previous ? ids.reverse() : ids, { StartIndex: previous ? 4 : 0 });
    await waitStarts(1);
    try {
      const candidate = page.waitForResponse('**/Users/viewer/Items/episode-2?**');
      for (let i = 0; i < 3; i++) sendRemote(socket, command);
      await (await candidate).finished();
      sendRemote(socket, 'Pause'); remoteSeek(socket, 68); await flushRemote(socket);
    } finally { release(); }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], ['episode-3', true, 680000000]);
    sendRemote(socket, previous ? 'NextTrack' : 'PreviousTrack');
    assert.equal((await waitStarts(3)).body.ItemId, 'episode-2');
  });

  test('rapid ' + command + ' waits for a late deletion after the provisional destination loads', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const ids = [movie.Id, 'episode-missing', episode.Id, 'episode-2'];
    const missing = '**/Users/viewer/Items/episode-missing?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(missing, async route => { await gate; await route.continue(); }, { times: 1 });
    const lookup = page.waitForRequest(missing);
    sendCast(socket, previous ? ids.reverse() : ids, { StartIndex: previous ? 3 : 0 });
    await waitStarts(1); await lookup;
    try {
      const provisional = page.waitForResponse('**/Users/viewer/Items/episode-1?**');
      sendRemote(socket, command); sendRemote(socket, command);
      await (await provisional).finished();
      sendRemote(socket, 'Pause'); remoteSeek(socket, 72); await flushRemote(socket);
      await assertNoStopReport();
    } finally { release(); }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], ['episode-2', true, 720000000]);
    assert.equal(fixture.requests.some(req => req.path === '/Items/episode-1/PlaybackInfo' && req.method === 'POST'), false);
  });
}

for (const previous of [false, true]) for (const count of [2, 3]) {
  const command = previous ? 'PreviousTrack' : 'NextTrack';
  test((count === 2 ? 'two' : 'three') + ' rapid ' + command + ' presses keep the last playable title after a late deletion', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const ids = [movie.Id, 'episode-missing', episode.Id];
    if (count === 3) ids.push('episode-2');
    const target = ids.at(-1);
    fixture.holdEpisodeDetail = target;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const missing = '**/Users/viewer/Items/episode-missing?**';
    await page.route(missing, async route => { await gate; await route.continue(); }, { times: 1 });
    const lookup = page.waitForRequest(missing);
    sendCast(socket, previous ? ids.reverse() : ids, { StartIndex: previous ? count : 0 });
    await waitStarts(1); await lookup;
    const deletion = page.waitForResponse(missing);
    try {
      for (let i = 0; i < count; i++) sendRemote(socket, command);
      await waitRequest('/Users/viewer/Items/' + target);
      sendRemote(socket, 'Pause'); remoteSeek(socket, 72); await flushRemote(socket);
    } finally { release(); }
    const response = await deletion;
    assert.equal(response.status(), 404);
    await response.finished();
    await assertNoStopReport();
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], [target, true, 720000000]);
    sendRemote(socket, previous ? 'NextTrack' : 'PreviousTrack');
    assert.equal((await waitStarts(3)).body.ItemId, count === 2 ? movie.Id : episode.Id);
  });
}

for (const previous of [false, true]) for (const delayed of [false, true]) {
  const command = previous ? 'PreviousTrack' : 'NextTrack';
  test('rapid ' + command + ' counts playable titles when deletion is confirmed ' + (delayed ? 'during' : 'before') + ' the skip', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    const ids = [movie.Id, 'episode-missing', episode.Id, 'episode-2'];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const missing = '**/Users/viewer/Items/episode-missing?**';
    if (delayed) await page.route(missing, async route => { await gate; await route.continue(); }, { times: 1 });
    const lookup = page.waitForRequest(delayed ? missing : '**/Users/viewer/Items/episode-1?**');
    sendCast(socket, previous ? ids.reverse() : ids, { StartIndex: previous ? 3 : 0 });
    await waitStarts(1); await lookup;
    try {
      sendRemote(socket, command); sendRemote(socket, command);
      if (delayed) await waitRequest('/Users/viewer/Items/episode-1');
    } finally { release(); }
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    sendRemote(socket, previous ? 'NextTrack' : 'PreviousTrack');
    assert.equal((await waitStarts(3)).body.ItemId, episode.Id);
  });
}

for (const action of ['NextTrack', 'Up next']) {
  test(action + ' skips deleted queue entries and keeps the real destination for Next and Previous', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id, 'episode-missing', 'episode-gone', episode.Id, 'episode-2']);
    await waitStarts(1);
    if (action === 'NextTrack') sendRemote(socket, action);
    else {
      await finishEpisodeFixture(true);
      await page.getByRole('button', { name: 'Play next episode' }).click({ timeout: 2500 });
    }
    assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(3)).body.ItemId, 'episode-2');
    sendRemote(socket, 'PreviousTrack');
    assert.equal((await waitStarts(4)).body.ItemId, episode.Id);
    sendRemote(socket, 'PreviousTrack');
    assert.equal((await waitStarts(5)).body.ItemId, movie.Id);
    assert.equal(fixture.requests.some(req => /episode-(missing|gone)\/PlaybackInfo/.test(req.path)), false);
  });
}

for (const previous of [false, true]) for (const deletedFirst of [false, true]) {
  const command = previous ? 'PreviousTrack' : 'NextTrack';
  test('rapid ' + command + ' keeps a playable neighbor when the final slot disappears ' +
      (deletedFirst ? 'before' : 'after') + ' the neighbor loads', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    const ids = [movie.Id, episode.Id, 'episode-missing'];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const missing = '**/Users/viewer/Items/episode-missing?**';
    await page.route(missing, async route => { await gate; await route.continue(); }, { times: 1 });
    sendCast(socket, previous ? ids.reverse() : ids, { StartIndex: previous ? 2 : 0 });
    await waitStarts(1); await waitRequest('/Users/viewer/Items/episode-1');
    const lookup = page.waitForRequest(missing);
    const response = page.waitForResponse(missing);
    sendRemote(socket, command); sendRemote(socket, command); await lookup;
    sendRemote(socket, 'Pause'); remoteSeek(socket, 72); await flushRemote(socket);
    if (deletedFirst) { release(); await (await response).finished(); }
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    if (!deletedFirst) {
      try {
        await page.waitForFunction(id => !document.getElementById(id).disabled, previous ? 'previous-episode' : 'next-episode');
      } finally { release(); }
    }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], [episode.Id, true, 720000000]);
    sendRemote(socket, previous ? 'NextTrack' : 'PreviousTrack');
    assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
  });
}

test('failed double skip leaves the adjacent queue item available', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  await page.route('**/Users/viewer/Items/episode-3?**', route => route.fulfill({ status: 503, json: {} }));
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [movie.Id, episode.Id, 'episode-3']); await waitStarts(1);
  await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'NextTrack'); sendRemote(socket, 'NextTrack');
  await page.locator('#notice').filter({ hasText: '503' }).waitFor();
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  assert.equal(await page.locator('#player-title').textContent(), movie.Name);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

for (const [key, code, expected] of [['Forward', 417, 30], ['Rewind', 412, 60]]) {
  test('hardware ' + key + ' reaches a pending skip after natural completion', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    try {
      await finishEpisodeFixture(true); await waitRequest('/Sessions/Playing/Stopped');
      sendRemote(socket, 'NextTrack');
      if (key === 'Rewind') remoteSeek(socket, 90);
      await flushRemote(socket);
      await page.evaluate(keyCode => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true })), code);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks], [episode.Id, expected * 10000000]);
  });
}

test('natural completion honors Previous while the previous item loads', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, movie.Id, 'episode-2'], { StartIndex: 1 }); await waitStarts(1);
  await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'PreviousTrack'); await flushRemote(socket);
  await finishEpisodeFixture(true); await waitRequest('/Sessions/Playing/Stopped');
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

test('Previous restores the selected cut and its paused position beyond the default runtime', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000, MediaSources: [
    { Id: 'short', RunTimeTicks: 1200000000 }, { Id: 'source', RunTimeTicks: 1800000000 }
  ] };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: {
    PlaySessionId: 'chosen-cut', MediaSources: [
      { Id: route.request().postDataJSON().MediaSourceId, SupportsDirectPlay: true, DefaultAudioStreamIndex: 1 }
    ]
  } }));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Sessions/Playing/Stopped', async route => { await gate; await route.continue(); }, { times: 1 });
  try {
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 1500000000 });
    await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(151000));
    sendRemote(socket, 'Pause'); sendRemote(socket, 'NextTrack'); await waitStarts(2);
    await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
    sendRemote(socket, 'PreviousTrack');
    const back = (await waitStarts(3)).body;
    assert.deepEqual([back.MediaSourceId, back.PositionTicks, back.IsPaused], ['source', 1510000000, true]);
    await samsungBack();
    await page.getByRole('button', { name: 'Resume at 2:31', exact: true }).waitFor();
  } finally { release(); }
});

for (const position of [null, 0]) {
  test('cast StartPositionTicks ' + position + (position === null ? ' uses saved progress' : ' restarts playback'), async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { StartPositionTicks: position });
    assert.equal((await waitStarts(1)).body.PositionTicks, position === null ? movie.UserData.PlaybackPositionTicks : 0);
  });
}

for (const [replay, working, rejected] of [['Resume', 1, 3], ['episode card', 3, 1]]) {
  test(replay + ' keeps the working tracks after Jellyfin rejects a phone audio change', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, 'episode-2'], {
      MediaSourceId: 'source', AudioStreamIndex: 1, SubtitleStreamIndex: 2, StartPositionTicks: 400000000
    });
    await waitStarts(1);
    if (working !== 1) {
      sendCast(socket, [episode.Id], { AudioStreamIndex: working, StartPositionTicks: 400000000 });
      assert.equal((await waitTrackUpdate(working)).body.AudioStreamIndex, working);
    }
    const path = '**/Items/episode-1/PlaybackInfo';
    await page.route(path, route => {
      if (route.request().postDataJSON().AudioStreamIndex !== rejected) return route.continue();
      return route.fulfill(replay === 'Resume' ? { json: { ErrorCode: 'NoCompatibleStream', MediaSources: [] } }
        : { status: 503, json: {} });
    });
    sendCast(socket, [episode.Id], { AudioStreamIndex: rejected, StartPositionTicks: 400000000 });
    await page.getByRole('button', { name: 'Dismiss', exact: true }).press('Enter');
    const request = page.waitForRequest(path);
    if (replay === 'Resume') await page.getByRole('button', { name: /^Resume at / }).click();
    else await page.locator('.episode-list .card').first().click();
    const body = (await request).postDataJSON();
    assert.deepEqual([body.MediaSourceId, body.AudioStreamIndex, body.SubtitleStreamIndex], ['source', working, 2]);
    assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
  });
}

test('a rejected audio language does not carry over to Next or Previous', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const streams = [{ Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: 3, Language: 'fra' }];
  fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: streams }] }));
  fixture.holdEpisodeDetail = 'episode-2';
  sendCast(socket, [episode.Id, 'episode-2'], { AudioStreamIndex: 1 }); await waitStarts(1);
  await waitRequest('/Users/viewer/Items/episode-2');
  sendRemote(socket, 'NextTrack'); await flushRemote(socket);
  await page.route('**/Items/episode-1/PlaybackInfo', route =>
    route.fulfill({ json: { ErrorCode: 'NoCompatibleStream', MediaSources: [] } }), { times: 1 });
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: 200000000 });
  await page.locator('#player-state').filter({ hasText: 'Loading queued title' }).waitFor();
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  const next = (await waitStarts(2)).body;
  sendRemote(socket, 'PreviousTrack');
  const previous = (await waitStarts(3)).body;
  assert.deepEqual([next.ItemId, next.AudioStreamIndex, previous.ItemId, previous.AudioStreamIndex], ['episode-2', 1, episode.Id, 1]);
});

for (const failure of ['before Next loads', 'after Next loads', 'during stream negotiation', 'with a PlaybackInfo error code']) {
  test('failed phone audio change ' + failure + ' preserves the skip, pause and seek', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id], { AudioStreamIndex: 1, SubtitleStreamIndex: 2 }); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause'); remoteSeek(socket, 90); await flushRemote(socket);
    const rejected = failure === 'with a PlaybackInfo error code';
    const negotiation = rejected || failure === 'during stream negotiation';
    const path = negotiation ? '**/Items/movie-1/PlaybackInfo' : '**/Users/viewer/Items/movie-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      await gate;
      await route.fulfill(rejected ? { json: { ErrorCode: 'NoCompatibleStream', MediaSources: [] } } : { status: 503, json: {} });
    }, { times: 1 });
    const changing = page.waitForRequest(path);
    sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: 200000000 }); await changing;
    if (failure === 'after Next loads') {
      fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
      await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
      release();
    } else {
      release();
      if (negotiation) await page.locator('#player-state').filter({ hasText: 'Loading queued title' }).waitFor();
      else await page.locator('#notice').filter({ hasText: '503' }).waitFor();
      fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    }
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.ItemId, next.IsPaused, next.PositionTicks], [episode.Id, true, 900000000]);
    sendRemote(socket, 'PreviousTrack');
    const previous = (await waitStarts(3)).body;
    assert.deepEqual([previous.ItemId, previous.AudioStreamIndex, previous.SubtitleStreamIndex], [movie.Id, 1, 2]);
  });
}

for (const native of [false, true]) {
  test('Play/Pause on Up next starts the next episode with autoplay off in ' + (native ? 'AVPlay' : 'HTML video'), async () => {
    if (native) await mockAvplay();
    episodeChain(); await openEpisode(native ? openPackagedLogin : openLogin);
    await page.evaluate(() => localStorage.setItem('moonfin.tv.autoplay-next', 'false'));
    await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
    await finishEpisodeFixture(native);
    await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 10252, bubbles: true, cancelable: true })));
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.ItemId, next.IsPaused], ['episode-2', false]);
  });
}

for (const previous of [false, true]) {
  test('TV ' + (previous ? 'Previous' : 'Next') + ' during a phone audio change reaches the requested queue item', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id, 'episode-2'], { StartIndex: 1 }); await waitStarts(1);
    const button = page.locator(previous ? '#previous-episode' : '#next-episode');
    await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled && !document.querySelector('#next-episode').disabled);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const path = '**/Users/viewer/Items/movie-1?**';
    await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
    const lookup = page.waitForRequest(path);
    sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: 200000000 }); await lookup;
    // A fast queue lookup can skip the outgoing stream before its replacement starts.
    const destination = page.waitForRequest(req => req.url().endsWith('/Sessions/Playing') && req.postDataJSON().ItemId !== movie.Id, { timeout: 4000 });
    try { await button.click(); } finally { release(); }
    assert.equal((await destination).postDataJSON().ItemId, previous ? episode.Id : 'episode-2');
  });
}

test('AVPlay Pause during a seek before the first clock update reports paused from the start', async () => {
  await mockAvplay({ holdClock: true, holdSeek: true }); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { StartPositionTicks: 0 });
  await page.waitForFunction(() => window.__avplay.playing);
  remoteSeek(socket, 60); await page.waitForFunction(() => window.__avplay.busy);
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  await page.evaluate(() => window.__avplay.seekDone());
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.PositionTicks, start.IsPaused], [600000000, true]);
  const progress = await waitRequest('/Sessions/Playing/Progress');
  assert.deepEqual([progress.body.PositionTicks, progress.body.IsPaused], [600000000, true]);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
});

test('Previous keeps the phone-selected cut when Next cancels the first negotiation', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'default-cut' }, ...episode.MediaSources] };
  const path = '**/Items/episode-1/PlaybackInfo';
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
  const pending = page.waitForRequest(path);
  try {
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source' });
    assert.equal((await pending).postDataJSON().MediaSourceId, 'source');
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(1)).body.ItemId, movie.Id);
  } finally { release(); }
  await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
  const returning = page.waitForRequest(path);
  sendRemote(socket, 'PreviousTrack');
  assert.equal((await returning).postDataJSON().MediaSourceId, 'source');
  const start = (await waitStarts(2)).body;
  assert.deepEqual([start.ItemId, start.MediaSourceId], [episode.Id, 'source']);
});

test('late Mark unwatched keeps newer progress on both Resume and the episode card', async () => {
  await mockAvplay(); episodeChain();
  fixture.watched = { [episode.Id]: true };
  fixture.episodes[0] = { ...episode, UserData: { Played: false, PlaybackPositionTicks: 0 } };
  const cards = await seriesCards();
  await cards.first().click(); await waitStarts(1); await samsungBack();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/UserPlayedItems/episode-1?**';
  await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
  const edit = page.waitForRequest(path);
  try {
    await page.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
    assert.equal((await edit).method(), 'DELETE');
    await cards.first().click(); await waitStarts(2);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
    const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
    await samsungBack(); await (await stopped).finished();
  } finally { release(); }
  await page.getByRole('button', { name: 'Mark watched', exact: true }).waitFor();
  assert.equal(await cards.first().locator('.watched-badge').count(), 0);
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
  await cards.first().click();
  assert.equal((await waitStarts(3)).body.PositionTicks, 900000000);
  const repair = await waitRequest('/UserItems/episode-1/UserData', 'POST');
  assert.deepEqual(repair.body, { PlaybackPositionTicks: 900000000 });
});

for (const start of [0, 150]) {
  test('decoder duration fills missing alternate cut metadata when starting at ' + start + 's', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    // Exercise both the already visible grid and one that loads after Stop.
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const grid = '**/Shows/series-1/Episodes?**';
    if (!start) await page.route(grid, async route => { await held; await route.continue(); });
    const loading = page.waitForRequest(grid);
    fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000, MediaSources: [
      { Id: 'short', RunTimeTicks: 1200000000 }, { Id: 'extended' }
    ] };
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: {
      MediaSources: [{ Id: 'extended', SupportsDirectPlay: true }]
    } }));
    sendCast(socket, [episode.Id], { MediaSourceId: 'extended', StartPositionTicks: start * 10000000 });
    await loading; await waitStarts(1);
    if (start) await page.locator('.episode-card').first().waitFor({ state: 'attached' });
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(150000));
    await samsungBack(); release();
    assert.match(await page.locator('.detail-copy .metadata').textContent(), /3 min/);
    assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 2:30');
    const card = page.locator('.episode-card[data-focus-key="episode-1"]');
    const width = await card.evaluate(node => node.querySelector('.progress')?.style.width);
    assert.equal(Math.round(parseFloat(width)), 83);
  });
}

test('casting another version updates the runtime on the open episode', async () => {
  await mockAvplay(); episodeChain(); const receivers = await remoteReceiver();
  fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000, MediaSources: [
    { Id: 'short', RunTimeTicks: 1200000000 }, { Id: 'source', RunTimeTicks: 1800000000 }
  ] };
  await openEpisode(openPackagedLogin);
  const metadata = page.locator('.detail-copy .metadata');
  assert.match(await metadata.textContent(), /2 min/);
  sendCast(receivers[0], [episode.Id], { MediaSourceId: 'source', StartPositionTicks: 1500000000 });
  await waitStarts(1); await samsungBack();
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 2:30');
  assert.match(await metadata.textContent(), /3 min/);
});

for (const skip of [false, true]) for (const [key, code, expected] of [['Forward', 417, 90], ['Rewind', 412, 30]]) {
  test('hardware ' + key + ' during the initial cast lookup' + (skip ? ' after Next' : ''), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 600000000 });
    await waitRequest('/Users/viewer/Items/episode-1');
    try {
      if (skip) {
        sendRemote(socket, 'NextTrack'); remoteSeek(socket, 60); await flushRemote(socket);
      }
      await page.evaluate(keyCode => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true })), code);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const id = skip ? 'episode-2' : episode.Id;
    const start = await waitRequest('/Sessions/Playing', 'POST', req => req.body.ItemId === id);
    assert.equal(Math.floor(start.body.PositionTicks / 10000000), expected);
  });
}

for (const [key, code, expected] of [['Forward', 417, 90], ['Rewind', 412, 30]]) {
  test('hardware ' + key + ' targets the incoming cast during Up next', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id]);
    await waitStarts(1); await finishEpisodeFixture(true);
    await page.getByRole('button', { name: 'Play next title' }).waitFor();
    fixture.holdEpisodeDetail = 'episode-2';
    sendCast(socket, ['episode-2'], { StartPositionTicks: 600000000, MediaSourceId: 'source' });
    await waitRequest('/Users/viewer/Items/episode-2');
    try {
      await page.evaluate(keyCode => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true })), code);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const start = (await waitStarts(2)).body;
    assert.equal(start.ItemId, 'episode-2');
    assert.equal(Math.floor(start.PositionTicks / 10000000), expected);
  });
}

test('hardware Pause during the initial cast lookup starts the incoming title paused', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id]); await waitRequest('/Users/viewer/Items/episode-1');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 19, cancelable: true })));
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  assert.equal((await waitStarts(1)).body.IsPaused, true);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
});

test('AVPlay rearms the startup timeout after resuming a cast paused before its first frame', async () => {
  await mockAvplay({ holdClock: true }); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id]); await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  assert.equal((await waitStarts(1)).body.IsPaused, true);
  await page.clock.install();
  await page.clock.runFor(15000);
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/PlaybackInfo')).length, 1);
  sendRemote(socket, 'Unpause'); await page.waitForFunction(() => window.__avplay.playing);
  await page.evaluate(() => window.__avplay.listener.onbufferingstart());
  const retry = page.waitForRequest('**/Items/episode-1/PlaybackInfo', { timeout: 2500 });
  await page.clock.runFor(9000); await page.clock.resume();
  assert.equal((await retry).postDataJSON().EnableDirectPlay, false);
});

test('a fresh cast of the active version verifies availability before stopping playback', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source' }); await waitStarts(1);
  const methods = [];
  await page.route('**/Items/movie-1/PlaybackInfo', route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { MediaSources: [], ErrorCode: 'NoCompatibleStream' } });
  });
  sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 900000000 });
  await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor({ timeout: 2500 });
  assert.deepEqual(methods, ['GET']);
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  await assertNoStopReport();
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

test('a source-free recast checks a stale library file before stopping the active cut', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  await mockPlaybackVersions(movie.Id);
  sendCast(socket, [movie.Id], { MediaSourceId: 'extended' });
  assert.equal((await waitStarts(1)).body.MediaSourceId, 'extended');
  const methods = [];
  await page.route('**/Items/movie-1/PlaybackInfo', route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { MediaSources: [], ErrorCode: 'NoCompatibleStream' } });
  });
  sendCast(socket, [movie.Id], { StartPositionTicks: 900000000 });
  await page.locator('#notice').waitFor({ timeout: 2500 });
  assert.deepEqual(methods, ['GET']);
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  assert.equal(await page.locator('.playback-details').count(), 0);
  await assertNoStopReport();
});

test('a failed Next Up cast without a source ID keeps the current movie playing', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { MediaSourceId: 'source' }); await waitStarts(1);
  const methods = [];
  await page.route('**/Items/episode-1/PlaybackInfo', route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { MediaSources: [], ErrorCode: 'NoCompatibleStream' } });
  });
  sendCast(socket, [episode.Id]);
  await page.locator('#notice').waitFor({ timeout: 2500 });
  assert.deepEqual(methods, ['GET']);
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  assert.equal(await page.locator('#player-title').textContent(), movie.Name);
  await assertNoStopReport();
});

for (const scenario of ['listed source', 'placeholder ID', 'alternate cut', 'server error']) {
  test('a failed explicit cast keeps the current movie playing with ' + scenario, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id]); await waitStarts(1);
    const item = scenario === 'alternate cut' ? movie : episode;
    const source = scenario === 'placeholder ID' ? { Id: item.Id } :
      { ...item.MediaSources[0], Id: scenario === 'alternate cut' ? 'extended' : 'source' };
    await page.route('**/Users/viewer/Items/' + item.Id + '?**', route => route.fulfill({ json: {
      ...item, MediaSources: item === movie ? [...movie.MediaSources, source] : [source]
    } }));
    const methods = [];
    await page.route('**/Items/' + item.Id + '/PlaybackInfo', route => {
      methods.push(route.request().method());
      return route.fulfill({ json: scenario === 'server error' ? { ErrorCode: 'NoCompatibleStream', MediaSources: [source] } :
        { MediaSources: item === movie ? movie.MediaSources : [] } });
    });
    sendCast(socket, [item.Id], { MediaSourceId: source.Id });
    await page.locator('#notice').waitFor({ timeout: 2500 });
    assert.deepEqual(methods, ['GET']);
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
    assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    assert.equal(await page.locator('.playback-details').count(), 0);
    await assertNoStopReport();
  });
}

test('a valid explicit cast waits for confirmation before switching players', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id]); await waitStarts(1);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const check = page.waitForRequest(req => req.method() === 'GET' && req.url().endsWith('/Items/episode-1/PlaybackInfo'));
  await page.route('**/Items/episode-1/PlaybackInfo', async route => {
    if (route.request().method() === 'GET') await gate;
    await route.continue();
  });
  sendCast(socket, [episode.Id], { MediaSourceId: 'source', StartPositionTicks: 300000000 });
  try {
    await check;
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
    await assertNoStopReport();
    remoteSeek(socket, 75); await flushRemote(socket);
  } finally { release(); }
  const start = (await waitStarts(2)).body;
  assert.deepEqual([start.ItemId, start.MediaSourceId, start.PositionTicks], [episode.Id, 'source', 750000000]);
  assert.equal((await waitRequest('/Sessions/Playing/Stopped', 'POST')).body.ItemId, movie.Id);
});

test('an unavailable cast version leaves the current movie playing', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id]); await waitStarts(1);
  sendCast(socket, [episode.Id], { MediaSourceId: 'deleted-cut' });
  await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor({ timeout: 2500 });
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  assert.equal(await page.locator('#player-title').textContent(), movie.Name);
  const requests = fixture.requests.filter(req => req.path === '/Items/episode-1/PlaybackInfo');
  assert.deepEqual(requests.map(req => req.method), ['GET']);
  await assertNoStopReport();
});

for (const pending of [false, true]) {
  test('Mark watched supersedes a ' + (pending ? 'pending' : 'prefetched') + ' queue snapshot', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: 900000000 } };
    sendCast(socket, [episode.Id]); await waitStarts(1); await samsungBack();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const path = '**/UserPlayedItems/episode-1?**';
    await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
    const sent = page.waitForRequest(path);
    const saved = page.waitForResponse(path);
    try {
      await page.getByRole('button', { name: 'Mark watched', exact: true }).click(); await sent;
      if (pending) fixture.holdEpisodeDetail = episode.Id;
      const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
      sendCast(socket, [movie.Id, episode.Id]); await lookup; await waitStarts(2);
      if (!pending) await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    } finally { release(); }
    await (await saved).finished();
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    if (pending) { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    sendRemote(socket, 'NextTrack');
    const start = (await waitStarts(3)).body;
    assert.deepEqual([start.ItemId, start.IsPaused, start.PositionTicks], [episode.Id, true, 0]);
  });
}

for (const failed of [false, true]) {
  test('a rewatch stop before Mark watched is ' + (failed ? 'kept on failure' : 'cleared on success'), async () => {
    await mockAvplay(); episodeChain(); const cards = await seriesCards();
    const stop = '**/Sessions/Playing/Stopped', watched = '**/UserPlayedItems/episode-1?**';
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route(stop, async route => { await held; await route.continue(); }, { times: 1 });
    const writes = [];
    await page.route('**/UserItems/episode-1/UserData?**', route => {
      writes.push(route.request().postDataJSON().PlaybackPositionTicks);
      return route.fulfill({ status: 204 });
    });
    await cards.first().click(); await waitStarts(1);
    const saving = page.waitForRequest(stop);
    await finishEpisodeFixture(true); await saving; await samsungBack();
    const repair = page.waitForResponse('**/UserItems/episode-1/UserData?**');
    try {
      await page.locator('.play-actions .primary').click(); await waitStarts(2);
      await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
      const stopped = page.waitForResponse(stop);
      await samsungBack(); await (await stopped).finished();
      assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
      if (failed) await page.route(watched, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
      await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
      if (failed) await page.locator('#notice').filter({ hasText: '503' }).waitFor();
      else await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
    } finally { release(); }
    await repair;
    await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
    assert.equal(await page.locator('.play-actions .primary').textContent(), failed ? 'Resume at 1:30' : 'Play');
    assert.equal(writes.at(-1), failed ? 900000000 : 0);
  });
}

for (const outcome of ['success', 'failure', 'partial rewatch']) {
  test('a delayed Mark unwatched respects a newer movie completion after ' + outcome, async () => {
    await mockAvplay(); fixture.isPlayed = true;
    await login(true, openPackagedLogin); await detail();
    const path = '**/UserPlayedItems/movie-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      await gate;
      if (outcome === 'failure') await route.fulfill({ status: 503, json: {} });
      else await route.continue();
    }, { times: 1 });
    const edit = page.waitForRequest(path);
    try {
      await page.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
      assert.equal((await edit).method(), 'DELETE');
      await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
      const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
      await finishEpisodeFixture(true); await (await stopped).finished();
      if (outcome === 'partial rewatch') {
        await page.locator('.play-actions .primary').click(); await waitStarts(2);
        await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
        const rewatch = page.waitForResponse('**/Sessions/Playing/Stopped');
        await samsungBack(); await (await rewatch).finished();
      }
    } finally { release(); }
    await page.locator('.item-actions button:enabled').waitFor();
    assert.equal(fixture.isPlayed, true);
    assert.equal(await page.locator('.item-actions button').textContent(), 'Mark unwatched');
    const corrections = fixture.requests.filter(req => req.path === '/UserPlayedItems/movie-1' && req.method === 'POST');
    assert.equal(corrections.length, outcome === 'failure' ? 0 : 1);
    if (outcome === 'partial rewatch') {
      const repair = await waitRequest('/UserItems/movie-1/UserData', 'POST');
      assert.equal(repair.body.PlaybackPositionTicks, 420000000);
      assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 0:42');
    }
  });
}

test('a late Mark unwatched cannot undo a newer episode completion on Jellyfin', async () => {
  await mockAvplay(); episodeChain(); fixture.watched = { [episode.Id]: true };
  const cards = await seriesCards(), path = '**/UserPlayedItems/episode-1?**';
  await cards.first().click(); await waitStarts(1); await samsungBack();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => { await held; await route.continue(); }, { times: 1 });
  const edit = page.waitForRequest(path);
  try {
    await page.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
    assert.equal((await edit).method(), 'DELETE');
    await page.locator('.play-actions .primary').click(); await waitStarts(2);
    await finishEpisodeFixture(true);
    await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
  } finally { release(); }
  await samsungBack();
  await page.locator('.item-actions button:enabled').waitFor();
  assert.equal(fixture.watched[episode.Id], true);
  assert.equal(await page.locator('.item-actions button').textContent(), 'Mark unwatched');
  assert.equal(await cards.first().locator('.watched-badge').count(), 1);
});

test('a confirmed Mark unwatched survives an older automatic watched POST', async () => {
  await mockAvplay(); episodeChain(); fixture.watched = { [episode.Id]: true };
  const cards = await seriesCards(), path = '**/UserPlayedItems/episode-1?**';
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
  await cards.first().click(); await waitStarts(1);
  const saving = page.waitForRequest(path);
  await finishEpisodeFixture(true); await saving; await samsungBack();
  await page.getByRole('button', { name: 'Mark unwatched', exact: true }).click();
  await page.getByRole('button', { name: 'Mark watched', exact: true }).waitFor();
  const correction = page.waitForResponse(res => res.url().includes('/UserPlayedItems/episode-1') &&
    res.request().method() === 'DELETE');
  release(); await (await correction).finished();
  assert.equal(fixture.watched[episode.Id], false);
  await cards.first().click(); await waitStarts(2); await samsungBack();
  assert.equal(await cards.first().locator('.watched-badge').count(), 0);
});

for (const stopFirst of [false, true]) {
  test('a failed Mark watched preserves episode completion when ' + (stopFirst ? 'Stopped' : 'the edit') + ' fails first', async () => {
    await mockAvplay(); episodeChain(); const cards = await seriesCards();
    const stop = '**/Sessions/Playing/Stopped', watched = '**/UserPlayedItems/episode-1?**';
    let releaseStop, releaseEdit;
    const stopGate = new Promise(resolve => { releaseStop = resolve; });
    const editGate = new Promise(resolve => { releaseEdit = resolve; });
    await page.route(stop, async route => { await stopGate; await route.fulfill({ status: 503, json: {} }); });
    await page.route(watched, async route => { await editGate; await route.fulfill({ status: 503, json: {} }); }, { times: 1 });
    await cards.first().click(); await waitStarts(1);
    const stopping = page.waitForRequest(stop);
    await finishEpisodeFixture(true); await stopping; await samsungBack();
    const editing = page.waitForRequest(watched);
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click(); await editing;
    const first = page.waitForResponse(stopFirst ? stop : watched);
    (stopFirst ? releaseStop : releaseEdit)();
    await (await first).finished();
    (stopFirst ? releaseEdit : releaseStop)();
    await waitRequest('/UserPlayedItems/episode-1', 'POST');
    await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
    assert.equal(await cards.first().locator('.watched-badge').count(), 1);
  });
}

for (const order of ['manual failure first', 'automatic success first', 'rewatch before confirmation']) {
  test('a failed manual edit keeps the automatic watched save with ' + order, async () => {
    await mockAvplay(); episodeChain(); const cards = await seriesCards();
    const path = '**/UserPlayedItems/episode-1?**';
    let releaseAuto, releaseManual, requests = 0;
    const automatic = new Promise(resolve => { releaseAuto = resolve; });
    const manual = new Promise(resolve => { releaseManual = resolve; });
    await page.route(path, async route => {
      if (++requests === 1) { await automatic; await route.continue(); }
      else { await manual; await route.fulfill({ status: 503, json: {} }); }
    });
    await cards.first().click(); await waitStarts(1);
    const saving = page.waitForRequest(path);
    await finishEpisodeFixture(true); await saving; await samsungBack();
    const editing = page.waitForRequest(path);
    await page.getByRole('button', { name: 'Mark watched', exact: true }).click(); await editing;
    const badge = cards.first().locator('.watched-badge');
    try {
      if (order === 'automatic success first') { releaseAuto(); await badge.waitFor(); }
      releaseManual();
      await page.locator('#notice').filter({ hasText: '503' }).waitFor();
      if (order === 'rewatch before confirmation') {
        await page.locator('.play-actions .primary').click();
        assert.equal((await waitStarts(2)).body.PositionTicks, 0);
        await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
        const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
        await samsungBack(); await (await stopped).finished();
      }
    } finally { releaseAuto(); releaseManual(); }
    await badge.waitFor();
    assert.equal(requests, 2);
    if (order === 'rewatch before confirmation') {
      const repair = await waitRequest('/UserItems/episode-1/UserData', 'POST');
      assert.equal(repair.body.PlaybackPositionTicks, 900000000);
      assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
    } else {
      await page.locator('.play-actions .primary').click();
      assert.equal((await waitStarts(2)).body.PositionTicks, 0);
    }
  });
}

for (const stopped of [true, false]) {
  test('immediate replay of a completed episode starts at zero during ' + (stopped ? 'Stopped' : 'the watched save'), async () => {
    await mockAvplay(); episodeChain();
    fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: 1500000000 } };
    const cards = await seriesCards();
    const watchedPath = '**/UserPlayedItems/episode-1?**';
    const path = stopped ? '**/Sessions/Playing/Stopped' : watchedPath;
    let release, saved;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
    await cards.first().click();
    assert.equal((await waitStarts(1)).body.PositionTicks, 1500000000);
    const saving = page.waitForRequest(path);
    try {
      await finishEpisodeFixture(true); await saving; await samsungBack();
      assert.equal(await cards.first().locator('.watched-badge').count(), 0);
      const label = await page.locator('.play-actions .primary').textContent();
      if (stopped) await cards.first().click();
      else await page.locator('.play-actions .primary').click();
      assert.deepEqual([label, (await waitStarts(2)).body.PositionTicks], ['Play', 0]);
      // Releasing Stopped starts a second request to save the watched flag.
      saved = page.waitForResponse(watchedPath);
    } finally { release(); }
    assert.equal((await saved).status(), 200);
  });
}

test('a paused local skip resumes the destination at its saved position', async () => {
  await mockAvplay(); episodeChain();
  fixture.episodes[1].UserData = { PlaybackPositionTicks: 650000000 };
  const cards = await seriesCards();
  await cards.first().click(); await waitStarts(1);
  await page.locator('#toggle-play').click();
  await changeEpisodeFixture('next', true);
  await page.waitForFunction(() => window.__avplay.opens.length === 2 && !window.__avplay.busy);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
  await page.locator('#toggle-play').click();
  const start = (await waitStarts(2)).body;
  assert.equal(start.ItemId, 'episode-2');
  assert.ok(Math.abs(start.PositionTicks - 650000000) < 1000000, String(start.PositionTicks));
});

for (const action of ['phone Play', 'TV Play', 'Play then Pause', 'Pause only']) {
  test('a failed cast handoff honors ' + action + ' on the surviving movie', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { MediaSourceId: 'source' }); await waitStarts(1);
    const path = '**/Users/viewer/Items/episode-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => { await gate; await route.fulfill({ status: 404, json: {} }); });
    try {
      const pending = page.waitForRequest(path);
      sendCast(socket, [episode.Id]); await pending;
      sendRemote(socket, 'Pause'); await flushRemote(socket, 'Paused');
      if (action === 'TV Play') {
        await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 415, cancelable: true })));
      } else if (action !== 'Pause only') {
        sendRemote(socket, 'Unpause');
        if (action === 'Play then Pause') sendRemote(socket, 'Pause');
        await flushRemote(socket);
      }
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    } finally { release(); }
    await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
    assert.equal(await page.evaluate(() => window.__avplay.playing), action === 'phone Play' || action === 'TV Play');
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
  });
}

for (const key of [415, 10252]) {
  test('TV Play during a fresh handoff resumes only the incoming title with key ' + key, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id]); await waitStarts(1);
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [episode.Id]); await waitRequest('/Users/viewer/Items/episode-1');
    try {
      sendRemote(socket, 'Pause'); await flushRemote(socket);
      await page.evaluate(keyCode => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true })), key);
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.IsPaused], [episode.Id, false]);
  });
}

for (const action of ['cast', 'paused skip', 'paused local skip']) {
  for (const longer of [true, false]) {
    test(action + ' validates the start time against a ' + (longer ? 'longer' : 'shorter') + ' discovered source', async () => {
      await mockAvplay(); episodeChain();
      const destination = fixture.episodes[1];
      fixture.episodes[1] = { ...destination, MediaSources: [], RunTimeTicks: longer ? 1200000000 : 1800000000,
        UserData: { PlaybackPositionTicks: 1500000000 } };
      await page.route('**/Items/episode-2/PlaybackInfo', route => route.request().method() === 'GET'
        ? route.fulfill({ json: { MediaSources: [{ Id: 'source', RunTimeTicks: longer ? 1800000000 : 1200000000 }] } })
        : route.continue());
      if (action === 'paused local skip') {
        const cards = await seriesCards();
        await cards.first().click(); await waitStarts(1);
        await page.locator('#toggle-play').click();
        await changeEpisodeFixture('next', true);
        await page.waitForFunction(() => window.__avplay.opens.length === 2 && !window.__avplay.busy);
        await page.locator('#toggle-play').click();
      } else {
        const [socket] = await castFromHome();
        if (action === 'cast') {
          sendCast(socket, [destination.Id], { StartPositionTicks: 1500000000 });
        } else {
          sendCast(socket, [episode.Id, destination.Id]); await waitStarts(1);
          sendRemote(socket, 'Pause'); sendRemote(socket, 'NextTrack');
        }
      }
      const start = (await waitStarts(action === 'cast' ? 1 : 2)).body;
      assert.deepEqual([start.ItemId, start.PositionTicks], [destination.Id, longer ? 1500000000 : 0]);
    });
  }
}

for (const file of [null, {}]) {
  test('a title-only cast with ' + (file ? 'a missing source ID' : 'no sources') + ' leaves the current movie playing', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, MediaSources: file ? [file] : [] };
    // The previous page's close beacon can reach the shared server late.
    // Count every Stop issued by this page, including requests still in flight.
    const stops = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.endsWith('/Stopped')) stops.push(request.url());
    });
    sendCast(socket, [movie.Id]); await waitStarts(1);
    const methods = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      methods.push(route.request().method());
      return route.fulfill({ json: { MediaSources: file ? [file] : [] } });
    });
    sendCast(socket, [episode.Id]);
    await page.locator('#notice').filter({ hasText: 'available' }).waitFor();
    assert.deepEqual(methods, ['GET']);
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
    assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    assert.deepEqual(stops, []);
  });
}

test('cast version discovery checks PlaybackInfo when item metadata omits sources', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  fixture.noItemSources = true;
  sendCast(socket, [movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 3 });
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.MediaSourceId, start.AudioStreamIndex], ['source', 3]);
  const requests = fixture.requests.filter(req => req.path === '/Items/movie-1/PlaybackInfo');
  assert.deepEqual(requests.map(req => req.method), ['GET', 'POST']);
  assert.equal(requests[1].body.MediaSourceId, 'source');
});

test('cast version discovery leaves playback alone when PlaybackInfo lacks the requested cut', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id]); await waitStarts(1);
  fixture.noItemSources = true;
  sendCast(socket, [movie.Id], { MediaSourceId: 'gone' });
  await page.locator('#notice').filter({ hasText: 'version is unavailable' }).waitFor();
  const requests = fixture.requests.filter(req => req.path === '/Items/movie-1/PlaybackInfo');
  assert.deepEqual(requests.map(req => req.method), ['GET']);
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  assert.equal(fixture.requests.some(req => req.path === '/Sessions/Playing/Stopped'), false);
});

for (const handoff of [false, true]) for (const [action, seconds] of [['Forward', 30], ['Rewind', 60], ['timeline click', 90]]) {
  test('TV ' + action + ' during ' + (handoff ? 'a new cast' : 'Next') + ' seeks only the incoming episode', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, handoff ? [movie.Id] : [movie.Id, episode.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    await waitStarts(1);
    if (handoff) sendCast(socket, [episode.Id], { StartPositionTicks: action === 'Rewind' ? 900000000 : 0 });
    await waitRequest('/Users/viewer/Items/episode-1');
    const stopped = page.waitForRequest('**/Sessions/Playing/Stopped');
    try {
      if (!handoff) {
        sendRemote(socket, 'NextTrack');
        if (action === 'Rewind') remoteSeek(socket, 90);
        await flushRemote(socket);
      }
      if (action === 'Forward') {
        await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 417, cancelable: true })));
      } else if (action === 'Rewind') { await page.locator('#seek-back').press('Enter'); }
      else { await page.locator('#timeline').click(); }
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.ItemId, next.PositionTicks], [episode.Id, seconds * 10000000]);
    assert.equal(Math.floor((await stopped).postDataJSON().PositionTicks / 10000000), 20);
  });
}

for (const seek of [false, true]) {
  test('unpausing a pending skip keeps ' + (seek ? 'an explicit seek' : 'the destination resume point'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: 900000000 } };
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    try {
      sendRemote(socket, 'Pause'); sendRemote(socket, 'NextTrack');
      if (seek) remoteSeek(socket, 40);
      sendRemote(socket, 'Unpause'); await flushRemote(socket);
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks, start.IsPaused], [episode.Id, seek ? 400000000 : 900000000, false]);
  });
}

for (const device of ['phone', 'TV', 'phone with seek']) {
  test(device + ' Pause then Play after Next keeps the pending destination position', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: 900000000 } };
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await waitRequest('/Users/viewer/Items/episode-1');
    try {
      sendRemote(socket, 'NextTrack');
      if (device === 'TV') {
        await flushRemote(socket);
        await page.evaluate(() => {
          for (const keyCode of [19, 415]) document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true }));
        });
      } else {
        sendRemote(socket, 'Pause');
        if (device === 'phone with seek') remoteSeek(socket, 40);
        sendRemote(socket, 'Unpause');
        await flushRemote(socket);
      }
    } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks, start.IsPaused],
      [episode.Id, device === 'phone with seek' ? 400000000 : 900000000, false]);
  });
}

test('local Previous keeps the latest stop when acknowledged after prefetch', async () => {
  await mockAvplay(); episodeChain(); const cards = await seriesCards();
  await cards.first().click(); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(90000));
  await page.locator('#toggle-play').click();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/Sessions/Playing/Stopped';
  await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
  const stopped = page.waitForResponse(path);
  try {
    await changeEpisodeFixture('next', true);
    await page.waitForFunction(() => window.__avplay.opens.length === 2 && !window.__avplay.busy && !document.querySelector('#previous-episode').disabled);
    fixture.episodes[0] = { ...episode, UserData: { PlaybackPositionTicks: 900000000 } };
  } finally { release(); }
  await (await stopped).finished();
  await changeEpisodeFixture('previous', true);
  await page.waitForFunction(() => window.__avplay.opens.length === 3 && !window.__avplay.busy);
  await page.locator('#toggle-play').click();
  const start = (await waitStarts(2)).body;
  assert.deepEqual([start.ItemId, start.PositionTicks], [episode.Id, 900000000]);
});

async function mockPlaybackVersions(id) {
  const versions = [{ Id: 'short', RunTimeTicks: 1200000000 }, { Id: 'extended', RunTimeTicks: 1800000000 }];
  await page.route('**/Items/' + id + '/PlaybackInfo', route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { MediaSources: versions } });
    return route.fulfill({ json: {
      PlaySessionId: 'chosen', MediaSources: [{ Id: req.postDataJSON().MediaSourceId, SupportsDirectPlay: true }]
    } });
  });
}

test('Previous rediscovers the selected cut when item details omit media sources', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  fixture.noItemSources = true;
  await mockPlaybackVersions(movie.Id);
  sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'extended', StartPositionTicks: 1500000000 });
  assert.equal((await waitStarts(1)).body.MediaSourceId, 'extended');
  sendRemote(socket, 'NextTrack'); await waitStarts(2);
  sendRemote(socket, 'PreviousTrack');
  const back = (await waitStarts(3)).body;
  assert.deepEqual([back.ItemId, back.MediaSourceId], [movie.Id, 'extended']);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(151000));
  await samsungBack();
  await page.getByRole('button', { name: 'Resume at 2:31' }).click();
  assert.equal((await waitStarts(4)).body.MediaSourceId, 'extended');
});

for (const [track, seconds] of [[{ AudioStreamIndex: 1 }, 60], [{ SubtitleStreamIndex: 2 }, 60],
  [{ AudioStreamIndex: 3 }, 60], [{ SubtitleStreamIndex: -1 }, 25]]) {
  const changed = track.AudioStreamIndex === 3 || track.SubtitleStreamIndex === -1;
  test('a fresh cast at a new position replaces a paused queue with the ' + (changed ? 'changed ' : 'same ') + Object.keys(track)[0], async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id, episode.Id], {
      MediaSourceId: 'source', AudioStreamIndex: track.SubtitleStreamIndex === 2 ? 3 : 1,
      SubtitleStreamIndex: 2, StartPositionTicks: 200000000
    });
    await waitStarts(1);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    sendCast(socket, [movie.Id], { ...track, StartPositionTicks: seconds * 10000000 });
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.IsPaused, start.PositionTicks, start.AudioStreamIndex, start.SubtitleStreamIndex],
      [false, seconds * 10000000, track.AudioStreamIndex ?? 1, track.SubtitleStreamIndex ?? -1]);
    assert.equal(await page.locator('#next-episode').isHidden(), true);
  });
}

for (const elapsed of [4000, 6000]) {
  test('same subtitle at zero ' + elapsed + 'ms after the first playback report', async () => {
    await mockAvplay(); await page.clock.install(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id, episode.Id], {
      MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2, StartPositionTicks: 200000000
    });
    await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    await page.clock.runFor(elapsed);
    sendCast(socket, [movie.Id], { SubtitleStreamIndex: 2, StartPositionTicks: 0 });
    if (elapsed < 5000) {
      // A fresh cast clears notices on startup. Only the ignored echo needs
      // a separate acknowledgement before checking the original queue.
      await flushRemote(socket, 'Subtitle sent');
      sendRemote(socket, 'NextTrack');
      const next = (await waitStarts(2)).body;
      assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, true]);
      const stop = (await waitRequest('/Sessions/Playing/Stopped', 'POST', r => r.auth && r.body.ItemId === movie.Id)).body;
      assert.deepEqual([stop.AudioStreamIndex, stop.SubtitleStreamIndex], [3, 2]);
      assert.equal(Math.floor(stop.PositionTicks / 10000000), 20);
    } else {
      const fresh = (await waitStarts(2)).body;
      assert.deepEqual([fresh.ItemId, fresh.PositionTicks, fresh.IsPaused], [movie.Id, 0, false]);
      assert.equal(await page.locator('#next-episode').isHidden(), true);
    }
  });
}

test('a repeated audio change at the reported position keeps the pending cast', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], {
    MediaSourceId: 'source', AudioStreamIndex: 1, SubtitleStreamIndex: 2, StartPositionTicks: 200000000
  });
  const first = (await waitStarts(1)).body;
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  const change = { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks };
  const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id], change); await lookup;
  await flushRemote(socket, 'Change requested');
  fixture.holdEpisodeDetail = null;
  sendCast(socket, [episode.Id], change); await flushRemote(socket, 'Change repeated');
  fixture.episodeDetailResponse();
  const updated = (await waitTrackUpdate(3)).body;
  assert.deepEqual([updated.IsPaused, updated.AudioStreamIndex, updated.SubtitleStreamIndex], [true, 3, 2]);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

for (const seconds of [0, 20]) {
  test('reselecting audio at zero before the first report preserves the cast starting at ' + seconds + 's', async () => {
    await mockAvplay({ holdPrepare: true }); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source', AudioStreamIndex: seconds ? 3 : undefined,
      SubtitleStreamIndex: 2, StartPositionTicks: seconds * 10000000 });
    await page.waitForFunction(() => window.__avplay.busy && !document.querySelector('#next-episode').disabled);
    sendRemote(socket, 'Pause');
    sendCast(socket, [movie.Id], { AudioStreamIndex: seconds ? 3 : 1, StartPositionTicks: 0 });
    await flushRemote(socket);
    await page.evaluate(() => window.__avplay.prepared());
    const first = (await waitStarts(1)).body;
    assert.deepEqual([first.IsPaused, first.PositionTicks, first.AudioStreamIndex, first.SubtitleStreamIndex],
      [true, seconds * 10000000, seconds ? 3 : 1, 2]);
    sendRemote(socket, 'NextTrack');
    await page.waitForFunction(() => window.__avplay.opens.length === 2 && window.__avplay.busy);
    await page.evaluate(() => window.__avplay.prepared());
    assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
  });
}

for (const preparing of [false, true]) {
  test('reselecting a subtitle at the original cast position preserves a seek during ' + (preparing ? 'AVPlay preparation' : 'lookup'), async () => {
    await mockAvplay({ holdPrepare: preparing }); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [episode.Id, movie.Id], {
      MediaSourceId: preparing ? undefined : 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2, StartPositionTicks: 200000000
    });
    await waitRequest('/Users/viewer/Items/episode-1');
    sendRemote(socket, 'Pause'); remoteSeek(socket, 50); await flushRemote(socket);
    fixture.holdEpisodeDetail = null;
    if (preparing) {
      fixture.episodeDetailResponse();
      await page.waitForFunction(() => window.__avplay.busy && !document.querySelector('#next-episode').disabled);
    }
    sendCast(socket, [episode.Id], { SubtitleStreamIndex: 2, StartPositionTicks: 200000000 });
    await flushRemote(socket, 'Subtitle reselected');
    if (preparing) {
      assert.equal(await page.locator('#next-episode').isVisible(), true);
      await page.evaluate(() => window.__avplay.prepared());
    } else fixture.episodeDetailResponse();
    const start = (await waitStarts(1)).body;
    assert.deepEqual([start.IsPaused, start.PositionTicks, start.AudioStreamIndex, start.SubtitleStreamIndex],
      [true, 500000000, 3, 2]);
    sendRemote(socket, 'NextTrack');
    if (preparing) {
      await page.waitForFunction(() => window.__avplay.opens.length === 2 && window.__avplay.busy);
      await page.evaluate(() => window.__avplay.prepared());
    }
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
  });
}

test('a fresh position replaces a paused cast waiting for its server resume point', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
  await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.holdEpisodeDetail = null;
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: 900000000 });
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.IsPaused, start.PositionTicks, start.AudioStreamIndex, start.SubtitleStreamIndex],
    [false, 900000000, 3, -1]);
  assert.equal(await page.locator('#next-episode').isDisabled(), true);
});

test('Subtitles Off during a pending cast with no start time preserves the server resume point', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: -1 });
  await waitRequest('/Users/viewer/Items/episode-1');
  sendRemote(socket, 'Pause');
  fixture.holdEpisodeDetail = null;
  sendCast(socket, [episode.Id], { SubtitleStreamIndex: -1, StartPositionTicks: 0 });
  await flushRemote(socket);
  fixture.episodeDetailResponse();
  const first = (await waitStarts(1)).body;
  assert.deepEqual([first.IsPaused, first.PositionTicks, first.AudioStreamIndex], [true, 120000000, 3]);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

test('repeating Subtitles Off at zero during initial startup keeps the paused cast and queue', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdPlayback = true;
  sendCast(socket, [movie.Id, episode.Id], {
    MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: -1, StartPositionTicks: 0
  });
  await waitRequest('/Items/movie-1/PlaybackInfo', 'POST');
  sendRemote(socket, 'Pause');
  sendCast(socket, [movie.Id], { SubtitleStreamIndex: -1, StartPositionTicks: 0 });
  await flushRemote(socket);
  fixture.holdPlayback = false;
  fixture.playbackResponse();
  const first = (await waitStarts(1)).body;
  assert.deepEqual([first.AudioStreamIndex, first.SubtitleStreamIndex, first.IsPaused], [3, -1, true]);
  sendRemote(socket, 'NextTrack');
  const next = (await waitStarts(2)).body;
  assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, true]);
});

for (const repeat of ['during PlaybackInfo', 'after startup', 'at the previous stream position', 'in a new cast']) {
  test('repeating Subtitles Off ' + repeat, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const stale = repeat === 'at the previous stream position';
    sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2, StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    if (stale) await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(26000));
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    const off = { StartPositionTicks: first.PositionTicks, SubtitleStreamIndex: -1 };
    const fresh = repeat === 'in a new cast';
    const loading = repeat === 'during PlaybackInfo' || fresh;
    const negotiation = loading && page.waitForRequest('**/Items/movie-1/PlaybackInfo');
    fixture.holdPlayback = loading;
    sendCast(socket, [movie.Id], off);
    if (loading) {
      await negotiation;
      await flushRemote(socket, 'First change loading');
      fixture.holdPlayback = false;
      sendCast(socket, [movie.Id], fresh ? { ...off, MediaSourceId: 'source', StartPositionTicks: 600000000 } : off);
      if (!fresh) {
        await flushRemote(socket, 'Subtitles Off again');
        fixture.playbackResponse();
      }
    }
    const second = (fresh ? await waitStarts(2) : await waitTrackUpdate(3, -1)).body;
    if (fresh) {
      assert.deepEqual([second.AudioStreamIndex, second.PositionTicks, second.IsPaused], [1, 600000000, false]);
      assert.equal(await page.locator('#next-episode').isHidden(), true);
      return;
    }
    assert.deepEqual([second.AudioStreamIndex, second.SubtitleStreamIndex, second.IsPaused], [3, -1, true]);
    if (stale) assert.equal(second.PositionTicks, 260000000);
    if (!loading) {
      sendCast(socket, [movie.Id], stale ? off : { ...off, StartPositionTicks: second.PositionTicks });
      await flushRemote(socket, 'Subtitles Off again');
    }
    sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, true]);
    assert.equal(fixture.requests.filter(req => req.path === '/Items/movie-1/PlaybackInfo').length, 2);
  });
}

for (const [track, selection] of [['subtitle', { SubtitleStreamIndex: 2 }], ['audio track', { AudioStreamIndex: 3 }],
  ['default audio track', { AudioStreamIndex: 1 }]]) {
  test('reselecting an active ' + track + ' leaves paused playback and the queue intact', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const implicit = track === 'default audio track';
    sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source', AudioStreamIndex: implicit ? undefined : 3, SubtitleStreamIndex: 2 });
    const start = (await waitStarts(1)).body;
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    sendCast(socket, [movie.Id], { StartPositionTicks: implicit ? start.PositionTicks : 120000000, ...selection });
    await flushRemote(socket, 'Track selected again');
    sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.ItemId, next.IsPaused], [episode.Id, true]);
    const previous = await waitRequest('/Sessions/Playing/Stopped');
    assert.deepEqual([previous.body.AudioStreamIndex, previous.body.SubtitleStreamIndex], [implicit ? 1 : 3, 2]);
    assert.equal(fixture.requests.filter(req => req.path === '/Items/movie-1/PlaybackInfo').length, 1);
  });
}

for (const discover of [false, true]) {
  test('episode card drops obsolete cut and track choices using ' + (discover ? 'PlaybackInfo' : 'item sources'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
    await waitStarts(1); await samsungBack();
    const replacement = { Id: 'replacement', SupportsDirectPlay: true, DefaultAudioStreamIndex: 5 };
    fixture.episodes[0] = { ...episode, MediaSources: discover ? [] : [replacement] };
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [replacement] } }));
    await page.locator('.episode-list .card').first().click();
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.MediaSourceId, start.AudioStreamIndex, start.SubtitleStreamIndex], ['replacement', 5, -1]);
  });
}

test('Pause during episode lookup survives replacement of the remembered cut', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id], { MediaSourceId: 'source', AudioStreamIndex: 3 });
  await waitStarts(1); await samsungBack();
  const replacement = { Id: 'replacement', SupportsDirectPlay: true, DefaultAudioStreamIndex: 5 };
  fixture.episodes[0] = { ...episode, MediaSources: [replacement] };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [replacement] } }));
  const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
  fixture.holdEpisodeDetail = episode.Id;
  await page.locator('.episode-list .card').first().click(); await lookup;
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  await page.waitForFunction(() => window.__avplay.opens.length === 2 && !window.__avplay.busy);
  assert.equal(await page.evaluate(() => window.__avplay.playing), false);
});

test('episode card refuses an unconfirmed replacement for a missing cut', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id], { MediaSourceId: 'source' });
  await waitStarts(1); await samsungBack();
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'stale-file' }] };
  const methods = [];
  await page.route('**/Items/episode-1/PlaybackInfo', route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { MediaSources: [{}] } });
  });
  await page.locator('.episode-list .card').first().click();
  await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
  assert.deepEqual(methods, ['GET']);
  assert.equal(await page.locator('#player').isVisible(), false);
});

test('episode card rediscovers the retained cut before validating its resume point', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, MediaSources: [], RunTimeTicks: 1200000000, UserData: { PlaybackPositionTicks: 1500000000 } };
  await mockPlaybackVersions(episode.Id);
  sendCast(socket, [episode.Id], { MediaSourceId: 'extended', StartPositionTicks: 1500000000 });
  await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(150000));
  const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
  await samsungBack(); await (await stopped).finished();
  await page.getByRole('button', { name: 'Resume at 2:30' }).waitFor();
  await page.locator('.episode-list .card').first().click();
  const replay = (await waitStarts(2)).body;
  assert.deepEqual([replay.MediaSourceId, replay.PositionTicks], ['extended', 1500000000]);
});

for (const metadata of ['matching file', 'item only', 'different cut', 'untagged tracks', 'audio only', 'subtitle only', 'updated language']) {
  test('Next handles sparse source discovery with languages from ' + metadata, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const tracks = (audio, subtitle) => [
      { Type: 'Audio', Index: audio, Language: 'fra' }, { Type: 'Subtitle', Index: subtitle, Language: 'spa' }
    ];
    fixture.episodes[0] = { ...episode, ...(metadata === 'item only' ?
      { MediaSources: [], MediaStreams: tracks(3, 2) } : { MediaSources: [{ Id: episode.Id, MediaStreams: tracks(3, 2) }] }) };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: tracks(5, 7) }] };
    const id = metadata === 'different cut' ? 'alternate' : episode.Id;
    const streams = {
      'untagged tracks': [{ Type: 'Audio', Index: 3, Language: 'und' }, { Type: 'Subtitle', Index: 2 }],
      'audio only': [{ Type: 'Audio', Index: 3, Language: 'fra' }],
      'subtitle only': [{ Type: 'Subtitle', Index: 2, Language: 'spa' }],
      'updated language': [{ Type: 'Audio', Index: 3, Language: 'eng' }, { Type: 'Subtitle', Index: 2, Language: 'spa' }]
    }[metadata];
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: {
      MediaSources: [{ Id: id, MediaStreams: streams, TranscodingUrl: '/Videos/episode-1/master.m3u8' }]
    } }));
    sendCast(socket, [episode.Id, 'episode-2'], { AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], metadata === 'different cut' ? [1, -1] :
      metadata === 'updated language' ? [1, 7] : [5, 7]);
  });
}

test('queue uses negotiated audio language when the item has an empty stream list', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const streams = french => [{ Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: french, Language: 'fra' }];
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [] }] };
  fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: streams(5) }] };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: {
    PlaySessionId: 'chosen', MediaSources: [{ Id: 'source', TranscodingUrl: '/Videos/movie-1/master.m3u8', MediaStreams: streams(3) }]
  } }));
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3 });
  assert.equal((await waitStarts(1)).body.AudioStreamIndex, 3);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.AudioStreamIndex, 5);
});

test('Resume keeps cast tracks when the title omits stream metadata', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [] }] };
  sendCast(socket, [episode.Id], {
    MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2, StartPositionTicks: 450000000
  });
  await waitStarts(1);
  await samsungBack();
  await page.getByRole('button', { name: 'Resume at 0:45' }).click();
  const resumed = (await waitStarts(2)).body;
  assert.deepEqual([resumed.AudioStreamIndex, resumed.SubtitleStreamIndex], [3, 2]);
});

for (const metadata of ['partial library source', 'partial discovery']) {
  test('Next fills missing audio and subtitle indexes from the same file with ' + metadata, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const tracks = index => [
      { Type: 'Audio', Index: index, Language: 'fra' },
      { Type: 'Subtitle', Index: index + 1, Language: 'spa' }
    ];
    const source = { Id: 'source', MediaStreams: [
      { Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Subtitle', Index: 2, Language: 'eng' }
    ] };
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: tracks(3) }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaStreams: [...source.MediaStreams, ...tracks(5)],
      MediaSources: metadata === 'partial discovery' ? [] : [source] };
    await page.route('**/Items/episode-2/PlaybackInfo', route => route.request().method() === 'GET' ?
      route.fulfill({ json: { MediaSources: [source] } }) : route.continue());
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 4 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [5, 6]);
  });
}

for (const metadata of ['library', 'negotiation', 'base language only']) {
  test('Next prefers the selected audio region and subtitle script in ' + metadata, async () => {
    episodeChain();
    const tracks = (index, audio, subtitle) => [
      { Type: 'Audio', Index: index, Language: audio },
      { Type: 'Subtitle', Index: index + 1, Language: subtitle }
    ];
    const alternatives = tracks(7, 'pt-PT', 'zh-Hans');
    const exact = tracks(5, 'por_BR', 'chi-Hant');
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: tracks(3, 'pt-BR', 'zh-Hant') }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams:
      metadata === 'library' ? [...alternatives, ...exact] : metadata === 'negotiation' ? alternatives : tracks(7, 'por', 'zho') }] };
    if (metadata === 'negotiation') {
      await page.route('**/Items/episode-2/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [
        { Id: 'source', MediaStreams: [...alternatives, ...exact], TranscodingUrl: '/Videos/episode-2/master.m3u8' }
      ] } }));
    }
    await openEpisode(openLogin); await showPlaybackOptions();
    await page.getByLabel('Audio', { exact: true }).selectOption('3');
    await page.getByLabel('Subtitles', { exact: true }).selectOption('4');
    await page.getByRole('button', { name: 'Play from beginning' }).click(); await waitStarts(1);
    await changeEpisodeFixture('next');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], metadata === 'base language only' ? [7, 8] : [5, 6]);
  });
}

for (const scenario of ['one file', 'multiple cuts', 'active recording']) {
  test('local Next resolves episode-level tracks with ' + scenario, async () => {
    episodeChain();
    const tracks = index => [
      { Type: 'Audio', Index: 1, Language: 'eng' },
      { Type: 'Audio', Index: index, Language: 'fra' },
      { Type: 'Subtitle', Index: index + 1, Language: 'spa' }
    ];
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: tracks(3) }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [], MediaStreams: tracks(5) };
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      if (route.request().method() === 'POST') return route.continue();
      const sources = [{ Id: 'source', IsInfiniteStream: scenario === 'active recording' }];
      if (scenario === 'multiple cuts') sources.push({ Id: 'other' });
      return route.fulfill({ json: { MediaSources: sources } });
    });
    await openEpisode(openLogin); await showPlaybackOptions();
    await page.getByLabel('Audio', { exact: true }).selectOption('3');
    await page.getByLabel('Subtitles', { exact: true }).selectOption('4');
    await page.getByRole('button', { name: 'Play from beginning' }).click(); await waitStarts(1);
    await changeEpisodeFixture('next');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], scenario === 'one file' ? [5, 6] : [1, -1]);
  });
}

for (const discovery of ['empty', 'partial', 'failed', 'untagged', 'other languages']) {
  test('Next matches languages from the first playback POST after ' + discovery + ' discovery', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [
      { Type: 'Audio', Index: 3, Language: 'fra' }, { Type: 'Subtitle', Index: 2, Language: 'deu' }
    ] }] };
    fixture.episodes[1].MediaSources = [{ Id: 'source' }];
    const streams = [{ Type: 'Audio', Index: 1, Language: 'eng' },
      { Type: 'Audio', Index: 5, Language: 'fra' }, { Type: 'Subtitle', Index: 6, Language: 'deu' }];
    const listed = discovery === 'untagged' ? streams.map(({ Type, Index }) => ({ Type, Index })) :
      discovery === 'other languages' ? [streams[0], { Type: 'Subtitle', Index: 4, Language: 'spa' }] : [];
    if (discovery === 'untagged') fixture.episodes[1].MediaSources[0].MediaStreams = listed;
    const requests = [];
    let lookups = 0;
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      const get = route.request().method() === 'GET';
      if (get) {
        if (++lookups > 1 && discovery === 'failed') return route.fulfill({ status: 503, json: {} });
      } else {
        const body = route.request().postDataJSON();
        requests.push([body.AudioStreamIndex, body.SubtitleStreamIndex]);
      }
      const source = { Id: 'source', DefaultAudioStreamIndex: 1, SupportsDirectPlay: true,
        TranscodingUrl: '/Videos/episode-2/master.m3u8',
        MediaStreams: get ? (discovery === 'partial' ? streams.slice(0, 2) : listed) : requests.length === 1 ? streams : [] };
      return route.fulfill({ json: { MediaSources: [source] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [5, 6]);
    assert.deepEqual(requests, [[discovery === 'partial' ? 5 : undefined, -1], [5, 6]]);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 2);
    await samsungBack(); await showPlaybackOptions();
    assert.equal(await page.getByLabel('Audio', { exact: true }).inputValue(), '5');
    assert.equal(await page.getByLabel('Subtitles', { exact: true }).inputValue(), '6');
  });
}

for (const hasSource of [false, true]) {
  test('Next matches destination tracks from PlaybackInfo ' + (hasSource ? 'with' : 'without') + ' a known source', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const streams = index => [
      { Type: 'Audio', Index: 1, Language: 'eng' },
      { Type: 'Audio', Index: index, Language: 'fra' },
      { Type: 'Subtitle', Index: index + 1, Language: 'spa' }
    ];
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: streams(3) }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: hasSource ? [{ Id: 'source', MediaStreams: [] }] : [] };
    let lookups = 0;
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      if (route.request().method() === 'POST') return route.continue();
      lookups++;
      return route.fulfill({ json: { MediaSources: [
        ...(hasSource ? [{ Id: 'other', MediaStreams: streams(7) }] : []),
        { Id: 'source', MediaStreams: streams(5) }
      ] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 4 });
    await waitStarts(1);
    sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [5, 6]);
    assert.equal(lookups, 1);
  });
}

test('Previous uses the alternate cut’s tracks when only the default cut has item streams', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const french = index => [{ Type: 'Audio', Index: index, Language: 'fra' }];
  fixture.episodes[0] = { ...episode, MediaStreams: french(1), MediaSources: [
    { Id: 'short', MediaStreams: french(1) }, { Id: 'extended', MediaStreams: [] }
  ] };
  fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: french(5) }] };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: {
    PlaySessionId: 'version', MediaSources: [
      { Id: 'extended', MediaStreams: french(3), TranscodingUrl: '/Videos/movie-1/master.m3u8' }
    ]
  } }));
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'extended', AudioStreamIndex: 3 });
  assert.equal((await waitStarts(1)).body.AudioStreamIndex, 3);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.AudioStreamIndex, 5);
  sendRemote(socket, 'PreviousTrack');
  const back = (await waitStarts(3)).body;
  assert.deepEqual([back.MediaSourceId, back.AudioStreamIndex], ['extended', 3]);
});

test('TV Play/Pause toggles the incoming cast when the outgoing movie is paused', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id]); await waitStarts(1);
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id]); await waitRequest('/Users/viewer/Items/episode-1');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 10252, cancelable: true })));
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  assert.equal((await waitStarts(2)).body.IsPaused, true);
});

for (const type of ['MusicVideo', 'Trailer', 'Recording']) {
  test('a ' + type + ' cast plays through the video receiver', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({
      json: { ...movie, Type: type, MediaType: 'Video' }
    }));
    sendCast(socket, [movie.Id], { MediaSourceId: 'source' });
    assert.equal((await waitStarts(1)).body.ItemId, movie.Id);
    const requests = fixture.requests.filter(req => req.path === '/Items/movie-1/PlaybackInfo');
    assert.deepEqual(requests.map(req => req.method), ['POST']);
  });
}

for (const action of ['episode card', 'Resume', 'Next', 'Play next episode']) {
  test(action + ' prefers the active recording over an implicit library file', async () => {
    await mockAvplay(); episodeChain();
    const advance = action === 'Next' || action === 'Play next episode';
    const index = advance ? 1 : 0, item = fixture.episodes[index];
    const file = { Id: item.Id, SupportsDirectPlay: true };
    const stream = { Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/' + item.Id + '/master.m3u8' };
    fixture.episodes[index] = { ...item, Status: 'InProgress', MediaSources: [file] };
    await page.route('**/Items/' + item.Id + '/PlaybackInfo', route =>
      route.fulfill({ json: { MediaSources: [file, stream] } }));
    await openEpisode(openPackagedLogin);
    if (advance) {
      await page.getByRole('button', { name: 'Play from beginning' }).click(); await waitStarts(1);
      await changeEpisodeFixture(action === 'Next' ? 'next' : 'continuation', true);
    } else if (action === 'Resume') {
      await page.locator('.play-actions .primary').click();
    } else {
      await page.locator('.episode-list .episode-card').first().click();
    }
    const start = (await waitStarts(advance ? 2 : 1)).body;
    assert.deepEqual([start.ItemId, start.MediaSourceId], [item.Id, 'active']);
  });
}

for (const action of ['Resume', 'episode card']) for (const phase of ['discovery', 'negotiation', 'unavailable']) {
  test(action + ' matches manual recording tracks across sources at ' + phase, async () => {
    await mockAvplay(); episodeChain();
    const english = { Type: 'Audio', Index: 1, Language: 'eng' };
    const french = { Type: 'Audio', Index: 3, Language: 'fra' };
    const spanish = { Type: 'Subtitle', Index: 4, Language: 'spa', IsForced: true };
    const file = { Id: 'file', MediaStreams: [english, french, spanish] };
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [file] };
    const requests = [];
    let discoveries = 0;
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      const post = route.request().method() === 'POST';
      if (!post) discoveries++;
      if (post) {
        const body = route.request().postDataJSON();
        requests.push([body.MediaSourceId, body.AudioStreamIndex, body.SubtitleStreamIndex]);
      }
      const streams = [english, { ...french, Language: 'ita' }, { ...spanish, IsForced: false }];
      if (phase === 'discovery' || (phase === 'negotiation' && post)) {
        streams.push({ ...french, Index: 6 }, { ...spanish, Index: 7 });
      }
      return route.fulfill({ json: { MediaSources: [file, {
        Id: 'active', IsInfiniteStream: true, DefaultAudioStreamIndex: 1,
        MediaStreams: streams, TranscodingUrl: '/Videos/episode-1/master.m3u8'
      }] } });
    });
    await openEpisode(openPackagedLogin); await showPlaybackOptions();
    await page.getByLabel('Audio', { exact: true }).selectOption('3');
    await page.getByLabel('Subtitles', { exact: true }).selectOption('4');
    if (action === 'Resume') await page.getByRole('button', { name: 'Resume at 0:12' }).click();
    else await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
    await waitStarts(1);
    assert.equal(discoveries, 1);
    const defaults = ['active', undefined, -1], matched = ['active', 6, 7];
    assert.deepEqual(requests, phase === 'discovery' ? [matched] : phase === 'negotiation' ? [defaults, matched] : [defaults]);
  });
}

for (const action of ['Resume', 'episode card']) for (const [phase, expected] of [
  ['discovery', 4], ['negotiation', 4], ['removed', -1], ['renumbering', 6], ['ambiguous replacement', -1]
]) {
  test(action + ' checks manual untagged forced subtitles on the active recording at ' + phase, async () => {
    await mockAvplay(); episodeChain();
    const audio = { Type: 'Audio', Index: 1, Language: 'eng' };
    const forced = { Type: 'Subtitle', Index: 4, IsForced: true, DisplayTitle: 'Forced' };
    const file = { Id: 'file', MediaStreams: [audio, forced] };
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [file] };
    const requests = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      const post = route.request().method() === 'POST';
      if (post) requests.push(route.request().postDataJSON().SubtitleStreamIndex);
      const available = phase === 'discovery' || (phase === 'negotiation' && post);
      const streams = [audio, available ? forced : { ...forced, IsForced: false }];
      if (phase === 'renumbering' || phase === 'ambiguous replacement') streams.push({ ...forced, Index: 6 });
      if (phase === 'ambiguous replacement') streams.push({ ...forced, Index: 7 });
      return route.fulfill({ json: { MediaSources: [file, {
        Id: 'active', IsInfiniteStream: true, MediaStreams: streams, TranscodingUrl: '/Videos/episode-1/master.m3u8'
      }] } });
    });
    await openEpisode(openPackagedLogin); await showPlaybackOptions();
    await page.getByLabel('Subtitles', { exact: true }).selectOption('4');
    if (action === 'Resume') await page.getByRole('button', { name: 'Resume at 0:12' }).click();
    else await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
    const start = (await waitStarts(1)).body;
    assert.equal(start.SubtitleStreamIndex, expected);
    assert.deepEqual(requests, phase === 'negotiation' ? [-1, 4] : [expected]);
  });
}

for (const [change, expected] of [
  ['two replacements at discovery', [-1]],
  ['two replacements during negotiation', [4, -1]],
  ['one replacement', [6]],
  ['original still present', [4]]
]) {
  test('Resume rechecks an untagged forced subtitle on the same recording with ' + change, async () => {
    await mockAvplay(); episodeChain();
    const audio = { Type: 'Audio', Index: 1, Language: 'eng' };
    const forced = { Type: 'Subtitle', Index: 4, IsForced: true, DisplayTitle: 'Forced' };
    const file = { Id: 'file', MediaStreams: [audio, forced] };
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [file] };
    let replay = false;
    const requests = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      const post = route.request().method() === 'POST';
      if (post) requests.push(route.request().postDataJSON().SubtitleStreamIndex);
      const streams = [audio];
      if (replay && (change !== 'two replacements during negotiation' || post)) {
        streams.push({ ...forced, Index: 6, Language: 'ita' });
        if (change !== 'one replacement') streams.push({ ...forced, Index: 7, Language: 'fra' });
        if (change === 'original still present') streams.push(forced);
      } else streams.push(forced);
      return route.fulfill({ json: { MediaSources: [file, {
        Id: 'active', IsInfiniteStream: true, MediaStreams: streams, TranscodingUrl: '/Videos/episode-1/master.m3u8'
      }] } });
    });
    await openEpisode(openPackagedLogin); await showPlaybackOptions();
    await page.getByLabel('Subtitles', { exact: true }).selectOption('4');
    const resume = page.getByRole('button', { name: 'Resume at 0:12' });
    await resume.click();
    assert.equal((await waitStarts(1)).body.SubtitleStreamIndex, 4);
    await samsungBack();
    replay = true;
    await resume.click();
    assert.equal((await waitStarts(2)).body.SubtitleStreamIndex, expected.at(-1));
    assert.deepEqual(requests, [4, ...expected]);
  });
}

for (const [scenario, expected] of [
  ['partial discovery', [3, 4]], ['partial discovery and renumbering', [5, 6]],
  ['no confirmation', [1, -1]], ['ambiguous untagged replacements', [1, -1]],
  ['ambiguous replacements during negotiation', [1, -1]], ['unique replacements during negotiation', [5, 6]],
  ['unique untagged replacements', [5, 6]], ['original indexes among untagged replacements', [3, 4]]
]) {
  test('Resume checks recording commentary and forced subtitles with ' + scenario, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const original = [{ Type: 'Audio', Index: 3, IsCommentary: true }, { Type: 'Subtitle', Index: 4, IsForced: true }];
    const moved = original.map(track => ({ ...track, Index: track.Index + 2 }));
    const partial = scenario.startsWith('partial') || scenario === 'no confirmation';
    const late = scenario.endsWith('during negotiation');
    const requests = [];
    let replay = false;
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      const post = route.request().method() === 'POST';
      if (post) {
        const body = route.request().postDataJSON();
        requests.push([body.AudioStreamIndex, body.SubtitleStreamIndex]);
      }
      const streams = [{ Type: 'Audio', Index: 1, Language: 'eng' }];
      if (!replay || (late && !post)) streams.push(...original.map(track => partial ? track : { ...track, Language: 'fra' }));
      else if (partial) {
        if (post && scenario !== 'no confirmation') streams.push(...moved);
        if (post && scenario === 'partial discovery') streams.push(...original);
      } else {
        streams.push(...moved);
        if (scenario.startsWith('ambiguous')) streams.push(...original.map(track => ({ ...track, Index: track.Index + 4 })));
        if (scenario.startsWith('original')) streams.push(...original);
      }
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        DefaultAudioStreamIndex: 1, MediaStreams: streams, TranscodingUrl: '/Videos/episode-1/master.m3u8' }] } });
    });
    sendCast(socket, [episode.Id], { MediaSourceId: 'active', AudioStreamIndex: 3, SubtitleStreamIndex: 4,
      StartPositionTicks: 420000000 });
    await waitStarts(1); await samsungBack(); replay = true;
    await page.getByRole('button', { name: 'Resume at 0:42' }).click();
    const result = (await waitStarts(2)).body;
    assert.deepEqual([result.AudioStreamIndex, result.SubtitleStreamIndex], expected);
    if (partial) assert.deepEqual(requests[1], [undefined, -1]);
    if (expected[0] === 1) assert.deepEqual(requests.slice(1), late ? [[3, 4], [undefined, -1]] : [[undefined, -1]]);
    else assert.deepEqual(requests.at(-1), expected);
  });
}

test('Resume keeps a position beyond the old duration of a growing recording', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
  const stream = { Id: 'active', IsInfiniteStream: true, RunTimeTicks: 1200000000, TranscodingUrl: '/Videos/episode-1/master.m3u8' };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [stream] } }));
  sendCast(socket, [episode.Id], { StartPositionTicks: 600000000 }); await waitStarts(1);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(150000));
  await samsungBack();
  stream.RunTimeTicks = 1800000000;
  await page.getByRole('button', { name: 'Resume at 2:30' }).click();
  assert.equal((await waitStarts(2)).body.PositionTicks, 1500000000);
});

test('an in-progress episode card plays the active recording instead of the unfinished file', async () => {
  await mockAvplay(); episodeChain();
  fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
  await login(true, openPackagedLogin);
  const stream = { Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8' };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [stream] } }));
  await page.locator('.episode-card').first().click();
  assert.equal((await waitStarts(1)).body.MediaSourceId, 'active');
});

async function assertNoStopReport() {
  // A previous tab's pagehide beacon can reach the shared server during this test.
  const requests = await page.requests();
  assert.equal(requests.some(req => new URL(req.url()).pathname === '/Sessions/Playing/Stopped'), false);
}

for (const status of [{ Status: 'InProgress' }, { Type: 'Recording' }]) {
  test('casting an unavailable file leaves the movie playing for ' + (status.Status || status.Type), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id]); await waitStarts(1);
    fixture.episodes[0] = { ...episode, ...status, MediaSources: [{ Id: episode.Id }] };
    const methods = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      methods.push(route.request().method());
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true }] } });
    });
    sendCast(socket, [episode.Id], { MediaSourceId: episode.Id });
    await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
    assert.deepEqual(methods, ['GET']);
    assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
    await assertNoStopReport();
  });
}

test('an implicit recording cast finds the active stream before stopping the current movie', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: episode.Id }] };
  sendCast(socket, [movie.Id]); await waitStarts(1);
  const pins = [];
  await page.route('**/Items/episode-1/PlaybackInfo', route => {
    const pin = route.request().postDataJSON()?.MediaSourceId;
    pins.push(pin);
    return route.fulfill({ json: pin && pin !== 'active' ? { ErrorCode: 'NoCompatibleStream' } : {
      MediaSources: [{ Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8' }]
    } });
  });
  sendCast(socket, [episode.Id], { StartPositionTicks: 200000000 });
  const start = (await waitStarts(2)).body;
  assert.deepEqual(pins, [undefined, 'active']);
  assert.deepEqual([start.ItemId, start.MediaSourceId, start.PositionTicks], [episode.Id, 'active', 200000000]);
});

for (const finished of [false, true]) {
  test(`cast Next rechecks a prefetched recording and plays the ${finished ? 'saved file' : 'active stream'}`, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const file = { Id: episode.Id, SupportsDirectPlay: true, DefaultAudioStreamIndex: 1 };
    const stream = { Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8' };
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [file] };
    const pins = [];
    let recording = true;
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      pins.push(route.request().postDataJSON()?.MediaSourceId);
      return route.fulfill({ json: { MediaSources: recording ? [file, stream] : [file] } });
    });
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    assert.deepEqual(pins, [undefined]);
    recording = !finished;
    sendRemote(socket, 'NextTrack');
    const start = (await waitStarts(2)).body;
    const expected = finished ? file.Id : stream.Id;
    assert.deepEqual([start.ItemId, start.MediaSourceId], [episode.Id, expected]);
    assert.deepEqual(pins, [undefined, undefined, expected]);
  });
}

for (const [transition, metadata] of [
  ['Next', 'missing'], ['Next', 'empty until POST'], ['Next', 'untagged until POST'],
  ['Next', 'refreshed'], ['Play next episode', 'refreshed']
]) {
  test(transition + ' selects active recording tracks with metadata ' + metadata, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const tracks = index => [
      { Type: 'Audio', Language: 'fra', Index: index },
      { Type: 'Subtitle', Language: 'spa', Index: index + 1 }
    ];
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaStreams: tracks(4),
      MediaSources: [{ Id: episode.Id, MediaStreams: tracks(4) }] };
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({
      json: { ...movie, MediaSources: [{ Id: 'source', MediaStreams: tracks(3) }] }
    }));
    let index = 5, lookups = 0;
    const selections = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      const post = route.request().method() === 'POST';
      if (post) {
        const body = route.request().postDataJSON();
        selections.push([body.MediaSourceId, body.AudioStreamIndex, body.SubtitleStreamIndex]);
      } else { lookups++; }
      let streams = [];
      if (metadata === 'refreshed' || (post && metadata !== 'missing')) streams = tracks(index);
      else if (metadata === 'untagged until POST') streams = tracks(index).map(({ Type, Index }) => ({ Type, Index }));
      return route.fulfill({ json: { MediaSources: [{
        Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8',
        MediaStreams: streams
      }] } });
    });
    sendCast(socket, [movie.Id, episode.Id], { AudioStreamIndex: 3, SubtitleStreamIndex: 4 });
    await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    index = 9;
    if (transition === 'Next') sendRemote(socket, 'NextTrack');
    else await changeEpisodeFixture('continuation', true);
    await waitStarts(2);
    // Prefetch and recheck the live source once each. Never send the library file's indexes.
    assert.equal(lookups, 2);
    const defaults = ['active', undefined, -1], matched = ['active', 9, 10];
    if (metadata === 'missing') assert.deepEqual(selections, [defaults]);
    else if (metadata === 'refreshed') assert.deepEqual(selections, [matched]);
    else assert.deepEqual(selections, [defaults, matched]);
  });
}

test('Next drops a subtitle removed from an in-progress recording after prefetch', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const audio = { Type: 'Audio', Index: 1, Language: 'eng' };
  const subtitle = { Type: 'Subtitle', Index: 7, Language: 'spa' };
  fixture.episodes[0] = { ...episode, Status: 'InProgress',
    MediaSources: [{ Id: 'active', MediaStreams: [audio, subtitle] }] };
  await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
    ...movie, MediaSources: [{ Id: 'source', MediaStreams: [audio, { ...subtitle, Index: 2 }] }]
  } }));
  let lookups = 0;
  const requests = [];
  await page.route('**/Items/episode-1/PlaybackInfo', route => {
    if (route.request().method() === 'GET') lookups++;
    else requests.push(route.request().postDataJSON().SubtitleStreamIndex);
    return route.fulfill({ json: { MediaSources: [{ Id: 'active',
      MediaStreams: lookups === 1 ? [audio, subtitle] : [audio],
      TranscodingUrl: '/Videos/episode-1/master.m3u8' }] } });
  });
  sendCast(socket, [movie.Id, episode.Id], { SubtitleStreamIndex: 2 }); await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  sendRemote(socket, 'NextTrack');
  const next = (await waitStarts(2)).body;
  assert.equal(lookups, 2);
  assert.deepEqual(requests, [-1]);
  assert.equal(next.SubtitleStreamIndex, -1);
});

test('a failed audio change offers retry when the queued recording also disappears', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
  const stream = { Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8' };
  let lookups = 0;
  await page.route('**/Items/episode-1/PlaybackInfo', route =>
    route.fulfill({ json: { MediaSources: ++lookups <= 2 ? [stream] : [] } }));
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  fixture.holdEpisodeDetail = episode.Id;
  await page.route('**/Items/movie-1/PlaybackInfo', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  const loading = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
  sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: 120000000 });
  sendRemote(socket, 'NextTrack'); await loading;
  await page.locator('#player-state').filter({ hasText: 'Loading queued title' }).waitFor();
  fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await retry.waitFor();
  assert.equal(lookups, 3);
  await retry.click();
  assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
});

test('Next keeps playing the movie when a recording disappears after prefetch', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
  const stream = { Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8' };
  let sources = [stream];
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: sources } }));
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  sources = [];
  sendRemote(socket, 'NextTrack');
  await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
  assert.equal(await page.locator('#player-title').textContent(), movie.Name);
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  await assertNoStopReport();

  sources = [{ Id: 'file', SupportsDirectPlay: true }];
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.MediaSourceId, 'file');
});

test('Resume uses the finished file and drops expired recording tracks on an open detail page', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const file = { Id: 'file', SupportsDirectPlay: true, DefaultAudioStreamIndex: 1 };
  fixture.episodes[0] = { ...episode, MediaSources: [file] };
  sendCast(socket, [episode.Id], {
    MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2, StartPositionTicks: 420000000
  });
  await waitStarts(1); await samsungBack();
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [file] } }));
  await page.getByRole('button', { name: 'Resume at 0:42' }).click();
  const resumed = (await waitStarts(2)).body;
  assert.deepEqual([resumed.MediaSourceId, resumed.AudioStreamIndex, resumed.SubtitleStreamIndex], ['file', 1, -1]);
  // Match Back on this stream, excluding a late pagehide beacon from a prior tab.
  const stopped = await waitRequest('/Sessions/Playing/Stopped', 'POST', req =>
    !req.query.ApiKey && req.body.ItemId === episode.Id && req.body.MediaSourceId === 'source');
  assert.equal(resumed.PositionTicks, stopped.body.PositionTicks);
});

test('cast Next keeps the movie playing when PlaybackInfo rejects the queued library file', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: episode.Id }] };
  const methods = [];
  await page.route('**/Items/episode-1/PlaybackInfo', route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { MediaSources: [], ErrorCode: 'NoCompatibleStream' } });
  });
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  sendRemote(socket, 'NextTrack');
  await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
  assert.deepEqual(methods, ['GET']);
  assert.equal(await page.locator('#next-episode').isDisabled(), true);
  assert.equal(await page.locator('#player-title').textContent(), movie.Name);
  assert.equal(await page.evaluate(() => window.__avplay.playing), true);
  await assertNoStopReport();
});

for (const scenario of ['empty library tracks', 'partial library tracks', 'stale recording tracks', 'tracks only in negotiation']) {
  test('Next keeps the playback selectors with ' + scenario, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const recording = scenario === 'stale recording tracks';
    const streams = [
      { Type: 'Audio', Language: 'fra', Index: 3 }, { Type: 'Audio', Language: 'eng', Index: 4 },
      { Type: 'Subtitle', Language: 'spa', Index: 5 }
    ];
    const source = { Id: 'source', IsInfiniteStream: recording, MediaStreams: streams };
    fixture.episodes[0] = { ...episode, Status: recording ? 'InProgress' : undefined,
      MediaSources: [{ ...source, MediaStreams: recording ? [{ ...streams[0], Language: 'ita' }] :
        scenario === 'partial library tracks' ? streams.slice(0, 1) : [] }] };
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      const get = route.request().method() === 'GET';
      const include = scenario === 'tracks only in negotiation' || scenario === 'partial library tracks' ? !get : get;
      return route.fulfill({ json: { MediaSources: [{ ...source, MediaStreams: include ? streams : [],
        TranscodingUrl: '/Videos/episode-1/master.m3u8' }] } });
    });
    sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
    await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    fixture.holdEpisodeDetail = episode.Id;
    sendRemote(socket, 'NextTrack'); await waitStarts(2);
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    await page.locator('.detail-hero h1').filter({ hasText: episode.Name }).waitFor();
    await samsungBack(); await showPlaybackOptions();
    const choices = name => page.getByLabel(name, { exact: true }).evaluate(select =>
      Array.from(select.options, option => [option.value, option.textContent]).slice(1));
    assert.equal(await page.getByLabel('Audio', { exact: true }).count(), 1);
    assert.deepEqual(await choices('Audio'), [['3', 'fra'], ['4', 'eng']]);
    assert.deepEqual(await choices('Subtitles'), [['5', 'spa']]);
  });
}

for (const [choice, wanted, other] of [
  ['forced subtitles', { Type: 'Subtitle', IsForced: true }, { Type: 'Subtitle', IsForced: false }],
  ['Brazilian audio', { Type: 'Audio', Language: 'pt-BR' }, { Type: 'Audio', Language: 'pt-PT' }],
  ['commentary', { Type: 'Audio', Language: 'eng', IsCommentary: true }, { Type: 'Audio', Language: 'eng' }]
]) {
  const resume = wanted.Type === 'Subtitle';
  test('recording ' + (resume ? 'Resume' : 'phone selection') + ' follows ' + choice + ' before negotiation', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    let swapped = false;
    const posts = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      if (route.request().method() === 'POST') posts.push(route.request().postDataJSON());
      const streams = [{ Type: 'Audio', Index: 1, Language: 'ita' },
        { ...wanted, Index: swapped ? 9 : 3 }, { ...other, Index: swapped ? 3 : 9 }];
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: streams }] } });
    });
    sendCast(socket, [episode.Id], { MediaSourceId: 'active', AudioStreamIndex: 1,
      SubtitleStreamIndex: resume ? 3 : -1, StartPositionTicks: 420000000 });
    await waitStarts(1);
    swapped = true;
    if (resume) {
      await samsungBack();
      await page.locator('.play-actions .primary').click();
      await waitStarts(2);
    } else {
      sendTrackCommand(socket, 'SetAudioStreamIndex', 3, episode.Id, 'active');
      await page.waitForFunction(() => window.__avplay.opens.length === 2);
    }
    assert.deepEqual(posts.slice(1).map(post => post[wanted.Type + 'StreamIndex']), [9]);
  });
}

for (const language of [undefined, 'und']) {
  test('recording accepts a forced subtitle at the same index with language ' + language, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress' };
    const tracks = [
      { Type: 'Audio', Language: 'eng', Index: 1 },
      { Type: 'Subtitle', Language: language, Index: 4, IsForced: true }
    ];
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
      Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: tracks
    }] } }));
    sendCast(socket, [episode.Id], { MediaSourceId: 'active', AudioStreamIndex: 1, SubtitleStreamIndex: -1 });
    await waitStarts(1);
    sendTrackCommand(socket, 'SetSubtitleStreamIndex', 4, episode.Id, 'active');
    const report = (await waitTrackUpdate(1, 4)).body;
    assert.equal(report.MediaSourceId, 'active');
  });
}

for (const type of ['Audio', 'Subtitle']) for (const change of ['ambiguous', 'ambiguous during negotiation', 'unique', 'same index']) {
  test('recording phone selection checks an untagged ' + type + ' track when the match is ' + change, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const first = { Type: 'Audio', Index: 1, Language: 'eng' };
    const original = { Type: type, Index: 3, IsForced: false };
    let streams = [first, original];
    const requests = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      if (route.request().method() === 'POST') requests.push(route.request().postDataJSON()[type + 'StreamIndex']);
      const late = change === 'ambiguous during negotiation' && requests.length === 1;
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: late ? [first, original] : streams }] } });
    });
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'active', AudioStreamIndex: 1, SubtitleStreamIndex: -1 });
    await waitStarts(1);
    streams = [{ ...first, IsCommentary: change === 'unique' }, { ...original, Index: 5, Language: 'ita' }];
    if (change !== 'unique') streams.push({ ...original, Index: 7, Language: 'fra' });
    if (change === 'same index') streams.push(original);
    sendTrackCommand(socket, 'Set' + type + 'StreamIndex', 3, episode.Id, 'active');
    if (change === 'ambiguous') {
      await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor({ timeout: 2500 });
      assert.equal(requests.length, 1);
      assert.equal(await page.evaluate(() => window.__avplay.playing), true);
      await assertNoStopReport();
    } else {
      await page.waitForFunction(() => window.__avplay.opens.length === 2);
      if (change === 'ambiguous during negotiation') {
        assert.deepEqual(requests.slice(1), [3, type === 'Audio' ? undefined : -1]);
      } else {
        assert.equal(requests[1], change === 'unique' ? 5 : 3);
      }
    }
  });
}

for (const missing of ['audio', 'subtitle']) {
  test('overlapping recording commands keep playback when the requested ' + missing + ' disappears', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const original = [{ Type: 'Audio', Language: 'eng', Index: 1 }, { Type: 'Subtitle', Language: 'spa', Index: 2 }];
    const audio = { Type: 'Audio', Language: 'fra', Index: 3 };
    const subtitle = { Type: 'Subtitle', Language: 'eng', Index: 4 };
    let changing = false, release;
    const gate = new Promise(resolve => { release = resolve; });
    const path = '**/Items/episode-1/PlaybackInfo';
    const posts = [];
    await page.route(path, async route => {
      if (route.request().method() === 'POST') posts.push(route.request().postDataJSON());
      if (changing) await gate;
      const tracks = changing ? [missing === 'audio' ? subtitle : audio] : [audio, subtitle];
      await route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: original.concat(tracks) }] } });
    });
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'active', AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
    await waitStarts(1);
    changing = true;
    const lookup = page.waitForRequest(path);
    const pick = track => sendTrackCommand(socket, 'Set' + track.Type + 'StreamIndex', track.Index, episode.Id, 'active');
    pick(missing === 'audio' ? subtitle : audio);
    try {
      await lookup;
      pick(missing === 'audio' ? audio : subtitle);
      await flushRemote(socket);
    } finally { release(); }
    await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor({ timeout: 2500 });
    assert.equal(posts.length, 1);
    assert.equal(await page.evaluate(() => window.__avplay.playing), true);
    await assertNoStopReport();
  });
}

for (const [change, reassigned] of [['audio', true], ['subtitle', true], ['removed audio', true],
  ['audio', false], ['subtitle', false], ['removed audio', false], ['removed subtitle', false]]) {
  const removed = change.startsWith('removed');
  const update = reassigned ? 'reassigned to video' : removed ? 'with an unused index' : 'moved to a new index';
  test('recording track command handles ' + change + ' ' + update + ' before negotiation', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const audio = change.endsWith('audio');
    const original = { Type: audio ? 'Audio' : 'Subtitle', Language: 'fra', Index: 3 };
    const choices = [{ Type: 'Audio', Language: 'eng', Index: 1 }, { Type: 'Subtitle', Language: 'spa', Index: 2 }];
    let streams = [...choices, original];
    const selections = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      if (route.request().method() === 'POST') {
        const selection = route.request().postDataJSON();
        selections.push(selection);
        if (selection.AudioStreamIndex === 3 || selection.SubtitleStreamIndex === 3) {
          return route.fulfill({ status: 400, json: {} });
        }
      }
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: streams }] } });
    });
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'active', AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
    await waitStarts(1);
    streams = [...choices];
    if (reassigned) streams.push({ Type: 'Video', Index: 3 });
    if (!removed) streams.push({ ...original, Index: 9 });
    sendTrackCommand(socket, audio ? 'SetAudioStreamIndex' : 'SetSubtitleStreamIndex', 3, episode.Id, 'active');
    if (removed) {
      await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor({ timeout: 2500 });
      assert.equal(selections.length, 1);
      assert.equal(await page.evaluate(() => window.__avplay.playing), true);
      await assertNoStopReport();
    } else {
      await waitTrackUpdate(audio ? 9 : 1, audio ? 2 : 9);
      assert.deepEqual(selections.map(s => [s.AudioStreamIndex, s.SubtitleStreamIndex]), [[1, 2], audio ? [9, 2] : [1, 9]]);
    }
  });
}

for (const audio of [true, false]) {
  test('recording phone ' + (audio ? 'audio' : 'subtitle') + ' choice follows a language moved during negotiation', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const track = { Type: audio ? 'Audio' : 'Subtitle', Language: 'fra', Index: 3 };
    const choices = [{ Type: 'Audio', Language: 'eng', Index: 1 }, { Type: 'Subtitle', Language: 'spa', Index: 2 }];
    const selections = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      if (route.request().method() === 'POST') selections.push(route.request().postDataJSON());
      const streams = selections.length < 2 ? [track] : [{ ...track, Language: 'ita' }, { ...track, Index: 9 }];
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: choices.concat(streams) }] } });
    });
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'active', AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
    await waitStarts(1);
    sendTrackCommand(socket, audio ? 'SetAudioStreamIndex' : 'SetSubtitleStreamIndex', 3, episode.Id, 'active');
    await waitTrackUpdate(audio ? 9 : 1, audio ? 2 : 9);
    assert.deepEqual(selections.map(s => [s.AudioStreamIndex, s.SubtitleStreamIndex]),
      [[1, 2], audio ? [3, 2] : [1, 3], audio ? [9, 2] : [1, 9]]);
  });
}

for (const action of ['phone subtitles off', 'phone audio change', 'Resume after empty tracks',
  'card after empty tracks', 'Resume a standalone recording after empty tracks']) {
  test(action + ' preserves recording languages across renumbering', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const recording = { Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    if (action.includes('standalone')) {
      await page.route('**/Users/viewer/Items/episode-1?**', route => route.fulfill({
        json: { ...movie, ...recording, Id: episode.Id, Type: 'Recording' }
      }));
    } else fixture.episodes[0] = { ...episode, ...recording };
    const original = [{ Type: 'Audio', Language: 'fra', Index: 3 }, { Type: 'Subtitle', Language: 'spa', Index: 4 }];
    let streams = original, selection;
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      if (route.request().method() === 'POST') selection = route.request().postDataJSON();
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: streams }] } });
    });
    sendCast(socket, [episode.Id], {
      MediaSourceId: 'active', AudioStreamIndex: 3, SubtitleStreamIndex: 4, StartPositionTicks: 420000000
    });
    await waitStarts(1);
    const phone = action.startsWith('phone');
    if (!phone) {
      await samsungBack(); streams = [];
      await page.locator('.play-actions .primary').click(); await waitStarts(2); await samsungBack();
      assert.deepEqual([selection.AudioStreamIndex, selection.SubtitleStreamIndex], [3, 4]);
    }
    streams = [{ ...original[0], Language: 'eng' }, { ...original[1], Language: 'eng' },
      { ...original[0], Index: 9 }, { ...original[1], Index: 10 }, { Type: 'Audio', Language: 'ita', Index: 6 }];
    if (phone) {
      const change = action === 'phone subtitles off' ? { SubtitleStreamIndex: -1 } : { AudioStreamIndex: 6 };
      sendCast(socket, [episode.Id], { StartPositionTicks: 420000000, ...change });
    } else if (action.startsWith('Resume')) await page.locator('.play-actions .primary').click();
    else await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
    if (phone) await waitTrackUpdate(action === 'phone audio change' ? 6 : 9);
    else await waitStarts(3);
    assert.deepEqual([selection.AudioStreamIndex, selection.SubtitleStreamIndex],
      [action === 'phone audio change' ? 6 : 9, action === 'phone subtitles off' ? -1 : 10]);
  });
}

for (const language of ['eng', undefined]) for (const [action, role] of [
  ['Resume', 'main'], ['Resume', 'commentary'], ['episode card', 'description'], ['Previous', 'commentary']
]) {
  test(action + ' follows the selected ' + role + ' audio when a recording swaps indexes (' + (language || 'untagged') + ')', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const audio = { Type: 'Audio', Language: language };
    const special = role === 'description' ? { IsAudioDescription: true } : { IsCommentary: true };
    let swapped = false;
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
      Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8',
      MediaStreams: [
        { ...audio, Index: swapped ? 9 : 3 },
        { ...audio, ...special, Index: swapped ? 3 : 9 }
      ]
    }] } }));
    sendCast(socket, [episode.Id, 'episode-2'], {
      MediaSourceId: 'active', AudioStreamIndex: role === 'main' ? 3 : 9, StartPositionTicks: 420000000
    });
    await waitStarts(1);
    if (action === 'Previous') {
      sendRemote(socket, 'NextTrack'); await waitStarts(2);
      await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
      swapped = true; sendRemote(socket, 'PreviousTrack');
    } else {
      await samsungBack(); swapped = true;
      if (action === 'Resume') await page.getByRole('button', { name: 'Resume at 0:42' }).click();
      else await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
    }
    const replay = (await waitStarts(action === 'Previous' ? 3 : 2)).body;
    assert.deepEqual([replay.MediaSourceId, replay.AudioStreamIndex], ['active', role === 'main' ? 9 : 3]);
  });
}

const replayTags = [[undefined, 3], ['und', 3], ['und', 9]];
for (const [tag, audio] of replayTags) for (const phase of ['before playback starts', 'during playback', 'after completion']) {
  test('Next keeps recording languages when replay reports ' + (tag || 'missing tags') + ' on audio ' + audio + ' ' + phase, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const tracks = index => [
      { Type: 'Audio', Index: index, Language: 'fra' }, { Type: 'Subtitle', Index: index + 1, Language: 'spa' }
    ];
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: tracks(5) }] };
    const early = phase === 'before playback starts';
    let replay = false, release;
    const held = new Promise(resolve => { release = resolve; });
    const path = '**/Items/episode-1/PlaybackInfo';
    await page.route(path, async route => {
      if (early && replay && route.request().method() === 'POST') await held;
      const streams = replay ? [
        { Type: 'Audio', Index: audio, Language: tag }, { Type: 'Subtitle', Index: 4, Language: tag }
      ] : tracks(3);
      await route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true, MediaStreams: streams,
        TranscodingUrl: '/Videos/episode-1/master.m3u8' }] } });
    });
    sendCast(socket, [episode.Id], {
      MediaSourceId: 'active', AudioStreamIndex: 3, SubtitleStreamIndex: 4, StartPositionTicks: 420000000
    });
    await waitStarts(1); await samsungBack(); replay = true;
    const request = page.waitForRequest(req => req.url().endsWith('/Items/episode-1/PlaybackInfo') && req.method() === 'POST');
    await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
    const selection = (await request).postDataJSON();
    assert.deepEqual([selection.AudioStreamIndex, selection.SubtitleStreamIndex], [audio, 4]);
    if (!early) await waitStarts(2);
    try {
      await changeEpisodeFixture(phase === 'after completion' ? 'continuation' : 'next', true);
      const next = (await waitStarts(early ? 2 : 3)).body;
      assert.deepEqual([next.ItemId, next.AudioStreamIndex, next.SubtitleStreamIndex], ['episode-2', 5, 6]);
    } finally { release(); }
  });
}

test('choosing another untagged recording track does not carry the old language to Next', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
  const french = { Type: 'Audio', Index: 3, Language: 'fra' };
  fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: [
    { Type: 'Audio', Index: 1, Language: 'ita' }, { ...french, Index: 5 }
  ] }] };
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
    Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8',
    MediaStreams: [french, { Type: 'Audio', Index: 9, Language: 'und' }]
  }] } }));
  sendCast(socket, [episode.Id], { MediaSourceId: 'active', AudioStreamIndex: 3, StartPositionTicks: 420000000 });
  await waitStarts(1); await samsungBack(); await showPlaybackOptions();
  await page.getByLabel('Audio', { exact: true }).selectOption('9');
  await page.getByRole('button', { name: 'Resume at 0:42' }).click();
  assert.equal((await waitStarts(2)).body.AudioStreamIndex, 9);
  await changeEpisodeFixture('next', true);
  assert.equal((await waitStarts(3)).body.AudioStreamIndex, 1);
});

for (const action of ['Previous', 'Resume', 'episode card']) {
  const tracks = (index, audio, subtitle) => [
    { Type: 'Audio', Language: audio, Index: index },
    { Type: 'Subtitle', Language: subtitle, Index: index + 1 }
  ];
  for (const [change, streams, audioIndex, subtitleIndex] of [
    ['moved', [...tracks(3, 'eng', 'eng'), ...tracks(9, 'fra', 'spa')], 9, 10],
    ['replaced', tracks(3, 'eng', 'eng'), undefined, -1],
    ['removed', tracks(9, 'eng', 'eng'), undefined, -1],
    ['tagged with equivalent codes', tracks(3, 'fre', 'es'), 3, 4],
    ['missing their last subtitles', [{ Type: 'Video', Index: 0 }, { Type: 'Audio', Index: 3, Language: 'fra' }], 3, -1],
    ['omitted from a sparse response', [], 3, 4]
  ]) {
    test(action + ' refreshes recording tracks when the original languages are ' + change, async () => {
      await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
      fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
      let refreshed = false, selection;
      await page.route('**/Items/episode-1/PlaybackInfo', route => {
        if (route.request().method() === 'POST') selection = route.request().postDataJSON();
        return route.fulfill({ json: { MediaSources: [{
          Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8',
          MediaStreams: refreshed ? streams : tracks(3, 'fra', 'spa')
        }] } });
      });
      sendCast(socket, [episode.Id, movie.Id], {
        MediaSourceId: 'active', AudioStreamIndex: 3, SubtitleStreamIndex: 4, StartPositionTicks: 420000000
      });
      await waitStarts(1);
      if (action === 'Previous') {
        sendRemote(socket, 'NextTrack'); await waitStarts(2);
        await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
        refreshed = true;
        sendRemote(socket, 'PreviousTrack'); await waitStarts(3);
      } else {
        await samsungBack(); refreshed = true;
        if (action === 'Resume') await page.getByRole('button', { name: 'Resume at 0:42' }).click();
        else await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
        await waitStarts(2);
      }
      assert.deepEqual([selection.AudioStreamIndex, selection.SubtitleStreamIndex], [audioIndex, subtitleIndex]);
      if (action !== 'Previous') {
        await samsungBack(); await showPlaybackOptions();
        const audio = await page.getByLabel('Audio', { exact: true }).inputValue();
        const subtitles = page.getByLabel('Subtitles', { exact: true });
        assert.equal(audio, String(audioIndex ?? ''));
        if (streams.length && !streams.some(stream => stream.Type === 'Subtitle')) assert.equal(await subtitles.count(), 0);
        else assert.equal(await subtitles.inputValue(), String(subtitleIndex));
      }
    });
  }
}

test('cast Previous opens the finished recording file without the live track indexes', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const file = { Id: 'file', SupportsDirectPlay: true, DefaultAudioStreamIndex: 1 };
  fixture.episodes[0] = { ...episode, MediaSources: [file] };
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
  await waitStarts(1);
  await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [file] } }));
  sendRemote(socket, 'NextTrack'); await waitStarts(2);
  await page.waitForFunction(() => !document.querySelector('#previous-episode').disabled);
  sendRemote(socket, 'PreviousTrack');
  const back = (await waitStarts(3)).body;
  assert.deepEqual([back.ItemId, back.MediaSourceId, back.AudioStreamIndex, back.SubtitleStreamIndex],
    [episode.Id, 'file', 1, -1]);
});

test('an in-progress episode casts the active recording instead of the library file', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: episode.Id }] };
  // The fixture's PlaybackInfo endpoint advertises "source" as the active stream.
  sendCast(socket, [episode.Id], { MediaSourceId: 'source', AudioStreamIndex: 3 });
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.ItemId, start.MediaSourceId, start.AudioStreamIndex], [episode.Id, 'source', 3]);
  const requests = fixture.requests.filter(req => req.path === '/Items/episode-1/PlaybackInfo');
  assert.deepEqual(requests.map(req => req.method), ['GET', 'POST']);
  assert.equal(requests[1].body.MediaSourceId, 'source');
});

for (const recording of ['active', 'finished', 'unavailable']) {
  test('local Previous after Resume checks the ' + recording + ' recording', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const file = { Id: 'file', MediaStreams: [{ Type: 'Audio', Index: 1 }] };
    fixture.episodes[0] = { ...episode, MediaSources: [file] };
    sendCast(socket, [episode.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
    await waitStarts(1);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
    await samsungBack();
    await page.getByRole('button', { name: 'Resume at 0:42' }).click();
    await waitStarts(2);
    const path = '**/Items/episode-1/PlaybackInfo';
    if (recording !== 'active') {
      const saved = { ...file, SupportsDirectPlay: true, DefaultAudioStreamIndex: 1 };
      await page.route(path, route => route.fulfill({ json: { MediaSources: recording === 'finished' ? [saved] : [] } }));
    }
    await page.locator('#next-episode').click(); await waitStarts(3);
    if (recording === 'unavailable') {
      sendRemote(socket, 'PreviousTrack');
      await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
      assert.equal(await page.locator('#previous-episode').isDisabled(), true);
      assert.equal(await page.evaluate(() => window.__avplay.playing), true);
      assert.equal(fixture.requests.some(req => req.path.endsWith('/Stopped') && req.body.ItemId === 'episode-2'), false);
      return;
    }
    await page.locator('#previous-episode').click();
    const back = (await waitStarts(4)).body;
    assert.deepEqual([back.ItemId, back.MediaSourceId, back.AudioStreamIndex, back.SubtitleStreamIndex],
      [episode.Id, ...(recording === 'active' ? ['source', 3, 2] : ['file', 1, -1])]);
  });
}

for (const finished of [false, true]) {
  test('Resume after Next and Previous plays the ' + (finished ? 'saved file' : 'active recording'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const file = { Id: 'file', SupportsDirectPlay: true, DefaultAudioStreamIndex: 1 };
    fixture.episodes[0] = { ...episode, MediaSources: [file] };
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
    await waitStarts(1);
    sendRemote(socket, 'NextTrack'); await waitStarts(2);
    sendRemote(socket, 'PreviousTrack');
    const back = (await waitStarts(3)).body;
    assert.deepEqual([back.ItemId, back.MediaSourceId, back.AudioStreamIndex, back.SubtitleStreamIndex], [episode.Id, 'source', 3, 2]);
    await page.locator('.detail-hero h1').filter({ hasText: episode.Name }).waitFor();
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
    await samsungBack();
    const methods = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      methods.push(route.request().method());
      return finished ? route.fulfill({ json: { MediaSources: [file] } }) : route.continue();
    });
    await page.getByRole('button', { name: 'Resume at 0:42' }).click();
    const resumed = (await waitStarts(4)).body;
    assert.deepEqual(methods, ['GET', 'POST']);
    assert.deepEqual([resumed.MediaSourceId, resumed.AudioStreamIndex, resumed.SubtitleStreamIndex],
      finished ? ['file', 1, -1] : ['source', 3, 2]);
    assert.equal(resumed.PositionTicks, 420000000);
  });
}

test('a failed cast restores Up next when a movie finishes during a recording check', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  await page.evaluate(() => localStorage.setItem('moonfin.tv.autoplay-next', 'false'));
  fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
  const path = '**/Items/episode-1/PlaybackInfo';
  const stream = { Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8' };
  await page.route(path, route => route.fulfill({ json: { MediaSources: [stream] } }));
  sendCast(socket, [movie.Id, episode.Id]); await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => { await gate; await route.fallback(); }, { times: 1 });
  try {
    const checking = page.waitForRequest(path);
    sendRemote(socket, 'NextTrack'); await checking;
    const stopped = page.waitForResponse('**/Sessions/Playing/Stopped');
    await finishEpisodeFixture(true); await (await stopped).finished();
    sendCast(socket, ['episode-missing']);
    await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
  } finally { release(); }
  await page.getByRole('button', { name: 'Play next episode' }).click();
  assert.equal((await waitStarts(2)).body.ItemId, episode.Id);
});

for (const [kind, fields] of [['audio', { MediaType: 'Audio' }], ['folder', { IsFolder: true }]]) {
  test('a recording marked as ' + kind + ' is rejected before video negotiation', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({
      json: { ...movie, Type: 'Recording', ...fields }
    }));
    sendCast(socket, [movie.Id], { MediaSourceId: 'source' });
    await page.locator('#notice').filter({ hasText: 'unavailable' }).waitFor();
    assert.equal(fixture.requests.some(req => req.path.endsWith('/PlaybackInfo')), false);
  });
}

for (const outgoing of [true, false]) {
  test('a pending cut switch ' + (outgoing ? 'ignores the outgoing subtitle change' : 'accepts an incoming subtitle change'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'short' }, { Id: 'extended' }] };
    await mockPlaybackVersions(episode.Id);
    sendCast(socket, [episode.Id], { MediaSourceId: 'short', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    fixture.holdEpisodeDetail = episode.Id;
    fixture.requests = fixture.requests.filter(req => req.path !== '/Users/viewer/Items/episode-1');
    sendCast(socket, [episode.Id], { MediaSourceId: 'extended', StartPositionTicks: 600000000, SubtitleStreamIndex: 2 });
    await waitRequest('/Users/viewer/Items/episode-1');
    fixture.holdEpisodeDetail = null;
    sendCast(socket, [episode.Id], { SubtitleStreamIndex: 7, StartPositionTicks: outgoing ? first.PositionTicks : 600000000 });
    await flushRemote(socket);
    fixture.episodeDetailResponse();
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.MediaSourceId, start.PositionTicks, start.SubtitleStreamIndex], ['extended', 600000000, outgoing ? 2 : 7]);
  });
}

for (const phase of ['during negotiation', 'after startup', 'at a shared position', 'after expiry',
  'at a shared start during negotiation', 'at a shared start with an old-only track']) {
  test('previous cut subtitle command ' + phase, async () => {
    await mockAvplay(); episodeChain();
    if (phase === 'after expiry') await page.clock.install();
    const [socket] = await castFromHome();
    const oldSubtitle = { Type: 'Subtitle', Index: 7 };
    const incoming = episode.MediaSources[0];
    fixture.episodes[0] = { ...episode, MediaSources: [
      { Id: 'short', MediaStreams: [oldSubtitle] },
      phase === 'at a shared position' ? { ...incoming, MediaStreams: [...incoming.MediaStreams, oldSubtitle] } : incoming
    ] };
    await mockPlaybackVersions(episode.Id);
    sendCast(socket, [episode.Id], { MediaSourceId: 'short', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    await page.unroute('**/Items/' + episode.Id + '/PlaybackInfo');

    const during = phase.endsWith('during negotiation');
    const position = phase.startsWith('at a shared') ? first.PositionTicks : 600000000;
    fixture.holdPlayback = during;
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: position, SubtitleStreamIndex: 2 });
    if (during) await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
    else await waitStarts(2);
    if (phase === 'after expiry') {
      sendRemote(socket, 'Pause'); await flushRemote(socket, 'Paused');
      await page.clock.runFor(11000);
    }
    fixture.holdPlayback = false;
    sendCast(socket, [episode.Id], { SubtitleStreamIndex: 7, StartPositionTicks: first.PositionTicks });
    if (phase === 'at a shared position' || phase === 'after expiry') {
      const start = (phase === 'after expiry' ? await waitStarts(3) : await waitTrackUpdate(1, 7)).body;
      assert.equal(start.SubtitleStreamIndex, 7);
      if (phase === 'after expiry') {
        assert.deepEqual([start.MediaSourceId, start.PositionTicks, start.IsPaused], ['source', first.PositionTicks, false]);
      }
      return;
    }
    await flushRemote(socket);
    if (during) {
      fixture.playbackResponse();
      assert.equal((await waitStarts(2)).body.SubtitleStreamIndex, 2);
    }
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
    assert.equal(fixture.requests.filter(req => req.path === '/Items/episode-1/PlaybackInfo' && req.method === 'POST').length, 1);
  });
}

for (const [first, oldNext, newNext] of [[movie.Id, episode.Id, 'episode-2'], [episode.Id, 'episode-2', movie.Id]]) {
  test('a new mixed queue replaces the pending cast of ' + first, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const path = '**/Users/viewer/Items/' + first + '?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      await gate;
      await route.continue().catch(() => {});
    }, { times: 1 });
    try {
      const lookup = page.waitForRequest(path);
      sendCast(socket, [first, oldNext], { MediaSourceId: 'source', AudioStreamIndex: 1, SubtitleStreamIndex: 2 });
      await lookup;
      sendCast(socket, [first, newNext], { StartPositionTicks: 800000000, AudioStreamIndex: 3 });
      const start = (await waitStarts(1)).body;
      assert.deepEqual([start.PositionTicks, start.AudioStreamIndex, start.SubtitleStreamIndex], [800000000, 3, -1]);
      sendRemote(socket, 'NextTrack');
      assert.equal((await waitStarts(2)).body.ItemId, newNext);
    } finally { release(); }
  });
}

test('an expanded audio change during the first cast lookup keeps subtitles and queue order', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', SubtitleStreamIndex: 2 });
  await waitRequest('/Users/viewer/Items/episode-1');
  fixture.holdEpisodeDetail = null;
  sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
  const start = (await waitStarts(1)).body;
  sendRemote(socket, 'NextTrack');
  const next = (await waitStarts(2)).body;
  assert.deepEqual([start.AudioStreamIndex, start.SubtitleStreamIndex, next.ItemId], [3, 2, movie.Id]);
});

for (const search of [false, true]) {
  test('a delayed ' + (search ? 'search' : 'library') + ' respects Mark watched after a stop', async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { StartPositionTicks: 420000000 });
    await waitStarts(1);
    const stop = '**/Sessions/Playing/Stopped', edit = '**/UserPlayedItems/movie-1?**';
    const list = search ? '**/Users/viewer/Items?SearchTerm=Observatory**' : '**/Users/viewer/Items?ParentId=movies**';
    let releaseStop, releaseEdit, releaseList;
    const stopGate = new Promise(resolve => { releaseStop = resolve; });
    const editGate = new Promise(resolve => { releaseEdit = resolve; });
    const listGate = new Promise(resolve => { releaseList = resolve; });
    await page.route(stop, async route => { if (!search) await stopGate; await route.continue(); });
    await page.route(edit, async route => { await editGate; await route.continue(); });
    await page.route(list, async route => {
      await listGate;
      const item = search ? movie : { ...movie, UserData: { Played: true, PlaybackPositionTicks: 0 } };
      await route.fulfill({ json: { Items: [item], TotalRecordCount: 1 } });
    });
    try {
      const stopped = search ? page.waitForResponse(stop) : page.waitForRequest(stop);
      await samsungBack(); await stopped;
      const marking = page.waitForRequest(edit);
      await page.getByRole('button', { name: 'Mark watched', exact: true }).click(); await marking;
      const loading = page.waitForRequest(list);
      await page.getByRole('button', { name: search ? 'Search' : 'Movies', exact: true }).first().click();
      if (search) {
        await page.getByRole('searchbox').fill('Observatory');
        await page.getByRole('searchbox').press('Enter');
      }
      await loading;
      const confirmed = page.waitForResponse(edit);
      releaseEdit(); await (await confirmed).finished();
      releaseList();
      const card = page.locator('main .card').first();
      await card.waitFor();
      assert.deepEqual([await card.locator('.watched-badge').count(), await card.locator('.progress').count()], [1, 0]);
    } finally { releaseStop(); releaseEdit(); releaseList(); }
  });
}

test('a late rewatch position save cannot replace a newer stop on the server', async () => {
  let release, ticks;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/UserItems/episode-1/UserData?**';
  await page.route(path, async route => {
    await gate;
    ticks = route.request().postDataJSON().PlaybackPositionTicks;
    await route.fulfill({ status: 204 });
  });
  await page.route('**/Sessions/Playing/Stopped', async route => {
    ticks = route.request().postDataJSON().PositionTicks;
    await route.fulfill({ status: 204 });
  });
  const repairing = page.waitForRequest(path);
  const cards = await stopRewatchBeforeCompletionSave(); await repairing;
  await cards.first().click(); await waitStarts(3);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(125000));
  const stopping = page.waitForResponse('**/Sessions/Playing/Stopped');
  await samsungBack(); await (await stopping).finished();
  assert.equal(ticks, 1250000000);
  // The delayed write has already reached the server. Wait for the TV to
  // reconcile it with the latest stop before checking the persisted value.
  const repaired = page.waitForResponse(response => response.url().includes('/UserItems/episode-1/UserData') &&
    response.request().postDataJSON().PlaybackPositionTicks === 1250000000);
  release(); await (await repaired).finished();
  assert.equal(ticks, 1250000000);
  assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 2:05');
});

test('a failed rewatch save retains progress after reopening the series and warns the viewer', async () => {
  const path = '**/UserItems/episode-1/UserData?**';
  await page.route(path, route => route.fulfill({ status: 503, json: {} }));
  const cards = await stopRewatchBeforeCompletionSave();
  await page.locator('#notice').filter({ hasText: /could not save.*position/i }).waitFor();
  await samsungBack(); await page.getByRole('heading', { name: series.Name, exact: true }).waitFor();
  await samsungBack(); await page.getByRole('button', { name: series.Name, exact: true }).click();
  await cards.first().click();
  assert.equal((await waitStarts(3)).body.PositionTicks, 900000000);
});

for (const command of ['Seek', 'FastForward']) {
  test('pending cast seek survives an audio change after ' + command, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = episode.Id;
    sendCast(socket, [episode.Id, movie.Id], { StartPositionTicks: 200000000, MediaSourceId: 'source', SubtitleStreamIndex: 2 });
    await waitRequest('/Users/viewer/Items/episode-1');
    if (command === 'Seek') remoteSeek(socket, 80);
    else sendRemote(socket, command);
    sendRemote(socket, 'Pause'); await flushRemote(socket);
    fixture.holdEpisodeDetail = null;
    sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
    const start = (await waitStarts(1)).body;
    assert.equal(start.PositionTicks, command === 'Seek' ? 800000000 : 500000000);
    assert.deepEqual([start.AudioStreamIndex, start.SubtitleStreamIndex, start.IsPaused], [3, 2, true]);
  });
}

test('playback negotiation keeps the seek when the phone changes audio', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdPlayback = true;
  sendCast(socket, [episode.Id, movie.Id], { StartPositionTicks: 200000000, MediaSourceId: 'source', SubtitleStreamIndex: 2 });
  await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
  remoteSeek(socket, 80); sendRemote(socket, 'Pause'); await flushRemote(socket);
  fixture.holdPlayback = false;
  sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
  const start = (await waitStarts(1)).body;
  assert.deepEqual([start.PositionTicks, start.AudioStreamIndex, start.SubtitleStreamIndex, start.IsPaused],
    [800000000, 3, 2, true]);
});

for (const action of ['NextTrack', 'playing another card', 'Back', 'paused Previous',
  'Back without sources', 'paused Previous without sources']) {
  test('episode grid remembers the cast cut after ' + action, async () => {
    const viaQueue = action === 'NextTrack';
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, RunTimeTicks: 1200000000, UserData: { PlaybackPositionTicks: 1500000000 },
      MediaSources: action.endsWith('without sources') ? [] :
        [{ Id: 'short', RunTimeTicks: 1200000000 }, { Id: 'extended', RunTimeTicks: 1800000000 }] };
    await mockPlaybackVersions(episode.Id);
    sendCast(socket, viaQueue ? [episode.Id, 'episode-2'] : [episode.Id],
      { MediaSourceId: 'extended', StartPositionTicks: 1500000000 });
    await waitStarts(1);
    if (viaQueue) sendRemote(socket, 'NextTrack');
    else {
      await samsungBack(); await page.locator('[data-season=""]').click();
      await page.locator('.episode-list .card[data-focus-key="episode-2"]').click();
    }
    await waitStarts(2);
    if (action.startsWith('paused Previous')) {
      sendRemote(socket, 'Pause'); await flushRemote(socket);
      sendRemote(socket, 'PreviousTrack');
      await page.waitForFunction(() => window.__avplay.opens.length === 3);
      sendRemote(socket, 'Unpause');
    } else if (action.startsWith('Back')) {
      await samsungBack(); await samsungBack();
      await page.locator('.detail-hero h1').filter({ hasText: episode.Name }).waitFor();
      await page.locator('.play-actions .primary').click();
    } else {
      await samsungBack();
      await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
    }
    const replay = (await waitStarts(3)).body;
    assert.deepEqual([replay.MediaSourceId, replay.PositionTicks], ['extended', 1500000000]);
  });
}

test('a temporary rewatch save failure retries the same position', async () => {
  const path = '**/UserItems/episode-1/UserData?**';
  const positions = [];
  await page.route(path, route => {
    positions.push(route.request().postDataJSON().PlaybackPositionTicks);
    return route.fulfill({ status: positions.length === 1 ? 503 : 204 });
  });
  const saved = page.waitForResponse(response =>
    response.url().includes('/UserItems/episode-1/UserData') && response.status() === 204);
  await stopRewatchBeforeCompletionSave();
  await saved;
  assert.deepEqual(positions, [900000000, 900000000]);
});

for (const timing of ['in flight', 'completed before lookup', 'completed during lookup']) {
  test('phone audio change keeps the TV seek ' + timing, async () => {
    const held = timing === 'in flight';
    await mockAvplay({ holdSeek: held }); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { StartPositionTicks: 0, MediaSourceId: 'source', SubtitleStreamIndex: 2 });
    await waitStarts(1);
    const changeAudio = () => sendCast(socket, [episode.Id], { StartPositionTicks: 0, AudioStreamIndex: 3 });
    const during = timing === 'completed during lookup';
    if (during) {
      fixture.holdEpisodeDetail = episode.Id;
      const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
      changeAudio(); await lookup;
    }
    await page.locator('#seek-forward').click();
    await page.waitForFunction(held => held ? window.__avplay.busy : window.__avplay.time >= 30000, held);
    if (timing === 'completed before lookup') {
      await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
    }
    if (during) {
      fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    } else {
      changeAudio();
    }
    if (held) {
      await waitRequest('/Videos/ActiveEncodings', 'DELETE');
      await page.evaluate(() => { window.firstSeek = window.__avplay.seekDone; window.firstSeek(); });
      await page.waitForFunction(() => window.__avplay.opens.length === 2 &&
        (window.__avplay.playing || window.__avplay.seekDone !== window.firstSeek));
      await page.evaluate(() => { if (window.__avplay.busy) window.__avplay.seekDone(); });
    }
    const changed = (await waitTrackUpdate(3)).body;
    assert.equal(Math.floor(changed.PositionTicks / 10000000), timing === 'completed before lookup' ? 42 : 30);
    assert.deepEqual([changed.AudioStreamIndex, changed.SubtitleStreamIndex], [3, 2]);
  });
}

for (const timing of ['before lookup', 'during lookup', 'with a remote seek']) {
  test('phone track change follows the TV clock ' + timing, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 0 });
    await waitStarts(1);
    const tick = ms => page.evaluate(t => window.__avplay.listener.oncurrentplaytime(t), ms);
    await tick(timing === 'before lookup' ? 49000 : 40000);
    const path = '**/Users/viewer/Items/movie-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
    const lookup = page.waitForRequest(path);
    sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: 400000000 });
    await lookup;
    if (timing !== 'before lookup') await tick(49000);
    if (timing === 'with a remote seek') { remoteSeek(socket, 90); await flushRemote(socket); }
    release();
    const changed = (await waitTrackUpdate(3)).body;
    assert.equal(changed.PositionTicks, timing === 'with a remote seek' ? 900000000 : 490000000);
    assert.equal(changed.AudioStreamIndex, 3);
  });
}

for (const skip of [false, true]) {
  test('Stop during expanded audio validation saves only the seek for the ' + (skip ? 'outgoing episode' : 'active episode'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    const { pending, release } = await holdQueueValidation('stale command');
    sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: first.PositionTicks, AudioStreamIndex: 3 });
    try {
      await pending;
      remoteSeek(socket, 90);
      if (skip) {
        sendRemote(socket, 'NextTrack'); remoteSeek(socket, 60);
      }
      // A previous page's exit beacon can reach the shared fixture during this test.
      const stopping = page.waitForRequest('**/Sessions/Playing/Stopped');
      sendRemote(socket, 'Stop');
      const stop = (await stopping).postDataJSON();
      assert.deepEqual([stop.ItemId, stop.PositionTicks, stop.AudioStreamIndex], [episode.Id, 900000000, 1]);
      assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
    } finally { release(); }
  });
}

async function holdProgressResponse(trigger) {
  let release, started;
  const hold = new Promise(resolve => { release = resolve; });
  const sent = new Promise(resolve => { started = resolve; });
  await page.route('**/Sessions/Playing/Progress', async route => {
    const response = await route.fetch();
    started(); await hold; await route.fulfill({ response });
  }, { times: 1 });
  await trigger(); await sent;
  const delivered = page.waitForResponse('**/Sessions/Playing/Progress');
  return { release, delivered };
}

function holdPauseResponse(socket) {
  return holdProgressResponse(() => sendRemote(socket, 'Pause'));
}

test('pagehide after browser Stop sends the final position before Progress returns', async () => {
  await login(); await detail();
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click(); await waitStarts(1);
  const { release, delivered } = await holdProgressResponse(() => page.evaluate(() => {
    document.querySelector('#video').currentTime = 67;
  }));
  try {
    await page.evaluate(() => {
      document.querySelector('#stop-playback').click();
      window.dispatchEvent(new Event('pagehide'));
    });
    await waitRequest('/Sessions/Playing/Stopped', 'POST', req => req.query.ApiKey && req.body.PositionTicks === 670000000);
  } finally { release(); }
  await (await delivered).finished();
  await page.locator('.play-actions .primary').click(); await waitStarts(2);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing/Stopped' && req.body.PositionTicks === 670000000).length, 1);
});

test('pagehide during the TV episode transition sends completion before Progress returns', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 0 }); await waitStarts(1);
  const { release, delivered } = await holdPauseResponse(socket);
  try {
    sendRemote(socket, 'Unpause'); await flushRemote(socket);
    await finishEpisodeFixture(true);
    await page.locator('.episode-transition').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await waitRequest('/Sessions/Playing/Stopped', 'POST', req =>
      req.query.ApiKey && req.body.ItemId === episode.Id && req.body.PositionTicks === episode.RunTimeTicks);
    await waitRequest('/UserPlayedItems/episode-1', 'POST');
  } finally { release(); }
  await (await delivered).finished();
  await page.locator('.play-actions .primary').click(); await waitStarts(2);
  assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing/Stopped' && req.body.ItemId === episode.Id).length, 1);
});

for (const beaconAccepted of [false, true]) {
  test('pagehide after suspension ' + (beaconAccepted ? 'sends the queued Stop' : 'keeps Stop queued if the beacon fails'), async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id], { StartPositionTicks: 0 }); await waitStarts(1);
    const { release, delivered } = await holdPauseResponse(socket);
    const reports = () => fixture.requests.filter(req => req.path.startsWith('/Sessions/Playing') && req.body.ItemId === movie.Id);
    const before = reports().length;
    try {
      remoteSeek(socket, 75); await flushRemote(socket);
      await page.evaluate(accepted => {
        if (!accepted) navigator.sendBeacon = () => false;
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('pagehide'));
      }, beaconAccepted);
      if (beaconAccepted) await waitRequest('/Sessions/Playing/Stopped', 'POST', req => req.query.ApiKey && req.body.PositionTicks === 750000000);
    } finally { release(); }
    await (await delivered).finished();
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.locator('.play-actions .primary').click(); await waitStarts(2);
    const updates = reports().slice(before);
    const stops = updates.filter(req => req.path === '/Sessions/Playing/Stopped');
    assert.equal(stops.length, 1);
    assert.equal(stops[0].body.PositionTicks, 750000000);
    assert.equal(!!stops[0].query.ApiKey, beaconAccepted);
    if (beaconAccepted) assert.equal(updates[0], stops[0]);
  });
}

for (const rejectSecond of [false, true]) {
  test('pagehide flushes three stops in order ' + (rejectSecond ? 'with a rejected beacon' : 'before Progress returns'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const ids = [movie.Id, episode.Id, 'episode-2'];
    sendCast(socket, ids, { StartPositionTicks: 0 }); await waitStarts(1);
    const { release, delivered } = await holdPauseResponse(socket);
    const positions = [75, 45, 30];
    const stops = () => fixture.requests.filter(req => req.path === '/Sessions/Playing/Stopped' &&
      req.body.PositionTicks === positions[ids.indexOf(req.body.ItemId)] * 10000000);
    try {
      for (const [index, seconds] of positions.entries()) {
        if (index) sendRemote(socket, 'NextTrack');
        await page.waitForFunction(count => window.__avplay.opens.length === count && !window.__avplay.busy &&
          document.querySelector('#timeline').tabIndex === 0, index + 1);
        remoteSeek(socket, seconds);
        await page.waitForFunction(ms => window.__avplay.time === ms, seconds * 1000);
      }
      const attempted = await page.evaluate(async reject => {
        const send = navigator.sendBeacon.bind(navigator), bodies = [];
        navigator.sendBeacon = (url, body) => {
          bodies.push(body);
          return reject && bodies.length === 2 ? false : send(url, body);
        };
        window.dispatchEvent(new Event('pagehide'));
        return Promise.all(bodies.map(async body => JSON.parse(await body.text()).ItemId));
      }, rejectSecond);
      assert.deepEqual(attempted, rejectSecond ? ids.slice(0, 2) : ids);
      for (const id of rejectSecond ? ids.slice(0, 1) : ids) {
        await waitRequest('/Sessions/Playing/Stopped', 'POST', req =>
          req.query.ApiKey && req.body.ItemId === id && req.body.PositionTicks === positions[ids.indexOf(id)] * 10000000);
      }
    } finally { release(); }
    await (await delivered).finished();
    if (rejectSecond) await waitRequest('/Sessions/Playing/Stopped', 'POST', req =>
      !req.query.ApiKey && req.body.ItemId === ids[2]);
    assert.equal(stops().length, ids.length);
    for (const [index, id] of ids.entries()) {
      const stop = stops().find(req => req.body.ItemId === id);
      assert.equal(!!stop.query.ApiKey, !rejectSecond || index === 0);
    }
  });
}

for (const advance of [false, true]) {
  test('pagehide Stop retires queued ' + (advance ? 'Playing without dropping the previous Stop' : 'Progress'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [movie.Id, episode.Id], { StartPositionTicks: 0 }); await waitStarts(1);
    const { release, delivered } = await holdPauseResponse(socket);
    const id = advance ? episode.Id : movie.Id;
    let stop;
    try {
      if (advance) {
        remoteSeek(socket, 75);
        await page.waitForFunction(() => window.__avplay.time === 75000);
      }
      sendRemote(socket, advance ? 'NextTrack' : 'Unpause'); await flushRemote(socket);
      if (advance) await page.waitForFunction(() => window.__avplay.opens.length === 2 && document.querySelector('#timeline').tabIndex === 0);
      else await page.waitForFunction(() => window.__avplay.playing);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      stop = await waitRequest('/Sessions/Playing/Stopped', 'POST', req => req.query.ApiKey && req.body.ItemId === id);
      if (advance) await waitRequest('/Sessions/Playing/Stopped', 'POST', req =>
        req.query.ApiKey && req.body.ItemId === movie.Id && req.body.PositionTicks === 750000000);
    } finally { release(); }
    await (await delivered).finished();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await page.locator('.play-actions .primary').click();
    const restart = await waitRequest('/Sessions/Playing', 'POST', req =>
      req.body.ItemId === id && !req.body.IsPaused && fixture.requests.indexOf(req) > fixture.requests.indexOf(stop));
    if (advance) assert.equal(fixture.requests.filter(req =>
      req.path === '/Sessions/Playing/Stopped' && req.body.ItemId === movie.Id && req.body.PositionTicks === 750000000).length, 1);
    assert.equal(fixture.requests.slice(fixture.requests.indexOf(stop) + 1, fixture.requests.indexOf(restart))
      .some(req => req.body?.ItemId === id && (req.path === '/Sessions/Playing/Progress' || req.path === '/Sessions/Playing')), false);
  });
}

for (const exit of ['Back', 'Stop', 'GoHome', 'app suspension', 'pagehide']) {
  const overlap = exit === 'Back' || exit === 'Stop';
  test(exit + ' saves the latest seek during ' + (overlap ? 'overlapping track changes' : 'an audio lookup'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const start = { StartPositionTicks: 200000000 };
    sendCast(socket, [episode.Id, movie.Id], { ...start, MediaSourceId: 'source', AudioStreamIndex: 1 });
    const original = (await waitStarts(1)).body;
    if (overlap) {
      fixture.holdPlayback = true;
      const pending = page.waitForRequest('**/Items/episode-1/PlaybackInfo');
      sendCast(socket, [episode.Id], { ...start, AudioStreamIndex: 3 });
      await pending;
      // The newer seek must also win over an explicit seek on the first switch.
      if (exit === 'Stop') { remoteSeek(socket, 60); await flushRemote(socket, 'First seek received'); }
    }
    fixture.holdEpisodeDetail = episode.Id;
    const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
    const track = overlap ? { SubtitleStreamIndex: 2 } : { AudioStreamIndex: 3 };
    sendCast(socket, [episode.Id], { ...start, ...track });
    await lookup;
    remoteSeek(socket, 90); await flushRemote(socket);
    if (exit === 'Back') await samsungBack();
    else if (exit === 'Stop') sendRemote(socket, 'Stop');
    else if (exit === 'GoHome') socket.send(JSON.stringify({ MessageType: 'GeneralCommand', Data: { Name: 'GoHome' } }));
    else await page.evaluate(hidingPage => {
      if (hidingPage) window.dispatchEvent(new Event('pagehide'));
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, exit === 'pagehide');
    const stopped = await waitRequest('/Sessions/Playing/Stopped');
    const stop = stopped.body;
    assert.deepEqual([stop.ItemId, stop.PlaySessionId, stop.AudioStreamIndex, stop.PositionTicks],
      [episode.Id, original.PlaySessionId, 1, 900000000]);
    if (exit !== 'GoHome') assert.equal(await page.locator('.play-actions .primary').textContent(), 'Resume at 1:30');
    if (exit === 'pagehide') {
      assert.equal(stopped.query.ApiKey, token);
      assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing/Stopped').length, 1);
    }
  });
}

test('stopping during an audio lookup saves the latest seek on the original stream', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
  await waitStarts(1);
  fixture.holdEpisodeDetail = episode.Id;
  const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
  sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
  await lookup;
  remoteSeek(socket, 90); sendRemote(socket, 'Stop');
  const stop = (await waitRequest('/Sessions/Playing/Stopped')).body;
  assert.deepEqual([stop.ItemId, stop.PositionTicks, stop.AudioStreamIndex], [episode.Id, 900000000, 1]);
});

for (const phase of ['lookup', 'negotiation']) {
  test('retrying a failed audio switch keeps the latest seek during ' + phase, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    await waitStarts(1);
    const path = phase === 'lookup' ? '**/Users/viewer/Items/episode-1?**' : '**/Items/episode-1/PlaybackInfo';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      await gate;
      if (phase === 'lookup') await route.continue();
      else await route.fulfill({ status: 403, json: {} });
    }, { times: 1 });
    const pending = page.waitForRequest(path);
    fixture.rejectPlayback = true;
    sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
    await pending;
    try {
      remoteSeek(socket, 90); await flushRemote(socket);
    } finally { release(); }
    await page.locator('.playback-details').waitFor();
    fixture.rejectPlayback = false;
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks, start.AudioStreamIndex], [episode.Id, 900000000, 3]);
    assert.equal((await waitRequest('/Sessions/Playing/Stopped')).body.PositionTicks, 900000000);
  });
}

for (const action of ['failed audio lookup with Next', 'replacement cast']) {
  test('a ' + action + ' preserves separate seeks for the outgoing and incoming titles', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    await waitStarts(1);
    const path = '**/Users/viewer/Items/episode-1?**';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      await gate;
      await route.fulfill({ status: 503, json: {} });
    }, { times: 1 });
    const lookup = page.waitForRequest(path);
    sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: 200000000 });
    try {
      await lookup;
      remoteSeek(socket, 90);
      if (action === 'replacement cast') {
        const replacement = page.waitForRequest('**/Users/viewer/Items/movie-1?**');
        sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 450000000 });
        await replacement;
      } else {
        sendRemote(socket, 'NextTrack'); remoteSeek(socket, 45); await flushRemote(socket);
      }
    } finally { release(); }
    const next = (await waitStarts(2)).body;
    const stopped = (await waitRequest('/Sessions/Playing/Stopped')).body;
    assert.deepEqual([next.ItemId, next.PositionTicks], [movie.Id, 450000000]);
    assert.deepEqual([stopped.ItemId, stopped.PositionTicks], [episode.Id, 900000000]);
  });
}

test('a failed track lookup applies the remote seek to the active movie', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
  await waitStarts(1);
  const path = '**/Users/viewer/Items/movie-1?**';
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => { await gate; await route.fulfill({ status: 503, json: {} }); }, { times: 1 });
  const lookup = page.waitForRequest(path);
  sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: 200000000 });
  await lookup;
  remoteSeek(socket, 90); await flushRemote(socket);
  release();
  await page.locator('#notice').filter({ hasText: '503' }).waitFor();
  await page.waitForFunction(() => window.__avplay.time >= 90000, null, { timeout: 2000 });
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
});

for (const action of ['audio change', 'subtitle change with Next', 'fresh cast']) {
  test('natural completion during a pending ' + action, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 1700000000 });
    await waitStarts(1);
    fixture.holdEpisodeDetail = episode.Id;
    const lookup = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
    const fresh = action === 'fresh cast', skip = action === 'subtitle change with Next';
    sendCast(socket, [episode.Id], fresh ? { MediaSourceId: 'source', StartPositionTicks: 400000000 } :
      { StartPositionTicks: 1700000000, ...(skip ? { SubtitleStreamIndex: 2 } : { AudioStreamIndex: 3 }) });
    const request = await lookup;
    if (skip) { sendRemote(socket, 'NextTrack'); remoteSeek(socket, 60); await flushRemote(socket); }
    await finishEpisodeFixture(true);
    const next = page.getByRole('button', { name: 'Play next episode', exact: true });
    if (!skip) await next.waitFor();
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    if (!fresh) assert.equal(await request.response(), null, 'the obsolete track lookup was cancelled');
    if (!fresh && !skip) {
      assert.equal(await next.isVisible(), true);
      await next.click();
    }
    const start = (await waitStarts(2)).body;
    assert.equal(start.ItemId, fresh ? episode.Id : 'episode-2');
    if (fresh || skip) assert.equal(start.PositionTicks, fresh ? 400000000 : 600000000);
  });
}

test('remote GoHome dismisses Exit Moonfin and restores Home navigation', async () => {
  await mockAvplay(); const [socket] = await castFromHome();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Exit Moonfin', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Exit Moonfin?' });
  await dialog.waitFor();
  socket.send(JSON.stringify({ MessageType: 'GeneralCommand', Data: { Name: 'GoHome' } }));
  await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  await page.locator('main .card').first().waitFor();
  assert.equal(await dialog.count(), 0);
  await page.waitForFunction(() => document.activeElement.matches('main .card'));
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('main .card').nth(1).evaluate(card => card === document.activeElement), true);
});

for (const action of ['Back and Resume', 'Episode card', 'Back after filtering seasons']) {
  test(action + ' restores the cast episode’s audio and subtitles', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const filtered = action === 'Back after filtering seasons';
    if (filtered) {
      fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'short' }, { Id: 'extended' }] };
      await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: {
        PlaySessionId: 'chosen', MediaSources: [{ Id: route.request().postDataJSON().MediaSourceId,
          DefaultAudioStreamIndex: 1, TranscodingUrl: '/Videos/movie-1/master.m3u8' }]
      } }));
    }
    const source = filtered ? 'extended' : 'source';
    sendCast(socket, [episode.Id], { MediaSourceId: source, AudioStreamIndex: 3, SubtitleStreamIndex: 2, StartPositionTicks: 200000000 });
    await waitStarts(1); await samsungBack();
    await page.locator('[data-season=""]').click();
    await page.locator('.episode-list .card[data-focus-key="episode-2"]').click();
    const other = (await waitStarts(2)).body;
    assert.deepEqual([other.AudioStreamIndex, other.SubtitleStreamIndex], [1, -1]);
    await samsungBack();
    if (filtered) {
      await page.locator('[data-season="season-2"]').click();
      await page.waitForFunction(() => document.querySelectorAll('.episode-list .card').length === 1);
    }
    if (action !== 'Episode card') {
      await samsungBack();
      await page.locator('.detail-hero h1').filter({ hasText: episode.Name }).waitFor();
      if (filtered) await page.locator('[data-season=""][aria-pressed="true"]').waitFor();
      await page.locator('.play-actions .primary').click();
    } else {
      await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
    }
    const replay = (await waitStarts(3)).body;
    assert.deepEqual([replay.ItemId, replay.MediaSourceId, replay.AudioStreamIndex, replay.SubtitleStreamIndex], [episode.Id, source, 3, 2]);
  });
}

test('phone audio changes preserve a locally resumed episode and its native Next button', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', SubtitleStreamIndex: 2, StartPositionTicks: 200000000 });
  await waitStarts(1); await samsungBack();
  await page.getByRole('button', { name: 'Resume at 0:20' }).click();
  await waitStarts(2);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  sendCast(socket, [episode.Id], { StartPositionTicks: 200000000, AudioStreamIndex: 3 });
  const changed = (await waitTrackUpdate(3)).body;
  assert.deepEqual([changed.MediaSourceId, changed.AudioStreamIndex, changed.SubtitleStreamIndex,
    changed.IsPaused, changed.PositionTicks], ['source', 3, 2, true, 420000000]);
  sendRemote(socket, 'Unpause'); sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(3)).body.ItemId, 'episode-2');
});

test('Previous restores tracks without language tags when the source ID changes case', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'SOURCE', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
  const first = (await waitStarts(1)).body;
  assert.deepEqual([first.AudioStreamIndex, first.SubtitleStreamIndex], [3, 2]);
  sendRemote(socket, 'NextTrack');
  const next = (await waitStarts(2)).body;
  assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [1, -1]);
  sendRemote(socket, 'PreviousTrack');
  const back = (await waitStarts(3)).body;
  assert.deepEqual([back.ItemId, back.AudioStreamIndex, back.SubtitleStreamIndex], [episode.Id, 3, 2]);
});

for (const [label, special, selected] of [
  ['commentary flag', { IsCommentary: true }, false],
  ['commentary title', { DisplayTitle: 'English · Director commentary' }, false],
  ['audio description', { IsAudioDescription: true }, false],
  ['selected commentary', { Title: 'Director commentary' }, true],
  ['selected audio description', { Title: 'English audio description' }, true]
]) {
  test('Next keeps the chosen kind of English audio with ' + label, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const original = { Type: 'Audio', Index: 3, Language: 'en', ...(selected ? special : {}) };
    const first = { Type: 'Audio', Index: 1, Language: 'eng', ...(selected ? {} : special) };
    const second = { Type: 'Audio', Index: 5, Language: 'eng', ...(selected ? special : {}) };
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [original] }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: [first, second] }] };
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.AudioStreamIndex, 5);
  });
}

for (const role of ['IsAudioDescription', 'IsCommentary']) {
  test('Next remembers ' + role + ' first identified when negotiating the current episode', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const main = { Type: 'Audio', Index: 1, Language: 'eng' };
    const selected = { ...main, Index: 3 };
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [main, selected] }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [
      { Id: 'source', MediaStreams: [main, { ...main, Index: 5, [role]: true }] }
    ] };
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
      Id: 'source', MediaStreams: [main, { ...selected, [role]: true }], TranscodingUrl: '/Videos/episode-1/master.m3u8'
    }] } }));
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3 });
    assert.equal((await waitStarts(1)).body.AudioStreamIndex, 3);
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.AudioStreamIndex, 5);
  });
}

for (const listed of [undefined, false]) {
  test('Next retains forced subtitles ' + (listed == null ? 'first identified' : 'corrected') + ' during playback negotiation', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const audio = { Type: 'Audio', Index: 1, Language: 'eng' };
    const subtitle = { Type: 'Subtitle', Index: 2, Language: 'eng', IsForced: listed };
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [audio, subtitle] }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: [
      audio, { ...subtitle, Index: 4, IsForced: false }, { ...subtitle, Index: 5, IsForced: true }
    ] }] };
    await page.route('**/Items/episode-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
      Id: 'source', MediaStreams: [audio, { ...subtitle, IsForced: true }], TranscodingUrl: '/Videos/episode-1/master.m3u8'
    }] } }));
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', SubtitleStreamIndex: 2 });
    assert.equal((await waitStarts(1)).body.SubtitleStreamIndex, 2);
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.SubtitleStreamIndex, 5);
  });
}

for (const [type, alternative, selected, attribute] of [
  ['Audio', 'eng', 'fra', 'language'], ['Subtitle', 'eng', 'fra', 'language'],
  ['Audio', 'pt-PT', 'pt-BR', 'region'], ['Subtitle', 'zh-Hans', 'zh-Hant', 'script']
]) for (const sparseRetry of [false, true]) {
  test('Next carries the corrected ' + type.toLowerCase() + ' ' + attribute + ' through a second transition with a ' + (sparseRetry ? 'sparse' : 'full') + ' retry', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const field = type + 'StreamIndex';
    const soundtrack = type === 'Subtitle' ? [{ Type: 'Audio', Index: 0, Language: 'eng' }] : [];
    const other = { Type: type, Index: 1, Language: alternative };
    const preferred = { Type: type, Index: 3, Language: selected };
    fixture.episodes.push({ ...fixture.episodes[1], Id: 'episode-3', IndexNumber: 2, Name: 'Finale' });
    fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [
      { Id: 'source', MediaStreams: [...soundtrack, other, preferred] }
    ] }));
    const requests = [];
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      requests.push(route.request().postDataJSON()[field]);
      const swapped = [...soundtrack, { ...preferred, Index: 1 }, { ...other, Index: 3 }];
      return route.fulfill({ json: { MediaSources: [{
        Id: 'source', MediaStreams: sparseRetry && requests.length > 1 ? [] : swapped,
        TranscodingUrl: '/Videos/episode-2/master.m3u8'
      }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2', 'episode-3'], { MediaSourceId: 'source', [field]: 3 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body[field], 1);
    assert.deepEqual(requests, [3, 1]);
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(3)).body[field], 3);
  });
}

test('Next carries the negotiated forced subtitle choice through a second transition', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const audio = { Type: 'Audio', Index: 1, Language: 'eng' };
  const forced = { Type: 'Subtitle', Index: 2, Language: 'eng', IsForced: true };
  const full = { ...forced, Index: 4, IsForced: false };
  fixture.episodes.push({ ...fixture.episodes[1], Id: 'episode-3', IndexNumber: 2, Name: 'Finale' });
  fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [
    { Id: 'source', MediaStreams: [audio, forced, full] }
  ] }));
  await page.route('**/Items/episode-2/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
    Id: 'source', MediaStreams: [audio, { ...forced, Index: 4 }, { ...full, Index: 2 }],
    TranscodingUrl: '/Videos/episode-2/master.m3u8'
  }] } }));
  sendCast(socket, [episode.Id, 'episode-2', 'episode-3'], { MediaSourceId: 'source', SubtitleStreamIndex: 2 });
  await waitStarts(1); sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.SubtitleStreamIndex, 4);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(3)).body.SubtitleStreamIndex, 2);
});

for (const sameFile of [true, false]) {
  test('Next checks file commentary flags on ' + (sameFile ? 'a matching source' : 'a different cut'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const main = { Type: 'Audio', Index: 1, Language: 'eng' };
    const other = { ...main, Index: 5 };
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [main] }] };
    const source = { Id: 'source', MediaStreams: [main, other] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: sameFile ? [source] : [],
      MediaStreams: [{ ...main, IsCommentary: true }, other] };
    if (!sameFile) {
      await page.route('**/Items/episode-2/PlaybackInfo', route => route.request().method() === 'GET'
        ? route.fulfill({ json: { MediaSources: [source, { Id: 'other' }] } }) : route.continue());
    }
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 1 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.AudioStreamIndex, sameFile ? 5 : 1);
  });
}

for (const reassigned of [true, false]) {
  test('Next handles recording languages ' + (reassigned ? 'reassigned' : 'omitted') + ' during negotiation', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const tracks = [
      { Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: 3, Language: 'fra' },
      { Type: 'Subtitle', Index: 4, Language: 'fra' }
    ];
    fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: tracks }] }));
    fixture.episodes[1].Status = 'InProgress';
    const confirmed = reassigned ? [tracks[0], ...tracks.slice(1).map(track => ({ ...track, Language: 'spa' }))] : [tracks[0]];
    const requests = [];
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      const post = route.request().method() === 'POST';
      if (post) {
        const body = route.request().postDataJSON();
        requests.push([body.AudioStreamIndex, body.SubtitleStreamIndex]);
      }
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true, DefaultAudioStreamIndex: 1,
        TranscodingUrl: '/Videos/episode-2/master.m3u8', MediaStreams: post ? confirmed : tracks }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 4 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], reassigned ? [1, -1] : [3, 4]);
    assert.deepEqual(requests, reassigned ? [[3, 4], [undefined, -1]] : [[3, 4]]);
  });
}

for (const [type, flag] of [['Subtitle', 'IsForced'], ['Audio', 'IsCommentary'], ['Audio', 'IsAudioDescription']]) {
  test('Resume follows untagged ' + flag + ' when recording tracks move during negotiation', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const requests = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      if (route.request().method() === 'POST') requests.push(route.request().postDataJSON()[type + 'StreamIndex']);
      const swapped = requests.length > 1;
      const streams = [
        { Type: 'Audio', Index: 1, Language: 'ita' },
        { Type: type, Index: swapped ? 9 : 3, [flag]: true },
        { Type: type, Index: swapped ? 3 : 9, [flag]: false }
      ];
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: streams }] } });
    });
    sendCast(socket, [episode.Id], { MediaSourceId: 'active', StartPositionTicks: 420000000,
      AudioStreamIndex: type === 'Audio' ? 3 : 1, SubtitleStreamIndex: type === 'Subtitle' ? 3 : -1 });
    await waitStarts(1); await samsungBack();
    await page.getByRole('button', { name: 'Resume at 0:42' }).click();
    const replay = (await waitStarts(2)).body;
    assert.equal(replay[type + 'StreamIndex'], 9);
    assert.deepEqual(requests, [3, 3, 9]);
  });
}

for (const action of ['Resume', 'episode card']) for (const partial of [false, true]) {
  const change = partial ? 'discovery lists only default audio' : 'tracks move during the playback POST';
  test(action + ' follows recording languages when ' + change, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes[0] = { ...episode, Status: 'InProgress', MediaSources: [{ Id: episode.Id }] };
    const tracks = [
      { Type: 'Audio', Index: 3, Language: 'fra' }, { Type: 'Audio', Index: 9, Language: 'eng' },
      { Type: 'Subtitle', Index: 4, Language: 'spa' }, { Type: 'Subtitle', Index: 10, Language: 'eng' }
    ];
    const moved = tracks.map(track => ({ ...track, Index: track.Index < 9 ? track.Index + 6 : track.Index - 6 }));
    const requests = [];
    await page.route('**/Items/episode-1/PlaybackInfo', route => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        requests.push([body.AudioStreamIndex, body.SubtitleStreamIndex]);
      }
      const sparse = partial && requests.length === 1 && route.request().method() === 'GET';
      const streams = sparse ? [tracks[1]] : requests.length > 1 ? moved : tracks;
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-1/master.m3u8', MediaStreams: streams }] } });
    });
    sendCast(socket, [episode.Id], {
      MediaSourceId: 'active', AudioStreamIndex: 3, SubtitleStreamIndex: 4, StartPositionTicks: 420000000
    });
    await waitStarts(1); await samsungBack();
    if (action === 'Resume') await page.getByRole('button', { name: 'Resume at 0:42' }).click();
    else await page.locator('.episode-list .card[data-focus-key="episode-1"]').click();
    const replay = (await waitStarts(2)).body;
    assert.deepEqual([replay.AudioStreamIndex, replay.SubtitleStreamIndex], [9, 10]);
    assert.deepEqual(requests, [[3, 4], partial ? [undefined, -1] : [3, 4], [9, 10]]);
  });
}

for (const label of ['DisplayTitle', 'Title', 'language only']) {
  test('regional audio corrections update the picker using ' + label, async () => {
    await mockAvplay(); const [socket] = await castFromHome();
    const portuguese = (Index, region, field) => ({
      Type: 'Audio', Index, Language: 'pt-' + region,
      ...(field === 'language only' ? {} : { [field]: 'Portuguese (' + region + ')' })
    });
    const listed = [portuguese(1, 'PT', 'DisplayTitle'), portuguese(3, 'BR', 'Title')];
    await page.route('**/Users/viewer/Items/movie-1?**', route => route.fulfill({ json: {
      ...movie, MediaSources: [{ Id: 'source', MediaStreams: listed }]
    } }));
    await page.route('**/Items/movie-1/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
      Id: 'source', TranscodingUrl: '/Videos/movie-1/master.m3u8',
      MediaStreams: [portuguese(1, 'BR', label), portuguese(3, 'PT', label)]
    }] } }));
    sendCast(socket, [movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 3 });
    await waitStarts(1); await samsungBack(); await showPlaybackOptions();
    const audio = page.getByLabel('Audio', { exact: true });
    assert.deepEqual((await audio.locator('option').allTextContents()).slice(1),
      label === 'language only' ? ['pt-BR', 'pt-PT'] : ['Portuguese (BR)', 'Portuguese (PT)']);
    assert.equal(await audio.inputValue(), '3');
  });
}

test('delayed episode details keep the negotiated audio labels', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const english = { Type: 'Audio', Index: 1, Language: 'eng' };
  const french = { Type: 'Audio', Index: 3, Language: 'fra' };
  fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: [english, french] }] }));
  await page.route('**/Items/episode-2/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
    Id: 'source', TranscodingUrl: '/Videos/episode-2/master.m3u8', MediaStreams: [{ ...french, Index: 1 }, { ...english, Index: 3 }]
  }] } }));
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3 });
  await waitStarts(1);
  await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
  fixture.holdEpisodeDetail = 'episode-2';
  try {
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.AudioStreamIndex, 1);
  } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
  await page.locator('.detail-hero h1').filter({ hasText: fixture.episodes[1].Name }).waitFor({ state: 'attached' });
  await samsungBack(); await showPlaybackOptions();
  const audio = page.getByLabel('Audio', { exact: true });
  assert.equal(await audio.locator('option:checked').textContent(), 'fra');
  await audio.selectOption({ label: 'eng' });
  assert.equal(await audio.inputValue(), '3');
});

for (const lookup of [false, true]) {
  test('retrying Next keeps language choices from ' + (lookup ? 'source discovery' : 'episode metadata'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const english = { Type: 'Audio', Index: 1, Language: 'eng' };
    const french = { Type: 'Audio', Index: 3, Language: 'fra' };
    const german = { Type: 'Subtitle', Index: 4, Language: 'deu' };
    const listed = { Id: 'source', MediaStreams: [english, german] };
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [french, german] }] };
    fixture.episodes[1].MediaSources = [lookup ? { Id: 'source' } : listed];
    let attempts = 0;
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { MediaSources: [listed] } });
      if (++attempts === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { MediaSources: [{
        Id: 'source', TranscodingUrl: '/Videos/episode-2/master.m3u8', DefaultAudioStreamIndex: 1,
        MediaStreams: [english, { ...french, Index: 5 }, { ...german, Language: 'eng' }, { ...german, Index: 6 }]
      }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 4 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [5, 6]);
  });
}

test('recording track labels and selected values follow negotiation before Resume', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const tracks = [
    { Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: 3, Language: 'fra' },
    { Type: 'Subtitle', Index: 2, Language: 'fra' }, { Type: 'Subtitle', Index: 4, Language: 'eng' }
  ];
  fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: tracks }] }));
  fixture.episodes[1].Status = 'InProgress';
  let release, current = tracks;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Items/episode-2/PlaybackInfo', async route => {
    if (route.request().method() === 'POST') {
      await gate;
      current = tracks.map(track => ({ ...track, Index: track.Index <= 2 ? track.Index + 2 : track.Index - 2 }));
    }
    await route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
      TranscodingUrl: '/Videos/episode-2/master.m3u8', MediaStreams: current }] } });
  });
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
  await waitStarts(1); sendRemote(socket, 'NextTrack');
  try {
    await page.locator('.detail-hero h1').filter({ hasText: fixture.episodes[1].Name }).waitFor({ state: 'attached' });
  } finally { release(); }
  const next = (await waitStarts(2)).body;
  assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [1, 4]);
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
  await samsungBack(); await showPlaybackOptions();
  const audio = page.getByLabel('Audio', { exact: true });
  const subtitles = page.getByLabel('Subtitles', { exact: true });
  assert.deepEqual([await audio.inputValue(), await subtitles.inputValue()], ['1', '4']);
  await audio.selectOption({ label: 'eng' });
  await subtitles.selectOption({ label: 'eng' });
  await page.getByRole('button', { name: 'Resume at 0:42' }).click();
  const resumed = (await waitStarts(3)).body;
  assert.deepEqual([resumed.AudioStreamIndex, resumed.SubtitleStreamIndex], [3, 2]);
});

test('Next keeps recording roles when playback omits description and forced flags', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  const tracks = [
    { Type: 'Audio', Index: 1, Language: 'eng' },
    { Type: 'Audio', Index: 3, Language: 'eng', IsAudioDescription: true },
    { Type: 'Subtitle', Index: 2, Language: 'fra' },
    { Type: 'Subtitle', Index: 4, Language: 'fra', IsForced: true }
  ];
  fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: tracks }] }));
  fixture.episodes[0].Status = 'InProgress';
  await page.route('**/Items/episode-1/PlaybackInfo', route => {
    const post = route.request().method() === 'POST';
    return route.fulfill({ json: { MediaSources: [{
      Id: 'source', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-1/master.m3u8',
      MediaStreams: post ? tracks.map(({ Type, Index, Language }) => ({ Type, Index, Language })) : tracks
    }] } });
  });
  await page.route('**/Items/episode-2/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
    Id: 'source', MediaStreams: tracks, TranscodingUrl: '/Videos/episode-2/master.m3u8'
  }] } }));
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 4 });
  await waitStarts(1); sendRemote(socket, 'NextTrack');
  const next = (await waitStarts(2)).body;
  assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [3, 4]);
});

for (const flag of ['IsAudioDescription', 'IsCommentary']) for (const selected of [1, 3]) {
  test('Next follows track ' + selected + ' when Jellyfin explicitly corrects ' + flag, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const tracks = [1, 3].map(Index => ({ Type: 'Audio', Index, Language: 'eng', [flag]: Index === 3 }));
    fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: tracks }] }));
    await page.route('**/Items/episode-2/PlaybackInfo', route => route.fulfill({ json: { MediaSources: [{
      Id: 'source', DefaultAudioStreamIndex: 1, TranscodingUrl: '/Videos/episode-2/master.m3u8',
      MediaStreams: tracks.map(track => ({ ...track, [flag]: !track[flag] }))
    }] } }));
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: selected });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.AudioStreamIndex, selected === 1 ? 3 : 1);
  });
}

for (const scenario of ['description', 'commentary', 'subtitle language', 'forced subtitles', 'both tracks', 'sparse response']) {
  test('Next verifies recording tracks during negotiation with ' + scenario, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const forced = scenario === 'forced subtitles';
    const role = scenario === 'commentary' ? 'IsCommentary' : 'IsAudioDescription';
    const tracks = [
      { Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: 3, Language: 'eng', [role]: true },
      { Type: 'Subtitle', Index: 2, Language: 'fra', IsForced: forced },
      { Type: 'Subtitle', Index: 4, Language: forced ? 'fra' : 'eng', IsForced: false }
    ];
    const swapAudio = ['description', 'commentary', 'both tracks'].includes(scenario);
    const swapSubtitles = ['subtitle language', 'forced subtitles', 'both tracks'].includes(scenario);
    const confirmed = tracks.map(track => ({ ...track }));
    if (swapAudio) { confirmed[0].Index = 3; confirmed[1].Index = 1; }
    if (swapSubtitles) { confirmed[2].Index = 4; confirmed[3].Index = 2; }
    if (scenario === 'sparse response') {
      delete confirmed[1][role];
      delete confirmed[2].Language;
    }
    fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [{ Id: 'source', MediaStreams: tracks }] }));
    fixture.episodes[1].Status = 'InProgress';
    const requests = [];
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      const post = route.request().method() === 'POST';
      if (post) {
        const body = route.request().postDataJSON();
        requests.push([body.AudioStreamIndex, body.SubtitleStreamIndex]);
      }
      return route.fulfill({ json: { MediaSources: [{ Id: 'active', IsInfiniteStream: true,
        TranscodingUrl: '/Videos/episode-2/master.m3u8', MediaStreams: post ? confirmed : tracks }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    const expected = [swapAudio ? 1 : 3, swapSubtitles ? 4 : 2];
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], expected);
    assert.deepEqual(requests, scenario === 'sparse response' ? [[3, 2]] : [[3, 2], expected]);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 2);
  });
}

for (const tag of ['eng', 'und', undefined, 'fr']) {
  test('Next checks the recording audio language when negotiation reports ' + (tag || 'no tag'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const english = { Type: 'Audio', Index: 1, Language: 'eng' };
    const french = { Type: 'Audio', Index: 3, Language: 'fra' };
    fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [
      { Id: 'source', MediaStreams: [english, french] }
    ] }));
    fixture.episodes[1].Status = 'InProgress';
    const requests = [];
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      const post = route.request().method() === 'POST';
      if (post) requests.push(route.request().postDataJSON().AudioStreamIndex);
      return route.fulfill({ json: { MediaSources: [{
        Id: 'active', IsInfiniteStream: true, TranscodingUrl: '/Videos/episode-2/master.m3u8',
        MediaStreams: post ? [{ ...french, Index: 1 }, { ...french, Language: tag }] : [english, french]
      }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual([next.MediaSourceId, next.AudioStreamIndex], ['active', tag === 'eng' ? 1 : 3]);
    assert.deepEqual(requests, tag === 'eng' ? [3, 1] : [3]);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 2);
  });
}

for (const scenario of ['commentary only', 'full subtitles', 'omitted flags']) {
  test('Next handles a late track role update with ' + scenario, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const french = { Type: 'Audio', Index: 1, Language: 'fra' };
    const english = { Type: 'Audio', Index: 3, Language: 'eng' };
    const forced = { Type: 'Subtitle', Index: 4, Language: 'eng', IsForced: true };
    const source = { Id: 'source', MediaStreams: [french, english, forced] };
    fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [source] }));
    const confirmed = [{ ...french }, { ...english }, { ...forced }];
    if (scenario === 'commentary only') confirmed[1].IsCommentary = true;
    if (scenario === 'full subtitles') confirmed[2].IsForced = false;
    if (scenario === 'omitted flags') delete confirmed[2].IsForced;
    const requests = [];
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      const body = route.request().postDataJSON();
      requests.push([body.AudioStreamIndex, body.SubtitleStreamIndex]);
      return route.fulfill({ json: { MediaSources: [{ Id: 'source', DefaultAudioStreamIndex: 1,
        MediaStreams: confirmed, TranscodingUrl: '/Videos/episode-2/master.m3u8' }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 4 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    const audio = scenario === 'commentary only' ? undefined : 3;
    const subtitle = scenario === 'full subtitles' ? -1 : 4;
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [audio ?? 1, subtitle]);
    assert.deepEqual(requests, scenario === 'omitted flags' ? [[3, 4]] : [[3, 4], [audio, subtitle]]);
  });
}

for (const available of [true, false]) {
  test('Next rechecks swapped stream types when matching languages are ' + (available ? 'available' : 'missing'), async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const audio = { Type: 'Audio', Index: 3, Language: 'fra' };
    const sub = { Type: 'Subtitle', Index: 4, Language: 'spa' };
    const source = { Id: 'source', MediaStreams: [audio, sub] };
    fixture.episodes = fixture.episodes.map(item => ({ ...item, MediaSources: [source] }));
    const streams = [
      { ...audio, Index: 4, Language: available ? 'fra' : 'eng' },
      { ...sub, Index: 3, Language: available ? 'spa' : 'eng' }
    ];
    const requests = [];
    await page.route('**/Items/episode-2/PlaybackInfo', route => {
      const body = route.request().postDataJSON();
      requests.push([body.AudioStreamIndex, body.SubtitleStreamIndex]);
      return route.fulfill({ json: { MediaSources: [{
        Id: 'source', MediaStreams: streams, DefaultAudioStreamIndex: 4, TranscodingUrl: '/Videos/episode-2/master.m3u8'
      }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 4 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(2)).body;
    assert.deepEqual(requests, [[3, 4], available ? [4, 3] : [undefined, -1]]);
    assert.deepEqual([next.AudioStreamIndex, next.SubtitleStreamIndex], [4, available ? 3 : -1]);
    await samsungBack(); await showPlaybackOptions();
    assert.deepEqual(await page.getByLabel('Audio', { exact: true }).locator('option').evaluateAll(nodes => nodes.map(n => n.value)), ['', '4']);
    assert.deepEqual(await page.getByLabel('Subtitles', { exact: true }).locator('option').evaluateAll(nodes => nodes.map(n => n.value)), ['-1', '3']);
  });
}

for (const scenario of ['library match', 'source discovery', 'omitted track', 'reordered tracks', 'partial commentary flags']) {
  test('Next checks for late commentary after an apparent English match with ' + scenario, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const first = { Type: 'Audio', Index: 1, Language: 'eng' };
    const other = { ...first, Index: 5 };
    const partial = scenario === 'partial commentary flags';
    const extra = { ...first, Index: 3 };
    const discover = scenario === 'source discovery';
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [first] }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaStreams: [], MediaSources: [
      { Id: 'source', MediaStreams: discover ? [] : partial ? [first, { ...extra, IsCommentary: true }, other] : [first, other] }
    ] };
    const requests = [];
    await page.route('**/Items/episode-2/PlaybackInfo**', route => {
      const post = route.request().method() === 'POST';
      requests.push(post ? route.request().postDataJSON().AudioStreamIndex : 'GET');
      let streams = [first, other];
      if (post) {
        if (scenario === 'omitted track') streams = [other];
        else if (scenario === 'reordered tracks') streams = [other, first];
        else if (partial) streams = [{ ...first, IsCommentary: true }, extra, other];
        else streams = [{ ...first, Title: 'Director commentary' }, other];
      }
      return route.fulfill({ json: { MediaSources: [{
        Id: 'source', MediaStreams: streams, TranscodingUrl: '/Videos/episode-2/master.m3u8'
      }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 1 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    const expected = discover || partial || scenario === 'library match' ? 5 : 1;
    assert.equal((await waitStarts(2)).body.AudioStreamIndex, expected);
    assert.deepEqual(requests, discover ? ['GET', 1, 5] : expected === 5 ? [1, 5] : [1]);
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 2);
  });
}

for (const phase of ['after library metadata', 'after source discovery', 'unavailable']) {
  test('Next checks for English audio description during negotiation: ' + phase, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const main = { Type: 'Audio', Index: 1, Language: 'eng' };
    const description = { ...main, Index: 5, IsAudioDescription: true };
    const available = phase !== 'unavailable';
    fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [{ ...description, Index: 3 }] }] };
    fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [
      { Id: 'source', MediaStreams: phase === 'after source discovery' ? [] : [main] }
    ], MediaStreams: [] };
    const requests = [];
    await page.route('**/Items/episode-2/PlaybackInfo**', route => {
      const post = route.request().method() === 'POST';
      requests.push(post ? route.request().postDataJSON().AudioStreamIndex : 'GET');
      return route.fulfill({ json: { PlaySessionId: 'next', MediaSources: [{
        Id: 'source', MediaStreams: post && available ? [main, description] : [main],
        TranscodingUrl: '/Videos/episode-2/master.m3u8'
      }] } });
    });
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3 });
    await waitStarts(1); sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.AudioStreamIndex, available ? 5 : 1);
    assert.deepEqual(requests, phase === 'after source discovery' ? ['GET', 1, 5] : available ? [1, 5] : [1]);
  });
}

test('Previous prefers the saved commentary track among matching languages', async () => {
  await mockAvplay();
  episodeChain();
  const [socket] = await castFromHome();
  const english = { Type: 'Audio', Index: 1, Language: 'eng', DisplayTitle: 'English' };
  const commentary = { ...english, Index: 3, DisplayTitle: 'English Commentary' };
  fixture.episodes[0] = { ...episode, MediaSources: [{ Id: 'source', MediaStreams: [english, commentary] }] };
  fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'source', MediaStreams: [english] }] };
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3 });
  await waitStarts(1);
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.AudioStreamIndex, 1);
  sendRemote(socket, 'PreviousTrack');
  assert.equal((await waitStarts(3)).body.AudioStreamIndex, 3);
});

test('Previous episode link retains the cast version and tracks through Back', async () => {
  await mockAvplay();
  episodeChain();
  const [socket] = await castFromHome();
  fixture.episodes[1] = { ...fixture.episodes[1], MediaSources: [{ Id: 'short' }, ...movie.MediaSources] };
  sendCast(socket, ['episode-2'], { MediaSourceId: 'source', AudioStreamIndex: 3, SubtitleStreamIndex: 2 });
  await waitStarts(1);
  await samsungBack();
  await page.getByRole('button', { name: /Previous episode:/ }).click();
  await page.locator('.detail-hero h1').filter({ hasText: episode.Name }).waitFor();
  await page.locator('[data-season="season-1"][aria-pressed="true"]').waitFor();
  await samsungBack();
  await page.locator('.detail-hero h1').filter({ hasText: 'Another Beginning' }).waitFor();
  await page.locator('.play-actions .primary').click();
  const replay = (await waitStarts(2)).body;
  assert.deepEqual([replay.ItemId, replay.MediaSourceId, replay.AudioStreamIndex, replay.SubtitleStreamIndex],
    ['episode-2', 'source', 3, 2]);
});

test('a paused cast retry preserves Pause and the requested start position', async () => {
  await mockAvplay();
  episodeChain();
  const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  const request = page.waitForRequest('**/Users/viewer/Items/episode-1?**');
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 420000000 });
  await request;
  sendRemote(socket, 'Pause');
  await flushRemote(socket);
  fixture.rejectPlayback = true;
  fixture.holdEpisodeDetail = null;
  fixture.episodeDetailResponse();
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await retry.waitFor();
  fixture.rejectPlayback = false;
  await retry.press('Enter');
  const report = (await waitStarts(1)).body;
  assert.deepEqual([report.IsPaused, report.PositionTicks], [true, 420000000]);
});

test('phone audio changes preserve the grid cursor and scroll position', async () => {
  await mockAvplay();
  const receivers = await remoteReceiver();
  fixture.episodeCount = 76;
  const cards = await seriesCards();
  await cards.last().focus();
  const chosen = cards.nth(34);
  await chosen.focus();
  const top = await chosen.evaluate(card => card.getBoundingClientRect().top);
  await chosen.press('Enter');
  await waitStarts(1);
  sendCast(receivers[0], ['episode-35'], { StartPositionTicks: 120000000, AudioStreamIndex: 3 });
  await waitTrackUpdate(3);
  await samsungBack();
  assert.equal(await chosen.evaluate(card => document.activeElement === card), true);
  assert.ok(Math.abs(await chosen.evaluate(card => card.getBoundingClientRect().top) - top) < 2);
});

for (const poll of ['last playback', 'idle']) {
  test('a late phone audio change during Up next keeps the queue after the ' + poll + ' poll', async () => {
    await mockAvplay();
    episodeChain();
    const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 1700000000 });
    const start = (await waitStarts(1)).body;
    await finishEpisodeFixture(true);
    await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
    sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: poll === 'idle' ? 0 : start.PositionTicks });
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
  });
}

for (const phase of ['during playback', 'after Pause', 'after Next']) {
  test('a phone track command between TV reports preserves the queue ' + phase, async () => {
    await mockAvplay(); episodeChain(); await page.clock.install();
    const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, 'episode-2', movie.Id], {
      MediaSourceId: 'source', StartPositionTicks: 200000000, AudioStreamIndex: 3, SubtitleStreamIndex: 2
    });
    const first = (await waitStarts(1)).body;
    await page.clock.runFor(5200);
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(25200));
    const skipped = phase === 'after Next';
    if (skipped) {
      sendRemote(socket, 'NextTrack');
      assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    } else if (phase === 'after Pause') {
      sendRemote(socket, 'Pause'); await flushRemote(socket);
    }
    const track = skipped ? { AudioStreamIndex: 1 } : { SubtitleStreamIndex: 2 };
    sendCast(socket, [episode.Id], { ...track, StartPositionTicks: first.PositionTicks + 50000000 });
    sendRemote(socket, 'NextTrack');
    const next = (await waitStarts(skipped ? 3 : 2)).body;
    assert.equal(next.ItemId, skipped ? movie.Id : 'episode-2');
    assert.equal(next.IsPaused, phase === 'after Pause');
  });
}

test('a paused report does not advance when recasting at a new position', async () => {
  await mockAvplay(); await page.clock.install(); const [socket] = await castFromHome();
  sendCast(socket, [movie.Id, episode.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000, SubtitleStreamIndex: 2 });
  const first = (await waitStarts(1)).body;
  sendRemote(socket, 'Pause'); await flushRemote(socket);
  await page.clock.runFor(5200);
  sendCast(socket, [movie.Id], { SubtitleStreamIndex: 2, StartPositionTicks: first.PositionTicks + 50000000 });
  const replay = (await waitStarts(2)).body;
  assert.deepEqual([replay.IsPaused, replay.PositionTicks], [false, first.PositionTicks + 50000000]);
  assert.equal(await page.locator('#next-episode').isHidden(), true);
});

test('a stale audio change after Next cannot replace the active queue', async () => {
  await mockAvplay();
  episodeChain();
  const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2', movie.Id], { MediaSourceId: 'source', StartPositionTicks: 600000000 });
  const first = (await waitStarts(1)).body;
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
});

async function castAndSeekTwice() {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2', movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
  const first = (await waitStarts(1)).body;
  for (let i = 0; i < 2; i++) {
    const progress = page.waitForRequest('**/Sessions/Playing/Progress');
    await page.locator('#seek-forward').click();
    await progress;
  }
  return { socket, first };
}

test('a stale audio change after two TV seeks cannot undo Next', async () => {
  const { socket, first } = await castAndSeekTwice();
  await page.locator('#next-episode').click();
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
});

test('a position from two TV seeks ago expires before a later skip', async () => {
  await page.clock.install();
  const { socket, first } = await castAndSeekTwice();
  // A stationary mock clock during playback would trigger decoder recovery.
  sendRemote(socket, 'Pause');
  await flushRemote(socket);
  await page.clock.runFor(11000);
  sendRemote(socket, 'Unpause');
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
  assert.equal((await waitStarts(3)).body.ItemId, episode.Id);
});

for (const first of ['NextTrack', 'PreviousTrack']) {
  test('opposite local skips cancel a pending ' + first + ' from the episode grid', async () => {
    await mockAvplay(); episodeChain();
    fixture.episodes.push({ ...fixture.episodes[1], Id: 'episode-3', IndexNumber: 2, Name: 'Third episode' });
    const [socket] = await castFromHome();
    fixture.holdNextEpisode = true;
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    await page.locator('.episode-list .card[data-focus-key="episode-2"]').click();
    assert.equal((await waitStarts(1)).body.ItemId, 'episode-2');
    sendRemote(socket, first);
    sendRemote(socket, first === 'NextTrack' ? 'PreviousTrack' : 'NextTrack');
    await flushRemote(socket);
    fixture.holdNextEpisode = false;
    fixture.nextEpisodeResponses.forEach(respond => respond());
    await page.waitForFunction(() => window.__avplay.opens.length > 1 ||
      (!document.querySelector('#next-episode').disabled && !document.querySelector('#previous-episode').disabled));
    assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-3');
  });
}

test('a stale audio change after two skips cannot reopen the first episode', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2', movie.Id], { MediaSourceId: 'source', StartPositionTicks: 600000000 });
  const first = (await waitStarts(1)).body;
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
  sendRemote(socket, 'PreviousTrack');
  assert.equal((await waitStarts(4)).body.ItemId, 'episode-2');
});

test('rapid skips expire independently so the first title can be cast again', async () => {
  await mockAvplay(); episodeChain(); await page.clock.install();
  const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2', movie.Id], { StartPositionTicks: 600000000 });
  const first = (await waitStarts(1)).body;
  sendRemote(socket, 'NextTrack'); await waitStarts(2);
  await page.clock.runFor(6000);
  sendRemote(socket, 'NextTrack'); await waitStarts(3);
  await page.clock.runFor(5000);
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
  const replay = (await waitStarts(4)).body;
  assert.deepEqual([replay.ItemId, replay.AudioStreamIndex], [episode.Id, 3]);
});

test('a phone seek while Next loads cannot let a delayed audio change reopen the movie', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [movie.Id, episode.Id, 'episode-2'], { StartPositionTicks: 120000000 });
  await waitStarts(1); await waitRequest('/Users/viewer/Items/episode-1');
  try {
    sendRemote(socket, 'NextTrack'); remoteSeek(socket, 90); await flushRemote(socket);
  } finally { fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse(); }
  const start = (await waitStarts(2)).body;
  assert.deepEqual([start.ItemId, start.PositionTicks], [episode.Id, 900000000]);
  sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: 900000000 });
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(3)).body.ItemId, 'episode-2');
});

for (const expired of [false, true]) {
  test('a seek during prefetched Next ' + (expired ? 'allows recasting after two polls' : 'blocks stale audio from the movie'), async () => {
    await mockAvplay(); episodeChain(); await page.clock.install();
    const [socket] = await castFromHome();
    sendCast(socket, [movie.Id, episode.Id, 'episode-2'], { StartPositionTicks: 120000000 });
    await waitStarts(1); await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
    fixture.holdPlayback = true;
    sendRemote(socket, 'NextTrack'); await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
    if (expired) await page.clock.runFor(6000);
    remoteSeek(socket, 90); await flushRemote(socket);
    fixture.holdPlayback = false; fixture.playbackResponse();
    const start = (await waitStarts(2)).body;
    assert.deepEqual([start.ItemId, start.PositionTicks], [episode.Id, 900000000]);
    if (expired) await page.clock.runFor(5000);
    sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: 900000000 });
    if (!expired) sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(3)).body.ItemId, expired ? movie.Id : 'episode-2');
  });
}

test('Back after a TV startup seek ignores a late audio change at the original cast position', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdPlayback = true;
  sendCast(socket, [episode.Id], { StartPositionTicks: 600000000 });
  await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
  await page.locator('#seek-forward').click();
  assert.match(await page.locator('#player-time').textContent(), /1:30/);
  await samsungBack();
  fixture.holdPlayback = false; fixture.playbackResponse();
  sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: 600000000 });
  await flushRemote(socket);
  sendCast(socket, [movie.Id], { MediaSourceId: 'source' });
  assert.equal((await waitStarts(1)).body.ItemId, movie.Id);
  assert.equal(fixture.requests.filter(req => req.path === '/Users/viewer/Items/episode-1').length, 1);
});

test('Back after a startup seek rejects the original phone position as well as the seek', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  fixture.holdPlayback = true;
  sendCast(socket, [episode.Id], { StartPositionTicks: 120000000 });
  await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
  remoteSeek(socket, 90); await flushRemote(socket); await samsungBack();
  fixture.holdPlayback = false; fixture.playbackResponse();
  for (const ticks of [900000000, 120000000]) {
    sendCast(socket, [episode.Id], { SubtitleStreamIndex: 2, StartPositionTicks: ticks });
    await flushRemote(socket);
  }
  sendCast(socket, [movie.Id], { MediaSourceId: 'source' });
  assert.equal((await waitStarts(1)).body.ItemId, movie.Id);
  assert.equal(fixture.requests.filter(req => req.path === '/Users/viewer/Items/episode-1').length, 1);
});

for (const position of [0, 600000000]) {
  test('Back during PlaybackInfo rejects a delayed audio change at ' + position + ' ticks', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdPlayback = true;
    sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 600000000 });
    await waitRequest('/Items/episode-1/PlaybackInfo', 'POST');
    await samsungBack();
    fixture.holdPlayback = false;
    fixture.playbackResponse();
    assert.equal(fixture.requests.some(req => req.path.startsWith('/Sessions/Playing')), false);
    const change = { AudioStreamIndex: 3, StartPositionTicks: position };
    sendCast(socket, [episode.Id], change);
    await flushRemote(socket);
    assert.equal(await page.locator('#player').isHidden(), true);
    sendCast(socket, [episode.Id], { ...change, MediaSourceId: 'source' });
    const replay = (await waitStarts(1)).body;
    assert.equal(replay.AudioStreamIndex, 3);
    assert.equal(fixture.requests.filter(req => req.path === '/Users/viewer/Items/episode-1').length, 2);
  });
}

for (const expired of [false, true]) {
  test('a subtitle command from before an audio change ' + (expired ? 'expires independently' : 'cannot undo Next'), async () => {
    await mockAvplay(); episodeChain(); await page.clock.install();
    const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, 'episode-2', movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(22000));
    sendCast(socket, [episode.Id], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
    assert.equal((await waitTrackUpdate(3)).body.AudioStreamIndex, 3);
    if (expired) {
      sendRemote(socket, 'Pause'); await flushRemote(socket);
      await page.clock.runFor(6000);
      sendRemote(socket, 'Unpause');
    }
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    if (expired) await page.clock.runFor(5000);
    sendCast(socket, [episode.Id], { SubtitleStreamIndex: 2, StartPositionTicks: first.PositionTicks });
    if (!expired) sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(3)).body.ItemId, expired ? episode.Id : movie.Id);
  });
}

for (const first of [movie, episode]) {
  test('a new mixed queue starting with a stopped ' + first.Type + ' plays immediately', async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    const other = first === movie ? episode : movie;
    sendCast(socket, [first.Id], { MediaSourceId: 'source', StartPositionTicks: 600000000 });
    await waitStarts(1); await samsungBack(); await waitRequest('/Sessions/Playing/Stopped');
    sendCast(socket, [first.Id, other.Id], { AudioStreamIndex: 3, StartPositionTicks: 0 });
    const replay = (await waitStarts(2)).body;
    assert.deepEqual([replay.ItemId, replay.PositionTicks, replay.AudioStreamIndex], [first.Id, 0, 3]);
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(3)).body.ItemId, other.Id);
  });
}

async function holdQueueValidation(result) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const checking = request => request.url().includes('StartItemId=episode-1');
  await page.route('**/Shows/series-1/Episodes?**', async route => {
    if (checking(route.request())) {
      await gate;
      if (result === 'failed lookup') return route.fulfill({ status: 503, json: {} });
    }
    await route.continue();
  });
  const pending = page.waitForRequest(checking);
  return { pending, release };
}

for (const result of ['replacement', 'stale command', 'failed lookup']) {
  test('an earlier Next waits for queue validation with a ' + result, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.holdEpisodeDetail = 'episode-2';
    sendCast(socket, [episode.Id, movie.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    await waitRequest('/Users/viewer/Items/episode-2');
    sendRemote(socket, 'NextTrack'); await flushRemote(socket);
    const { pending, release } = await holdQueueValidation(result);
    const replacement = result === 'replacement';
    sendCast(socket, [episode.Id, replacement ? movie.Id : 'episode-2'], {
      StartPositionTicks: first.PositionTicks, AudioStreamIndex: 3
    });
    try {
      await pending;
      fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
      await page.waitForFunction(() => !document.querySelector('#next-episode').disabled);
      assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    } finally { release(); }
    assert.equal((await waitStarts(3)).body.ItemId, replacement ? episode.Id : 'episode-2');
  });
}

for (const result of ['replacement', 'stale command', 'failed lookup']) {
  test('Next then Pause and Play retain the resume point during validation of a ' + result, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    fixture.episodes.push({ ...fixture.episodes[1], Id: 'episode-3', IndexNumber: 2, UserData: { PlaybackPositionTicks: 900000000 } });
    sendCast(socket, [episode.Id, movie.Id, 'episode-3'], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    sendRemote(socket, 'NextTrack'); await waitStarts(2);
    const { pending, release } = await holdQueueValidation(result);
    const replacement = result === 'replacement';
    const ids = replacement ? [episode.Id, 'episode-2', movie.Id] : fixture.episodes.map(item => item.Id);
    sendCast(socket, ids, { StartPositionTicks: first.PositionTicks, AudioStreamIndex: 3 });
    try {
      await pending;
      sendRemote(socket, 'NextTrack'); sendRemote(socket, 'Pause'); sendRemote(socket, 'Unpause');
      await flushRemote(socket);
    } finally { release(); }
    const id = replacement ? 'episode-2' : 'episode-3';
    const next = await waitRequest('/Sessions/Playing', 'POST', req => req.body.ItemId === id);
    assert.deepEqual([next.body.PositionTicks, next.body.IsPaused], [replacement ? 120000000 : 900000000, false]);
  });
}

for (const [control, result, seconds] of [
  ['Fast Forward', 'replacement', 50],
  ['Rewind', 'replacement', 0],
  ['timeline click', 'replacement', 90],
  ['Fast Forward', 'stale command', 30],
  ['Fast Forward', 'failed lookup', 30],
]) {
  test('TV ' + control + ' during background queue validation follows the ' + result, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    const { pending, release } = await holdQueueValidation(result);
    const ids = result === 'replacement' ? [episode.Id, movie.Id, 'episode-2'] : [episode.Id, 'episode-2'];
    sendCast(socket, ids, { StartPositionTicks: first.PositionTicks, AudioStreamIndex: 3 });
    try {
      await pending;
      if (control === 'timeline click') await page.locator('#timeline').click();
      else await page.evaluate(keyCode => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true })),
        control === 'Fast Forward' ? 417 : 412);
      assert.ok(await page.evaluate(() => window.__avplay.time < 1000 && !window.__avplay.busy));
    } finally { release(); }
    if (result === 'replacement') {
      const next = (await waitStarts(3)).body;
      const stop = await waitRequest('/Sessions/Playing/Stopped', 'POST', req => req.body.ItemId === movie.Id);
      assert.deepEqual([next.ItemId, Math.floor(next.PositionTicks / 10000000)], [episode.Id, seconds]);
      assert.ok(stop.body.PositionTicks < 10000000);
    } else {
      await page.waitForFunction(target => Math.floor(window.__avplay.time / 1000) === target, seconds);
      assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    }
  });
}

for (const result of ['stale command', 'failed lookup', 'replacement']) {
  test('seeks before and after Next stay on separate titles during validation of a ' + result, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    const { pending, release } = await holdQueueValidation(result);
    const replacement = result === 'replacement';
    const ids = replacement ? [episode.Id, 'episode-2', movie.Id] : [episode.Id, 'episode-2'];
    // A late pagehide beacon from the previous test can reach the shared
    // fixture. Check the outgoing movie's stop request from this page only.
    const stopping = page.waitForRequest(req => req.url().endsWith('/Sessions/Playing/Stopped') &&
      req.postDataJSON().ItemId === movie.Id);
    sendCast(socket, ids, { StartPositionTicks: first.PositionTicks, AudioStreamIndex: 3 });
    try {
      await pending;
      remoteSeek(socket, 85); sendRemote(socket, 'NextTrack'); remoteSeek(socket, 50);
      await flushRemote(socket);
      assert.ok(await page.evaluate(() => window.__avplay.time < 1000));
    } finally { release(); }
    const next = await waitRequest('/Sessions/Playing', 'POST', req => req.body.ItemId === 'episode-2');
    const stop = (await stopping).postDataJSON();
    assert.equal(next.body.PositionTicks, 500000000);
    if (replacement) assert.ok(stop.PositionTicks < 10000000);
    else assert.equal(stop.PositionTicks, 850000000);
  });
}

for (const result of ['replacement', 'stale command', 'failed lookup']) for (const skip of [false, true]) {
  test((skip ? 'Next then ' : '') + 'Pause and Seek during background queue validation follow the ' + result, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    if (skip) fixture.episodes.push({ ...fixture.episodes[1], Id: 'episode-3', IndexNumber: 2, Name: 'Finale' });
    const original = skip ? [episode.Id, movie.Id, 'episode-3'] : [episode.Id, movie.Id];
    sendCast(socket, original, { MediaSourceId: 'source', StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    sendRemote(socket, 'NextTrack');
    assert.equal((await waitStarts(2)).body.ItemId, movie.Id);
    const { pending, release } = await holdQueueValidation(result);
    const replacementIds = skip ? [episode.Id, 'episode-2', movie.Id] : [episode.Id, movie.Id, 'episode-2'];
    const ids = result === 'replacement' ? replacementIds : fixture.episodes.map(item => item.Id);
    sendCast(socket, ids, { StartPositionTicks: first.PositionTicks, AudioStreamIndex: 3 });
    try {
      await pending;
      if (skip) sendRemote(socket, 'NextTrack');
      sendRemote(socket, 'Pause'); remoteSeek(socket, 85); await flushRemote(socket);
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
      assert.ok(await page.evaluate(() => window.__avplay.time < 1000));
    } finally { release(); }
    if (skip) {
      const destination = result === 'replacement' ? 'episode-2' : 'episode-3';
      const next = await waitRequest('/Sessions/Playing', 'POST', req => req.body.ItemId === destination);
      assert.deepEqual([next.body.PositionTicks, next.body.IsPaused], [850000000, true]);
    } else if (result === 'replacement') {
      const replacement = (await waitStarts(3)).body;
      assert.deepEqual([replacement.ItemId, replacement.PositionTicks, replacement.IsPaused], [episode.Id, 850000000, true]);
      const stopped = await waitRequest('/Sessions/Playing/Stopped', 'POST', req => req.body.ItemId === movie.Id);
      assert.ok(stopped.body.PositionTicks < 10000000);
    } else {
      await page.waitForFunction(() => window.__avplay.time === 85000);
      assert.equal(await page.evaluate(() => window.__avplay.playing), false);
      assert.equal(await page.locator('#player-title').textContent(), movie.Name);
    }
  });
}

test('a late series-expanded track command does not swallow Next on the current queue', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2', movie.Id], { MediaSourceId: 'source', StartPositionTicks: 600000000 });
  const start = (await waitStarts(1)).body;
  sendRemote(socket, 'NextTrack');
  await waitStarts(2);
  sendCast(socket, [episode.Id, 'episode-2'], { SubtitleStreamIndex: 2, StartPositionTicks: start.PositionTicks });
  sendRemote(socket, 'NextTrack');
  assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
});

test('a delayed series-expanded track command cannot restart a stopped episode', async () => {
  await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
  sendCast(socket, [episode.Id], { MediaSourceId: 'source', StartPositionTicks: 600000000 });
  const start = (await waitStarts(1)).body;
  await samsungBack(); await waitRequest('/Sessions/Playing/Stopped');
  const validated = page.waitForResponse(response => response.url().includes('StartItemId=episode-1'));
  sendCast(socket, [episode.Id, 'episode-2'], { SubtitleStreamIndex: 2, StartPositionTicks: start.PositionTicks });
  await (await validated).finished(); await flushRemote(socket);
  assert.equal(await page.locator('#player').isHidden(), true);
  assert.equal(await page.evaluate(() => window.__avplay.opens.length), 1);
});

test('a stale audio change after Stop is ignored while an explicit recast still plays', async () => {
  await mockAvplay();
  episodeChain();
  const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 600000000 });
  const first = (await waitStarts(1)).body;
  await samsungBack();
  await waitRequest('/Sessions/Playing/Stopped');
  const lookups = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/Users/viewer/Items/episode-1') lookups.push(req);
  });
  const change = { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks };
  sendCast(socket, [episode.Id], change);
  await flushRemote(socket);
  assert.equal(await page.locator('#player').isHidden(), true);
  sendCast(socket, [episode.Id], { ...change, MediaSourceId: 'source' });
  const replay = (await waitStarts(2)).body;
  assert.deepEqual([replay.ItemId, replay.AudioStreamIndex], [episode.Id, 3]);
  assert.equal(lookups.length, 1);
});

test('a single-track handoff can reuse the stopped position after two phone polls', async () => {
  await mockAvplay();
  await page.clock.install();
  const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { StartPositionTicks: 600000000 });
  const first = (await waitStarts(1)).body;
  await samsungBack();
  await waitRequest('/Sessions/Playing/Stopped');
  await page.clock.runFor(11000);
  sendCast(socket, [movie.Id], { SubtitleStreamIndex: 2, StartPositionTicks: first.PositionTicks });
  assert.equal((await waitStarts(2)).body.SubtitleStreamIndex, 2);
});

for (const kind of ['new position', 'same position', 'track echo']) {
  test('a cast for the outgoing episode while another title loads with ' + kind, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 1, StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    fixture.holdEpisodeDetail = 'episode-2';
    sendCast(socket, ['episode-2'], { MediaSourceId: 'source' });
    await waitRequest('/Users/viewer/Items/episode-2');
    const release = fixture.episodeDetailResponse;
    const echo = kind === 'track echo';
    const ticks = kind === 'new position' ? 900000000 : first.PositionTicks;
    // A fresh cast hides notices as playback starts. Wait for its lookup
    // before releasing the outgoing request, even if playback starts quickly.
    const checked = kind === 'new position'
      ? page.waitForResponse('**/Users/viewer/Items/episode-1?**')
      : page.waitForResponse(res => res.url().includes('StartItemId=episode-1'));
    sendCast(socket, echo ? [episode.Id, 'episode-2'] : [episode.Id, movie.Id, 'episode-2'],
      { AudioStreamIndex: 3, StartPositionTicks: ticks });
    await (await checked).finished();
    if (echo) await flushRemote(socket);
    fixture.holdEpisodeDetail = null;
    release();
    const start = (await waitStarts(2)).body;
    if (echo) {
      assert.equal(start.ItemId, 'episode-2');
    } else {
      assert.deepEqual([start.ItemId, start.PositionTicks, start.AudioStreamIndex], [episode.Id, ticks, 3]);
      sendRemote(socket, 'NextTrack'); assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
      sendRemote(socket, 'NextTrack'); assert.equal((await waitStarts(4)).body.ItemId, 'episode-2');
    }
  });
}

for (const action of ['finish lookup', 'Stop', 'another cast']) {
  test('a newer queue awaiting validation after an older cast starts: ' + action, async () => {
    await mockAvplay(); episodeChain(); const [socket] = await castFromHome();
    sendCast(socket, [episode.Id, movie.Id], { MediaSourceId: 'source', AudioStreamIndex: 1, StartPositionTicks: 200000000 });
    const first = (await waitStarts(1)).body;
    fixture.holdEpisodeDetail = 'episode-2';
    sendCast(socket, ['episode-2'], { MediaSourceId: 'source' });
    await waitRequest('/Users/viewer/Items/episode-2');

    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const checking = req => req.url().includes('StartItemId=episode-1');
    await page.route('**/Shows/series-1/Episodes?**', async route => {
      if (checking(route.request())) await gate;
      await route.continue();
    });
    const pending = page.waitForRequest(checking);
    sendCast(socket, [episode.Id, movie.Id, 'episode-2'], { AudioStreamIndex: 3, StartPositionTicks: first.PositionTicks });
    await pending;
    fixture.holdEpisodeDetail = null; fixture.episodeDetailResponse();
    assert.equal((await waitStarts(2)).body.ItemId, 'episode-2');
    if (action === 'Stop') {
      sendRemote(socket, 'Stop'); await page.locator('#player').waitFor({ state: 'hidden' });
    } else if (action === 'another cast') {
      sendCast(socket, [movie.Id], { MediaSourceId: 'source' });
      assert.equal((await waitStarts(3)).body.ItemId, movie.Id);
    }
    const checked = page.waitForResponse(checking);
    release(); await (await checked).finished();
    if (action === 'finish lookup') {
      const replacement = (await waitStarts(3)).body;
      assert.deepEqual([replacement.ItemId, replacement.AudioStreamIndex], [episode.Id, 3]);
      sendRemote(socket, 'NextTrack');
      assert.equal((await waitStarts(4)).body.ItemId, movie.Id);
    } else {
      await flushRemote(socket);
      assert.equal(fixture.requests.filter(req => req.path === '/Sessions/Playing').length, action === 'Stop' ? 2 : 3);
      assert.equal(await page.locator('#player').isHidden(), action === 'Stop');
    }
  });
}

test('an outgoing movie audio change cannot cancel a pending episode cast', async () => {
  await mockAvplay();
  episodeChain();
  const [socket] = await castFromHome();
  sendCast(socket, [movie.Id], { MediaSourceId: 'source', StartPositionTicks: 200000000 });
  await waitStarts(1);
  fixture.holdEpisodeDetail = episode.Id;
  sendCast(socket, [episode.Id, 'episode-2'], { MediaSourceId: 'source', StartPositionTicks: 600000000 });
  await waitRequest('/Users/viewer/Items/episode-1');
  sendCast(socket, [movie.Id], { AudioStreamIndex: 3, StartPositionTicks: 200000000 });
  await flushRemote(socket);
  fixture.holdEpisodeDetail = null;
  fixture.episodeDetailResponse();
  const incoming = (await waitStarts(2)).body;
  assert.deepEqual([incoming.ItemId, incoming.PositionTicks, incoming.AudioStreamIndex], [episode.Id, 600000000, 1]);
});

test('an explicit recast during Up next can replay the completed episode', async () => {
  await mockAvplay();
  episodeChain();
  const [socket] = await castFromHome();
  sendCast(socket, [episode.Id, 'episode-2'], { StartPositionTicks: 1700000000 });
  await waitStarts(1);
  await finishEpisodeFixture(true);
  await page.getByRole('button', { name: 'Play next episode', exact: true }).waitFor();
  sendCast(socket, [episode.Id], { MediaSourceId: 'source', AudioStreamIndex: 3, StartPositionTicks: 0 });
  const replay = (await waitStarts(2)).body;
  assert.deepEqual([replay.ItemId, replay.AudioStreamIndex, replay.PositionTicks], [episode.Id, 3, 0]);
});

test('a phone track change during episode detail loading keeps quality and audio on Resume', async () => {
  await mockAvplay();
  episodeChain();
  const receivers = await remoteReceiver();
  await openEpisode(openPackagedLogin);
  await showPlaybackOptions();
  await page.getByLabel('Streaming quality', { exact: true }).selectOption('2000000');
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await waitStarts(1);
  fixture.holdEpisodeDetail = 'episode-2';
  await changeEpisodeFixture('next', true);
  await waitStarts(2);
  fixture.holdEpisodeDetail = null;
  try {
    sendCast(receivers[0], ['episode-2'], { AudioStreamIndex: 3, StartPositionTicks: 0 });
    assert.equal((await waitTrackUpdate(3)).body.AudioStreamIndex, 3);
    const requests = fixture.requests.filter(req => req.path === '/Items/episode-2/PlaybackInfo' && req.method === 'POST');
    assert.deepEqual(requests.map(req => req.body.MaxStreamingBitrate), [2000000, 2000000]);
  } finally { fixture.episodeDetailResponse(); }
  await page.evaluate(() => window.__avplay.listener.oncurrentplaytime(42000));
  await samsungBack();
  await showPlaybackOptions();
  const audio = await page.getByLabel('Audio', { exact: true }).inputValue();
  await page.getByRole('button', { name: 'Resume at 0:42', exact: true }).click();
  const resumed = (await waitStarts(3)).body;
  assert.deepEqual([audio, resumed.AudioStreamIndex], ['3', 3]);
});

test('Home focus ignores an unrelated slow shelf on login and Back', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/Shows/NextUp?**', async route => { await gate; await route.continue(); });
  try {
    await login();
    await page.locator('[data-shelf="Continue watching"] .card').first().waitFor();
    await page.locator('[data-shelf="Recently added series"] .card').first().waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.matches('main .card')), true);
    const card = page.locator('[data-shelf="Recently added movies"] .card').first();
    await card.press('Enter');
    await page.locator('.detail-hero').waitFor();
    await page.keyboard.press('Escape');
    await card.waitFor();
    assert.equal(await card.evaluate(node => node === document.activeElement), true);
  } finally { release(); }
});
