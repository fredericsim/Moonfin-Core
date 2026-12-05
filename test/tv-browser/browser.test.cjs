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
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file)); return;
    }
    if (url.pathname === '/Moonfin/Web/vendor/core-js/core-js-bundle.min.js' && fixture.failPolyfills) { json(res, {}, 404); return; }
    if (url.pathname.indexOf('/Moonfin/Web/') === 0) {
      const relative = url.pathname.substring('/Moonfin/Web/'.length) || 'index.html';
      if (relative === 'flutter_bootstrap.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end('window.__flutterFixtureLoaded = true;'); return; }
      const file = path.resolve(root, 'web', relative);
      if (!file.startsWith(path.join(root, 'web') + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { json(res, {}, 404); return; }
      const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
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
      setTimeout(() => {
        (fixture.watched || (fixture.watched = {}))[id] = req.method === 'POST';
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
        items = Array.from({ length: Math.min(limit, 26 - start) }, (_, i) => ({ ...movie, Id: `movie-${start + i + 1}`, Name: start + i === 0 ? movie.Name : `Library movie ${start + i + 1}` }));
      }
      else if (url.searchParams.get('IncludeItemTypes') === 'Series') { items = [series]; }
      else { items = Array.from({ length: fixture.recentCount || 6 }, (_, i) => ({ ...movie, Id: `movie-${i + 1}`, Name: ['The Last Observatory', 'Across the Water', 'After the Rain', 'Northern Lights', 'A Place in Time', 'The Quiet Hours'][i] || `Recent movie ${i + 1}` })); }
      json(res, { Items: items, TotalRecordCount: url.searchParams.get('ParentId') ? 26 : items.length }); return;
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
  await context.addInitScript(({ failFirst, holdPrepare, holdSeek, holdClock, rejectBuffering }) => {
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
async function waitRequest(pathname, method) { await page.waitForFunction(() => document.readyState === 'complete'); for (let i = 0; i < 100; i++) { const req = fixture.requests.find(item => item.path === pathname && (!method || item.method === method)); if (req) return req; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error('Expected request: ' + pathname); }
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
  await login(); await detail(); await showPlaybackOptions(); const quality = page.getByLabel('Streaming quality', { exact: true });
  await quality.focus(); await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BUTTON');
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Play|Resume/);
  await quality.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown');
  assert.equal(await quality.inputValue(), '4000000');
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
test('review: seasons are paged locally because Jellyfin returns every season', async () => {
  fixture.seasonCount = 10; await login(); await page.getByRole('button', { name: 'Recently added series', exact: true }).click(); await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.locator('main .card').first().waitFor(); assert.equal(await page.locator('main .card').count(), 6);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await page.getByRole('button', { name: 'Season 7', exact: true }).waitFor();
  assert.equal(await page.locator('main .card').count(), 4);
  assert.equal(await page.getByRole('button', { name: 'Next page', exact: true }).count(), 0);
  assert.equal(fixture.requests.filter(req => req.path.endsWith('/Seasons')).every(req => !('StartIndex' in req.query) && !('Limit' in req.query)), true);
  await page.getByRole('button', { name: 'Previous page', exact: true }).click();
  await page.getByRole('button', { name: 'Season 1', exact: true }).waitFor();
});
test('review: episodes keep server-side paging without slicing a second time', async () => {
  fixture.episodeCount = 10; await login(); await page.getByRole('button', { name: 'Recently added series', exact: true }).click(); await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.getByRole('button', { name: 'Season 1', exact: true }).click();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await page.getByRole('button', { name: `${series.Name} · Episode 7`, exact: true }).waitFor();
  assert.equal(await page.locator('main .card').count(), 4);
  assert.equal(fixture.requests.some(req => req.path.endsWith('/Episodes') && req.query.StartIndex === '6' && req.query.Limit === '6'), true);
});
function episodeChain() {
  fixture.seasons = [season, { ...season, Id: 'season-2', Name: 'Season 2', IndexNumber: 2 }];
  fixture.episodes = [episode, { ...episode, Id: 'episode-2', Name: 'Another Beginning', SeasonId: 'season-2', ParentIndexNumber: 2, IndexNumber: 1 }];
}
async function openEpisode(open) {
  await login(true, open);
  await page.getByRole('button', { name: 'Up next', exact: true }).click();
  await page.getByRole('button', { name: `${series.Name} · ${fixture.episodes[0].Name}`, exact: true }).click();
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
    await page.waitForFunction(native => (native ? __avplay.time : document.getElementById('video').currentTime) === 0, native);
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
    await page.getByRole('button', { name: 'Next episode: S2 E1 · Another Beginning', exact: true }).click();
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
  test(`TV episodes ${client}: choose episodes from series and episode details, with seasons, paging and watched markers`, async () => {
    if (native) await mockAvplay(); episodeChain();
    fixture.heroArtwork = true;
    fixture.episodes = [...Array.from({ length: 7 }, (_, i) => ({ ...episode, Id: `episode-${i + 1}`, Name: `Episode ${i + 1}`, IndexNumber: i + 1 })),
      { ...episode, Id: 'episode-8', Name: 'Season two premiere', SeasonId: 'season-2', ParentIndexNumber: 2, IndexNumber: 1 }];
    fixture.watched = { 'episode-1': true };
    await login(true, open);
    await page.getByRole('button', { name: 'Recently added series', exact: true }).click();
    await page.getByRole('button', { name: series.Name, exact: true }).click();
    await page.getByRole('button', { name: 'Episodes', exact: true }).waitFor();
    assert.equal(await page.locator('.detail-hero .detail-art').isVisible(), true);
    await page.screenshot({ path: path.join(root, `.context/tv-series-${client}.png`) });
    await page.getByRole('button', { name: 'Episodes', exact: true }).click();
    await page.getByRole('button', { name: `${series.Name} · Episode 1`, exact: true }).waitFor();
    assert.equal(await page.locator('.episode-gallery .card').count(), 6);
    assert.equal(await page.getByRole('button', { name: 'Episodes', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.screenshot({ path: path.join(root, `.context/tv-series-episodes-${client}.png`) });
    await page.locator('.episode-gallery .card').first().focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.episode-gallery .card').last().evaluate(node => node === document.activeElement), true);
    assert.ok(await page.locator('.episode-gallery').evaluate(node => node.scrollLeft > 0));
    assert.equal(await page.locator('.episode-gallery .card').last().locator('.card-subtitle').evaluate(node => getComputedStyle(node).color), 'rgb(64, 64, 64)');
    await page.getByLabel('Season', { exact: true }).selectOption('season-2');
    await page.getByRole('button', { name: `${series.Name} · Season two premiere`, exact: true }).waitFor();
    await page.getByLabel('Season', { exact: true }).selectOption('');
    await page.getByRole('button', { name: `${series.Name} · Episode 1`, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Choose episode', exact: true }).click();
    await page.getByLabel('Season', { exact: true }).waitFor();
    await page.getByRole('button', { name: `${series.Name} · Episode 1`, exact: true }).waitFor();
    assert.equal(await page.locator('main .card').count(), 6);
    assert.equal(await page.locator('.watched-badge').textContent(), 'Watched');
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await page.getByRole('button', { name: `${series.Name} · Episode 7`, exact: true }).waitFor();
    assert.equal(await page.locator('main .card').count(), 2);
    await page.getByLabel('Season', { exact: true }).focus();
    await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await page.getByRole('button', { name: `${series.Name} · Season two premiere`, exact: true }).waitFor();
    assert.equal(await page.locator('main .card').count(), 1);
    await page.locator('main .card').click();
    await page.getByRole('button', { name: 'Resume at 0:12', exact: true }).waitFor();
    await page.getByLabel('Season', { exact: true }).waitFor();
    await page.locator('.episode-gallery .card').first().waitFor();
    assert.equal(await page.locator('.play-options').isVisible(), false);
    await page.screenshot({ path: path.join(root, `.context/tv-episode-${client}.png`) });
    await page.getByRole('button', { name: 'Choose episode', exact: true }).click();
    await page.getByLabel('Season', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Season', { exact: true }).inputValue(), 'season-2');
    await page.getByRole('button', { name: `${series.Name} · Season two premiere`, exact: true }).click();
    await page.getByRole('button', { name: 'View series', exact: true }).click();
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
    await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await page.getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).waitFor();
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
    await page.getByRole('button', { name: 'View series', exact: true }).click();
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
    await page.getByRole('button', { name: 'Home', exact: true }).click(); await page.getByRole('button', { name: 'Up next', exact: true }).click();
    assert.equal(await page.locator('main .row:not([hidden]) .card').count(), 0);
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
    await page.getByRole('button', { name: 'Home', exact: true }).click(); await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await page.getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true }).waitFor();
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
    await page.getByRole('button', { name: 'Home', exact: true }).click(); await page.getByRole('button', { name: 'Up next', exact: true }).click();
    await page.getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).waitFor();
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
      await page.getByRole('button', { name: shelf, exact: true }).click();
      await page.getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true }).isVisible(), false);
    }
    await page.getByRole('button', { name: `${series.Name} · Another Beginning`, exact: true }).click();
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
      await page.getByRole('button', { name: 'Recently added series', exact: true }).click();
      await page.getByRole('button', { name: series.Name, exact: true }).click();
      await page.getByRole('button', { name: 'Choose episode', exact: true }).click();
      await page.getByRole('button', { name: 'Next page', exact: true }).waitFor();
      const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight }));
      assert.ok(size.scrollHeight <= size.height + 1 && size.scrollWidth <= size.width + 1, JSON.stringify(size));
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
  for (const file of ['web/tv/core.js', 'web/tv/app.js', 'tizen/tv/platform.js', 'tizen/tv/avplay.js', 'tizen/tv/discovery.js', 'tizen/tv/installed.js', 'web/tv-router.js', 'web/vendor/hls/hls.min.js', 'web/vendor/core-js/core-js-bundle.min.js']) { acorn.parse(fs.readFileSync(path.join(root, file), 'utf8'), { ecmaVersion: 5 }); }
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
test('installed favorites and watched actions persist through Jellyfin and refresh their labels', async () => {
  await mockTizen(); await login(true, openPackagedLogin); await detail();
  await page.getByRole('button', { name: 'Add to favorites', exact: true }).click();
  await page.getByRole('button', { name: 'Remove from favorites', exact: true }).waitFor();
  assert.equal((await waitRequest('/UserFavoriteItems/movie-1', 'POST')).query.UserId, 'viewer');
  await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
  await page.getByRole('button', { name: 'Mark unwatched', exact: true }).waitFor();
  assert.equal((await waitRequest('/UserPlayedItems/movie-1', 'POST')).query.UserId, 'viewer');
  await page.getByRole('button', { name: 'Favorites', exact: true }).click();
  await page.getByRole('heading', { name: 'Favorites', exact: true }).waitFor();
  await page.locator('main .card').first().waitFor();
  const favorites = fixture.requests.find(req => req.query.Filters === 'IsFavorite');
  assert.ok(favorites);
  assert.equal(await page.locator('main .card').count(), 1);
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
test('libraries page in small batches, search works and a series opens seasons and episodes', async () => {
  await login(); await page.getByRole('button', { name: 'Movies', exact: true }).click();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await page.getByText('Page 2', { exact: true }).waitFor();
  assert.equal(fixture.requests.some(req => req.query.ParentId === 'movies' && req.query.StartIndex === '6' && req.query.Limit === '6'), true);
  await page.getByRole('button', { name: 'Search', exact: true }).first().click();
  await page.getByRole('searchbox').fill('horizon'); await page.getByRole('searchbox').press('Enter');
  await page.getByRole('button', { name: series.Name, exact: true }).click();
  await page.getByRole('button', { name: 'Season 1', exact: true }).click();
  await page.getByRole('button', { name: `${series.Name} · ${episode.Name}`, exact: true }).click();
  await page.getByRole('heading', { name: episode.Name, exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: 'Season 1', exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement.getAttribute('data-focus-key') === 'episode-1');
});
test('remote navigation moves focus out of inputs and follows card geometry', async () => {
  await openLogin(); await page.getByRole('button', { name: 'Use a password', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).focus(); await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'password');
  await login();
  await page.locator('main .card').first().focus(); await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-focus-key')), episode.Id);
});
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
test('autoplay permission rejection still offers Play without treating it as a stream failure', async () => {
  await login(); await detail();
  await page.evaluate(() => {
    HTMLMediaElement.prototype.play = function () { return Promise.reject(new DOMException('Gesture required', 'NotAllowedError')); };
  });
  await page.getByRole('button', { name: 'Play from beginning', exact: true }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
  assert.match(await page.locator('#player-state').innerText(), /Press Play/);
  assert.equal(await page.locator('#player').isVisible(), true);
  assert.equal(await page.locator('.playback-details').count(), 0);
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
  await page.getByRole('button', { name: 'Recently added series', exact: true }).waitFor();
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
  test(`TV pages fit ${viewport.width}x${viewport.height} without vertical scrolling`, async () => {
    fixture.seasonCount = 10; fixture.episodeCount = 10; fixture.recentCount = 12;
    await page.setViewportSize(viewport); await login();
    async function fits(label) {
      if (label === 'home' || label === 'movie details') await page.screenshot({path: path.join(root, '.context/tv-comfort-' + label.replace(/ /g, '-') + '-' + viewport.width + '.png')});
      const size = await page.evaluate(() => ({width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight, boxes: ['#header','#main','#footer','.shelf-tabs','.row:not([hidden])','.cards'].map(q => {const e=document.querySelector(q); return [q, e && e.getBoundingClientRect().toJSON()];})}));
      assert.ok(size.scrollWidth <= size.width + 1, label + ' horizontal: ' + JSON.stringify(size));
      assert.ok(size.scrollHeight <= size.height + 1, label + ' vertical: ' + JSON.stringify(size));
    }
    await page.getByRole('button', {name: 'Recently added movies', exact: true}).click();
    await page.locator('.row:not([hidden]) .card').last().waitFor(); await fits('home');
    if (viewport.width === 960) await page.screenshot({path: path.join(root, '.context/tv-comfort-home-960.png')});
    await page.locator('.row:not([hidden]) .card').first().click();
    await page.getByRole('button', {name: 'Resume at 0:12', exact: true}).waitFor(); await fits('movie details');
    if (viewport.width === 960) await page.screenshot({path: path.join(root, '.context/tv-comfort-detail-960.png')});
    await page.getByRole('button', {name: 'Movies', exact: true}).click();
    await page.getByRole('button', {name: 'Next page', exact: true}).waitFor();
    assert.equal(await page.locator('main .card').count(), 6); await fits('library');
    await page.getByRole('button', {name: 'Search', exact: true}).first().click();
    await page.getByRole('searchbox').fill('horizon'); await page.getByRole('searchbox').press('Enter');
    await page.getByRole('button', {name: series.Name, exact: true}).waitFor(); await fits('search');
    await page.getByRole('button', {name: series.Name, exact: true}).click();
    await page.getByRole('button', {name: 'Season 1', exact: true}).waitFor(); await fits('seasons');
    await page.getByRole('button', {name: 'Season 1', exact: true}).click();
    await page.locator('main .card').first().waitFor(); await fits('episodes');
  });
}


test('home shelf paging keeps every fetched title reachable and restores the page on Back', async () => {
  fixture.recentCount = 12;
  await page.setViewportSize({width: 960, height: 540}); await login();
  await page.getByRole('button', {name: 'Recently added movies', exact: true}).click();
  await page.getByRole('button', {name: 'More titles', exact: true}).click();
  const cards = page.locator('.row:not([hidden]) .card');
  assert.equal(await cards.count(), 6);
  assert.equal(await cards.first().getAttribute('data-focus-key'), 'movie-7');
  await page.evaluate(() => document.querySelector('.row:not([hidden]) .card').focus());
  await page.keyboard.press('Enter');
  // This fixture intentionally only serves detail data for movie-1, so return
  // from the unavailable-title screen and verify the shelf cursor survives.
  await page.locator('main .error').waitFor(); await page.keyboard.press('Escape');
  await page.getByRole('button', {name: 'Previous titles', exact: true}).waitFor();
  assert.equal(await page.locator('.row:not([hidden]) .card').first().getAttribute('data-focus-key'), 'movie-7');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-focus-key')), 'movie-7');
  await page.getByRole('button', {name: 'Previous titles', exact: true}).click();
  assert.equal(await page.locator('.row:not([hidden]) .card').first().getAttribute('data-focus-key'), 'movie-1');
});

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

for (const viewport of [{width: 960, height: 540}, {width: 1280, height: 648}]) {
  test(`long series and season pages fit ${viewport.width}x${viewport.height}`, async () => {
    fixture.longCollections = true; fixture.seasonCount = 30; fixture.episodeCount = 30;
    await page.setViewportSize(viewport); await login();
    await page.getByRole('button', {name: 'Recently added series', exact: true}).click();
    await page.getByRole('button', {name: series.Name, exact: true}).click();
    async function fits(label) {
      await page.getByRole('button', {name: 'Next page', exact: true}).waitFor();
      const size = await page.evaluate(() => ({width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight}));
      assert.ok(size.scrollHeight <= size.height + 1 && size.scrollWidth <= size.width + 1, label + ': ' + JSON.stringify(size));
      assert.equal(await page.locator('main .card').count(), 6);
      if (viewport.width === 960) await page.screenshot({path: path.join(root, '.context/tv-compact-' + label + '-960.png')});
    }
    await fits('series');
    await page.getByRole('button', {name: 'Next page', exact: true}).click();
    await page.getByRole('button', {name: 'Season 7', exact: true}).waitFor(); await fits('series-page-2');
    await page.getByRole('button', {name: 'Previous page', exact: true}).click();
    await page.getByRole('button', {name: 'Season 1', exact: true}).click(); await fits('season');
    await page.getByRole('button', {name: 'Next page', exact: true}).click();
    await page.getByRole('button', {name: `${series.Name} · Episode 7`, exact: true}).waitFor(); await fits('season-page-2');
  });
}

test('the installed Moonfin layout fits TV resolutions and captures an app preview', async () => {
  await mockTizen(); await page.setViewportSize({ width: 1920, height: 1080 }); await login(true, openPackagedLogin);
  await page.getByRole('button', { name: 'Recently added series', exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('main .card').length >= 10);
  for (const width of [1920, 1280]) {
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 720 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(20, 20, 20)');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('header')).backgroundColor), 'rgb(11, 11, 11)');
    assert.equal(await page.getByRole('button', { name: 'Favorites', exact: true }).isVisible(), true);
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
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(20, 20, 20)');
  await page.screenshot({ path: path.join(root, '.context/red-tv-preview.png'), fullPage: false });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('App theme', { exact: true }).selectOption('moonfin');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'moonfin');
  await page.reload(); await page.getByRole('heading', { name: 'What are we watching?' }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'moonfin');
  assert.deepEqual(fixture.pageErrors || [], []);
});

for (const [entry, open] of [['TV browser', openLogin], ['installed TV app', openPackagedLogin]]) {
  test(entry + ' defaults to Red with a near-black background', async () => {
    await mockTizen();
    await login(true, open);
    await page.getByRole('button', { name: 'Movies', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(20, 20, 20)');
    assert.equal(await page.locator('.progress').first().evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(229, 9, 20)');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'red');
    assert.equal(await page.locator('#header').evaluate(node => getComputedStyle(node).position), 'fixed');
    assert.equal(await page.locator('#header').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(11, 11, 11)');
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
    assert.equal(await page.locator('.ambient-bottom').evaluate(node => getComputedStyle(node).backgroundImage.includes('linear-gradient')), true);
    await page.getByRole('button', { name: 'Recently added series', exact: true }).click();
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
