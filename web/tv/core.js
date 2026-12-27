/* Shared, dependency-free ES5 helpers. Also loaded by the Node regression tests. */
(function (root, factory) {
  'use strict';
  var core = factory();
  if (typeof module === 'object' && module.exports) { module.exports = core; }
  else { root.MoonfinTV = core; }
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  // ISO 639 aliases from server_core's language_codes.dart and Moonfin's
  // language_matching.dart. Tizen 2.4 cannot rely on Intl.Locale.
  var languageAliases = {
    'aa': 'aar', 'ab': 'abk', 'ae': 'ave', 'af': 'afr', 'ak': 'aka', 'am': 'amh', 'an': 'arg', 'ar': 'ara',
    'as': 'asm', 'av': 'ava', 'ay': 'aym', 'az': 'aze', 'ba': 'bak', 'be': 'bel', 'bg': 'bul', 'bh': 'bih',
    'bi': 'bis', 'bm': 'bam', 'bn': 'ben', 'bo': 'bod', 'br': 'bre', 'bs': 'bos', 'ca': 'cat', 'ce': 'che',
    'ch': 'cha', 'co': 'cos', 'cr': 'cre', 'cs': 'ces', 'cu': 'chu', 'cv': 'chv', 'cy': 'cym', 'da': 'dan',
    'de': 'deu', 'dv': 'div', 'dz': 'dzo', 'ee': 'ewe', 'el': 'ell', 'en': 'eng', 'eo': 'epo', 'es': 'spa',
    'et': 'est', 'eu': 'eus', 'fa': 'fas', 'ff': 'ful', 'fi': 'fin', 'fj': 'fij', 'fo': 'fao', 'fr': 'fra',
    'fy': 'fry', 'ga': 'gle', 'gd': 'gla', 'gl': 'glg', 'gn': 'grn', 'gu': 'guj', 'gv': 'glv', 'ha': 'hau',
    'he': 'heb', 'hi': 'hin', 'ho': 'hmo', 'hr': 'hrv', 'ht': 'hat', 'hu': 'hun', 'hy': 'hye', 'hz': 'her',
    'ia': 'ina', 'id': 'ind', 'ie': 'ile', 'ig': 'ibo', 'ii': 'iii', 'ik': 'ipk', 'io': 'ido', 'is': 'isl',
    'it': 'ita', 'iu': 'iku', 'ja': 'jpn', 'jv': 'jav', 'ka': 'kat', 'kg': 'kon', 'ki': 'kik', 'kj': 'kua',
    'kk': 'kaz', 'kl': 'kal', 'km': 'khm', 'kn': 'kan', 'ko': 'kor', 'kr': 'kau', 'ks': 'kas', 'ku': 'kur',
    'kv': 'kom', 'kw': 'cor', 'ky': 'kir', 'la': 'lat', 'lb': 'ltz', 'lg': 'lug', 'li': 'lim', 'ln': 'lin',
    'lo': 'lao', 'lt': 'lit', 'lu': 'lub', 'lv': 'lav', 'mg': 'mlg', 'mh': 'mah', 'mi': 'mri', 'mk': 'mkd',
    'ml': 'mal', 'mn': 'mon', 'mr': 'mar', 'ms': 'msa', 'mt': 'mlt', 'my': 'mya', 'na': 'nau', 'nb': 'nob',
    'nd': 'nde', 'ne': 'nep', 'ng': 'ndo', 'nl': 'nld', 'nn': 'nno', 'no': 'nor', 'nr': 'nbl', 'nv': 'nav',
    'ny': 'nya', 'oc': 'oci', 'oj': 'oji', 'om': 'orm', 'or': 'ori', 'os': 'oss', 'pa': 'pan', 'pi': 'pli',
    'pl': 'pol', 'ps': 'pus', 'pt': 'por', 'qu': 'que', 'rm': 'roh', 'rn': 'run', 'ro': 'ron', 'ru': 'rus',
    'rw': 'kin', 'sa': 'san', 'sc': 'srd', 'sd': 'snd', 'se': 'sme', 'sg': 'sag', 'si': 'sin', 'sk': 'slk',
    'sl': 'slv', 'sm': 'smo', 'sn': 'sna', 'so': 'som', 'sq': 'sqi', 'sr': 'srp', 'ss': 'ssw', 'st': 'sot',
    'su': 'sun', 'sv': 'swe', 'sw': 'swa', 'ta': 'tam', 'te': 'tel', 'tg': 'tgk', 'th': 'tha', 'ti': 'tir',
    'tk': 'tuk', 'tl': 'tgl', 'tn': 'tsn', 'to': 'ton', 'tr': 'tur', 'ts': 'tso', 'tt': 'tat', 'tw': 'twi',
    'ty': 'tah', 'ug': 'uig', 'uk': 'ukr', 'ur': 'urd', 'uz': 'uzb', 've': 'ven', 'vi': 'vie', 'vo': 'vol',
    'wa': 'wln', 'wo': 'wol', 'xh': 'xho', 'yi': 'yid', 'yo': 'yor', 'za': 'zha', 'zh': 'zho', 'zu': 'zul',
    'alb': 'sqi', 'arm': 'hye', 'baq': 'eus', 'bur': 'mya', 'chi': 'zho', 'cze': 'ces', 'dut': 'nld', 'fre': 'fra',
    'geo': 'kat', 'ger': 'deu', 'gre': 'ell', 'ice': 'isl', 'mac': 'mkd', 'mao': 'mri', 'may': 'msa', 'per': 'fas',
    'rum': 'ron', 'slo': 'slk', 'tib': 'bod', 'wel': 'cym', 'french': 'fra', 'english': 'eng', 'italian': 'ita'
  };
  function languageCode(value) {
    var code = String(value || '').trim().toLowerCase().split(/[-_]/)[0];
    if (code === 'und') { return ''; }
    return Object.prototype.hasOwnProperty.call(languageAliases, code) ? languageAliases[code] : code;
  }
  function languageTag(value) {
    var parts = String(value || '').trim().toLowerCase().split(/[-_]/);
    parts[0] = languageCode(parts[0]);
    return parts[0] ? parts.join('-') : '';
  }
  function audioRole(stream) {
    var label = (stream.Title || '') + ' ' + (stream.DisplayTitle || '');
    if (stream.IsCommentary || /\bcommentary\b/i.test(label)) { return 'commentary'; }
    if (stream.IsAudioDescription || /\b(audio description|descriptive audio)\b/i.test(label)) { return 'description'; }
    return 'main';
  }
  function normalizeServer(value) {
    var url = String(value || '').replace(/^\s+|\s+$/g, '');
    var parts = /^(https?):\/\/(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::([0-9]{1,5}))?(\/[^\s?#\\]*)?$/i.exec(url);
    if (!parts || (parts[3] && (Number(parts[3]) < 1 || Number(parts[3]) > 65535))) {
      throw new Error('Enter a full server address, beginning with http:// or https://.');
    }
    url = parts[1].toLowerCase() + '://' + parts[2].toLowerCase() + (parts[3] ? ':' + parts[3] : '') + (parts[4] || '');
    return url.replace(/\/Moonfin\/Web(?:\/.*)?$/i, '').replace(/\/web(?:\/index\.html)?\/?$/i, '').replace(/\/+$/, '');
  }
  function origin(url) { var match = /^(https?:\/\/[^/]+)/i.exec(url); return match ? match[1].toLowerCase() : ''; }
  function query(params) {
    var parts = [], key;
    for (key in params) {
      if (Object.prototype.hasOwnProperty.call(params, key) && params[key] !== null && typeof params[key] !== 'undefined') {
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(params[key])));
      }
    }
    return parts.join('&');
  }
  function apiUrl(server, path, params) {
    var result = server + '/' + path.replace(/^\/+/, '');
    var suffix = query(params || {});
    return result + (suffix ? (result.indexOf('?') < 0 ? '?' : '&') + suffix : '');
  }
  // Server-provided stream URLs must not send our user's token to another host.
  function mediaUrl(server, path, token) {
    var result, basePath = server.substring(origin(server).length);
    if (!path || /[\r\n\\]/.test(path) || /^\/\//.test(path) || /(?:^|\/)\.\.(?:\/|$)/.test(path)) {
      throw new Error('The server returned an invalid playback address.');
    }
    if (/^https?:\/\//i.test(path)) {
      if (origin(path) !== origin(server) || (basePath && path.substring(origin(path).length).indexOf(basePath + '/') !== 0)) {
        throw new Error('The server returned a playback address outside this Jellyfin server.');
      }
      result = path;
    } else {
      if (/^[a-z][a-z0-9+.-]*:/i.test(path)) { throw new Error('Unsupported playback address.'); }
      result = basePath && path.indexOf(basePath + '/') === 0 ? origin(server) + path : apiUrl(server, path);
    }
    var hash = result.indexOf('#');
    if (hash >= 0) { result = result.substring(0, hash); }
    var split = result.indexOf('?');
    if (split >= 0) {
      var parameters = result.substring(split + 1).split('&').filter(function (entry) { return entry && !/^(?:api_?key|token)=/i.test(entry); });
      result = result.substring(0, split) + (parameters.length ? '?' + parameters.join('&') : '');
    }
    // api_key is legacy-only on Jellyfin; native media needs the supported
    // query parameter because it cannot send our Authorization header.
    return result + (result.indexOf('?') < 0 ? '?' : '&') + query({ ApiKey: token });
  }
  function deviceProfile(hls, compatibility, bitrate) {
    return {
      Name: 'Moonfin TV Browser', MaxStreamingBitrate: bitrate, MaxStaticBitrate: bitrate,
      DirectPlayProfiles: compatibility ? [] : [{ Container: 'mp4,m4v', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac,mp3' }],
      TranscodingProfiles: hls ? [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2', MinSegments: 2, SegmentLength: 6, CopyTimestamps: false, EnableSubtitlesInManifest: false }] : [],
      CodecProfiles: [
        { Type: 'Video', Codec: 'h264', Conditions: [
          { Condition: 'LessThanEqual', Property: 'Width', Value: '1920', IsRequired: true },
          { Condition: 'LessThanEqual', Property: 'Height', Value: '1080', IsRequired: true },
          { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '41', IsRequired: false },
          { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false },
          { Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'baseline|constrained baseline|main|high', IsRequired: false },
          { Condition: 'EqualsAny', Property: 'VideoRangeType', Value: 'SDR', IsRequired: false }
        ] },
        { Type: 'VideoAudio', Codec: 'aac,mp3', Conditions: [{ Condition: 'LessThanEqual', Property: 'AudioChannels', Value: '2', IsRequired: true }] },
        // Default audio can resolve to a user's preferred secondary track too.
        // Like jellyfin-web, require remuxing when the file's primary track is
        // not the selected one; native HTML video cannot portably switch it.
        { Type: 'VideoAudio', Conditions: [{ Condition: 'Equals', Property: 'IsSecondaryAudio', Value: 'false', IsRequired: false }] }
      ],
      SubtitleProfiles: [
        { Format: 'vtt', Method: 'External' }, { Format: 'srt', Method: 'Encode' },
        { Format: 'ass', Method: 'Encode' }, { Format: 'ssa', Method: 'Encode' },
        { Format: 'pgssub', Method: 'Encode' }, { Format: 'dvdsub', Method: 'Encode' }
      ]
    };
  }
  function explicitAudio(options) { return options.audio !== null && typeof options.audio !== 'undefined'; }
  function playbackRequest(userId, options, hls) {
    if (!options.mediaSourceId) { throw new Error('Choose a media source before negotiating playback.'); }
    return {
      UserId: userId, StartTimeTicks: 0, IsPlayback: true, AutoOpenLiveStream: !!options.live,
      MediaSourceId: options.mediaSourceId,
      MaxStreamingBitrate: options.bitrate, MaxAudioChannels: 2,
      // A static file cannot portably select an audio track in TV browsers.
      // Let Jellyfin remux the selected audio, retaining stream copy when possible.
      EnableDirectPlay: !options.live && !options.compatibility && !explicitAudio(options), EnableDirectStream: !options.compatibility && !options.live,
      EnableTranscoding: true, AllowVideoStreamCopy: !options.compatibility, AllowAudioStreamCopy: !options.compatibility,
      AudioStreamIndex: options.audio === null ? undefined : options.audio,
      SubtitleStreamIndex: options.subtitle,
      DeviceProfile: deviceProfile(hls, options.compatibility, options.bitrate)
    };
  }
  function playbackSource(info, server, itemId, token, deviceId, options) {
    if (info.ErrorCode) { throw new Error('Jellyfin cannot play this title: ' + info.ErrorCode); }
    var sources = info.MediaSources || [], source = null, i, allowDirect = !options.compatibility && !explicitAudio(options);
    for (i = 0; i < sources.length; i++) {
      if (options.mediaSourceId && String(sources[i].Id).toLowerCase() !== String(options.mediaSourceId).toLowerCase()) { continue; }
      if ((allowDirect && sources[i].SupportsDirectPlay) || sources[i].TranscodingUrl) { source = sources[i]; break; }
    }
    if (!source) { throw new Error('No browser-compatible stream is available. Check that this account can transcode video.'); }
    var direct = source.SupportsDirectPlay && allowDirect;
    var path = direct ? '/Videos/' + encodeURIComponent(itemId) + '/stream?' + query({
      Static: true, MediaSourceId: source.Id, DeviceId: deviceId, PlaySessionId: info.PlaySessionId
    }) : source.TranscodingUrl;
    return { source: source, url: mediaUrl(server, path, token), method: direct ? 'DirectPlay' : 'Transcode', playSessionId: info.PlaySessionId, live: !!options.live };
  }
  function report(itemId, playback, seconds, paused) {
    return {
      ItemId: itemId, MediaSourceId: playback.source.Id, PlaySessionId: playback.playSessionId,
      PositionTicks: Math.round(Math.max(0, Number(seconds) || 0) * 10000000),
      IsPaused: !!paused, IsMuted: false, CanSeek: !playback.live, PlayMethod: playback.method,
      AudioStreamIndex: playback.audio, SubtitleStreamIndex: playback.subtitle,
      LiveStreamId: playback.source.LiveStreamId
    };
  }
  function formatTime(seconds) {
    seconds = Math.max(0, Math.floor(Number(seconds) || 0));
    var hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60, rest = seconds % 60;
    return (hours ? hours + ':' + (minutes < 10 ? '0' : '') : '') + minutes + ':' + (rest < 10 ? '0' : '') + rest;
  }
  // Only observable playback faults count. A shared media clock cannot tell
  // us whether a TV/soundbar is delaying sound after decoding it.
  function playbackHealth() {
    var lastAt = null, lastPosition = null, movedAt = 0, stableAt = 0;
    var driftAt = null, driftSign = 0;
    function reset() { lastAt = null; lastPosition = null; driftAt = null; driftSign = 0; }
    function seed(now, position) {
      lastAt = now; lastPosition = position; movedAt = now; stableAt = now; driftAt = null; driftSign = 0;
    }
    return {
      reset: reset,
      sample: function (sample) {
        var now = sample.now, position = sample.position;
        if (!isFinite(now) || !isFinite(position) || !sample.playing || sample.buffering || sample.seeking ||
            (isFinite(sample.duration) && sample.duration > 0 && sample.duration - position < 2)) {
          reset(); return null;
        }
        // Suspended JavaScript and seek jumps are not evidence of desync.
        if (lastAt === null || now < lastAt || now - lastAt > 2500 ||
            position < lastPosition - 0.1 || position - lastPosition > 2.5) {
          seed(now, position); return null;
        }
        lastAt = now;
        if (position > lastPosition + 0.04) { lastPosition = position; movedAt = now; }
        if (now - stableAt < 5000) { return null; }
        if (now - movedAt >= 8000 && sample.hasData) { reset(); return 'stalled-playback'; }
        // Frame timestamps are on the media timeline. Require a consistent
        // half-second discrepancy for four seconds, after the startup grace.
        var drift = sample.frameDrift;
        if (typeof drift !== 'number' || !isFinite(drift) || Math.abs(drift) < 0.5) {
          driftAt = null; driftSign = 0; return null;
        }
        var sign = drift < 0 ? -1 : 1;
        if (driftAt === null || sign !== driftSign) { driftAt = now; driftSign = sign; }
        if (now - driftAt >= 4000) { reset(); return 'frame-clock-drift'; }
        return null;
      }
    };
  }
  // Score candidates in the requested direction, preferring aligned controls.
  function nextFocus(rect, candidates, direction) {
    var best = -1, bestScore = Infinity, cx = (rect.left + rect.right) / 2, cy = (rect.top + rect.bottom) / 2;
    var horizontal = direction === 'left' || direction === 'right', sign = direction === 'left' || direction === 'up' ? -1 : 1, i;
    for (i = 0; i < candidates.length; i++) {
      var r = candidates[i], dx = (r.left + r.right) / 2 - cx, dy = (r.top + r.bottom) / 2 - cy;
      var ahead = (horizontal ? dx : dy) * sign, side = Math.abs(horizontal ? dy : dx);
      if (ahead <= 1) { continue; }
      var overlaps = horizontal ? r.bottom > rect.top && r.top < rect.bottom : r.right > rect.left && r.left < rect.right;
      var score = ahead + side * 3 + (overlaps ? 0 : 10000);
      if (score < bestScore) { best = i; bestScore = score; }
    }
    return best;
  }
  return { languageCode: languageCode, languageTag: languageTag, audioRole: audioRole, normalizeServer: normalizeServer, origin: origin, query: query, apiUrl: apiUrl, mediaUrl: mediaUrl, deviceProfile: deviceProfile, playbackRequest: playbackRequest, playbackSource: playbackSource, report: report, formatTime: formatTime, playbackHealth: playbackHealth, nextFocus: nextFocus };
}));
