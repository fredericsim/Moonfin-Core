/* Installed-TV product features. The browser entry never loads this module. */
(function () {
  'use strict';
  window.MoonfinTVInstalled = function (A, config) {
    var C = window.MoonfinTV, D = window.MoonfinTVDiscovery, scan = null;
    var strategyStore = 'moonfin.tv.stream-strategies.1';
    function appearance() { return A.readStore('moonfin.tv.theme') === 'moonfin' ? 'moonfin' : 'red'; }
    function applyAppearance(value) {
      document.documentElement.setAttribute('data-theme', value === 'red' ? 'red' : 'moonfin');
    }
    applyAppearance(appearance());
    function strategies() {
      var entries;
      try { entries = JSON.parse(A.readStore(strategyStore) || '[]'); } catch (ignore) { entries = []; }
      if (!Array.isArray(entries)) { return []; }
      var now = new Date().getTime();
      return entries.filter(function (entry) { return entry && typeof entry.key === 'string' && entry.time <= now && now - entry.time < 7 * 86400000; }).slice(-24);
    }
    function preparePlayback(item, options, hasNative) {
      if (options.tvAttempt) { return; } options.tvAttempt = true;
      // File/track scoped: a failure must not disable native playback for an
      // unrelated codec, title, quality, server or firmware. Never store URLs/tokens.
      options.strategyKey = JSON.stringify([A.state().server, navigator.userAgent, item.Id, options.mediaSourceId,
        options.bitrate, options.audio, options.subtitle, !!options.live]);
      if (options.ignoreSavedStrategy) { return; }
      strategies().forEach(function (entry) {
        if (entry.key !== options.strategyKey) { return; }
        options.compatibility = !!entry.convert;
        options.htmlPlayer = !!entry.html || !hasNative;
        options.alternateHls = !!entry.alternate;
      });
    }
    function forgetStrategy(options) {
      if (!options.strategyKey) { return; }
      A.writeStore(strategyStore, JSON.stringify(strategies().filter(function (entry) { return entry.key !== options.strategyKey; })));
    }
    function rememberStrategy(options) {
      if (!options.strategyKey) { return; }
      var entries = strategies().filter(function (entry) { return entry.key !== options.strategyKey; });
      entries.push({ key: options.strategyKey, time: new Date().getTime(), convert: !!options.compatibility,
        html: !!options.htmlPlayer, alternate: !!options.alternateHls });
      A.writeStore(strategyStore, JSON.stringify(entries.slice(-24)));
    }
    function current(version) { return A.state().generation === version; }
    function cancelScan() { if (scan) { scan(); scan = null; } }
    function defaults() {
      var saved;
      try { saved = JSON.parse(A.readStore('moonfin.tv.playback') || '{}'); } catch (ignore) { saved = {}; }
      return { bitrate: [2000000, 4000000, 8000000].indexOf(Number(saved.bitrate)) >= 0 ? Number(saved.bitrate) : 8000000, compatibility: false };
    }
    function audioLabel(track) {
      var label = (track.Title || '') + ' ' + (track.DisplayTitle || '');
      // Jellyfin can generate a display title from just the codec and channels.
      // Such a label supplies no correction to a known language on this file.
      var words = label.replace(/\b((he[- ]?)?aac|(e[- ]?)?ac-?3|dts|hd|ma|truehd|dolby|digital|plus|atmos|flac|mp3|opus|pcm|vorbis|stereo|mono|surround|channels?|default)\b/gi, '');
      return /[^\s\d.,:/()·+–-]/.test(words) ? label : '';
    }
    function preferredAudio(source, fallbackStreams, fileStreams, requestedIndex, stableFile) {
      var language = C.languageCode(A.state().session.audioLanguage);
      // A missing track may be a partial response. An index explicitly
      // reassigned to another type is invalid even in the library fallback.
      var streams = source && source.MediaStreams || [], nonAudio = Object.create(null);
      function noteType(stream) {
        if (stream.Type) { nonAudio[stream.Index] = stream.Type !== 'Audio'; }
      }
      // A sparse POST can omit a video index already identified on this cut.
      if (stableFile && fileStreams && fallbackStreams) { fallbackStreams.forEach(noteType); }
      streams.forEach(noteType);
      function isAudio(stream) {
        return stream.Type === 'Audio' && typeof stream.Index === 'number' && stream.Index >= 0 && !nonAudio[stream.Index];
      }
      var audio = streams.filter(isAudio);
      if (!audio.length && fallbackStreams) { audio = fallbackStreams.filter(isAudio); }
      if (!audio.length && fileStreams) { audio = fileStreams.filter(isAudio); }
      // A stable file can report every index but omit the language tags.
      // Keep the reported roles and fill missing languages and labels by index.
      var fileTracks = Object.create(null), specialAudio = Object.create(null);
      var audioLists = [];
      if (stableFile && audio.length) {
        var known = (fallbackStreams || []).filter(isAudio);
        var fileAudio = (fileStreams || []).filter(isAudio);
        audioLists = [audio.slice(), known, fileAudio];
        var candidates = known.concat(fileAudio);
        candidates.forEach(function (track) {
          var listed = fileTracks[track.Index], role = C.audioRole(track);
          if (!listed || (!C.languageCode(listed.Language) &&
              (C.languageCode(track.Language) || !audioLabel(listed)))) {
            fileTracks[track.Index] = track;
          }
          if (role !== 'main') { specialAudio[track.Index] = role; }
        });
        if (fileAudio.length > known.length) { known = fileAudio; }
        // Preserve file order when it contains the whole reported list.
        // The first soundtrack matters for direct play.
        if (known.length > audio.length && audio.every(function (stream) {
          return known.some(function (track) { return track.Index === stream.Index; });
        })) {
          var reported = Object.create(null);
          audio.forEach(function (stream) { reported[stream.Index] = stream; });
          audio = known.map(function (track) { return reported[track.Index] || track; });
        }
        // Equally sized lists can describe different tracks on the same file.
        // Keep reported indexes authoritative and add only missing choices.
        candidates.forEach(function (track) {
          if (!audio.some(function (stream) { return stream.Index === track.Index; })) {
            audio.push(fileTracks[track.Index]);
          }
        });
      }
      // Even a single listed track can disagree with Jellyfin's default
      // when PlaybackInfo returns a partial stream list.
      var preferred, english, fileDefault, replaceRequested = !!nonAudio[requestedIndex];
      audio.forEach(function (stream) {
        var listed = fileTracks[stream.Index];
        var tag = C.languageCode(stream.Language);
        // A source can list the language but leave the default flag on the file.
        if (stream.IsDefault || (stream.IsDefault == null && listed && listed.IsDefault)) { fileDefault = stream; }
        // The server can report a language without repeating the file's role.
        var role = specialAudio[stream.Index];
        if (C.audioRole(stream) !== 'main' || (role === 'commentary' && stream.IsCommentary == null) ||
            (role === 'description' && stream.IsAudioDescription == null)) {
          if (stream.Index === requestedIndex) { replaceRequested = true; }
          return;
        }
        if (stream.Index === requestedIndex && tag && tag !== 'eng' && tag !== language) {
          replaceRequested = true;
        }
        var label = audioLabel(stream) || (listed && audioLabel(listed));
        if (!tag && listed) { tag = C.languageCode(listed.Language); }
        if (!tag && /\benglish\b/i.test(label)) { tag = 'eng'; }
        if (language && tag === language && !preferred) { preferred = stream; }
        if (tag === 'eng' && !english) { english = stream; }
      });
      // Keep an omitted choice. Correct an automatic pick only when the
      // server identifies another language or a special soundtrack.
      if (requestedIndex != null) {
        if (preferred) { return preferred.Index; }
        if (!replaceRequested) { return requestedIndex; }
        // Clear an invalid override when only the server default remains.
        return english ? english.Index : null;
      }
      var selected = preferred || english, defaultIndex = source && source.DefaultAudioStreamIndex;
      if (!selected) { return null; }
      // Merging overlapping lists can move a later soundtrack to the front.
      // Check the original order, excluding stale labels for a reassigned index.
      var selectedLanguage = C.languageCode(selected.Language);
      var startsLater = audioLists.some(function (list) {
        return list.some(function (track, index) {
          if (!index || track.Index !== selected.Index) { return false; }
          var tag = C.languageCode(track.Language);
          return !tag || !selectedLanguage || tag === selectedLanguage;
        });
      });
      // Direct play gives AVPlay the entire file. Ask Jellyfin for a single
      // track when the first track or either default could play another language.
      if (!startsLater && selected === audio[0] && (!fileDefault || fileDefault === selected) &&
          (defaultIndex == null || defaultIndex < 0 || defaultIndex === selected.Index)) { return null; }
      return selected.Index;
    }
    function seeds() {
      var result = [A.readStore('moonfin.tv.server'), config.defaultServerUrl].concat(config.serverCandidates || []);
      return result.filter(function (value, index) { return value && result.indexOf(value) === index; });
    }
    function autoConnect(connected, failed) {
      var version = A.state().generation, preferred = seeds();
      A.heading('Connecting to your library…', 'Checking your saved and configured servers.');
      A.main.appendChild(A.button('Enter server manually', function () { cancelScan(); A.showConnect(); })); A.focusMain();
      // Try known addresses in preference order, and never send a saved token
      // to a discovery result. restoreLogin loads only that server's own token.
      function next() {
        if (!current(version)) { return; }
        if (!preferred.length) {
          failed('Choose your server or enter its address.');
          var find = document.getElementById('find-servers'); if (find) { find.click(); }
          return;
        }
        scan = D.scan([preferred.shift()], function (result) {
          if (!current(version)) { return; } cancelScan(); connected(result.address);
        }, next, { duration: 3000, timeout: 2500, parallel: 1 });
      }
      next();
    }
    function serverControls(container, connected) {
      cancelScan();
      var version = A.state().generation, status = A.el('p', 'muted'), results = A.el('div', 'server-results');
      var find = A.button('Find servers on this network', function () {
        cancelScan(); find.disabled = true; status.textContent = 'Looking for Jellyfin servers…';
        while (results.firstChild) { results.removeChild(results.firstChild); }
        var entries = [], address = window.MoonfinTVPlatform.localAddress();
        var addresses = D.candidates(address, seeds());
        if (!addresses.length) { status.textContent = 'Network discovery is unavailable. Enter your Jellyfin server address above.'; find.disabled = false; return; }
        var cancel = D.scan(addresses, function (result) {
          if (!current(version)) { cancelScan(); return; }
          entries.push(result);
          results.appendChild(A.button(result.name + ' — ' + result.address, function () { cancelScan(); connected(result.address); }));
        }, function () {
          scan = null; if (!current(version)) { return; } find.disabled = false;
          if (entries.length === 1) { connected(entries[0].address); }
          else { status.textContent = entries.length ? 'Choose your server.' : 'No server found. Enter its address above, including its port.'; }
        });
        scan = function () {
          cancel();
          if (current(version)) { find.disabled = false; status.textContent = 'Discovery cancelled. Enter an address or find servers again.'; }
        };
      });
      find.id = 'find-servers';
      container.appendChild(find); container.appendChild(status); container.appendChild(results);
    }
    function itemActions(container, item, saveWatched) {
      var version = A.state().generation;
      var row = A.el('div', 'actions item-actions'), data = item.UserData || (item.UserData = {});
      if (item.Type !== 'Movie' && item.Type !== 'Episode') { return; }
      var control = A.button('', function () {
        control.disabled = true;
        saveWatched(item, !data.Played, function (error) {
          if (!current(version)) { return; }
          control.disabled = false;
          if (error) { A.notice(error.message); }
          refresh();
        });
      });
      function refresh() { control.textContent = data.Played ? 'Mark unwatched' : 'Mark watched'; }
      refresh(); row.appendChild(control);
      container.appendChild(row);
      return refresh;
    }
    function renderSettings() {
      A.heading('TV settings', 'Playback defaults apply to new titles.');
      var options = defaults(), panel = A.el('div', 'panel');
      var theme = A.selectField('App theme', [{ label: 'Moonfin', value: 'moonfin' }, { label: 'Red', value: 'red' }], appearance());
      theme.input.onchange = function () {
        A.writeStore('moonfin.tv.theme', theme.input.value); applyAppearance(theme.input.value);
      };
      panel.appendChild(theme.label);
      var quality = A.selectField('Default streaming quality', [{ label: '1080p · up to 8 Mbps', value: 8000000 }, { label: '720p · up to 4 Mbps', value: 4000000 }, { label: '480p · up to 2 Mbps', value: 2000000 }], options.bitrate);
      panel.appendChild(quality.label);
      panel.appendChild(A.button('Save playback settings', function () {
        A.writeStore('moonfin.tv.playback', JSON.stringify({ bitrate: Number(quality.input.value) })); A.notice('Playback settings saved.');
      }));
      panel.appendChild(A.el('p', 'muted', 'Server: ' + A.state().server));
      panel.appendChild(A.button('Switch server', function () { cancelScan(); A.changeServer(); }));
      panel.appendChild(A.el('p', 'muted', 'Moonfin TV · 0.2.178 · Installed TV app'));
      A.main.appendChild(panel); A.focusMain();
    }
    function renderLive(route) {
      var version = A.state().generation, state = A.state(), page = route.page || 0;
      A.heading('Live TV', 'Channels and current programs from your Jellyfin server.');
      var content = A.el('div', '', 'Loading channels…'); A.main.appendChild(content);
      A.request('GET', '/LiveTv/Channels', { UserId: state.session.userId, StartIndex: page * 24, Limit: 24, EnableTotalRecordCount: true, AddCurrentProgram: true }, null, function (error, data) {
        if (!current(version)) { return; } content.textContent = '';
        if (error) { A.errorBox(content, error.message, function () { A.navigate({ name: 'live', page: page }, true); }); A.focusMain(); return; }
        var items = data && data.Items || [];
        if (!items.length) { content.appendChild(A.el('p', 'muted', 'No channels available. Set up Live TV on your Jellyfin server first.')); }
        items.forEach(function (channel) {
          var card = A.el('div', 'channel-card'), program = channel.CurrentProgram;
          var label = (channel.Number ? channel.Number + ' · ' : '') + channel.Name;
          card.appendChild(A.el('h2', '', label));
          if (program) { card.appendChild(A.el('p', 'muted', 'Now: ' + program.Name)); }
          card.appendChild(A.button('Watch ' + channel.Name, function () {
            var options = defaults(); options.mediaSourceId = null; options.live = true;
            options.compatibility = true; options.audio = null; options.subtitle = -1; options.position = 0;
            A.startPlayback(channel, options);
          }, 'primary'));
          content.appendChild(card);
        });
        if (page > 0) { content.appendChild(A.button('Previous page', function () { A.navigate({ name: 'live', page: page - 1 }); })); }
        if (data && (typeof data.TotalRecordCount === 'number' ? (page + 1) * 24 < data.TotalRecordCount : items.length === 24)) {
          content.appendChild(A.button('Next page', function () { A.navigate({ name: 'live', page: page + 1 }); }));
        }
        A.focusMain();
      });
    }
    return {
      autoConnect: autoConnect, serverControls: serverControls, cancelDiscovery: cancelScan, playbackDefaults: defaults, itemActions: itemActions,
      preferredAudio: preferredAudio, preparePlayback: preparePlayback, rememberStrategy: rememberStrategy, forgetStrategy: forgetStrategy,
      renderNavigation: function (nav) {
        [['Live TV', 'live'], ['Settings', 'settings']].forEach(function (entry) {
          nav.appendChild(A.button(entry[0], function () { A.navigate({ name: entry[1], page: 0 }); }));
        });
      },
      renderRoute: function (route) {
        cancelScan();
        if (route.name === 'settings') { renderSettings(); }
        else if (route.name === 'live') { renderLive(route); }
        else { return false; }
        return true;
      }
    };
  };
}());
