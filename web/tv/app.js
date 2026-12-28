/* A buildless Jellyfin client. Keep ES5 syntax and use XHR, not fetch/Promise. */
(function () {
  'use strict';
  var C = window.MoonfinTV;
  var platform = window.MoonfinTVPlatform, exitDialog = null, exitFocus = null;
  var installed = null;
  var main = document.getElementById('main'), nav = document.getElementById('navigation');
  var startup = document.getElementById('startup'), startupTime = new Date().getTime();
  function dismissStartup() {
    if (!startup) { return; }
    startup.parentNode.removeChild(startup);
    startup = null;
  }
  if (startup) { startup.onclick = dismissStartup; }
  var player = document.getElementById('player'), video = document.getElementById('video');
  var panel = document.getElementById('player-panel'), notice = document.getElementById('notice');
  var nativePlayer = platform && window.MoonfinTVAVPlay ? window.MoonfinTVAVPlay(video, document.getElementById('av-player')) : null;
  function media() { return nativePlayer && nativePlayer.active ? nativePlayer : video; }
  var config = {}, server = '', session = null, libraries = [], generation = 0;
  var route = { name: 'home' }, routes = [], routeIndex = 0, screenFocus = {};
  var pairTimer = null, pairRequest = null, pairExpires = 0, pairGeneration = 0;
  var playback = null, playbackItem = null, playGeneration = 0, playbackRequest = null;
  var progressTimer = null, controlsTimer = null, noticeTimer = null, hls = null;
  var pendingTrackReport = null, reportQueue = null;
  var autoplayChoice = null;
  var lastPlayerFocus = null, playbackStarted = false, pendingSeek = 0, lastPosition = 0;
  var playerOptions = null, bufferingTimer = null, detailPlayback = null, pendingDetail = null;
  var playbackTransport = 'Not attached', playbackErrorBox = null;
  var strategyClock = 0, strategyPosition = 0, strategyRemembered = false;
  var cancelPlayerScript = null;
  var health = C.playbackHealth(), healthTimer = null, frameCallback = null, frameSample = null, healthGeneration = 0;
  var playbackBuffering = true, startPaused = false, reportPausedStart = false, awaitingPlayGesture = false, recoveryBudget = null;
  var pageSize = 24, screenCleanup = [], pointerX = null, pointerY = null;
  var fullscreenFailure = null;
  var recoveryFullscreen = null;
  var episodeFlow = null, recentStops = Object.create(null);
  var phonePollInterval = 5000, trackEchoWindow = 2 * phonePollInterval;
  var progressRead = 0, loadingCardProgress = null, episodeBrowser = null, detailSerial = 0;
  var episodeSources = Object.create(null);
  var timeline = document.getElementById('timeline'), seekPosition = null;
  var fieldId = 0, selectEdit = null;
  var pendingQueueCheck = null, selectionRequest = null, pendingSelection = null, remoteStop = null;
  var pendingStops = Object.create(null), pendingEdits = Object.create(null), positionSaves = Object.create(null);
  var deviceId = readStore('moonfin.tv.device') || ('tv-' + new Date().getTime().toString(36) + '-' + Math.random().toString(36).substring(2, 12));
  writeStore('moonfin.tv.device', deviceId);

  function readStore(key) { try { return window.localStorage.getItem(key); } catch (ignore) { return null; } }
  function autoplayEnabled() {
    return autoplayChoice === null ? readStore('moonfin.tv.autoplay-next') !== 'false' : autoplayChoice;
  }
  function writeStore(key, value) { try { window.localStorage.setItem(key, value); } catch (ignore) {} }
  function removeStore(key) { try { window.localStorage.removeItem(key); } catch (ignore) {} }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) { node.className = className; }
    if (typeof text !== 'undefined') { node.appendChild(document.createTextNode(String(text))); }
    return node;
  }
  function clear(node, preserveSelection) {
    var playbackError = node === main && preserveSelection && playbackErrorBox && playbackErrorBox.parentNode === main ? playbackErrorBox : null;
    if (node === main) {
      if (!preserveSelection) { cancelSelection(); }
      var cleanup = screenCleanup; screenCleanup = [];
      cleanup.forEach(function (clean) { clean(); });
      episodeBrowser = null; finishSelectEdit(false); detailPlayback = null; pendingDetail = null; main.className = ''; main.style.minHeight = '';
    }
    while (node.firstChild) { node.removeChild(node.firstChild); }
    if (playbackError) { node.appendChild(playbackError); }
  }
  function button(text, action, className) {
    var node = el('button', className || '', text); node.type = 'button'; node.onclick = action; return node;
  }
  function field(label, input) {
    var node = el('div', 'field'), caption = el('label', '', label);
    input.id = 'tv-field-' + (++fieldId); caption.htmlFor = input.id;
    node.appendChild(caption); node.appendChild(input); return node;
  }
  function input(type, value, name) {
    var node = el('input'); node.type = type; node.value = value || ''; node.name = name; return node;
  }
  function check(label, checked) {
    var node = el('label', 'check'), control = input('checkbox', '', ''); control.checked = checked;
    node.appendChild(control); node.appendChild(document.createTextNode(label)); return { label: node, input: control };
  }
  function selectField(label, entries, selected) {
    var control = el('select'), i;
    for (i = 0; i < entries.length; i++) {
      var option = el('option', '', entries[i].label); option.value = entries[i].value;
      option.selected = String(entries[i].value) === String(selected); control.appendChild(option);
    }
    var wrapper = field(label, control), hint = el('span', 'select-hint', 'OK to change. Arrows to move.');
    hint.id = control.id + '-hint'; control.setAttribute('aria-describedby', hint.id); wrapper.appendChild(hint);
    control.setAttribute('aria-haspopup', 'dialog'); control.setAttribute('aria-expanded', 'false');
    control.onmousedown = function (event) { event.preventDefault(); control.focus(); openSelect(control); };
    control.onclick = function (event) { event.preventDefault(); openSelect(control); };
    return { label: wrapper, input: control };
  }
  function openSelect(control) {
    if (selectEdit) { return; }
    var popup = el('div', 'select-dialog'), box = el('div', 'panel'), choices = el('div', 'select-choices');
    var title = control.parentNode.querySelector('label').textContent, selected = null, i;
    popup.setAttribute('role', 'dialog'); popup.setAttribute('aria-modal', 'true'); popup.setAttribute('aria-label', title);
    box.appendChild(el('h2', '', title)); box.appendChild(el('p', 'muted', 'Arrows to choose. OK to confirm. Back to cancel.'));
    function addChoice(option) {
      var choice = button(option.textContent, function () { control.value = option.value; finishSelectEdit(false); });
      choice.setAttribute('aria-pressed', option.selected ? 'true' : 'false'); choices.appendChild(choice);
      if (option.selected) { selected = choice; }
    }
    for (i = 0; i < control.options.length; i++) { addChoice(control.options[i]); }
    box.appendChild(choices); popup.appendChild(box); document.body.appendChild(popup);
    selectEdit = { control: control, original: control.value, popup: popup, scroll: window.pageYOffset || 0 };
    control.setAttribute('data-tv-editing', 'true'); control.setAttribute('aria-expanded', 'true');
    focus(selected || choices.firstChild);
  }
  function finishSelectEdit(cancel) {
    if (!selectEdit) { return; }
    var edit = selectEdit; selectEdit = null;
    edit.control.removeAttribute('data-tv-editing'); edit.control.setAttribute('aria-expanded', 'false');
    edit.popup.parentNode.removeChild(edit.popup);
    focus(edit.control); window.scrollTo(0, edit.scroll);
    if (cancel) { edit.control.value = edit.original; }
    else if (edit.control.value !== edit.original) {
      var event = document.createEvent('HTMLEvents'); event.initEvent('change', true, false); edit.control.dispatchEvent(event);
    }
  }
  function showNotice(message) {
    notice.textContent = message; notice.hidden = false; clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () { notice.hidden = true; }, 6500);
  }
  function focus(node, preserveScroll) {
    // Background requests can finish while the exit confirmation is open.
    if (!node || (exitDialog && !exitDialog.contains(node)) || (selectEdit && !selectEdit.popup.contains(node)) || (!player.hidden && !player.contains(node))) { return; }
    if (preserveScroll) {
      var scroll = window.pageYOffset;
      node.focus({ preventScroll: true });
      // Older TV browsers ignore preventScroll.
      if (window.pageYOffset !== scroll) { window.scrollTo(0, scroll); }
      return;
    }
    node.focus();
    var rect = node.getBoundingClientRect();
    if (player.hidden && (rect.top < 20 || rect.bottom > window.innerHeight - 30)) {
      window.scrollBy(0, rect.top - window.innerHeight / 3);
    }
  }
  function focusMain() { focus(main.querySelector('button:not([disabled]), input, select, a') || main); }
  function errorBox(container, message, retry) {
    var box = el('div', 'error'); box.setAttribute('role', 'alert'); box.appendChild(el('p', '', message));
    if (retry) { box.appendChild(button('Try again', retry)); }
    container.appendChild(box); return box;
  }
  function quote(value) { return String(value || '').replace(/["\\\r\n]/g, ''); }
  function request(method, path, params, body, done, anonymous, target) {
    var xhr = new XMLHttpRequest(), complete = false, requestServer = target ? target.server : server, requestSession = target ? target.session : session;
    // Watch progress changes independently of these URLs. Older TV browsers
    // can reuse cached detail/Resume/NextUp responses even after a watched save.
    // A query nonce avoids that cache without adding CORS request headers.
    if (method === 'GET' && requestSession && !anonymous && /^\/(Users\/[^/]+\/Items(?:\/|$)|Shows\/)/.test(path)) {
      var freshParams = {}, key;
      for (key in params) { if (Object.prototype.hasOwnProperty.call(params, key)) { freshParams[key] = params[key]; } }
      freshParams._ = new Date().getTime() + '-' + (++progressRead); params = freshParams;
    }
    function finish(error, result) {
      if (complete) { return; } complete = true;
      // An expired token returns to sign-in, rather than leaving broken shelves.
      if (error && error.status === 401 && !anonymous && session === requestSession && server === requestServer) {
        forgetSession(); showLogin('Your session expired. Please sign in again.');
      }
      done(error, result);
    }
    try { xhr.open(method, C.apiUrl(requestServer, path, params), true); }
    catch (ignore) { setTimeout(function () { finish({ message: 'The server address is invalid or unsupported by this browser.' }); }, 0); return xhr; }
    // Allow live-tuner allocation to finish so cancellation can close its stream.
    xhr.timeout = path.indexOf('/PlaybackInfo') >= 0 ? (platform && !(body && body.AutoOpenLiveStream) ? 15000 : 90000) : 20000;
    var auth = 'MediaBrowser Client="' + (platform ? 'Moonfin TV' : 'Moonfin TV Browser') + '", Device="' + (platform ? 'Samsung TV' : 'TV Browser') + '", DeviceId="' + quote(deviceId) + '", Version="' + (platform ? '0.2.178' : '0.1.0') + '"';
    if (requestSession && !anonymous) { auth += ', Token="' + quote(requestSession.token) + '"'; }
    xhr.setRequestHeader('Authorization', auth);
    xhr.setRequestHeader('Accept', 'application/json');
    if (body !== null) { xhr.setRequestHeader('Content-Type', 'application/json'); }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4 || complete || xhr.status === 0) { return; }
      if (xhr.status < 200 || xhr.status >= 300) {
        var message = xhr.status === 401 ? 'Sign-in failed. Check your username and password.' :
          xhr.status === 403 ? 'This account does not have permission for this action.' :
          xhr.status === 404 ? 'This Jellyfin feature is unavailable on the server.' : 'The server could not complete the request (HTTP ' + xhr.status + ').';
        finish({ message: message, status: xhr.status }); return;
      }
      var result = null;
      try { result = xhr.responseText ? JSON.parse(xhr.responseText) : null; }
      catch (ignore) { finish({ message: 'The server returned a web page instead of Jellyfin data. Check the server address and sign-in proxy.' }); return; }
      finish(null, result);
    };
    xhr.onerror = function () { finish({ status: 0, message: 'Cannot reach the server. Check its address, network access and HTTPS certificate. A different server origin must allow browser connections (CORS).' }); };
    xhr.ontimeout = function () { finish({ status: 0, message: 'The server took too long to respond. Please try again.' }); };
    xhr.onabort = function () { complete = true; };
    xhr.send(body === null ? null : JSON.stringify(body));
    return xhr;
  }
  function sessionKey() { return 'moonfin.tv.session.' + server; }
  function stopPairing() {
    pairGeneration++; clearTimeout(pairTimer); pairTimer = null;
    if (pairRequest) { pairRequest.abort(); pairRequest = null; }
  }
  function forgetSession() {
    stopRemoteControl();
    stopPairing(); stopPlayback(false); removeStore(sessionKey()); session = null; libraries = []; positionSaves = Object.create(null);
    generation++; clear(nav); document.getElementById('account').textContent = '';
  }
  function acceptLogin(result, remember) {
    if (!result || !result.AccessToken || !result.User || !result.User.Id) {
      showLogin('The server did not return a valid Jellyfin login.'); return;
    }
    stopPairing(); session = { token: result.AccessToken, userId: result.User.Id, name: result.User.Name || 'Viewer' };
    if (remember) { writeStore(sessionKey(), JSON.stringify(session)); }
    else { removeStore(sessionKey()); }
    signedIn(result.User);
  }
  function stopRemoteControl() {
    var stop = remoteStop; remoteStop = null;
    // Local episode lookups can outlive suspension even without a socket.
    if (platform) { cancelSelection(); }
    if (stop) { stop(); }
  }
  function startRemoteControl() {
    stopRemoteControl();
    if (!platform || !session || !window.WebSocket || document.hidden) { return; }
    var target = { server: server, session: session }, stopped = false, socket = null;
    var retry = null, heartbeat = null, deadline = null, capsTimer = null, capsRequest = null, attempts = 0;
    function current() { return !stopped && session === target.session && server === target.server; }
    function disconnect() {
      clearInterval(heartbeat); clearTimeout(deadline); clearTimeout(capsTimer);
      if (capsRequest) { capsRequest.abort(); capsRequest = null; }
      if (socket) {
        var old = socket; socket = null;
        old.onopen = null; old.onclose = null; old.onerror = null; old.onmessage = null;
        try { old.close(); } catch (ignore) {}
      }
    }
    function lost() {
      disconnect(); clearTimeout(retry);
      if (current() && !document.hidden) { retry = setTimeout(connect, Math.min(30000, 1000 * Math.pow(2, Math.min(attempts++, 5)))); }
    }
    function capabilities() {
      if (!current() || !socket || socket.readyState !== 1) { return; }
      capsRequest = request('POST', '/Sessions/Capabilities/Full', null, {
        PlayableMediaTypes: ['Video'], SupportsMediaControl: true,
        SupportedCommands: ['DisplayMessage', 'GoHome', 'SetAudioStreamIndex', 'SetSubtitleStreamIndex']
      }, function (error) {
        capsRequest = null;
        if (error && current()) { capsTimer = setTimeout(capabilities, 5000); }
      }, false, target);
    }
    function connect() {
      if (!current() || document.hidden) { return; }
      var address = C.apiUrl(target.server, '/socket', { ApiKey: target.session.token, deviceId: deviceId }).replace(/^http/, 'ws');
      try { socket = new window.WebSocket(address); } catch (ignore) { lost(); return; }
      deadline = setTimeout(lost, 10000);
      socket.onopen = function () {
        if (!current()) { return; } clearTimeout(deadline); attempts = 0; capabilities();
        heartbeat = setInterval(function () {
          try { if (current() && socket && socket.readyState === 1) { socket.send(JSON.stringify({ MessageType: 'KeepAlive' })); } }
          catch (ignore) { lost(); }
        }, 30000);
      };
      socket.onclose = lost; socket.onerror = lost;
      socket.onmessage = function (event) {
        if (!current()) { return; }
        var message;
        try { message = JSON.parse(event.data); } catch (ignore) { return; }
        if (message && typeof message === 'object') { remoteCommand(message); }
      };
    }
    remoteStop = function () { stopped = true; clearTimeout(retry); disconnect(); };
    connect();
  }
  function pendingCastOptions() {
    // Until the series confirms the queue, keep the proposed track change
    // separate from the PlayNow that may turn out to be a fresh cast.
    return pendingSelection && (pendingSelection.change || pendingSelection.cast);
  }
  function pendingTrackChange(includeProposal) {
    var cast = includeProposal ? pendingCastOptions() : pendingSelection && pendingSelection.cast;
    // A locally resumed title has no cast queue. A fresh cast owns a new one.
    return cast && cast.trackChange && playbackItem && pendingSelection.id === playbackItem.Id &&
      cast.queue === playerOptions.queue && cast;
  }
  function restorePendingSkip(change) {
    // A skip received during the lookup still belongs to the queue if the
    // track change fails or its stream finishes first.
    if (!episodeFlow || episodeFlow.options.queue !== change.queue ||
        episodeFlow.options.pendingSkip === change.pendingSkip) { return; }
    episodeFlow.options.pendingSkip = change.pendingSkip;
    if (change.queue) { episodeFlow.request.loadSkip(change.pendingSkip); }
  }
  function setPendingPaused(options, paused) {
    var target = options.pendingSkip || options;
    target.startPaused = paused;
    // Play changes the destination's state, but keeps the resume point chosen by Pause.
    if (paused && (options.pendingSkip || options.skippedId)) { target.resume = true; }
  }
  function pendingCommand(options, command, data) {
    var target = options.pendingSkip || options;
    if (command === 'pause' || command === 'playpause' || command === 'play' || command === 'unpause') {
      var paused = command === 'playpause' ? !target.startPaused : command === 'pause';
      setPendingPaused(options, paused);
      return true;
    } else if (command === 'seek') {
      var position = Number(data.SeekPositionTicks);
      if (isFinite(position) && position >= 0) { target.position = position / 10000000; target.seekOffset = 0; }
    } else if (command === 'rewind' || command === 'fastforward') {
      target.seekOffset = (target.seekOffset || 0) + (command === 'rewind' ? -30 : 30);
    }
  }
  function applyCastCommand(options, command, data) {
    if (command === 'nexttrack' || command === 'previoustrack') {
      requestSkip(options, command === 'previoustrack', !!options.startPaused);
      return;
    }
    var incoming = options.pendingSkip || options;
    if (pendingCommand(options, command, data)) {
      options.startPaused = incoming.startPaused;
      return true;
    }
  }
  function pendingCastCommand(command, data) {
    var cast = pendingCastOptions();
    // Resolve relative commands against each possible queue's own index.
    if (pendingSelection.change) { applyCastCommand(pendingSelection.cast, command, data); }
    if (pendingSelection.alternate) { applyCastCommand(pendingSelection.alternate, command, data); }
    if (applyCastCommand(cast, command, data) && playbackItem && cast.startPaused !== playbackPaused()) {
      setLocalPaused(cast.startPaused);
    }
    // The original decoder can finish preparing before the track lookup.
    // Keep Play on the destination, or on this stream if the skip is canceled.
    if (cast.pendingSkip && pendingTrackChange(true) && !playbackStarted && !playbackPaused()) {
      pendingSelection.deferredPlay = playbackItem;
      holdSkippedStartup();
    }
    updatePlayButton();
  }
  function rememberRemoteSeek(cast, ticks) {
    rememberPositions(cast ? pendingSelection.id : playbackItem.Id,
      cast || { mediaSourceId: playerOptions.mediaSourceId }, null, ticks);
    // A prefetched skip can already own the player while the phone
    // still shows the outgoing title. Keep its original poll deadline.
    var skipped = !cast && playerOptions.skippedId && recentStops[playerOptions.skippedId];
    if (skipped && ticks > 0 && !skipped.positions[ticks]) {
      skipped.positions[ticks] = { expires: skipped.expires };
    }
  }
  function deferQueueSeek(command, data) {
    // The proposed queue owns the seek if it wins. Keep the outgoing
    // decoder untouched until we know whether the current queue survives.
    pendingCommand(pendingQueueCheck.options, command, data);
    if (!pendingSelection && episodeFlow && episodeFlow.options.pendingSkip) {
      pendingCommand(episodeFlow.options, command, data);
    } else if (!pendingSelection && episodeFlow && playbackItem) {
      // A later Next can create a pending skip before validation finishes.
      // Keep earlier seeks on the current title, outside the skip's commands.
      pendingCommand(pendingQueueCheck.currentSeek, command, data);
    } else {
      pendingQueueCheck.deferred.push({ MessageType: 'Playstate',
        Data: { Command: command, SeekPositionTicks: data && data.SeekPositionTicks } });
    }
  }
  function inheritTracks(options, tracks, pending) {
    // An edit to an incoming cast is part of its initial selection. Only
    // changes to a running stream have working tracks to roll back to.
    if (!pending || tracks.trackChange) {
      var edits = pending && tracks.trackChange;
      options.trackChange = {
        audio: typeof options.audio === 'number' || !!(edits && edits.audio),
        subtitle: typeof options.subtitle === 'number' || !!(edits && edits.subtitle)
      };
    }
    options.queue = tracks.queue;
    if (tracks.mediaSourceId) { options.mediaSourceId = tracks.mediaSourceId; }
    if (options.audio === undefined && tracks.audio !== undefined) { options.audio = tracks.audio; }
    if (options.subtitle === undefined && tracks.subtitle !== undefined) { options.subtitle = tracks.subtitle; }
    if (tracks.pendingSkip) {
      // The decoder can be paused while Play is waiting for the destination.
      // If the skip is canceled, the current title inherits that last command.
      options.pendingSkip = tracks.pendingSkip;
      options.startPaused = tracks.pendingSkip.startPaused;
    } else { options.startPaused = pending ? tracks.startPaused : playbackPaused(); }
    if (pending && tracks.skippedId) {
      options.skippedId = tracks.skippedId; options.skipOrigin = tracks.skipOrigin; options.resume = tracks.resume;
    }
    // Use the pending handoff's seek or read the active clock after lookup.
    if (pending && typeof tracks.position === 'number') { options.position = tracks.position; }
    else { delete options.position; }
    if (pending && typeof tracks.seekOffset === 'number') { options.seekOffset = tracks.seekOffset; }
  }
  function changeRemoteTrack(name, args) {
    // A track command edits an existing selection. It never starts a title
    // or supplies a position, even if the phone missed several polls.
    if (!args || !/^-?\d+$/.test(String(args.Index))) { return; }
    var index = Number(args.Index);
    if (!isFinite(index) || index < (name === 'audio' ? 0 : -1)) { return; }
    var pending = pendingCastOptions();
    var id = pending ? pendingSelection.id : playbackItem && playbackItem.Id;
    if (!id || (args.ItemId && args.ItemId !== id)) { return; }
    var sourceId = pending ? pending.mediaSourceId : (playback && playback.source.Id) || playerOptions.mediaSourceId;
    if (pending && !sourceId && args.MediaSourceId) {
      // A source-free recast may resolve to a different cut. Keep each
      // edit scoped to its source until the lookup confirms the version.
      var edits = pendingSelection.trackEdits || (pendingSelection.trackEdits = {});
      var bySource = edits[name] || (edits[name] = Object.create(null));
      bySource[String(args.MediaSourceId).toLowerCase()] = index;
      return;
    }
    if (args.MediaSourceId && !sameSourceId(args.MediaSourceId, sourceId)) { return; }
    if (pending) {
      if (pendingSelection.trackEdits) { delete pendingSelection.trackEdits[name]; }
      if (pending.trackChange) { pending.trackChange[name] = true; }
      pending[name] = index;
      return;
    }
    if (pendingSelection || pendingQueueCheck || (episodeFlow && episodeFlow.finished) ||
        (playback || playerOptions)[name] === index) { return; }
    var change = {};
    change[name] = index;
    inheritTracks(change, playerOptions, false);
    playSelection(id, change);
  }
  function remoteCommand(message) {
    var data = message.Data || {}, command, position;
    if (message.MessageType === 'Play') {
      command = String(data.PlayCommand || 'PlayNow').toLowerCase();
      if (command !== 'playnow' || !Array.isArray(data.ItemIds) || !data.ItemIds.length) { return; }
      var index = Math.max(0, Math.floor(Number(data.StartIndex) || 0)), id = data.ItemIds[index], options = {};
      if (typeof id !== 'string' || !id) { return; }
      if (!data.ItemIds.every(function (itemId) { return typeof itemId === 'string' && !!itemId; })) { return; }
      options.queue = { ids: data.ItemIds.slice(), index: index, selections: [] };
      if (data.StartPositionTicks != null && isFinite(Number(data.StartPositionTicks))) { options.position = Math.max(0, Number(data.StartPositionTicks) / 10000000); }
      if (typeof data.AudioStreamIndex === 'number') { options.audio = data.AudioStreamIndex; }
      if (typeof data.SubtitleStreamIndex === 'number') { options.subtitle = data.SubtitleStreamIndex; }
      if (typeof data.MediaSourceId === 'string') { options.mediaSourceId = data.MediaSourceId; }
      // Older phones can hand off a single track without sending a source ID.
      // Only a change from the current track should inherit the existing cast.
      var singleTrack = (typeof options.audio === 'number') !== (typeof options.subtitle === 'number');
      var pendingTracks = pendingSelection && pendingSelection.id === id && pendingCastOptions();
      if (pendingTracks && pendingSelection.origin != null && pendingSelection.origin !== playbackItem) {
        pendingTracks = null;
      }
      var trackRequest = singleTrack && typeof options.position === 'number' && !options.mediaSourceId;
      var ticks = Number(data.StartPositionTicks);
      var tracks = pendingTracks || (playbackItem && playbackItem.Id === id && playerOptions);
      // A phone can still echo the outgoing stream's position for two polls
      // after Next or Stop. Keep this guard throughout Up next as well.
      var now = playbackClock(), stopped = recentStops[id];
      var prior = stopped && stopped.positions[ticks];
      if (trackRequest && !tracks && index === 0 && stopped) {
        var expiry = ticks === 0 ? stopped.expires : prior && prior.expires;
        if (expiry && (now < expiry || (episodeFlow && episodeFlow.finished && episodeFlow.item.Id === id))) {
          // Only a single title or Jellyfin's full episode tail can be a
          // delayed track command. A different queue is a new cast.
          if (data.ItemIds.length > 1) { playSelection(id, options, null, { stale: true }); }
          return;
        }
      }
      var currentTracks = pendingTracks || playback || tracks;
      var changed = currentTracks && (typeof options.audio === 'number' ?
        options.audio !== currentTracks.audio : options.subtitle !== currentTracks.subtitle);
      // Jellyfin can append later episodes to the mini-player's single-item PlayNow.
      var mayExpand = index === 0 && (pendingTracks || (playbackItem && playbackItem.Id === id && playbackItem.Type === 'Episode'));
      var trackCommand = trackRequest && tracks && (data.ItemIds.length === 1 || mayExpand);
      var outgoing = pendingSelection && pendingSelection.cast && !pendingTracks;
      var echoedPosition = trackCommand && playbackStarted && playbackItem.Id === id &&
        (ticks === playback.reportedTicks || reportedPositions(playback, now)[ticks] > now);
      // Track indexes belong to a cut. A position reported by the outgoing
      // stream can identify a late selection even when the title ID matches.
      if (echoedPosition && pendingTracks && pendingTracks.mediaSourceId &&
          !sameSourceId(pendingTracks.mediaSourceId, playback.source.Id)) { return; }
      // The phone can echo the previous stream after a track change. Across
      // cuts, wait for the new stream to report the position and reject
      // indexes known to belong only to the outgoing cut.
      if (trackCommand && prior && prior.expires > now && prior.sourceId) {
        var targetSource = pendingTracks ? pendingTracks.mediaSourceId : (playback ? playback.source.Id : tracks.mediaSourceId);
        if (sameSourceId(prior.sourceId, targetSource)) {
          echoedPosition = true;
        } else if (targetSource) {
          if (!echoedPosition) { return; }
          var type = typeof options.audio === 'number' ? 'Audio' : 'Subtitle';
          var streamIndex = type === 'Audio' ? options.audio : options.subtitle;
          if (findTrack(prior.source || mediaSourceById(playbackItem, prior.sourceId), type, streamIndex) &&
              !findTrack(mediaSourceById(playbackItem, targetSource), type, streamIndex) &&
              !findTrack(playback.source, type, streamIndex)) { return; }
        }
      }
      // A different track alone does not identify a mini-player command.
      // Accept reported positions, startup seeks and ordinary phone poll lag.
      if (trackCommand && !echoedPosition && (changed || outgoing || data.ItemIds.length > 1 || (pendingTracks && tracks.trackChange))) {
        var idle = options.position === 0 && (pendingTracks || !playbackStarted || now < playback.idlePositionUntil);
        // A paused clock cannot advance between polls. During a skip the
        // phone can still be reporting the outgoing title's moving clock.
        var paused = playbackStarted && playbackPaused() && !tracks.pendingSkip;
        var nearClock = playbackStarted && playbackItem.Id === id &&
          Math.abs(options.position - playbackPosition()) <= (paused && data.ItemIds.length === 1 ? 0.1 : trackEchoWindow / 1000);
        var lookupStart = pendingTracks && pendingSelection.initialPosition;
        // An unknown resume point cannot establish a position match. A
        // possible series expansion still needs the full queue check below.
        trackCommand = idle || nearClock || options.position === seekPosition ||
          (pendingTracks && (lookupStart === options.position ||
            (lookupStart == null && !tracks.trackChange && data.ItemIds.length > 1))) ||
          ((!playbackStarted || pendingTracks) && options.position === tracks.position);
      }
      // The phone may still show the outgoing title during a handoff. Only
      // ignore its track echo. A distinct position or queue replaces the cast.
      if (trackCommand && outgoing) {
        if (data.ItemIds.length > 1) { playSelection(id, options, null, { stale: true }); }
        return;
      }
      // The phone can also send a new queue at the exact current position.
      // Check every appended episode before inheriting any playback state.
      var validating = pendingTracks && pendingSelection.change;
      if (trackCommand && (data.ItemIds.length > 1 || validating)) {
        var change = typeof options.audio === 'number' ? { audio: options.audio } : { subtitle: options.subtitle };
        inheritTracks(change, tracks, pendingTracks);
        // The first command might itself be a replacement cast. Preserve its
        // queue and apply the latest track to both possible interpretations.
        var alternate = null;
        if (validating) {
          var candidate = pendingSelection.cast;
          var name = typeof options.audio === 'number' ? 'audio' : 'subtitle';
          candidate[name] = options[name];
          if (pendingSelection.alternate) { pendingSelection.alternate[name] = options[name]; }
          if (data.ItemIds.length === 1 || (candidate.queue.ids.length === data.ItemIds.length &&
              candidate.queue.ids.every(function (key, i) { return key === data.ItemIds[i]; }))) {
            options = candidate;
            alternate = pendingSelection.alternate;
          } else { alternate = candidate; }
        }
        var active = change.trackChange && playbackItem && playbackItem.Id === id && change.queue === playerOptions.queue;
        // Resync reopens the decoder with the same item object. Completion
        // clears that object and a new cast supplies a different one.
        playSelection(id, options, null, {
          change: change, alternate: alternate, origin: active ? playbackItem : null, repeated: !pendingTracks && !changed,
          initialPosition: pendingTracks ? pendingSelection.initialPosition : options.position
        });
        return;
      }
      // The mini-player echoes a reported position, sometimes from just before
      // Pause. A new handoff can name the same track at another time.
      if (trackCommand && !changed) {
        // The phone can still show an idle zero until its first poll after
        // the TV reports playback. Later zeroes can be genuine restarts.
        var starting = pendingTracks || !playbackStarted;
        // A seek updates the pending position before the phone sees it.
        var atStart = starting && (options.position === 0 || options.position === tracks.position ||
          (pendingTracks && options.position === pendingSelection.initialPosition));
        if (!starting && options.position === 0 && now < playback.idlePositionUntil) { return; }
        if (atStart || (echoedPosition && (!pendingTracks || pendingTracks.trackChange))) { return; }
        if (options.subtitle === -1 && (echoedPosition || (starting && tracks.trackChange))) { return; }
      }
      if (trackCommand && changed) { inheritTracks(options, tracks, pendingTracks); }
      playSelection(id, options); return;
    }
    if (message.MessageType === 'Playstate') {
      command = String(data.Command || '').toLowerCase();
      if (command === 'stop') { stopSelectionPlayback(); return; }
      var skipping = command === 'nexttrack' || command === 'previoustrack';
      if (pendingQueueCheck) {
        if (command === 'seek' || command === 'rewind' || command === 'fastforward') {
          deferQueueSeek(command, data); return;
        }
        // Apply controls to the proposed queue and preserve their order
        // on the current queue in case the proposal is a stale command.
        applyCastCommand(pendingQueueCheck.options, command, data);
        // The active queue can record Next immediately. applySkip waits for
        // validation, so Pause can retain the destination's resume point
        // even if Play arrives before we know which queue wins.
        if (skipping) {
          if (episodeFlow && !pendingSelection) { skipEpisode(command === 'previoustrack'); }
          else { pendingQueueCheck.deferred.push(message); }
          return;
        }
      }
      // Commands after Play belong to the incoming title while it is being looked up.
      var pendingCast = pendingCastOptions();
      // The phone updates its position before the TV reports the seek. During
      // Next it can still send track changes for the outgoing title at that time.
      if (command === 'seek' && (pendingCast || playbackItem)) {
        position = Number(data.SeekPositionTicks);
        if (isFinite(position) && position >= 0) { rememberRemoteSeek(pendingCast, position); }
      }
      if (pendingCast) { pendingCastCommand(command, data); return; }
      if (player.hidden) {
        // A local card can receive a skip before its neighbors are known.
        if (pendingSelection) { applyCastCommand(pendingSelection.options, command, data); }
        return;
      }
      if (!skipping && episodeFlow && episodeFlow.options.pendingSkip) {
        var skip = episodeFlow.options.pendingSkip;
        // Pause silences the outgoing title. Play and seeks belong only to the destination.
        if (pendingCommand(episodeFlow.options, command, data) && skip.startPaused &&
            !episodeFlow.finished && !playbackPaused()) {
          pauseVideo();
        }
        updatePlayButton();
        return;
      }
      if (command === 'pause') { pauseVideo(); }
      else if (command === 'unpause' || command === 'play') { playVideo(); }
      else if (command === 'playpause') { togglePlay(); }
      else if (command === 'seek' && isFinite(position) && position >= 0) { seekTo(position / 10000000); }
      else if (skipping) { skipEpisode(command === 'previoustrack'); }
      else if (command === 'rewind' || command === 'fastforward') { seek(command === 'rewind' ? -30 : 30); }
      sendReport('Progress'); return;
    }
    if (message.MessageType === 'GeneralCommand') {
      command = String(data.Name || '').toLowerCase();
      if (command === 'displaymessage') { showNotice(String(data.Arguments && data.Arguments.Text || '')); }
      else if (command === 'gohome') { closeExitDialog(); stopPlayback(false); navigate({ name: 'home' }); }
      else if (command === 'setaudiostreamindex') { changeRemoteTrack('audio', data.Arguments); }
      else if (command === 'setsubtitlestreamindex') { changeRemoteTrack('subtitle', data.Arguments); }
    }
  }
  function signedIn(user) {
    // A saved session can reach Home in one frame. Keep the wordmark
    // visible briefly while the shelves load, without delaying requests.
    if (startup) { setTimeout(dismissStartup, Math.max(0, startupTime + 600 - new Date().getTime())); }
    session.audioLanguage = user.Configuration && user.Configuration.AudioLanguagePreference;
    recentStops = Object.create(null);
    generation++; routes = [{ name: 'home' }]; routeIndex = 0; route = routes[0];
    try { window.history.replaceState({ moonfinTv: true, route: route, index: 0 }, '', window.location.href.split('#')[0] + '#home'); } catch (ignore) {}
    renderNav(); renderRoute();
    startRemoteControl();
    var token = session.token;
    request('GET', '/Users/' + encodeURIComponent(session.userId) + '/Views', null, null, function (error, data) {
      if (!session || session.token !== token) { return; }
      if (!error) { libraries = (data && data.Items || []).filter(function (item) { return item.CollectionType === 'movies' || item.CollectionType === 'tvshows' || !item.CollectionType; }); renderNav(); }
      else { showNotice('Library shortcuts could not load. Home and search are still available.'); }
    });
  }
  function renderNav() {
    clear(nav);
    if (!session) { return; }
    nav.appendChild(button('Home', function () { navigate({ name: 'home' }); }));
    nav.appendChild(button('Search', function () { navigate({ name: 'search', term: '', page: 0 }); }));
    libraries.forEach(function (library) {
      nav.appendChild(button(library.Name, function () { navigate({ name: 'library', id: library.Id, title: library.Name, page: 0 }); }));
    });
    if (installed) { installed.renderNavigation(nav); }
    nav.appendChild(button('Sign out', function () {
      request('POST', '/Sessions/Logout', null, null, function () {});
      forgetSession(); showLogin();
    }));
    document.getElementById('account').textContent = session.name;
    markNavigation();
  }
  function markNavigation() {
    var names = { home: 'Home', search: 'Search', live: 'Live TV', settings: 'Settings' }, section = route, i;
    if (!names[section.name] && section.name !== 'library') {
      for (i = routeIndex; i >= 0; i--) { if (names[routes[i].name] || routes[i].name === 'library') { section = routes[i]; break; } }
    }
    var title = names[section.name] || section.title, nodes = nav.querySelectorAll('button');
    for (i = 0; i < nodes.length; i++) {
      if (nodes[i].textContent === title) { nodes[i].setAttribute('aria-current', 'page'); }
      else { nodes[i].removeAttribute('aria-current'); }
    }
  }
  function showConnect(message) {
    dismissStartup();
    if (installed) { installed.cancelDiscovery(); }
    stopPairing(); generation++; clear(main); clear(nav);
    var wrap = el('div', 'welcome');
    wrap.setAttribute('data-tv-root', 'true');
    wrap.appendChild(el('p', 'eyebrow', 'MADE FOR THE BIG SCREEN'));
    wrap.appendChild(el('h1', '', 'Your library. Your remote.'));
    wrap.appendChild(el('p', 'muted', platform ? 'Connect your Jellyfin library to this TV.' : 'A lightweight way to watch your Jellyfin library, right in your TV browser.'));
    var form = el('form', 'panel'), address = input('url', server, 'server');
    address.placeholder = 'https://your-jellyfin-server'; address.autocomplete = 'url'; address.required = true;
    form.appendChild(field('Jellyfin server address', address));
    form.appendChild(el('p', 'muted', 'Use the server address, not a movie page or a Moonfin screen.'));
    if (message) { errorBox(form, message); }
    var submit = button('Connect to library', null, 'primary'); submit.type = 'submit';
    form.appendChild(submit); wrap.appendChild(form); main.appendChild(wrap);
    if (installed) { installed.serverControls(wrap, function (address) { connectAddress(address); }); }
    function connectAddress(value) {
      address.value = value; connect();
    }
    function connect() {
      if (installed) { installed.cancelDiscovery(); }
      try { server = C.normalizeServer(address.value); }
      catch (error) { showConnect(error.message); return; }
      if (window.location.protocol === 'https:' && server.indexOf('http:') === 0) {
        showConnect('This page uses HTTPS. Use an HTTPS server address so the browser can connect.'); return;
      }
      submit.disabled = true; var current = generation;
      request('GET', '/System/Info/Public', null, null, function (error, info) {
        if (current !== generation) { return; }
        if (error || !info || !info.Id) { showConnect(error ? error.message : 'This address is not a Jellyfin server.'); return; }
        writeStore('moonfin.tv.server', server); restoreLogin();
      }, true);
    }
    form.onsubmit = function (event) { event.preventDefault(); connect(); };
    if (installed) { address.addEventListener('input', installed.cancelDiscovery); }
    focus(address);
  }
  function restoreLogin() {
    var saved;
    try { saved = JSON.parse(readStore(sessionKey()) || 'null'); } catch (ignore) {}
    if (!saved || !saved.token || !saved.userId) { showLogin(); return; }
    session = saved;
    request('GET', '/Users/Me', null, null, function (error, user) {
      if (error || !user || user.Id !== saved.userId) { forgetSession(); showLogin(error && error.status !== 401 ? error.message : 'Please sign in again.'); return; }
      session.name = user.Name; signedIn(user);
    });
  }
  function showLogin(message) {
    dismissStartup();
    stopPairing(); generation++; clear(main); clear(nav);
    var wrap = el('div', 'welcome'); wrap.appendChild(el('p', 'eyebrow', 'WELCOME TO YOUR LIBRARY'));
    wrap.setAttribute('data-tv-root', 'true');
    wrap.appendChild(el('h1', '', 'Make yourself at home.'));
    wrap.appendChild(el('p', 'muted', server));
    if (message) { errorBox(wrap, message); }
    var box = el('div', 'panel'), remember = check('Remember me on this TV', true);
    box.appendChild(remember.label);
    var actions = el('div', 'actions');
    actions.appendChild(button('Sign in with your phone', function () { showPairing(remember.input.checked); }, 'primary'));
    actions.appendChild(button('Use a password', function () { showPassword(remember.input.checked); }));
    if (!config.forcedServerUrl) { actions.appendChild(button('Change server', function () { showConnect(); })); }
    box.appendChild(actions); box.appendChild(el('p', 'muted', 'Phone sign-in uses Jellyfin Quick Connect. Your password stays off the TV.'));
    wrap.appendChild(box); main.appendChild(wrap); focusMain();
  }
  function showPassword(remember, message) {
    stopPairing(); generation++; clear(main);
    var wrap = el('div', 'welcome'), form = el('form', 'panel'); wrap.appendChild(el('h1', '', 'Sign in to Jellyfin'));
    var username = input('text', '', 'username'), password = input('password', '', 'password');
    username.autocomplete = 'username'; username.required = true; password.autocomplete = 'current-password';
    form.appendChild(field('Username', username)); form.appendChild(field('Password', password));
    if (message) { errorBox(form, message); }
    var submit = button('Sign in', null, 'primary'); submit.type = 'submit'; form.appendChild(submit);
    form.appendChild(button('Back', function () { showLogin(); }));
    function signIn() {
      if (!username.value) { focus(username); return; } submit.disabled = true; var current = generation;
      request('POST', '/Users/AuthenticateByName', null, { Username: username.value, Pw: password.value }, function (error, result) {
        password.value = '';
        if (current !== generation) { return; }
        if (error) { showPassword(remember, error.message); return; }
        acceptLogin(result, remember);
      }, true);
    }
    form.onsubmit = function (event) { event.preventDefault(); signIn(); };
    wrap.appendChild(form); main.appendChild(wrap); focus(username);
  }
  function showPairing(remember) {
    stopPairing(); var currentPair = pairGeneration; generation++; clear(main);
    var wrap = el('div', 'welcome'); wrap.appendChild(el('h1', '', 'Sign in from your phone'));
    var box = el('div', 'panel'); box.appendChild(el('p', '', 'Sign in to this Jellyfin server on your phone. Open your profile settings, choose Quick Connect, then enter this code.'));
    box.appendChild(el('p', 'muted', server));
    var code = el('span', 'pair-code', '…'); code.setAttribute('aria-label', 'Quick Connect code'); box.appendChild(code);
    var status = el('p', 'muted', 'Requesting a sign-in code…'); box.appendChild(status);
    box.appendChild(button('Cancel', function () { showLogin(); })); wrap.appendChild(box); main.appendChild(wrap); focusMain();
    pairRequest = request('POST', '/QuickConnect/Initiate', null, null, function (error, result) {
      if (currentPair !== pairGeneration) { return; }
      if (error || !result || !result.Secret || !result.Code) {
        showLogin('Phone sign-in is unavailable. Enable Quick Connect in Jellyfin, or use a password.'); return;
      }
      code.textContent = result.Code; status.textContent = 'Waiting for approval…'; pairExpires = new Date().getTime() + 300000;
      function poll() {
        if (currentPair !== pairGeneration) { return; }
        if (new Date().getTime() > pairExpires) { showLogin('That code expired. Choose phone sign-in to get a new one.'); return; }
        pairRequest = request('GET', '/QuickConnect/Connect', { Secret: result.Secret }, null, function (pollError, state) {
          if (currentPair !== pairGeneration) { return; }
          if (!pollError && state && state.Authenticated) {
            status.textContent = 'Signing in…';
            pairRequest = request('POST', '/Users/AuthenticateWithQuickConnect', null, { Secret: result.Secret }, function (authError, auth) {
              if (currentPair !== pairGeneration) { return; }
              if (authError) { showLogin(authError.message); } else { acceptLogin(auth, remember); }
            }, true);
          } else if (pollError && (pollError.status === 404 || pollError.status === 401)) {
            showLogin('That code expired. Choose phone sign-in to try again.');
          } else {
            status.textContent = pollError ? 'Connection interrupted. Retrying…' : 'Waiting for approval…';
            pairTimer = setTimeout(poll, 4000);
          }
        }, true);
      }
      pairTimer = setTimeout(poll, 2500);
    }, true);
  }
  function routeKey(value) { return value.name + ':' + (value.id || '') + ':' + (value.tab || '') + ':' + (value.seasonId || '') + ':' + (value.term || '') + ':' + (value.page || 0); }
  function focusShelf(node) {
    while (node && node !== main) {
      if (node.getAttribute && node.getAttribute('data-shelf')) { return node.getAttribute('data-shelf'); }
      node = node.parentNode;
    }
    return '';
  }
  function saveScreenFocus() {
    var focused = document.activeElement;
    var focusedGrid = focused && focused.parentNode;
    screenFocus[routeKey(route)] = { key: focused && focused.getAttribute('data-focus-key'), shelf: focusShelf(focused), scroll: window.pageYOffset || 0,
      loaded: focusedGrid && (' ' + focusedGrid.className + ' ').indexOf(' cards ') >= 0 ? focusedGrid.children.length : 0 };
  }
  function navigate(next, replace, selection) {
    if (!session) { return; }
    stopPairing();
    saveScreenFocus();
    if (replace) { routes[routeIndex] = next; } else { routes = routes.slice(0, routeIndex + 1); routes.push(next); routeIndex++; }
    route = next;
    // Resolve against the actual entry URL: the installed page has a <base>
    // for assets, which must not move navigation/reloads into client/.
    try { window.history[replace ? 'replaceState' : 'pushState']({ moonfinTv: true, route: next, index: routeIndex }, '', window.location.href.split('#')[0] + '#' + next.name + (next.id ? '/' + encodeURIComponent(next.id) : '')); } catch (ignore) {}
    renderRoute(false, selection);
  }
  function closeExitDialog() {
    if (!exitDialog) { return; }
    exitDialog.parentNode.removeChild(exitDialog); exitDialog = null;
    focus(exitFocus && exitFocus.getClientRects().length ? exitFocus : main);
  }
  function showExitDialog() {
    if (!platform || exitDialog) { return; }
    exitFocus = document.activeElement;
    exitDialog = el('section', 'exit-dialog'); exitDialog.setAttribute('role', 'dialog');
    exitDialog.setAttribute('aria-modal', 'true'); exitDialog.setAttribute('aria-labelledby', 'tv-exit-title');
    var box = el('div', 'panel'), title = el('h2', '', 'Exit Moonfin?'); title.id = 'tv-exit-title';
    box.appendChild(title);
    var actions = el('div', 'actions'), cancel = button('Keep watching', closeExitDialog, 'primary');
    actions.appendChild(cancel);
    actions.appendChild(button('Exit Moonfin', function () {
      if (!platform.exit()) { closeExitDialog(); showNotice('Could not exit. Hold the remote Back button to close Moonfin.'); }
    }));
    box.appendChild(actions); exitDialog.appendChild(box); document.body.appendChild(exitDialog); focus(cancel);
  }
  function back() {
    if (!player.hidden) { stopSelectionPlayback(); return; }
    cancelSelection();
    if (!session) {
      if (platform && main.querySelector('[data-tv-root]')) { showExitDialog(); }
      else if (server) { showLogin(); } else { showConnect(); }
      return;
    }
    if (routeIndex > 0) {
      if (window.history && window.history.state && window.history.state.moonfinTv) { window.history.back(); }
      else { route = routes[--routeIndex]; renderRoute(); }
    } else if (platform) { showExitDialog(); }
    else { focus(nav.querySelector('button')); }
  }
  window.addEventListener('popstate', function (event) {
    if (!player.hidden) { stopPlayback(false); }
    if (!session) { return; }
    if (event.state && event.state.moonfinTv) {
      routeIndex = event.state.index; route = event.state.route; renderRoute();
    } else { routeIndex = 0; route = { name: 'home' }; renderRoute(); }
  });
  document.getElementById('brand').onclick = function (event) { event.preventDefault(); if (session) { navigate({ name: 'home' }); } };
  function renderRoute(preserveSelection, selection) {
    if (!preserveSelection && !selection) { cancelSelection(); }
    finishSelectEdit(true);
    clearPlaybackError();
    // Back can restore another season filter. Rebuild the grid but retain
    // version and track choices until the viewer leaves this series.
    var sameSeries = route.name === 'detail' && episodeBrowser && route.seriesId === episodeBrowser.seriesId;
    if (sameSeries && route.seasonId === episodeBrowser.selected) { renderDetail(route.id, episodeBrowser, selection); return; }
    if (!sameSeries) { episodeSources = Object.create(null); }
    generation++; clear(main, true); window.scrollTo(0, 0); focus(main);
    main.className = 'screen-' + route.name;
    markNavigation();
    if (installed && installed.renderRoute(route)) { return; }
    if (route.name === 'home') { renderHome(); }
    else if (route.name === 'detail') { renderDetail(route.id, null, selection); }
    else if (route.name === 'episodes') { renderEpisodes(); }
    else if (route.name === 'search') { renderSearch(); }
    else { renderLibrary(); }
  }
  function restoreFocus() {
    var saved = screenFocus[routeKey(route)], nodes = main.querySelectorAll('[data-focus-key]'), i;
    if (saved && saved.key) {
      for (i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute('data-focus-key') === saved.key && (!saved.shelf || focusShelf(nodes[i]) === saved.shelf) && nodes[i].getClientRects().length) {
          focus(nodes[i]);
          // A shelf above this card may have changed height while the title was open.
          var rect = nodes[i].getBoundingClientRect(), offset = window.pageYOffset - saved.scroll;
          // Scroll offsets can be rounded to whole pixels while card edges are fractional.
          if (document.activeElement === nodes[i] && rect.top + offset > -1 && rect.bottom + offset < window.innerHeight + 1) {
            window.scrollTo(0, saved.scroll);
          }
          return;
        }
      }
    }
    if (document.activeElement === document.body || document.activeElement === main) { focusMain(); }
  }
  function heading(title, description) {
    main.appendChild(el('p', 'eyebrow', 'YOUR PERSONAL CINEMA')); main.appendChild(el('h1', '', title));
    if (description) { main.appendChild(el('p', 'muted', description)); }
  }
  function poster(item) {
    var wrap = el('span', 'poster'); wrap.appendChild(el('span', 'poster-placeholder', item.Type === 'Episode' ? 'TV' : item.Type === 'Season' ? 'S' : 'M'));
    wrap.setAttribute('data-item-id', item.Id);
    var imageId = item.Id, tag = item.ImageTags && item.ImageTags.Primary;
    if (!tag && item.SeriesPrimaryImageTag) { imageId = item.SeriesId; tag = item.SeriesPrimaryImageTag; }
    if (!tag && item.Type === 'Season' && item.SeriesId) { imageId = item.SeriesId; }
    if (tag || (item.Type === 'Season' && item.SeriesId)) {
      var image = el('img'); image.alt = ''; image.width = 220; image.height = 330;
      image.src = C.apiUrl(server, '/Items/' + encodeURIComponent(imageId) + '/Images/Primary', { maxWidth: 220, quality: 80, tag: tag, ApiKey: session.token });
      image.onerror = function () { if (image.parentNode) { image.parentNode.removeChild(image); } }; wrap.appendChild(image);
    }
    posterProgress(wrap, item);
    return wrap;
  }
  function posterProgress(wrap, item) {
    var markers = wrap.querySelectorAll('.progress, .watched-badge'), i, data = item.UserData || {};
    for (i = 0; i < markers.length; i++) { wrap.removeChild(markers[i]); }
    var percentage = data.PlayedPercentage;
    if (item.Type !== 'Series' && item.Type !== 'Season' && typeof data.PlaybackPositionTicks === 'number' && item.RunTimeTicks) { percentage = data.PlaybackPositionTicks / item.RunTimeTicks * 100; }
    if ((!data.Played || resumePosition(item)) && percentage > 0 && percentage < 100) { var bar = el('span', 'progress'); bar.style.width = percentage + '%'; wrap.appendChild(bar); }
    if (data.Played) { wrap.appendChild(el('span', 'watched-badge', 'Watched')); }
  }
  function refreshPosters(item) {
    if (pendingSelection && pendingSelection.id === item.Id) { pendingSelection.progress = item.UserData; }
    if (loadingCardProgress) { loadingCardProgress[item.Id] = item.UserData; }
    var posters = main.querySelectorAll('.poster[data-item-id]'), i;
    for (i = 0; i < posters.length; i++) { if (posters[i].getAttribute('data-item-id') === item.Id) { posterProgress(posters[i], item); } }
  }
  function episodeNumber(item) {
    return 'S' + (typeof item.ParentIndexNumber === 'number' ? item.ParentIndexNumber : 1) + ' E' + (typeof item.IndexNumber === 'number' ? item.IndexNumber : '?');
  }
  function itemLabel(item) { return item.Type === 'Episode' ? (item.SeriesName || '') + ' · ' + item.Name : item.Name; }
  function cards(container, items, onFocused, existingGrid) {
    var grid = existingGrid || el('div', 'cards' + (items.length && items[0].Type === 'Episode' ? ' episode-gallery' : ''));
    items.forEach(function (item) {
      var card = button('', function () {
        if (item.Type === 'Episode') { playSelection(item.Id, null, item); }
        else { navigate({ name: 'detail', id: item.Id }); }
      }, 'card' + (item.Type === 'Episode' ? ' episode-card' : ''));
      if (onFocused) { card.addEventListener('focus', function () { onFocused(item); }); }
      card.setAttribute('data-focus-key', item.Id); card.setAttribute('aria-label', itemLabel(item)); card.appendChild(poster(item));
      card.appendChild(el('span', 'card-title', item.Name));
      var sub = item.Type === 'Episode' ? episodeNumber(item) + ' · ' + (item.SeriesName || '') : item.ProductionYear || (item.Type === 'Series' ? 'Series' : '');
      card.appendChild(el('span', 'card-subtitle', sub)); grid.appendChild(card);
    });
    if (!existingGrid) { container.appendChild(grid); }
    return grid;
  }
  function cachedEpisode(id) {
    var cache = episodeBrowser && episodeBrowser.cache || [], i;
    for (i = 0; i < cache.length; i++) { if (cache[i].Id === id) { return cache[i]; } }
    return null;
  }
  function rememberEpisode(item) {
    if (!episodeBrowser || item.Type !== 'Episode' || item.SeriesId !== episodeBrowser.seriesId) { return; }
    var cache = episodeBrowser.cache || (episodeBrowser.cache = []), i;
    for (i = cache.length - 1; i >= 0; i--) { if (cache[i].Id === item.Id) { cache.splice(i, 1); } }
    cache.push(item); if (cache.length > 6) { cache.shift(); }
  }
  function cancelSelection() {
    if (pendingSelection && pendingSelection.cast && !pendingSelection.cast.trackChange) {
      rememberPositions(pendingSelection.id, pendingSelection.cast);
    }
    pendingQueueCheck = null;
    cancelItemLookup();
  }
  function cancelItemLookup() {
    pendingSelection = null;
    if (selectionRequest) { selectionRequest.abort(); selectionRequest = null; }
  }
  function pendingProgress(id) {
    var stop = pendingStops[id] ? pendingStops[id].latest : positionSaves[id];
    return stop && stop.session === session && stop.server === server && stop.progress;
  }
  // A Stopped report can finish while a list containing an older position loads.
  function capturePendingProgress(changes) {
    Object.keys(pendingStops).concat(Object.keys(positionSaves)).forEach(function (id) {
      var progress = pendingProgress(id);
      if (progress) { changes[id] = progress; }
    });
  }
  function applyProgress(item, progress) {
    if (!progress) { return; }
    var data = item.UserData || (item.UserData = {});
    // A watched edit can zero the position. Respect a newer position or watched change.
    if (progress.rewatch) {
      progress = progress.rewatch;
      if (data.PlaybackPositionTicks || !!data.Played !== progress.Played) { return; }
    }
    ['PlaybackPositionTicks', 'PlayedPercentage', 'Played'].forEach(function (key) {
      if (typeof progress[key] !== 'undefined') { data[key] = progress[key]; }
    });
  }
  function resumePosition(item, deferRuntime) {
    var data = item.UserData, edit = pendingEdits[item.Id];
    // Completion clears Resume before Jellyfin confirms the watched badge.
    // A later stop during a rewatch takes precedence over that completion.
    if (edit && edit.completed && edit.server === server && edit.session === session) {
      data = edit.stop || (edit.reserved && edit.reserved.stop);
    }
    var ticks = data && data.PlaybackPositionTicks;
    return isFinite(ticks) && ticks > 10 * 10000000 && (deferRuntime || !item.RunTimeTicks || ticks < item.RunTimeTicks) ? ticks / 10000000 : 0;
  }
  function sameSourceId(left, right) {
    return !!left && !!right && String(left).toLowerCase() === String(right).toLowerCase();
  }
  function librarySourceId(item) {
    if (item.librarySourceId !== undefined) { return item.librarySourceId; }
    var file = item.MediaSources && item.MediaSources[0];
    return file && file.Id || null;
  }
  function fillFileTracks(item, source, mode) {
    if (!source || !item.MediaStreams || shouldRecheckSource(item, source)) { return; }
    copyPlaybackTracks(source, { Id: librarySourceId(item), MediaStreams: item.MediaStreams }, mode);
  }
  function setPlaybackSources(item, sources) {
    // Top-level MediaStreams still belong to the original library file, even
    // when PlaybackInfo puts a recording or another cut first.
    item.librarySourceId = librarySourceId(item);
    if (!item.librarySourceId && item.MediaStreams && !(item.MediaSources && item.MediaSources.length) &&
        sources.length === 1 && sources[0] && !shouldRecheckSource(item, sources[0])) {
      item.librarySourceId = sources[0].Id;
    }
    // Stable files can have partial track descriptions in PlaybackInfo.
    // Recordings can reuse indexes, so trust any refreshed list they supply.
    sources.forEach(function (source) {
      if (!source) { return; }
      var previous = mediaSourceById(item, source.Id);
      var recording = shouldRecheckSource(item, source) || shouldRecheckSource(item, previous);
      if (recording && (source.MediaStreams || []).some(function (track) {
        return track.Type === 'Audio' || track.Type === 'Subtitle';
      })) { return; }
      copyPlaybackTracks(source, previous);
      if (!recording) { fillFileTracks(item, source); }
    });
    item.MediaSources = sources;
  }
  function findTrack(source, type, index) {
    var streams = source && source.MediaStreams;
    for (var i = 0; streams && i < streams.length; i++) {
      if (streams[i].Index === index && (type === null ? streams[i].Type : streams[i].Type === type)) { return streams[i]; }
    }
    return null;
  }
  function copyPlaybackTracks(target, source, mode) {
    if (!target || !source || target === source || !sameSourceId(target.Id, source.Id)) { return false; }
    var streams = source.MediaStreams || [], listed = target.MediaStreams || [];
    // A refreshed recording can reuse an index for another language. A
    // negotiation response can also contain only the selected subtitle.
    if (mode === 'refresh' && streams.some(function (track) { return track.Type === 'Audio'; })) {
      target.MediaStreams = streams;
      return true;
    }
    var updated = false, negotiated = mode === 'negotiated' || mode === 'recording';
    var missing = streams.filter(function (track) {
      var selectable = track.Type === 'Audio' || track.Type === 'Subtitle';
      if (!selectable && (!track.Type || typeof track.Index !== 'number' || track.Index < 0)) { return false; }
      var entry = findTrack(target, null, track.Index);
      // An index belongs to one stream. Only a newer playback response
      // can replace its type, never a fallback from library metadata.
      if (entry && entry.Type !== track.Type) {
        if (negotiated) { listed[listed.indexOf(entry)] = track; updated = true; }
        return false;
      }
      // A sparse retry still needs the first response's video indexes to
      // invalidate old audio and subtitle entries when merging into the file.
      if (!selectable) { return !entry && mode === 'retry'; }
      // A stable file can report just one track of each type. Fill unused
      // indexes from the same file without replacing confirmed streams.
      if (!entry) {
        // Default audio compares the two lists in their original file order
        // to decide whether a direct stream needs a track override.
        return mode !== 'default' || !listed.some(function (other) { return other.Type === track.Type; });
      }
      if (negotiated && C.languageCode(track.Language)) {
        var previous = selectedTrack(target, entry.Type, entry.Index, entry.Type === 'Audio');
        if (previous && conflictsWithPreference(track, previous)) {
          // A lone external subtitle can describe delivery only. Replace a
          // file's language when the old one moved to another index.
          if (mode === 'negotiated' && track.Type === 'Subtitle' &&
              previous.Language !== C.languageCode(track.Language) && !streams.some(function (other) {
            return other.Type === 'Subtitle' && other.Index !== track.Index &&
              C.languageCode(other.Language) === previous.Language;
          })) { return false; }
          listed[listed.indexOf(entry)] = track;
          updated = true;
          return false;
        }
      }
      // PlaybackInfo can correct a region or script without changing the
      // base language. A less specific tag must not erase a known variant.
      var incoming = C.languageTag(track.Language), existing = C.languageTag(entry.Language);
      var correction = negotiated && existing.indexOf(incoming + '-') !== 0;
      if (incoming && incoming !== existing && (!existing || incoming.indexOf(existing + '-') === 0 || correction)) {
        // The picker prefers titles to the language tag. A corrected region
        // or script invalidates both old titles, even if only a tag came back.
        if (correction && existing) {
          entry.DisplayTitle = track.DisplayTitle;
          entry.Title = track.Title;
        }
        entry.Language = track.Language;
        updated = true;
      }
      // PlaybackInfo can correct an explicit false as well as a missing
      // flag. Library metadata must not undo that correction on Next.
      if (track.Type === 'Subtitle' && track.IsForced != null && entry.IsForced !== track.IsForced &&
          (entry.IsForced == null || negotiated) &&
          (!C.languageCode(track.Language) || C.languageCode(entry.Language) === C.languageCode(track.Language))) {
        entry.IsForced = track.IsForced;
        updated = true;
      }
      // The library may know the language while only PlaybackInfo identifies
      // description or commentary. Keep that role when Next matches tracks.
      if (track.Type === 'Audio' &&
          (!C.languageCode(track.Language) || C.languageCode(entry.Language) === C.languageCode(track.Language))) {
        var role = C.audioRole(track);
        var copyRole = function (flag, name) {
          var value = role === name ? true : track[flag];
          if (value == null || entry[flag] === value) { return; }
          if (!negotiated && (entry[flag] != null || C.audioRole(entry) !== 'main')) { return; }
          entry[flag] = value; updated = true;
        };
        copyRole('IsAudioDescription', 'description');
        copyRole('IsCommentary', 'commentary');
      }
      return false;
    });
    if (missing.length) {
      target.MediaStreams = listed.concat(missing);
      // Direct play uses the file's first soundtrack. If discovery returned
      // only a subset, keep the file order but use the confirmed track data.
      if (!mode && missing.some(function (track) { return track.Type === 'Audio'; })) {
        var audio = function (track) { return track.Type === 'Audio'; };
        var ordered = streams.filter(audio).map(function (track) {
          return findTrack(target, 'Audio', track.Index);
        }).filter(Boolean);
        if (ordered.length === target.MediaStreams.filter(audio).length) {
          var next = 0;
          target.MediaStreams = target.MediaStreams.map(function (track) {
            return audio(track) ? ordered[next++] : track;
          });
        }
      }
    }
    return updated || missing.length > 0;
  }
  function mediaSourceById(item, id) {
    var sources = item.MediaSources || [], i;
    for (i = 0; i < sources.length; i++) {
      if (sameSourceId(sources[i].Id, id)) { return sources[i]; }
    }
    return null;
  }
  function rememberedEpisodeSource(item) {
    return item.SeriesId && item.SeriesId === route.seriesId && episodeSources[item.Id];
  }
  function rememberedTracks(item, options, sourceId) {
    var saved = options.queue ? options.queue.selections[options.queue.index] : rememberedEpisodeSource(item);
    // Standalone recordings have no series grid once the cast is stopped.
    if (!saved && !options.queue && detailPlayback && detailPlayback.item.Id === item.Id) { saved = detailPlayback.recordingTracks; }
    return saved && sameSourceId(saved.Id, sourceId) ? saved : null;
  }
  function selectMediaSource(item, id) {
    var source = (id && mediaSourceById(item, id)) || (item.MediaSources && item.MediaSources[0]);
    // Adjacent episodes and history responses can omit the version list.
    var remembered = !source && id && rememberedEpisodeSource(item);
    if (remembered && sameSourceId(remembered.Id, id)) { source = remembered; }
    // Use the selected cut's duration before checking its resume position.
    if (source && source.RunTimeTicks > 0) { item.RunTimeTicks = source.RunTimeTicks; }
    return source;
  }
  function isRecording(item) {
    return item.Status === 'InProgress' || item.Type === 'Recording';
  }
  function shouldRecheckSource(item, source) {
    return isRecording(item) || !!(source && (source.recheckOnPlay || source.IsInfiniteStream));
  }
  function preferredSource(item, sources) {
    // PlaybackInfo can list other cuts first. Keep the library file unless
    // Jellyfin offers an active recording in its place.
    var active = sources.filter(function (source) { return source && source.Id && source.IsInfiniteStream; })[0];
    return active || mediaSourceById({ MediaSources: sources }, librarySourceId(item)) || sources[0];
  }
  function isLiveChannel(item) {
    return item.Type === 'TvChannel' || item.Type === 'LiveTvChannel';
  }
  function playableItem(item, id) {
    return item && item.Id === id && !item.IsFolder && !item.IsMissing && !item.IsVirtualItem && item.LocationType !== 'Virtual' &&
      (!item.MediaType || item.MediaType === 'Video') &&
      (isLiveChannel(item) ? item.ChannelType !== 'Radio' :
        ['Episode', 'Movie', 'Video', 'MusicVideo', 'Trailer', 'Recording'].indexOf(item.Type) >= 0);
  }
  // An in-progress episode can list only the file in the library. Look for
  // the active recording before falling back to the file or rejecting a cast.
  function discoverPlaybackSource(item, sourceId, target, done) {
    return request('GET', '/Items/' + encodeURIComponent(item.Id) + '/PlaybackInfo', null, null, function (error, info) {
      if (error) { error.retryable = error.status === 404; done(error); return; }
      var sources = (info && !info.ErrorCode && info.MediaSources || []).filter(function (source) { return source && source.Id; });
      var available = { MediaSources: sources };
      if (!sourceId && sources.length > 1) {
        var preferred = preferredSource(item, sources);
        if (preferred && preferred !== sources[0]) {
          sources.splice(sources.indexOf(preferred), 1); sources.unshift(preferred);
        }
      }
      var found = sourceId ? mediaSourceById(available, sourceId) : sources[0];
      if (found && found.RunTimeTicks > 0) { found.durationConfirmed = true; }
      // PlaybackInfo returns fresh objects on every queue lookup. A stream
      // replacing the library file can still expire after a successful recheck.
      if (found && item.MediaSources && item.MediaSources.length) {
        var previous = mediaSourceById(item, found.Id);
        if (!previous || previous.recheckOnPlay) { found.recheckOnPlay = true; }
      }
      // An empty PlaybackInfo result also supersedes the library's file list.
      setPlaybackSources(item, sources);
      done(found ? null : { missingSource: true, replacement: sources[0], message: 'This version is unavailable.' }, item);
    }, false, target);
  }
  function lookupPlayableItem(id, target, done) {
    return request('GET', '/Users/' + encodeURIComponent(target.session.userId) + '/Items/' + encodeURIComponent(id), {
      Fields: 'MediaSources,MediaStreams,Overview'
    }, null, function (error, item) {
      // Only the item lookup can confirm a deletion. A failed PlaybackInfo
      // request for an existing title must still offer a retry.
      if (error) { error.missingItem = error.status === 404; done(error); return; }
      if (!playableItem(item, id)) {
        done({ status: 404, missingItem: !!(item && (item.IsMissing || item.IsVirtualItem || item.LocationType === 'Virtual')),
          message: 'This title is unavailable.' });
        return;
      }
      done(null, item);
    }, false, target);
  }
  function loadPlaybackItem(id, sourceId, target, done, origin) {
    var xhr = lookupPlayableItem(id, target, function (error, item) {
      if (error) { done(error); return; }
      var file = item.MediaSources && item.MediaSources[0];
      // A source-free recast can name a position and track on a different
      // cut. Check which versions Jellyfin still offers before replacing it.
      var recast = playbackItem && playbackItem.Id === id;
      var incomplete = !file || !file.Id || sameSourceId(file.Id, item.Id) ||
        (recast && item.MediaSources.length > 1) ||
        (item.Type === 'Episode' && !(file.MediaStreams && file.MediaStreams.length));
      var requested = sourceId ? mediaSourceById(item, sourceId) : file;
      // Even the active source can disappear while the decoder keeps playing.
      var replacing = origin === 'cast' && playbackItem;
      var discover = replacing || item.Status === 'InProgress' || (sourceId ? !requested : origin && incomplete) ||
        ((!sourceId || playbackItem) && shouldRecheckSource(item, requested));
      if (!discover) { done(null, item); return; }
      xhr = discoverPlaybackSource(item, sourceId, target, done);
    });
    return { abort: function () { xhr.abort(); } };
  }
  function playSelection(id, options, card, expansion) {
    options = options || {};
    // A possible echo from a stopped title must not take commands away
    // from the current video or cancel an incoming cast during validation.
    var background = expansion && expansion.stale && (playbackItem || episodeFlow || pendingSelection);
    function replaceLookup() {
      // Another track edit inherits the pending seek. A fresh cast has its
      // own timeline, so apply the old seek to the stream still playing.
      var inherits = options.trackChange || (expansion && expansion.change);
      var position = inherits ? null : pendingSeekPosition(pendingTrackChange(true));
      cancelSelection();
      if (position !== null) { seekTo(position); }
    }
    if (!background) { replaceLookup(); }
    var remote = options.queue || options.trackChange;
    var keepQueue = expansion || (episodeFlow && options.trackChange && options.queue === episodeFlow.options.queue);
    if (episodeFlow && !keepQueue) { episodeFlow.options.pendingSkip = null; }
    var target = { server: server, session: session };
    var lookup = { id: id, options: options, cast: remote && options, initialPosition: options.position,
      change: expansion && expansion.change, alternate: expansion && expansion.alternate,
      origin: expansion && expansion.origin, progress: pendingProgress(id) };
    // If a skip is canceled and the track lookup fails, keepPlayback must
    // apply the deferred Play to the original stream, if it is still active.
    if (options.trackChange && options.pendingSkip) { lookup.deferredPlay = playbackItem; }
    if (background) { lookup.deferred = []; lookup.currentSeek = {}; pendingQueueCheck = lookup; }
    else { pendingSelection = lookup; updatePlayButton(); }
    // The foreground lookup and the newer queue check can finish in either
    // order. Only another command or cancellation retires the queue check.
    function currentSelection() {
      return background ? pendingQueueCheck === lookup : pendingSelection === lookup;
    }
    function keepCurrentQueue() {
      pendingQueueCheck = null;
      if (playbackItem) {
        var position = pendingSeekPosition(lookup.currentSeek);
        if (position !== null) {
          if (typeof lookup.currentSeek.position === 'number') {
            rememberRemoteSeek(null, Math.round(lookup.currentSeek.position * 10000000));
          }
          seekTo(position); sendReport('Progress');
        }
      }
      lookup.deferred.forEach(remoteCommand);
      if (episodeFlow && episodeFlow.options.pendingSkip) { keepPlayback(null); }
    }
    function keepPlayback(change) {
      if (change) { restorePendingSkip(change); }
      if (episodeFlow && episodeFlow.finished) { showFollowingEpisode(episodeFlow); }
      else if (episodeFlow) { applySkip(episodeFlow); }
      // Play was deferred while this could still have been a new cast.
      // Resume only if validation left the original stream in place.
      var original = change && expansion ? expansion.origin : lookup.deferredPlay;
      if (original && original === playbackItem && !options.pendingSkip &&
          options.startPaused === false && playbackPaused()) {
        playVideo();
      }
      updatePlayButton();
    }
    function playSkippedTitle(destination, queueIndex) {
      // Only the skip's commands belong to this title. The failed item's
      // version, tracks and start time must not follow it.
      var skip = options.pendingSkip || options, queue = options.queue;
      var incoming = { startPaused: skip.startPaused, skippedId: id, resume: skip.resume };
      if (typeof skip.position === 'number') { incoming.position = skip.position; }
      if (typeof skip.seekOffset === 'number') { incoming.seekOffset = skip.seekOffset; }
      if (queue) {
        // A failed lookup never reached negotiation. Keep the requested
        // cut on its own queue entry so Previous can retry it.
        if (options.mediaSourceId && !queue.selections[queue.index]) {
          queue.selections[queue.index] = { Id: options.mediaSourceId,
            audio: typeof options.audio === 'number' ? options.audio : null,
            subtitle: typeof options.subtitle === 'number' ? options.subtitle : -1 };
        }
        incoming.skipOrigin = options.pendingSkip ? queue.index : options.skipOrigin;
        incoming.queue = { ids: queue.ids, index: queueIndex, selections: queue.selections, missing: queue.missing };
      }
      playSelection(queue ? queue.ids[incoming.queue.index] : destination.Id, incoming, destination);
    }
    // A failed startup has no player to prefetch the queue. Check only the
    // intervening library entries that could move the requested destination.
    var checked = [];
    function checkStartupSkip(error) {
      var queue = options.queue, skip = options.pendingSkip, step = skip.previous ? -1 : 1;
      var destination = queueIndexAt(queue, skip.offset);
      if (queue.ids[destination + step]) {
        for (var i = queue.index + step; i !== destination; i += step) {
          if (checked[i] || (queue.missing && queue.missing[i])) { continue; }
          selectionRequest = lookupPlayableItem(queue.ids[i], target, function (failure) {
            if (!currentSelection()) { return; }
            checked[i] = true;
            if (failure && failure.missingItem) {
              if (!queue.missing) { queue.missing = []; }
              queue.missing[i] = true;
            }
            // Re-read commands that arrived while the lookup was pending.
            ready(error);
          });
          return;
        }
      }
      playSkippedTitle(null, destination);
    }
    function ready(error, item) {
      if (!currentSelection() || session !== target.session || server !== target.server) { return; }
      // Follow a startup skip past deletions. At the boundary, work back
      // through the skipped slots without retrying the failed original cast.
      if (error && error.missingItem && options.skipOrigin != null && !options.pendingSkip) {
        var queue = options.queue, step = queue.index > options.skipOrigin ? 1 : -1;
        if (!queue.missing) { queue.missing = []; }
        queue.missing[queue.index] = true;
        var index = queueIndexAt(queue, step);
        if (!queue.ids[index]) { index = queueIndexAt(queue, -step); }
        if ((index - options.skipOrigin) * step > 0) {
          playSkippedTitle(null, index); return;
        }
      }
      // Before a player exists, the phone queue or the clicked card is the
      // only way to resolve a skip if the original item lookup fails.
      if (error && (!expansion || options === expansion.change) && !options.trackChange && options.pendingSkip) {
        if (options.queue) { checkStartupSkip(error); return; }
        if (card && card.SeriesId && !error.replacement) {
          selectionRequest = findNextEpisode(card, target, function (failure, following, previous) {
            if (!currentSelection()) { return; }
            var skip = options.pendingSkip, destination = skip && (skip.previous ? previous : following);
            if (destination) { playSkippedTitle(destination); return; }
            options.pendingSkip = null;
            ready(failure || error);
          });
          return;
        }
      }
      if (background) {
        if (error) { keepCurrentQueue(); return; }
        // The queue differs from the series tail, confirming a fresh cast.
        replaceLookup();
      }
      var activeChange = pendingTrackChange();
      selectionRequest = null; pendingSelection = null;
      // A local card remembers a preference. Older phones can also send a
      // live tuner ID that only exists in their session. A requested movie
      // or episode version must still match exactly.
      var replacement = error && (!remote || (item && isLiveChannel(item))) && error.replacement;
      if (replacement) {
        delete episodeSources[id];
        options.mediaSourceId = replacement.Id;
        options.audio = null; options.subtitle = -1;
        error = null;
      }
      if (activeChange && typeof options.position !== 'number') {
        options.position = seekPosition !== null ? seekPosition :
          (playbackStarted ? media().currentTime : playerOptions.position);
      }
      if (!error && activeChange) {
        var refreshed = mediaSourceById(item, options.mediaSourceId || librarySourceId(item));
        if (refreshed && shouldRecheckSource(item, refreshed)) {
          options.matchedTracks = restoreRecordingTracks(item, options, refreshed, playbackItem);
          if (!options.matchedTracks) { error = { message: 'The selected track is unavailable.' }; }
        } else if (refreshed) {
          // The library can still list an index that PlaybackInfo has
          // reassigned on this cut. Either list can also be incomplete.
          fillFileTracks(item, refreshed);
          var active = playback && sameSourceId(playback.source.Id, refreshed.Id) && playback.source;
          if (conflictingTrackChange(refreshed, options) || conflictingTrackChange(active, options)) {
            error = { message: 'The selected track is unavailable.' };
          }
        }
      }
      if (error) {
        // A seek before Next belongs to this stream. Later seeks live on
        // pendingSkip and will be applied only to the destination.
        var originalPosition = pendingSeekPosition(activeChange);
        if (originalPosition !== null) { seekTo(originalPosition); }
        // A failed handoff can also leave completion waiting on a cancelled skip.
        keepPlayback(activeChange);
        // Starting a prefetched title clears notices from the previous stream.
        showNotice(error.message);
        return;
      }
      // A stop or watched edit can be newer than this lookup's server snapshot.
      var rewatch = episodeBrowser && episodeBrowser.rewatch;
      applyProgress(item, lookup.progress || (rewatch && rewatch.id === id && rewatch.progress));
      var defaults = installed ? installed.playbackDefaults() : { bitrate: 8000000, compatibility: false };
      var source = item.MediaSources && item.MediaSources[0];
      var sameTitle = route.name === 'detail' && route.id === item.Id;
      var saved = sameTitle && detailPlayback && detailPlayback.item.Id === item.Id ? detailPlayback : null;
      var selected = saved ? saved.options() : { mediaSourceId: source && source.Id, bitrate: defaults.bitrate, compatibility: defaults.compatibility,
        audio: null, subtitle: -1 }, key;
      // The next episode can be playing before its detail controls exist.
      if (activeChange) {
        selected.bitrate = playerOptions.bitrate;
        selected.compatibility = playerOptions.compatibility;
        selected.explicitSeek = playerOptions.explicitSeek;
        // A track change can restart negotiation before the skipped-to title
        // has played. Keep its pause position unless a seek superseded it.
        if (playerOptions.resumeOnPause && typeof options.seekOffset !== 'number') {
          selected.resumeOnPause = playerOptions.resumeOnPause;
        }
      }
      // An unplayed recording's detail page describes the library file. Use
      // the stream chosen by discovery, without carrying over file indexes.
      var discovered = saved && !remote && !options.mediaSourceId && isRecording(item);
      var fileTracks;
      if (remote || discovered) {
        selected.mediaSourceId = source && source.Id;
        if (remote || !sameSourceId(selected.mediaSourceId, librarySourceId(saved.item))) {
          if (discovered) { fileTracks = selectedFileTracks(saved.item, selected); }
          selected.audio = null; selected.subtitle = -1;
        }
      }
      source = selectMediaSource(item, options.mediaSourceId || selected.mediaSourceId);
      var recordingReplay = !remote && !replacement && source && shouldRecheckSource(item, source);
      // PlaybackInfo can confirm a longer runtime than the library lists.
      selected.position = resumePosition(item, true);
      // A failed first lookup leaves the destination's progress unknown until
      // now. As with a prefetched skip, keep it available for Pause during setup.
      if (options.skippedId && !options.resume) {
        if (typeof options.seekOffset !== 'number') { selected.resumeOnPause = selected.position; }
        selected.position = 0;
      }
      if (saved) {
        if (item.RunTimeTicks) { saved.item.RunTimeTicks = item.RunTimeTicks; }
        var data = saved.item.UserData || (saved.item.UserData = {}), fresh = item.UserData || {};
        ['PlaybackPositionTicks', 'PlayedPercentage', 'Played'].forEach(function (property) {
          if (typeof fresh[property] === 'undefined') { delete data[property]; } else { data[property] = fresh[property]; }
        });
        // Keep the retained controls and cached metadata on the same progress object.
        item.UserData = data;
      }
      rememberEpisode(item);
      refreshPosters(item);
      for (key in options) { if (Object.prototype.hasOwnProperty.call(options, key)) { selected[key] = options[key]; } }
      if (lookup.trackEdits && selected.mediaSourceId) {
        var sourceKey = String(selected.mediaSourceId).toLowerCase();
        ['audio', 'subtitle'].forEach(function (name) {
          var bySource = lookup.trackEdits[name];
          if (bySource && typeof bySource[sourceKey] === 'number') { selected[name] = bySource[sourceKey]; }
        });
      }
      // Play during a skip belongs to the destination. Keep a skipped
      // startup silent, and preserve the decoder state on a track switch.
      if (options.pendingSkip) { selected.startPaused = !activeChange || !playbackStarted || playbackPaused(); }
      if (fileTracks) {
        // The card has already discovered the active stream. Match the same
        // choices as Resume without requesting PlaybackInfo a second time.
        selected.matchedTracks = [];
        selected.tracksForPost = matchDiscoveredTracks(source, fileTracks, selected, selected.matchedTracks);
      } else if (recordingReplay) {
        selected.matchedTracks = restoreRecordingTracks(item, selected, source, saved && saved.item);
      }
      // Bind both the original handoff and any seek during lookup to the
      // resolved source. The phone can still echo either time during startup.
      if (remote && !options.trackChange && (options.position > 0 || lookup.initialPosition > 0)) {
        rememberPositions(id, selected, null, Math.round((lookup.initialPosition || 0) * 10000000));
      }
      if (typeof options.seekOffset === 'number') {
        selected.position = Math.max(0, selected.position + options.seekOffset);
        selected.seekOffset = 0; // Already folded into the position during negotiation.
        selected.explicitSeek = true;
      }
      // Resume and same-title cards read the detail controls. A phone track
      // request is only a proposal until PlaybackInfo accepts it.
      if (saved) {
        var refreshSource = remote || replacement || discovered || recordingReplay;
        if (refreshSource && item.MediaSources && item.MediaSources.length) { setPlaybackSources(saved.item, item.MediaSources); }
        if (refreshSource && !options.trackChange) { saved.setTracks(selected); }
        else { saved.refresh(); }
      }
      // Render the validated response once, without saving it in navigation history.
      var selection = { item: item, options: selected };
      if (!saved && options.trackChange) {
        selection.options = activeChange ? playerOptions : { mediaSourceId: selected.mediaSourceId, audio: null, subtitle: -1 };
      }
      if (isLiveChannel(item)) {
        if (route.name !== 'live') { navigate({ name: 'live', page: 0 }, false, selection); }
      } else if (!sameTitle) {
        var next = { name: 'detail', id: item.Id };
        if (card && episodeBrowser && card.SeriesId === episodeBrowser.seriesId) {
          next.seriesId = card.SeriesId; next.seasonId = episodeBrowser.selected;
        }
        navigate(next, false, selection);
      }
      else if (!saved) { renderRoute(false, selection); }
      var continuation = activeChange ? { changingTracks: true, returnFocus: lastPlayerFocus, fullscreen: playerFullscreenState() } : null;
      startPlayback(item, selected, continuation, null, selection);
    }
    // A card replay needs the same cut as Resume before checking its duration.
    if (!remote && !options.mediaSourceId) {
      if (route.name === 'detail' && route.id === id && detailPlayback && detailPlayback.item.Id === id) {
        var selectedId = detailPlayback.options().mediaSourceId;
        if (selectedId) { options.mediaSourceId = selectedId; }
      } else if (episodeBrowser && episodeSources[id]) {
        var remembered = episodeSources[id];
        options.mediaSourceId = remembered.Id;
        options.audio = remembered.audio;
        options.subtitle = remembered.subtitle;
      }
    }
    function useTrackChange() {
      options = expansion.change;
      lookup.options = options; lookup.cast = options;
      lookup.change = null; lookup.alternate = null;
      lookup.initialPosition = expansion.initialPosition;
    }
    function checkExpansion(error, item) {
      if (!currentSelection()) { return; }
      // A failed item or series lookup leaves the active queue in charge
      // of any skips and seeks received while validation was pending.
      if (error) {
        if (expansion.change) { useTrackChange(); }
        ready(error, item); return;
      }
      if (item.Type !== 'Episode' || !item.SeriesId) { ready(null, item); return; }
      var ids = options.queue.ids;
      // A shorter explicit queue can match the beginning of the series tail.
      var check = request('GET', '/Shows/' + encodeURIComponent(item.SeriesId) + '/Episodes', {
        UserId: target.session.userId, StartItemId: id, Limit: ids.length + 1, IsMissing: false
      }, null, function (failure, result) {
        if (!currentSelection()) { return; }
        var episodes = result && result.Items;
        if (!failure && (!Array.isArray(episodes) || !episodes[0] || episodes[0].Id !== id)) {
          failure = { message: 'Could not verify the episode queue.' };
        }
        if (!failure && (episodes.length !== ids.length ||
            !ids.every(function (key, i) { return episodes[i] && episodes[i].Id === key; }))) {
          ready(null, item); return;
        }
        if (expansion.stale) {
          if (background) { keepCurrentQueue(); return; }
          if (failure) { ready(failure, item); return; }
          selectionRequest = null; pendingSelection = null;
          keepPlayback(null); return;
        }
        // Only one distinct list can equal the full series tail. If the
        // latest list matches, the other one was an explicit replacement.
        if (!failure && expansion.alternate) {
          options = expansion.alternate;
          ready(null, item); return;
        }
        useTrackChange();
        // A failed series check cannot confirm a replacement queue. Keep a
        // running stream intact, or start the original cast with its updated tracks.
        if (failure && options.trackChange) { ready(failure, item); return; }
        if ((expansion.origin != null && expansion.origin !== playbackItem) ||
            (expansion.repeated && options.seekOffset == null && !options.pendingSkip)) {
          selectionRequest = null; pendingSelection = null;
          keepPlayback(options);
          return;
        }
        if (options.mediaSourceId && !mediaSourceById(item, options.mediaSourceId)) {
          selectionRequest = discoverPlaybackSource(item, options.mediaSourceId, target, ready); return;
        }
        ready(null, item);
      }, false, target);
      if (!background) { selectionRequest = check; }
    }
    var origin = options.trackChange ? 'track' : remote ? 'cast' : null;
    var loading = loadPlaybackItem(id, options.mediaSourceId, target, expansion ? checkExpansion : ready, origin);
    if (!background) { selectionRequest = loading; }
  }
  function homeAmbience() {
    var current = generation, selected = '', picture = null, pending = null;
    var wrap = el('div', 'home-ambient'); wrap.hidden = true; wrap.setAttribute('aria-hidden', 'true');
    wrap.appendChild(el('div', 'ambient-side')); wrap.appendChild(el('div', 'ambient-bottom'));
    main.appendChild(wrap);
    function select(item, refreshing) {
      if (current !== generation || !session) { return; }
      select.item = item;
      item = item || {};
      var id = item.Id, tags = item.BackdropImageTags, type = 'Backdrop/0';
      if ((!tags || !tags.length) && item.ParentBackdropItemId && item.ParentBackdropImageTags) {
        id = item.ParentBackdropItemId; tags = item.ParentBackdropImageTags;
      }
      var tag = tags && tags[0];
      if (!tag) { id = item.Id; tag = item.ImageTags && item.ImageTags.Primary; type = 'Primary'; }
      if (!id || !tag) {
        selected = ''; wrap.hidden = true;
        if (picture) { wrap.removeChild(picture); picture = null; }
        if (pending) { pending.onload = null; pending.onerror = null; pending.removeAttribute('src'); pending = null; }
        return;
      }
      var key = id + ':' + type + ':' + tag;
      if (key === selected) { return; } selected = key;
      // A removed title should not linger while its replacement downloads.
      if (refreshing) { wrap.hidden = true; }
      // One small decorative image. No canvas sampling, CSS filters or animation
      // on older TVs. A stale image must not repaint another title or screen.
      if (pending) { pending.onload = null; pending.onerror = null; pending.removeAttribute('src'); }
      var next = el('img'); next.alt = ''; pending = next;
      next.onload = function () {
        if (current !== generation || selected !== key) { return; }
        if (picture && picture.parentNode) { wrap.removeChild(picture); }
        pending = null; picture = next; wrap.insertBefore(next, wrap.firstChild); wrap.hidden = false;
      };
      next.onerror = function () { if (current === generation && selected === key) { pending = null; wrap.hidden = true; } };
      next.src = C.apiUrl(server, '/Items/' + encodeURIComponent(id) + '/Images/' + type,
        { maxWidth: 640, quality: 50, tag: tag, ApiKey: session.token });
    }
    return select;
  }
  function renderHome() {
    var ambience = homeAmbience(), shelfItems = [];
    var saved = screenFocus[routeKey(route)], waitingForShelf = saved && saved.key && saved.shelf;
    // The first available shelf gets immediate keyboard focus. Until the
    // viewer moves, prefer earlier shelves as their requests finish.
    var initialCard = null, initialScroll = 0;
    function rememberInitialFocus() {
      initialCard = document.activeElement;
      initialScroll = window.pageYOffset;
      initialCard.onblur = function () { initialCard = null; this.onblur = null; };
    }
    heading('What are we watching?', 'Pick up where you left off, or explore your library.');
    var current = generation, user = encodeURIComponent(session.userId), pending = 4, empty = null;
    var waitingForCard = false;
    function inView(card) {
      var bounds = card.getBoundingClientRect();
      return bounds.top > -1 && bounds.bottom < window.innerHeight + 1;
    }
    function fallbackCard(content) {
      var local = content.querySelector('.card');
      if (local && inView(local)) { return local; }
      var candidates = main.querySelectorAll('.card'), i;
      for (i = 0; i < candidates.length; i++) {
        if (inView(candidates[i])) { return candidates[i]; }
      }
      return local || candidates[0] || main;
    }
    function shelf(title, path, params, hideCompleted) {
      var slot = shelfItems.length;
      shelfItems.push([]);
      var section = el('section', 'row home-section'); section.setAttribute('data-shelf', title);
      section.appendChild(el('h2', '', title));
      var content = el('div', '', 'Loading titles…'); section.appendChild(content); main.appendChild(section);
      var serial = 0, loaded = false;
      function load() {
        var read = ++serial, changes = Object.create(null);
        capturePendingProgress(changes);
        request('GET', path, params, null, function (error, result) {
          if (current !== generation || read !== serial || (loaded && error)) { return; }
          display(error, result, changes);
        });
      }
      function display(error, result, changes) {
        // The exit dialog owns focus, but its return card can be replaced too.
        var active = exitDialog ? exitFocus : document.activeElement;
        var anchor = active && main.contains(active) && active.hasAttribute('data-focus-key') && active;
        var replacingFocus = content.contains(active), replacement;
        var untouched = anchor && anchor === initialCard && window.pageYOffset === initialScroll;
        var rect = anchor && anchor.getBoundingClientRect();
        var offscreen = rect && (rect.bottom <= 0 || rect.top >= window.innerHeight);
        var initialLoad = !loaded;
        clear(content);
        if (error) { errorBox(content, error.message, function () { renderRoute(); }); }
        else {
          var items = (result && result.Items || []).filter(function (item) {
            var progress = pendingProgress(item.Id) || changes[item.Id];
            applyProgress(item, progress);
            if (!hideCompleted || !item.UserData || !item.UserData.Played) { return true; }
            // Keep rewatches in Continue watching. PlaybackInfo confirms the
            // actual duration of a longer cut or a growing recording.
            return path !== '/Shows/NextUp' && !!resumePosition(item, true);
          });
          section.hidden = !items.length;
          if (items.length) {
            var grid = cards(content, items, ambience);
            if (replacingFocus && anchor) {
              var key = anchor.getAttribute('data-focus-key');
              items.forEach(function (item, i) { if (item.Id === key) { replacement = grid.children[i]; } });
            }
          }
          // Sidebar focus leaves the last card's artwork in place. Only the
          // shelf that supplied that card should update it on refresh.
          var previous = shelfItems[slot];
          shelfItems[slot] = items;
          if (!ambience.item || previous.indexOf(ambience.item) !== -1) {
            var artwork = items[0], i;
            if (ambience.item) {
              items.forEach(function (item) { if (item.Id === ambience.item.Id) { artwork = item; } });
            }
            for (i = 0; !artwork && i < shelfItems.length; i++) { artwork = shelfItems[i][0]; }
            ambience(artwork, true);
          }
        }
        if (initialLoad) { pending--; loaded = true; }
        var first = main.querySelector('.card');
        if (!pending && !first && !main.querySelector('.error') && !empty) {
          empty = el('p', 'muted', 'No titles are available in your library yet.'); main.appendChild(empty);
        } else if (first && empty) { main.removeChild(empty); empty = null; }
        // The watch sections finish independently. Only reclaim focus if we
        // parked it on main because the last selected card disappeared.
        if (active !== main) { waitingForCard = false; }
        if (replacingFocus || (waitingForCard && first)) {
          // An unchanged card may have been scrolled partly out of view.
          var keepPosition = replacement && (offscreen || Math.abs(replacement.getBoundingClientRect().top - rect.top) < 1);
          replacement = replacement || fallbackCard(content);
          waitingForCard = replacement === main;
          if (exitDialog) { exitFocus = replacement; }
          else { focus(replacement, waitingForCard || keepPosition || inView(replacement)); }
        } else if (untouched) {
          if (first !== anchor) {
            window.scrollTo(0, 0);
            focus(first);
            if (pending) { rememberInitialFocus(); }
          }
        } else if (anchor && !offscreen && document.activeElement === anchor) {
          // Preserve a restored cursor or one the viewer has already moved.
          window.scrollBy(0, anchor.getBoundingClientRect().top - rect.top);
        }
        if (waitingForShelf === title) { waitingForShelf = null; }
        // Only initial navigation should select a card when none has focus.
        if (initialLoad && (!pending || (first && !waitingForShelf)) &&
            (document.activeElement === main || document.activeElement === document.body)) {
          restoreFocus();
          if (pending && !(saved && saved.key) && document.activeElement.hasAttribute('data-focus-key')) { rememberInitialFocus(); }
        }
      }
      // Progress can change on another device while this screen is suspended.
      // Leave the other shelves and their remote cursor in place on return.
      function onVisibility() {
        initialCard = null;
        if (!document.hidden) { load(); }
      }
      if (hideCompleted) {
        params.EnableUserData = true;
        document.addEventListener('visibilitychange', onVisibility);
        screenCleanup.push(function () { document.removeEventListener('visibilitychange', onVisibility); });
      }
      load();
    }
    var fields = 'PrimaryImageAspectRatio,Overview';
    shelf('Continue watching', '/Users/' + user + '/Items/Resume', { Limit: 12, MediaTypes: 'Video', Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop' }, true);
    shelf('Up next', '/Shows/NextUp', { UserId: session.userId, Limit: 12, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop' }, true);
    shelf('Recently added movies', '/Users/' + user + '/Items', { Recursive: true, IncludeItemTypes: 'Movie', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 24, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop' });
    shelf('Recently added series', '/Users/' + user + '/Items', { Recursive: true, IncludeItemTypes: 'Series', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 24, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop' });
  }
  // Append bounded batches into the same grid. Focus and scrolling fetch more
  // without replacing the page, its earlier cards or the current remote cursor.
  function scrollingCards(container, path, params, label, restore) {
    var current = generation, stopped = false, busy = false, offset = 0, more = true, grid = null, xhr = null, seen = {};
    var saved = restore && screenFocus[routeKey(route)], restoreCount = saved && saved.loaded || 0;
    var restoring = true, pendingDown = null;
    var status = el('p', 'muted', 'Loading ' + label + '…'); status.setAttribute('role', 'status');
    var loadMore = button('Load more ' + label, load), first = true;
    function cancel() {
      if (stopped) { return; }
      stopped = true; window.removeEventListener('scroll', onScroll); container.removeEventListener('focusin', onFocus);
      container.removeEventListener('keydown', onDown);
      loadMore.removeEventListener('focus', load); loadMore.onclick = null;
      var index = screenCleanup.indexOf(cancel);
      if (index >= 0) { screenCleanup.splice(index, 1); }
      if (xhr) { xhr.abort(); xhr = null; loadingCardProgress = null; }
      grid = null; seen = {};
    }
    function load() {
      if (stopped || busy || !more || current !== generation) { return; }
      busy = true; container.setAttribute('aria-busy', 'true'); loadMore.setAttribute('aria-disabled', 'true'); status.textContent = 'Loading ' + label + '…';
      if (!grid && !container.firstChild) { container.appendChild(status); }
      var query = {}, key;
      for (key in params) { if (Object.prototype.hasOwnProperty.call(params, key)) { query[key] = params[key]; } }
      query.StartIndex = offset; query.Limit = pageSize; query.EnableTotalRecordCount = true;
      query.Fields = 'PrimaryImageAspectRatio'; query.ImageTypeLimit = 1; query.EnableImageTypes = 'Primary';
      var changes = Object.create(null);
      capturePendingProgress(changes);
      loadingCardProgress = changes;
      xhr = request('GET', path, query, null, function (error, result) {
        xhr = null;
        if (stopped || current !== generation) { return; }
        loadingCardProgress = null;
        busy = false; container.removeAttribute('aria-busy'); loadMore.removeAttribute('aria-disabled');
        var down = pendingDown; pendingDown = null;
        if (error) {
          if (first) { clear(container); }
          status.textContent = error.message;
          if (status.parentNode !== container) { container.appendChild(status); }
          if (loadMore.parentNode !== container) { container.appendChild(loadMore); }
          return;
        }
        var items = result && result.Items || [], newItems = items.filter(function (item) {
          // A late episode grid lists the default cut, even after a different
          // cut supplied the position and duration for its progress bar.
          var selected = episodeBrowser && rememberedEpisodeSource(item);
          if (selected && selected.RunTimeTicks > 0) { item.RunTimeTicks = selected.RunTimeTicks; }
          applyProgress(item, changes[item.Id] || pendingProgress(item.Id));
          if (seen[item.Id]) { return false; } seen[item.Id] = true; return true;
        });
        var hadFocus = document.activeElement === loadMore, oldCount = grid ? grid.children.length : 0;
        var anchor = grid && grid.contains(document.activeElement) ? document.activeElement : null;
        var top = anchor && anchor.getBoundingClientRect().top;
        if (first) { clear(container); first = false; }
        grid = cards(container, newItems, null, grid); offset += items.length;
        more = newItems.length > 0 && (result && typeof result.TotalRecordCount === 'number' ? offset < result.TotalRecordCount : items.length === pageSize);
        status.textContent = offset ? offset + ' ' + label + ' loaded' : 'No ' + label + ' available.';
        if (status.parentNode !== container) { container.appendChild(status); }
        if (loadMore.parentNode !== container) { container.appendChild(loadMore); }
        // Some browsers anchor the viewport to the footer as new rows push it down.
        // Keep the focused card in place before handling a pending Down.
        loadMore.hidden = !more;
        if (anchor) {
          var shift = anchor.getBoundingClientRect().top - top;
          if (shift) { window.scrollBy(0, shift); }
        }
        if (down && anchor === down.card && newItems.length) {
          focus(grid.children[Math.min(down.index, grid.children.length - 1)]);
        } else if (hadFocus && grid.children.length) { focus(grid.children[newItems.length ? oldCount : grid.children.length - 1]); }
        if (restoring) {
          // A viewer can scroll back up after loading many rows. Restore
          // the cursor as soon as its card arrives, even in the first batch.
          if (more && grid.children.length < restoreCount && !seen[saved.key]) { load(); return; }
          restoring = false;
          var active = document.activeElement;
          if (restore && !nav.contains(active) && !(active && active.hasAttribute('data-season'))) { restoreFocus(); }
          else if (document.activeElement === document.body || document.activeElement === main) { focusMain(); }
        }
      });
    }
    function onScroll() {
      if (grid && grid.getBoundingClientRect().bottom < window.innerHeight + 240) { load(); }
    }
    function columns() {
      var cards = grid.children, count = 1;
      while (count < cards.length && cards[count].offsetTop === cards[0].offsetTop) { count++; }
      return count;
    }
    function onDown(event) {
      if ((event.keyCode || event.which) !== 40 || !grid || !more) { return; }
      var card = event.target;
      if (card.parentNode === grid) {
        var index = Array.prototype.indexOf.call(grid.children, card) + columns();
        if (index < grid.children.length) { return; }
        // Key repeat must not escape into the footer while the next row loads.
        pendingDown = { card: card, index: index };
        load();
      } else if (card !== loadMore || !busy) { return; }
      event.preventDefault(); event.stopPropagation();
    }
    function onFocus(event) {
      // The viewer may already be navigating the first batch while Back loads more.
      if (grid) { restoring = false; pendingDown = null; }
      if (!grid || busy) { return; }
      var node = event.target;
      while (node && node.parentNode !== grid && node !== container) { node = node.parentNode; }
      if (node && node.parentNode === grid) {
        var index = Array.prototype.indexOf.call(grid.children, node);
        if (index >= grid.children.length - 2 * columns()) { load(); }
      }
    }
    window.addEventListener('scroll', onScroll); container.addEventListener('focusin', onFocus);
    container.addEventListener('keydown', onDown);
    loadMore.addEventListener('focus', load); screenCleanup.push(cancel); load();
    return cancel;
  }
  function listing(container, params) {
    scrollingCards(container, '/Users/' + encodeURIComponent(session.userId) + '/Items', params, 'titles', true);
  }
  function renderLibrary() {
    heading(route.title || 'Library'); var content = el('div'); main.appendChild(content);
    listing(content, { ParentId: route.id, Recursive: true, IncludeItemTypes: 'Movie,Series', SortBy: 'SortName', SortOrder: 'Ascending' }, route);
  }
  function renderSearch() {
    heading('Find something good.'); var form = el('form', 'search-form'), search = input('search', route.term || '', 'search');
    search.placeholder = 'Search movies and series'; search.setAttribute('aria-label', 'Search movies and series');
    var submitButton = button('Search', null, 'primary'); submitButton.type = 'submit';
    form.appendChild(search); form.appendChild(submitButton); main.appendChild(form);
    function submit() { navigate({ name: 'search', term: search.value.replace(/^\s+|\s+$/g, ''), page: 0 }); }
    form.onsubmit = function (event) { event.preventDefault(); submit(); };
    if (route.term) { var content = el('div'); main.appendChild(content); listing(content, { SearchTerm: route.term, Recursive: true, IncludeItemTypes: 'Movie,Series,Episode', SortBy: 'SortName' }, route); }
    focus(search);
  }
  function detailMetadata(item) {
    return [item.Type === 'Episode' ? episodeNumber(item) : '', item.ProductionYear, item.OfficialRating,
      item.RunTimeTicks ? Math.round(item.RunTimeTicks / 600000000) + ' min' : ''].filter(function (part) { return !!part; }).join('  ·  ');
  }
  function renderDetail(id, keepBrowser, selection) {
    var current = generation, serial = ++detailSerial;
    var advancing = keepBrowser && !player.hidden;
    var anchor = keepBrowser && (advancing ? lastPlayerFocus : document.activeElement);
    var anchorTop = advancing ? keepBrowser.focusTop : anchor && anchor.getBoundingClientRect().top;
    if (!keepBrowser) { main.appendChild(el('p', 'muted', 'Loading title…')); }
    if (advancing) {
      // Keep the loaded grid in place, but retire controls for the previous episode.
      detailPlayback = null;
      var header = main.querySelector('.detail-hero');
      header.style.minHeight = header.offsetHeight + 'px'; clear(header);
      header.appendChild(el('p', 'muted', 'Loading title…'));
    }
    var loading = { id: id, progress: pendingProgress(id), options: selection && selection.options }; pendingDetail = loading;
    function showDetail(error, item) {
      if (current !== generation || serial !== detailSerial) { return; }
      // Rendering an earlier title response must not abort a newer Play lookup.
      if (!keepBrowser) { clear(main, true); }
      main.className = 'screen-detail screen-media' + (item && item.Type === 'Episode' ? ' screen-episode' : '');
      var backButton = button('Back', back, 'detail-back');
      if (keepBrowser) { detailPlayback = null; }
      var hero = el('section', 'detail-hero'), oldHero = keepBrowser && main.querySelector('.detail-hero');
      // The viewer can open a selector on the outgoing episode while Back loads the series.
      if (oldHero && selectEdit && oldHero.contains(selectEdit.control)) { finishSelectEdit(true); }
      if (oldHero) { hero.style.minHeight = oldHero.offsetHeight + 'px'; main.replaceChild(hero, oldHero); }
      else { main.appendChild(hero); }
      if (error || !item || item.Id !== id) {
        hero.appendChild(backButton);
        var failure = errorBox(hero, error ? error.message : 'This title is unavailable.', function () { renderRoute(); });
        focus(failure.querySelector('button')); return;
      }
      // A validated selection renders just before it replaces the active stream.
      var selectedOptions = !selection && playbackItem && playbackItem.Id === id && !player.hidden ? playerOptions : loading.options;
      var remembered = !selectedOptions && rememberedEpisodeSource(item);
      if (loading.sources) {
        var sourceId = selectedOptions && selectedOptions.mediaSourceId;
        if (!item.MediaSources || !item.MediaSources.length) { setPlaybackSources(item, loading.sources); }
        else if (sourceId) {
          // The library may list only the file while PlaybackInfo serves an active recording.
          var activeSource = mediaSourceById({ MediaSources: loading.sources }, sourceId);
          var listedSource = mediaSourceById(item, sourceId);
          // A delayed library response may still label the old track indexes.
          copyPlaybackTracks(listedSource, loading.negotiatedTracks, 'negotiated');
          copyPlaybackTracks(listedSource, activeSource, shouldRecheckSource(item, activeSource) ? 'refresh' : null);
          if (activeSource && !listedSource) { item.MediaSources = item.MediaSources.concat(activeSource); }
          else if (listedSource && loading.negotiated && sameSourceId(loading.negotiated.Id, sourceId)) {
            listedSource.RunTimeTicks = loading.negotiated.RunTimeTicks;
          } else if (activeSource && activeSource.RunTimeTicks && !listedSource.RunTimeTicks) {
            listedSource.RunTimeTicks = activeSource.RunTimeTicks;
          }
        }
      }
      if (remembered && (!(item.MediaSources && item.MediaSources.length) || mediaSourceById(item, remembered.Id))) {
        selectedOptions = { mediaSourceId: remembered.Id, audio: remembered.audio, subtitle: remembered.subtitle };
      }
      if (selectedOptions) { selectMediaSource(item, selectedOptions.mediaSourceId); }
      rememberEpisode(item);
      // Episode switching starts playback before this response arrives. A stop
      // in the meantime is newer than the server snapshot being rendered.
      applyProgress(item, loading.progress);
      detailBackdrop(hero, item); hero.appendChild(backButton);
      var details = el('div', 'row detail-hero-content'), art = el('div', 'detail-art'); art.appendChild(poster(item)); details.appendChild(art);
      var copy = el('div', 'detail-copy'); copy.appendChild(el('p', 'eyebrow', item.Type === 'Episode' ? item.SeriesName || 'EPISODE' : item.Type || 'YOUR LIBRARY'));
      var title = el('h1', '', item.Name); title.title = item.Name; copy.appendChild(title);
      var metadata = el('p', 'metadata', detailMetadata(item)); copy.appendChild(metadata);
      var description = el('div', 'detail-description'), overview = el('p', 'overview', item.Overview || '');
      description.appendChild(overview); copy.appendChild(description);
      var refreshWatched;
      if (installed) {
        refreshWatched = installed.itemActions(copy, item, saveWatchedEdit);
      }
      details.appendChild(copy); hero.appendChild(details);
      if (item.Type !== 'Series' && item.Type !== 'Season' && !item.IsFolder) { renderPlayOptions(copy, item, selectedOptions, refreshWatched, metadata); }
      function keepPosition() {
        if (keepBrowser && current === generation && serial === detailSerial && anchor && main.contains(anchor) &&
            (document.activeElement === anchor || (!player.hidden && lastPlayerFocus === anchor))) {
          var shift = anchor.getBoundingClientRect().top - anchorTop;
          // Compact lists may fit inside one viewport. Reserve enough trailing
          // space for the same scroll correction when their header grows.
          var extra = window.pageYOffset + shift + window.innerHeight - document.body.offsetHeight;
          if (shift > 0 && extra > 0) { main.style.minHeight = main.offsetHeight + Math.ceil(extra) + 'px'; }
          window.scrollBy(0, shift);
        }
      }
      var refreshNext = renderEpisodeLinks(copy, item, keepPosition);
      if (item.Type === 'Series' || item.Type === 'Season' || item.Type === 'Episode' || item.IsFolder) {
        if (item.Type !== 'Episode') { main.className = 'screen-children screen-media'; }
        if (keepBrowser) {
          keepBrowser.refreshNext = refreshNext;
          if (anchor && main.contains(anchor)) { keepPosition(); }
          else { restoreFocus(); }
          return;
        }
        episodeBrowser = { seriesId: item.SeriesId || item.Id, selected: '', itemId: item.Id, refreshNext: refreshNext };
        route.seriesId = episodeBrowser.seriesId;
        var childContent = el('section', 'media-browser'); main.appendChild(childContent);
        renderEpisodePicker(childContent, { name: 'detail', id: item.Id, seriesId: item.SeriesId || item.Id,
          seasonId: typeof route.seasonId === 'string' ? route.seasonId : (item.Type === 'Season' ? item.Id : item.SeasonId),
          seasonNumber: typeof route.seasonId === 'string' ? null : item.ParentIndexNumber });
      }
      focusMain();
    }
    var cached = selection ? selection.item : keepBrowser && !advancing && cachedEpisode(id);
    if (cached) { showDetail(null, cached); return null; }
    return request('GET', '/Users/' + encodeURIComponent(session.userId) + '/Items/' + encodeURIComponent(id), { Fields: 'MediaSources,MediaStreams,Overview' }, null, showDetail);
  }
  function detailBackdrop(container, item) {
    var id = item.Id, tags = item.BackdropImageTags;
    if ((!tags || !tags.length) && item.ParentBackdropItemId) { id = item.ParentBackdropItemId; tags = item.ParentBackdropImageTags; }
    if (!tags || !tags.length) { return; }
    var wrap = el('div', 'detail-backdrop'), image = el('img'); wrap.setAttribute('aria-hidden', 'true'); image.alt = '';
    image.src = C.apiUrl(server, '/Items/' + encodeURIComponent(id) + '/Images/Backdrop/0', { maxWidth: 960, quality: 60, tag: tags[0], ApiKey: session.token });
    image.onerror = function () { if (wrap.parentNode) { wrap.parentNode.removeChild(wrap); } };
    wrap.appendChild(image); wrap.appendChild(el('div', 'ambient-side')); wrap.appendChild(el('div', 'ambient-bottom')); container.appendChild(wrap);
  }
  function findNextEpisode(item, target, done) {
    return request('GET', '/Shows/' + encodeURIComponent(item.SeriesId) + '/Episodes', {
      UserId: target.session.userId, AdjacentTo: item.Id, Limit: 3, IsMissing: false,
      Fields: 'MediaSources,MediaStreams,Overview', EnableUserData: true
    }, null, function (error, result) {
      if (error) { done(error); return; }
      var items = result && result.Items || [], index = -1;
      items.forEach(function (entry, i) { if (entry.Id === item.Id) { index = i; } });
      function valid(entry) { return !entry || (entry.Id !== item.Id && entry.Type === 'Episode' && entry.SeriesId === item.SeriesId && !entry.IsMissing && !entry.IsVirtualItem && entry.LocationType !== 'Virtual'); }
      var next = items[index + 1], previous = items[index - 1];
      if (index < 0 || !valid(next) || !valid(previous)) { done({ message: 'The adjacent episodes are unavailable.' }); return; }
      done(null, next || null, previous || null);
    }, false, target);
  }
  function renderEpisodeLinks(container, item, onLayout) {
    var seriesId = item.Type === 'Series' ? item.Id : item.SeriesId;
    if (!seriesId || ['Series', 'Season', 'Episode'].indexOf(item.Type) < 0) { return; }
    var actions = el('div', 'actions episode-links'), current = generation;
    container.appendChild(actions);
    function showNext(error, next, previous) {
      if (current !== generation || error) { return; }
      if (previous) { actions.appendChild(button('Previous episode: ' + episodeNumber(previous) + ' · ' + previous.Name, function () { navigate({ name: 'detail', id: previous.Id, seriesId: seriesId }); }, 'episode-next-link')); }
      if (next && item.Type !== 'Episode') {
        actions.appendChild(button('Next up: ' + episodeNumber(next) + ' · ' + next.Name,
          function () { navigate({ name: 'detail', id: next.Id, seriesId: seriesId }); }, 'primary episode-next-link'));
      }
      if (onLayout) { onLayout(); }
    }
    if (item.Type === 'Episode') { findNextEpisode(item, { server: server, session: session }, showNext); return; }
    var lookup;
    function refreshNext() {
      if (lookup) { lookup.abort(); }
      lookup = request('GET', '/Shows/NextUp', { UserId: session.userId, SeriesId: seriesId, Limit: 1, EnableUserData: true }, null,
        function (error, data) {
          if (current !== generation || !main.contains(actions)) { return; }
          var focused = actions.contains(document.activeElement);
          clear(actions);
          showNext(error, data && data.Items && data.Items[0]);
          if (focused) { focus(actions.firstChild || main); }
        });
    }
    refreshNext();
    return refreshNext;
  }
  function renderEpisodes() {
    main.className = 'screen-children screen-episodes';
    var headingRow = el('div', 'row collection-heading'), title = el('div', 'detail-copy');
    headingRow.appendChild(button('Back', back)); title.appendChild(el('h1', '', route.title || 'Episodes'));
    headingRow.appendChild(title); main.appendChild(headingRow);
    renderEpisodePicker(main, route);
  }
  function renderEpisodePicker(container, episodeRoute) {
    var current = generation, seriesId = episodeRoute.seriesId || episodeRoute.id, cancelList = null;
    var controls = el('div', 'episode-picker season-buttons'), content = el('section', 'episode-list');
    controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', 'Seasons');
    container.appendChild(controls); container.appendChild(content);
    function loadSeasons() {
      clear(content);
      request('GET', '/Shows/' + encodeURIComponent(seriesId) + '/Seasons', { UserId: session.userId, IsMissing: false }, null, showSeasons);
    }
    function showSeasons(error, data) {
      if (current !== generation) { return; }
      if (error) { errorBox(content, error.message, loadSeasons); return; }
      var seasons = data && data.Items || [], selected = episodeRoute.seasonId || '', initial = true;
      if (!selected && typeof episodeRoute.seasonNumber === 'number') {
        seasons.forEach(function (season) { if (season.IndexNumber === episodeRoute.seasonNumber) { selected = season.Id; } });
      }
      if (selected && !seasons.some(function (season) { return season.Id === selected; })) { selected = ''; }
      function choose(id) {
        if (cancelList) { cancelList(); }
        // Retire only the local card lookup. A phone cast or queue check
        // is independent of the season being browsed.
        if (!initial && pendingSelection && !pendingSelection.cast) { cancelItemLookup(); }
        // Retain the grid's height while loading, but retire its old actions.
        var oldButtons = content.querySelectorAll('button'), oldIndex;
        for (oldIndex = 0; oldIndex < oldButtons.length; oldIndex++) { oldButtons[oldIndex].disabled = true; }
        selected = id;
        if (episodeBrowser && episodeBrowser.seriesId === seriesId) { episodeBrowser.selected = id; }
        var buttons = controls.querySelectorAll('button'), i;
        for (i = 0; i < buttons.length; i++) { buttons[i].setAttribute('aria-pressed', buttons[i].getAttribute('data-season') === id ? 'true' : 'false'); }
        // A filter is local to this browser. Keep the hero, remote focus and
        // history entry intact instead of loading the entire title again.
        route.seasonId = id; delete route.seasonNumber; routes[routeIndex] = route;
        try { window.history.replaceState({ moonfinTv: true, route: route, index: routeIndex }, '', window.location.href); } catch (ignore) {}
        cancelList = scrollingCards(content, '/Shows/' + encodeURIComponent(seriesId) + '/Episodes', {
          UserId: session.userId, SeasonId: id || null, IsMissing: false, EnableUserData: true
        }, 'episodes', initial);
        initial = false;
      }
      function seasonButton(label, id) {
        var control = button(label, function () { choose(id); }); control.setAttribute('data-season', id); controls.appendChild(control);
      }
      seasonButton('All', '');
      seasons.forEach(function (season) { seasonButton(season.Name, season.Id); });
      choose(selected);
    }
    loadSeasons();
  }
  function renderPlayOptions(container, item, selectedOptions, refreshWatched, metadata) {
    var actions = el('div', 'actions play-actions'), options = el('div', 'play-options');
    options.hidden = true;
    var source, audio, subtitle, implicitRecording;
    function setTracks(selected) {
      // Track indexes belong to a particular version of the title.
      source = selectMediaSource(item, selected && selected.mediaSourceId);
      implicitRecording = isRecording(item) && !(selected && selected.mediaSourceId);
      refreshResume();
      var audios = [{ label: 'Default audio', value: '' }], subtitles = [{ label: 'Off', value: -1 }];
      (source && source.MediaStreams || []).forEach(function (stream) {
        var label = stream.DisplayTitle || stream.Title || stream.Language || stream.Codec || 'Track';
        if (stream.Type === 'Audio') { audios.push({ label: label, value: stream.Index }); }
        if (stream.Type === 'Subtitle') { subtitles.push({ label: label, value: stream.Index }); }
      });
      // Preserve an omitted cast track only if no other stream owns its index.
      function keepSelection(entries, index, label) {
        if (typeof index === 'number' && index >= 0 && !findTrack(source, null, index)) {
          entries.push({ label: label + ' ' + index, value: index });
        }
      }
      if (selected) {
        keepSelection(audios, selected.audio, 'Audio track');
        keepSelection(subtitles, selected.subtitle, 'Subtitle track');
      }
      if (audio && audio.label.parentNode) { options.removeChild(audio.label); }
      if (subtitle && subtitle.label.parentNode) { options.removeChild(subtitle.label); }
      audio = selectField('Audio', audios, selected && selected.audio !== null ? selected.audio : '');
      subtitle = selectField('Subtitles', subtitles, selected ? selected.subtitle : -1);
      var afterTracks = quality.label.nextSibling;
      if (audios.length > 1) { options.insertBefore(audio.label, afterTracks); }
      if (subtitles.length > 1) { options.insertBefore(subtitle.label, afterTracks); }
    }
    var defaults = installed ? installed.playbackDefaults() : { bitrate: 8000000, compatibility: false };
    if (selectedOptions && selectedOptions.bitrate) { defaults.bitrate = selectedOptions.bitrate; defaults.compatibility = selectedOptions.compatibility; }
    var quality = selectField('Streaming quality', [{ label: '1080p · up to 8 Mbps', value: 8000000 }, { label: '720p · up to 4 Mbps', value: 4000000 }, { label: '480p · up to 2 Mbps', value: 2000000 }], defaults.bitrate);
    var compatible = check('Compatibility playback (convert video on the server)', defaults.compatibility);
    function playbackOptions(position) {
      return { mediaSourceId: !implicitRecording && source ? source.Id : null, bitrate: Number(quality.input.value), audio: audio.input.value === '' ? null : Number(audio.input.value), subtitle: Number(subtitle.input.value), compatibility: compatible.input.checked, position: position };
    }
    function play(position, fullscreen) {
      var next = route.id !== item.Id ? { name: 'detail', id: item.Id, seriesId: item.SeriesId, seasonId: episodeBrowser && episodeBrowser.selected } : null;
      var local = playbackOptions(position);
      local.recheckSource = shouldRecheckSource(item, source);
      local.retryResume = !!installed && position > 0 && !local.recheckSource;
      startPlayback(item, local);
      if (next) { navigate(next); }
      if (fullscreen) { enterPlayerFullscreen(); }
    }
    // A growing recording's cached duration can be shorter than its saved time.
    function detailResume() { return resumePosition(item, shouldRecheckSource(item, source) || !source || !(source.RunTimeTicks > 0)); }
    var playButton = button('', function () { play(detailResume()); }, 'primary');
    var restartButton = button('Play from beginning', function () { play(0); });
    function refreshResume() {
      metadata.textContent = detailMetadata(item);
      if (refreshWatched) { refreshWatched(); }
      var resume = detailResume(); playButton.textContent = resume ? 'Resume at ' + C.formatTime(resume) : 'Play';
      restartButton.hidden = !resume;
    }
    detailPlayback = { item: item, button: playButton, refresh: refreshResume, options: playbackOptions, setTracks: setTracks };
    actions.appendChild(playButton); actions.appendChild(restartButton);
    if (!installed) { options.appendChild(button('Watch full screen', function () { play(detailResume(), true); })); }
    var configure = button('Playback options', function () {
      options.hidden = !options.hidden; configure.setAttribute('aria-expanded', options.hidden ? 'false' : 'true');
    }); configure.setAttribute('aria-expanded', 'false'); actions.appendChild(configure);
    options.appendChild(quality.label); setTracks(selectedOptions);
    if (!installed) { options.appendChild(compatible.label); }
    if (item.Type === 'Episode') {
      var autoplay = check('Play next episode automatically', autoplayEnabled());
      autoplay.input.onchange = function () {
        autoplayChoice = autoplay.input.checked;
        writeStore('moonfin.tv.autoplay-next', String(autoplayChoice));
      };
      options.appendChild(autoplay.label);
    }
    container.appendChild(actions); container.appendChild(options);
  }
  function canHls() {
    return !!nativePlayer || nativeHls() || mseHls();
  }
  function mseHls() {
    var source = window.MediaSource || window.WebKitMediaSource;
    try {
      // hls.js creates separate audio and video buffers; older TVs can reject
      // a combined codec query even when both individual buffers are supported.
      return !!(source && source.isTypeSupported && source.isTypeSupported('video/mp4; codecs="avc1.42E01E"') && source.isTypeSupported('audio/mp4; codecs="mp4a.40.2"'));
    } catch (ignore) { return false; }
  }
  function nativeHls() {
    var supported = video.canPlayType('application/vnd.apple.mpegurl') || video.canPlayType('application/x-mpegURL');
    if (!supported || supported === 'no') { return false; }
    // Chromium can advertise native HLS but fail on MPEG-TS segments. Use MSE
    // there. Tizen/webOS and Safari try native first, with an explicit MSE retry
    // for TVs whose native loader advertises HLS but rejects the actual stream.
    var ua = navigator.userAgent;
    return /tizen|web[o0]s|netcast/i.test(ua) || !/Chrome|Chromium|Edg\//i.test(ua);
  }
  function hideControls() {
    if (episodeFlow && episodeFlow.finished) { return; }
    clearTimeout(controlsTimer); controlsTimer = null;
    panel.hidden = true; player.className = 'controls-hidden'; video.focus();
  }
  function scheduleControlsHide() {
    if (controlsTimer || panel.hidden || player.hidden || document.activeElement === timeline) { return; }
    controlsTimer = setTimeout(function () {
      controlsTimer = null;
      if (!media().paused && !media().error && playbackStarted && !document.getElementById('player-state').textContent) { hideControls(); }
    }, 4000);
  }
  function showControls() {
    if (player.hidden) { return; }
    panel.hidden = false; player.className = ''; clearTimeout(controlsTimer); controlsTimer = null;
    scheduleControlsHide();
  }
  function setPlayerState(text) { document.getElementById('player-state').textContent = text; if (text) { showControls(); } }
  function releasePlaybackInfo(info, target) {
    if (info && info.PlaySessionId) { request('DELETE', '/Videos/ActiveEncodings', { deviceId: deviceId, playSessionId: info.PlaySessionId }, null, function () {}, false, target); }
    (info && info.MediaSources || []).forEach(function (source) {
      if (source.LiveStreamId) { request('POST', '/LiveStreams/Close', { LiveStreamId: source.LiveStreamId }, null, function () {}, false, target); }
    });
  }
  function clearPlaybackError() {
    if (playbackErrorBox && playbackErrorBox.parentNode) { playbackErrorBox.parentNode.removeChild(playbackErrorBox); }
    playbackErrorBox = null;
  }
  function rememberPlaybackDuration(item, selection, ticks) {
    var source = mediaSourceById(item, selection.Id);
    if (source) { source.RunTimeTicks = ticks; }
    selection.RunTimeTicks = item.RunTimeTicks = ticks;
    if (pendingDetail && pendingDetail.id === item.Id) { pendingDetail.negotiated = selection; }
    if (detailPlayback && detailPlayback.item.Id === item.Id) {
      var detailSource = mediaSourceById(detailPlayback.item, selection.Id);
      if (detailSource) { detailSource.RunTimeTicks = ticks; }
      detailPlayback.item.RunTimeTicks = ticks;
      detailPlayback.refresh();
    }
    refreshPosters(item);
  }
  function startPlayback(item, options, continuingEpisode, recovery, selection) {
    // Local playback, casts and queue transitions all join at the live edge.
    if (isLiveChannel(item)) {
      options.live = true; options.compatibility = true; options.position = 0;
      delete options.resumeOnPause;
    }
    if (!recovery) {
      if (!selection) { cancelSelection(); }
      // Next can arrive during the item lookup, before a decoder exists.
      reportPausedStart = !options.pendingSkip && !!(options.queue || options.trackChange);
    }
    finishSelectEdit(true);
    closeExitDialog();
    var fullscreen = recovery ? recovery.fullscreen : continuingEpisode && continuingEpisode.fullscreen;
    stopPlayback(false, false, null, { keepPlayer: !!continuingEpisode, preserveFullscreen: fullscreen,
      changingTracks: continuingEpisode && continuingEpisode.changingTracks });
    var current = ++playGeneration;
    recoveryFullscreen = fullscreen;
    recoveryBudget = recovery ? recovery.budget : { attempts: 0, lastAt: null };
    startPaused = !!(recovery ? recovery.paused : options.startPaused); playbackBuffering = true;
    delete options.startPaused;
    strategyClock = 0; strategyPosition = 0; strategyRemembered = false;
    clearTimeout(noticeTimer); notice.hidden = true;
    clearPlaybackError();
    playbackTransport = 'Not attached';
    lastPlayerFocus = recovery ? recovery.returnFocus : continuingEpisode ? continuingEpisode.returnFocus : document.activeElement;
    if (!continuingEpisode && !recovery && episodeBrowser && lastPlayerFocus && lastPlayerFocus.getAttribute('data-focus-key')) {
      episodeBrowser.focusTop = lastPlayerFocus.getBoundingClientRect().top;
    }
    playerOptions = options; playbackItem = item; playbackStarted = false;
    document.getElementById('resync-audio').disabled = true;
    pendingSeek = options.position; lastPosition = options.position; seekPosition = null; updateTimeline();
    player.hidden = false; document.body.className = 'playing'; video.tabIndex = -1;
    pointerX = null; pointerY = null; updateFullscreenButton();
    document.getElementById('player-title').textContent = itemLabel(item);
    document.getElementById('player-time').textContent = C.formatTime(options.position);
    document.getElementById('timeline-progress').style.width = '0%';
    setPlayerState('Preparing playback…'); focus(document.getElementById('stop-playback'));
    if ((options.queue && options.queue.ids.length > 1) || (item.Type === 'Episode' && item.SeriesId)) {
      // Recovery and audio resync copy the playback options, including any queued skip.
      episodeFlow = { item: item, options: options, target: { server: server, session: session } };
      document.getElementById('previous-episode').textContent = options.queue ? 'Previous' : 'Previous episode';
      document.getElementById('next-episode').textContent = options.queue ? 'Next' : 'Next episode';
      document.getElementById('previous-episode').hidden = false; document.getElementById('next-episode').hidden = false;
      loadFollowingEpisode(episodeFlow);
    }
    updatePlayButton();
    var target = { server: server, session: session };
    var unresolvedTracks = options.tracksToMatch || options.tracksForPost;
    var matchedTracks = options.matchedTracks || [];
    // Only the viewer's Resume action gets one extra setup attempt. Decoder
    // recovery and manual retries must not inherit it.
    var retryResume = options.retryResume;
    delete options.retryResume;
    function retrySetup(error, retry, info) {
      if (!retryResume || options.pendingSkip) { return false; }
      var temporary = error && (error.status === 0 || error.status === 408 || error.status >= 500);
      // Only the POST can tell us a previously working conversion is gone.
      var savedSource = options.compatibility && info && mediaSourceById(info, options.mediaSourceId);
      var unavailableConversion = options.compatibility && info &&
        (info.ErrorCode === 'NoCompatibleStream' || (!info.ErrorCode && (!savedSource || !savedSource.TranscodingUrl)));
      if (!temporary && !unavailableConversion) { return false; }
      retryResume = false;
      if (unavailableConversion) {
        releasePlaybackInfo(info, target);
        installed.forgetStrategy(options);
        options.compatibility = options.htmlPlayer = options.alternateHls = false;
      }
      setPlayerState('Retrying resume…');
      var timer = setTimeout(function () {
        if (current === playGeneration && !player.hidden) { retry(); }
      }, temporary ? 500 : 0);
      playbackRequest = { abort: function () { clearTimeout(timer); } };
      return true;
    }
    function negotiate(preferredIndex, useServerAudio, discoveredTracks) {
      // Try again reuses these options. Keep both the tentative matches and
      // the languages still missing after discovery until playback is accepted.
      options.matchedTracks = matchedTracks;
      options.tracksForPost = unresolvedTracks;
      if (installed) { installed.preparePlayback(item, options, !!nativePlayer); }
      // Remember the cut immediately for fast skips. Keep its working tracks
      // until Jellyfin accepts a change, even if Next is already loading.
      var remembered = rememberedTracks(item, options, options.mediaSourceId);
      var tracks = options.trackChange ? remembered || { audio: null, subtitle: -1 } : options;
      var selectedSource = mediaSourceById(item, options.mediaSourceId);
      // Only PlaybackInfo or the decoder can confirm the selected cut's
      // runtime. A stale library duration must not erase a valid start time.
      var selection = { Id: options.mediaSourceId, audio: tracks.audio, subtitle: tracks.subtitle };
      if (selectedSource && selectedSource.durationConfirmed) { selection.RunTimeTicks = selectedSource.RunTimeTicks; }
      // Next can arrive before PlaybackInfo. An automatic index remap keeps
      // the same soundtrack, unlike an explicit change to another track.
      if (remembered && remembered.audio === selection.audio) { selection.audioTrack = remembered.audioTrack; }
      else if (selection.audio != null) { selection.audioTrack = options.restoredAudio; }
      if (remembered && remembered.subtitle === selection.subtitle) { selection.subtitleTrack = remembered.subtitleTrack; }
      if (episodeFlow && episodeFlow.item === item) { episodeFlow.selection = selection; }
      if (options.queue) { options.queue.selections[options.queue.index] = selection; }
      // A mixed queue can enter a series before its grid has loaded.
      if (item.SeriesId && item.SeriesId === route.seriesId) {
        episodeSources[item.Id] = selection;
      }
      // Resolve Default audio per source. Keep the viewer's choice automatic
      // so Resume and Next never reuse this file's index on another version.
      var automatic = installed && !useServerAudio && !options.live && options.audio === null;
      var requestOptions = options;
      if (automatic) {
        var fileStreams = sameSourceId(options.mediaSourceId, librarySourceId(item)) && item.MediaStreams;
        if (preferredIndex == null) {
          fillFileTracks(item, selectedSource, 'default');
          preferredIndex = installed.preferredAudio(selectedSource, fileStreams, null, null, !shouldRecheckSource(item, selectedSource));
        }
        if (preferredIndex != null) {
          requestOptions = Object.create(options);
          requestOptions.audio = preferredIndex;
        }
      }
      var body = C.playbackRequest(session.userId, requestOptions, canHls());
      if (installed) {
        body.DeviceProfile.Name = 'Moonfin TV';
        // Request shorter HLS segments so startup need not accumulate two
        // six-second segments before the TV can prepare the stream.
        body.DeviceProfile.TranscodingProfiles.forEach(function (profile) { profile.SegmentLength = 2; profile.MinSegments = 2; });
      }
      if (nativePlayer && !options.htmlPlayer) {
        body.DeviceProfile.DirectPlayProfiles.forEach(function (profile) { profile.Container += ',mkv'; });
        // AVPlay cannot load remote VTT tracks directly. Have Jellyfin burn the
        // selected subtitle into the negotiated stream, preserving its index.
        body.DeviceProfile.SubtitleProfiles.forEach(function (profile) { profile.Method = 'Encode'; });
      }
      // Match the quality label with a real resolution constraint, not bitrate alone.
      var conditions = body.DeviceProfile.CodecProfiles[0].Conditions;
      conditions[0].Value = options.bitrate <= 2000000 ? '854' : options.bitrate <= 4000000 ? '1280' : '1920';
      conditions[1].Value = options.bitrate <= 2000000 ? '480' : options.bitrate <= 4000000 ? '720' : '1080';
      var negotiation = request('POST', '/Items/' + encodeURIComponent(item.Id) + '/PlaybackInfo', null, body, function (error, info) {
        if (current !== playGeneration || player.hidden) {
          if (options.live) { releasePlaybackInfo(info, target); }
          return;
        }
        playbackRequest = null;
        if (retrySetup(error, function () {
          negotiate(preferredIndex, useServerAudio, discoveredTracks);
        }, info)) { return; }
        // A preferred language can require remuxing. Give a direct-play-only
        // server one attempt without the automatic override, even if its
        // response advertises the same secondary track again.
        if (automatic && preferredIndex != null && !options.compatibility) {
          var offered = info && mediaSourceById(info, options.mediaSourceId);
          var unavailable = error ? error.status === 403 || error.status === 415 :
            info && (info.ErrorCode === 'NoCompatibleStream' || (!info.ErrorCode && (!offered || !offered.TranscodingUrl)));
          if (unavailable) {
            releasePlaybackInfo(info, target);
            negotiate(null, true, discoveredTracks); return;
          }
        }
        if (error) { playbackError(error.message, null, true); return; }
        if ((automatic || unresolvedTracks || matchedTracks.length) && !discoveredTracks && info && !info.ErrorCode) {
          // The POST can be the first response with tracks. Resolve explicit
          // choices before automatic audio and renegotiate both together once.
          var source = mediaSourceById(info, options.mediaSourceId);
          if (source) {
            var retry = false, preferred = preferredIndex;
            var stable = !shouldRecheckSource(item, selectedSource) && !source.IsInfiniteStream;
            // PlaybackInfo can flag one commentary track and omit the role
            // of another. Restore known roles before choosing a replacement.
            if (stable && (matchedTracks.length || unresolvedTracks)) {
              copyPlaybackTracks(source, selectedSource);
            }
            // A recording can renumber tracks between discovery and startup.
            // A sparse response alone does not invalidate an existing choice.
            matchedTracks.concat(unresolvedTracks || []).forEach(function (track) {
              var name = track.Type === 'Audio' ? 'audio' : 'subtitle';
              var matched = options[name] != null && options[name] >= 0 && matchedTracks.indexOf(track) !== -1;
              // A missing index can be a partial response. An index now
              // occupied by a different stream type must be rematched.
              var confirmed = matched && findTrack(source, null, options[name]);
              if (confirmed && matchesPreference(confirmed, track, true) &&
                  (!track.variant || C.languageTag(confirmed.Language) === track.variant)) { return; }
              if (matched && !confirmed && !shouldRecheckSource(item, source)) { return; }
              // For a selection already matched on this recording, the old
              // index lets us follow a role even without a language tag.
              // Never infer a language from a role across different episodes.
              var priorIndex = matched && !stable ? options[name] : null;
              var index = matchingTrack(source.MediaStreams, track, priorIndex);
              if (confirmed && !matchesPreference(findTrack(source, track.Type, index), track, priorIndex != null)) {
                if (!conflictsWithPreference(confirmed, track)) { return; }
                index = name === 'audio' ? null : -1;
                if (name === 'audio') { useServerAudio = true; }
              } else if (index == null || index < 0) {
                // Ambiguous replacements invalidate the old selection even
                // when its index is absent from the playback response.
                if (priorIndex == null || tracksWithSameRole(source.MediaStreams, track).length < 2) { return; }
                if (name === 'audio') { useServerAudio = true; }
              }
              if (index === options[name]) { return; }
              if (requestOptions[name] !== index) { retry = true; }
              options[name] = index;
            });
            if (automatic && options.audio === null) {
              preferred = installed.preferredAudio(source, selectedSource && selectedSource.MediaStreams, fileStreams, preferredIndex, stable);
              if (preferred == null && preferredIndex != null) { useServerAudio = true; }
            }
            if (retry || preferred !== preferredIndex) {
              releasePlaybackInfo(info, target);
              negotiate(preferred, useServerAudio, { Id: source.Id, MediaStreams: source.MediaStreams }); return;
            }
          }
        }
        try { playback = C.playbackSource(info || {}, server, item.Id, session.token, deviceId, requestOptions); }
        catch (failure) {
          // Negotiation may have already opened a tuner or encoder even when
          // the returned media source is unusable. Release those resources.
          releasePlaybackInfo(info, target);
          playbackError(failure.message, null, true); return;
        }
        delete options.matchedTracks;
        delete options.tracksForPost;
        // The preferred audio retry may return just a stream URL. Fill in
        // missing choices from the same source without replacing newer tracks.
        copyPlaybackTracks(playback.source, discoveredTracks, 'retry');
        // An omitted track can still be valid. If another stream now owns
        // its index, reports and later track changes need the replacement.
        var defaultAudio = playback.source.DefaultAudioStreamIndex;
        playback.audio = requestOptions.audio === null ? defaultAudio : requestOptions.audio;
        var reportedTrack = findTrack(playback.source, null, playback.audio);
        var invalidAudio = reportedTrack && reportedTrack.Type !== 'Audio';
        if (invalidAudio) {
          var fallback = findTrack(playback.source, null, defaultAudio);
          playback.audio = typeof defaultAudio === 'number' && defaultAudio >= 0 &&
            (!fallback || fallback.Type === 'Audio') ? defaultAudio : null;
          if (options.audio != null) { options.audio = playback.audio; }
        }
        var subtitleTrack = options.subtitle >= 0 && findTrack(playback.source, null, options.subtitle);
        var invalidSubtitle = subtitleTrack && subtitleTrack.Type !== 'Subtitle';
        if (invalidSubtitle) {
          var defaultSubtitle = playback.source.DefaultSubtitleStreamIndex;
          options.subtitle = typeof defaultSubtitle === 'number' && defaultSubtitle >= 0 &&
            findTrack(playback.source, 'Subtitle', defaultSubtitle) ? defaultSubtitle : -1;
          delete selection.subtitleTrack;
        }
        var recording = shouldRecheckSource(item, selectedSource) || playback.source.IsInfiniteStream;
        var trackMode = recording ? 'recording' : 'negotiated';
        var updatedTracks = copyPlaybackTracks(selectedSource, playback.source, trackMode);
        // The detail page can replace the source list before the old player stops.
        playback.tracks = { MediaStreams: (selectedSource || playback.source).MediaStreams };
        if (pendingDetail && pendingDetail.id === item.Id) { pendingDetail.negotiatedTracks = playback.source; }
        // A recording can keep its ID while Jellyfin renumbers its streams.
        // Remember the selected languages even if the intervening title has none.
        if (recording) {
          selection.audioTrack = recordingTrack(playback.source, selectedSource, 'Audio', options.audio,
            selection.audio === options.audio ? selection.audioTrack : options.restoredAudio);
          selection.subtitleTrack = recordingTrack(playback.source, selectedSource, 'Subtitle', options.subtitle,
            selection.subtitle === options.subtitle && selection.subtitleTrack);
          if (detailPlayback && detailPlayback.item.Id === item.Id) { detailPlayback.recordingTracks = selection; }
        }
        selection.audio = options.audio;
        selection.subtitle = options.subtitle;
        // The title summary can describe a different cut. Check the latest
        // requested time only after Jellyfin has negotiated the selected one.
        var duration = playback.source.RunTimeTicks;
        playback.selection = selection;
        if (duration > 0) { rememberPlaybackDuration(item, selection, duration); }
        var runtime = (options.explicitSeek ? duration : selection.RunTimeTicks) / 10000000;
        var start = startupPosition(options.position, runtime, options.explicitSeek);
        if (start !== options.position) {
          pendingSeek = lastPosition = options.position = start;
          updateTimeline();
        }
        if ((updatedTracks || invalidAudio || invalidSubtitle || options.trackChange || discoveredTracks) &&
            detailPlayback && detailPlayback.item.Id === item.Id) {
          var detailSource = mediaSourceById(detailPlayback.item, options.mediaSourceId);
          if (updatedTracks) { copyPlaybackTracks(detailSource, selectedSource, trackMode); }
          detailPlayback.setTracks(options);
        }
        playback.subtitle = options.subtitle;
        if (episodeFlow && episodeFlow.item === item) { episodeFlow.source = playback.source; }
        if (!nativePlayer || options.htmlPlayer) { addSubtitles(playback.source, options.subtitle); }
        attachStream(playback.url, current);
      });
      // Aborting an auto-open request does not cancel Jellyfin's tuner allocation.
      // Consume its response after cancellation so the stale stream can be closed.
      if (!options.live) { playbackRequest = negotiation; }
    }
    function discoverSource() {
      // Even an explicit subtitles=Off choice is scoped to a media source by
      // Jellyfin. Discover a source before posting if item details omitted it.
      playbackRequest = request('GET', '/Items/' + encodeURIComponent(item.Id) + '/PlaybackInfo', null, null, function (error, info) {
        if (current !== playGeneration || player.hidden) { return; } playbackRequest = null;
        if (retrySetup(error, discoverSource)) { return; }
        var source = info && (options.mediaSourceId ? mediaSourceById(info, options.mediaSourceId) : info.MediaSources && info.MediaSources[0]);
        if (options.recheckSource) {
          if (!options.mediaSourceId && info && info.MediaSources) {
            source = preferredSource(item, info.MediaSources);
            if (source && !sameSourceId(source.Id, librarySourceId(item))) {
              // The detail controls describe the library file. Carry manual
              // choices by language and role since the live indexes can differ.
              if (!options.tracksToMatch) { options.tracksToMatch = selectedFileTracks(item, options); }
              options.audio = null; options.subtitle = -1;
            }
          }
          if (source) {
            source.recheckOnPlay = true;
            if (!options.tracksToMatch) { matchedTracks = restoreRecordingTracks(item, options, source, item); }
          } else if (!error && info && info.MediaSources && info.MediaSources[0]) {
            // The recording finished. Track indexes on the stream do not apply to the saved file.
            source = info.MediaSources[0];
            options.audio = null; options.subtitle = -1;
          }
        } else if (options.mediaSourceId && (error || !source)) {
          // A lookup just for track names is optional when we already know the cut.
          delete options.tracksToMatch; negotiate(); return;
        }
        if (error || !source || !source.Id) { playbackError(error ? error.message : 'No media source is available for this title.', null, true); return; }
        options.mediaSourceId = source.Id;
        if (source.RunTimeTicks > 0) { source.durationConfirmed = true; item.RunTimeTicks = source.RunTimeTicks; }
        // Resolve the file's library tracks before matching the previous episode.
        setPlaybackSources(item, info.MediaSources);
        if (options.tracksToMatch) {
          unresolvedTracks = matchDiscoveredTracks(source, options.tracksToMatch, options, matchedTracks);
          delete options.tracksToMatch;
        }
        if (pendingDetail && pendingDetail.id === item.Id) { pendingDetail.sources = item.MediaSources; }
        if (detailPlayback && detailPlayback.item.Id === item.Id) {
          setPlaybackSources(detailPlayback.item, item.MediaSources);
          if (!options.trackChange) { detailPlayback.setTracks(options); }
        }
        negotiate();
      });
    }
    if (options.mediaSourceId && !options.tracksToMatch && !options.recheckSource) { negotiate(); }
    else { discoverSource(); }
  }
  function addSubtitles(source, index) {
    var streams = source.MediaStreams || [], i;
    for (i = 0; i < streams.length; i++) {
      var stream = streams[i];
      if (stream.Type === 'Subtitle' && stream.Index === index && stream.DeliveryMethod === 'External' && stream.DeliveryUrl) {
        var track = el('track'); track.kind = 'subtitles'; track.label = stream.DisplayTitle || stream.Language || 'Subtitles'; track.srclang = stream.Language || 'und'; track.default = true;
        track.onerror = function () { showNotice('Subtitles could not load. For another server origin, check its CORS settings.'); };
        try { track.src = C.mediaUrl(server, stream.DeliveryUrl, session.token); video.appendChild(track); }
        catch (error) { showNotice('The subtitle address is unavailable.'); }
      }
    }
  }
  function watchStartup(current) {
    clearTimeout(bufferingTimer);
    // A pause can arrive before negotiation attaches the stream. Play rearms this timer.
    if (startPaused) { return; }
    var started = new Date().getTime(), converting = playerOptions && playerOptions.compatibility;
    var autoplay = nativePlayer && !playerOptions.htmlPlayer && playerOptions.autoplay;
    var delay = installed ? (converting ? 12000 : 8000) + (autoplay ? 4000 : 0) : 45000;
    var limit = (converting ? 20000 : 12000) + (autoplay ? 4000 : 0);
    function check() {
      if (current !== playGeneration || player.hidden || !playback || playback.hasPlayed || startPaused) { return; }
      var now = new Date().getTime();
      // Give a visibly advancing native buffer a little extra time, with a
      // hard cap. A stream stuck at the same percentage gets no extension.
      if (installed && nativePlayer && nativePlayer.active && nativePlayer.lastBufferProgress &&
          now - nativePlayer.lastBufferProgress < 3000 && now - started < limit) {
        bufferingTimer = setTimeout(check, 1000); return;
      }
      playbackError('The video did not start. Try a lower streaming quality and check Jellyfin transcoding.');
    }
    bufferingTimer = setTimeout(check, delay);
  }
  function attachStream(url, current) {
    if (nativePlayer && !playerOptions.htmlPlayer) {
      playbackTransport = 'Samsung AVPlay';
      setPlayerState('Loading video…');
      watchStartup(current);
      nativePlayer.open(url, startPaused, playerOptions.autoplay);
      if (current !== playGeneration || player.hidden) { return; }
      if (!startPaused) { playVideo(); }
      if (current !== playGeneration || player.hidden) { return; }
      return;
    }
    var isHls = /\.m3u8(?:\?|$)/i.test(url), useNativeHls = nativeHls() && !playerOptions.alternateHls;
    playbackTransport = isHls ? (useNativeHls ? 'Native HLS' : 'HLS via hls.js') : 'Native file';
    function begin() {
      if (current !== playGeneration) { return; }
      try {
        if (isHls && !useNativeHls) {
          if (!window.Hls || !window.Hls.isSupported()) { playbackError('This browser cannot play the server’s HLS stream. Try direct playback or an installed TV app.'); return; }
          hls = new window.Hls({ enableWorker: false, maxBufferLength: 30, backBufferLength: 15 });
          hls.on(window.Hls.Events.ERROR, function (event, data) {
            if (current !== playGeneration || !data || !data.fatal) { return; }
            // Only include library-defined identifiers, never raw error messages,
            // responses or URLs: those can contain the user's media access token.
            function known(values, value) {
              var key;
              for (key in values) { if (Object.prototype.hasOwnProperty.call(values, key) && values[key] === value) { return value; } }
              return 'unknown';
            }
            var details = 'HLS: ' + known(window.Hls.ErrorTypes || {}, data.type) + ' / ' + known(window.Hls.ErrorDetails || {}, data.details);
            var status = data.response && data.response.code;
            if (typeof status === 'number' && status >= 100 && status <= 599 && status === Math.floor(status)) { details += ' / HTTP ' + status; }
            playbackError('The stream could not load. Check server transcoding, or try Compatibility playback.', details);
          });
          hls.loadSource(url); if (current !== playGeneration) { return; } hls.attachMedia(video);
        } else { video.src = url; video.load(); }
      } catch (ignore) { if (current === playGeneration) { playbackError('The streaming player could not initialize in this browser.'); } return; }
      if (current !== playGeneration) { return; }
      setPlayerState('Loading video…'); watchStartup(current);
      if (!startPaused) { playVideo(); }
      if (current !== playGeneration) { return; }
    }
    if (isHls && !useNativeHls) {
      if (!mseHls()) { playbackError('The alternate streaming player is unavailable in this browser.'); return; }
      loadHlsPlayer(current, begin);
    } else { begin(); }
  }
  function hlsRuntimeReady() {
    return !!(window.Promise && window.Map && window.Set && window.Symbol && Object.assign && Object.entries && Array.from && Array.prototype.find && Array.prototype.findIndex && Array.prototype.includes && String.prototype.includes && String.prototype.startsWith && String.prototype.endsWith && Number.isFinite && Number.isNaN);
  }
  function loadPlayerScript(path, current, done) {
    var script = el('script'), complete = false, timer;
    function dispose() {
      clearTimeout(timer); script.onload = null; script.onerror = null;
      if (script.parentNode) { script.parentNode.removeChild(script); }
    }
    function finish(error) {
      if (complete) { return; } complete = true; dispose(); cancelPlayerScript = null;
      if (current !== playGeneration) { return; }
      if (error) { playbackError('The streaming player could not load. Please retry.'); }
      else { done(); }
    }
    cancelPlayerScript = function () { complete = true; dispose(); };
    script.src = path; script.onload = function () { finish(false); }; script.onerror = function () { finish(true); };
    timer = setTimeout(function () { finish(true); }, 20000);
    document.head.appendChild(script);
  }
  function loadHlsPlayer(current, done) {
    setPlayerState('Loading streaming player…');
    function library() {
      if (current !== playGeneration) { return; }
      if (window.Hls) { done(); }
      else { loadPlayerScript('../vendor/hls/hls.min.js', current, done); }
    }
    if (hlsRuntimeReady()) { library(); }
    else {
      // The TV frontend itself needs no ES6 APIs. Load the compatibility bundle
      // only when hls.js needs missing built-ins on an older TV such as Tizen 2.4.
      loadPlayerScript('../vendor/core-js/core-js-bundle.min.js', current, function () {
        if (!hlsRuntimeReady()) { playbackError('The streaming player needs JavaScript features unavailable in this browser.'); return; }
        library();
      });
    }
  }
  function playbackPaused() {
    if (nativePlayer && nativePlayer.active) { return nativePlayer.isPauseRequested(); }
    // A decoder is also paused while preparing. Only trust it once playback has started.
    return playbackStarted ? media().paused : startPaused || awaitingPlayGesture;
  }
  function playVideo() {
    if (episodeFlow && episodeFlow.finished) {
      if (episodeFlow.countdownPaused) { episodeFlow.countdownPaused = false; }
      else { startFollowingEpisode(episodeFlow); }
      return;
    }
    startPaused = false; awaitingPlayGesture = false;
    if (!playback) { updatePlayButton(); return; }
    var current = playGeneration;
    // A paused cast can already be reporting to Jellyfin before its first frame.
    if (!player.hidden && !playback.hasPlayed) { watchStartup(current); }
    function failed(error) {
      if (current !== playGeneration || player.hidden || (error && error.name === 'AbortError')) { return; }
      if (error && (error.name === 'NotSupportedError' || error.name === 'SecurityError')) {
        playbackError(error.name === 'NotSupportedError' ? 'This browser rejected the video stream.' : 'The browser blocked access to the video stream.', 'Play: ' + error.name); return;
      }
      // A permission prompt is not a paused start. Wait for a real Play gesture
      // without reporting a session or timing out while metadata is pending.
      awaitingPlayGesture = true; clearTimeout(bufferingTimer);
      setPlayerState('Press Play to start the video.'); updatePlayButton(); focus(document.getElementById('toggle-play'));
    }
    try {
      var promise = media().play();
      updatePlayButton();
      if (promise && promise['catch']) { promise['catch'](failed); }
    } catch (error) { failed(error); }
  }
  function cancelEpisodeFlow() {
    var flow = episodeFlow; episodeFlow = null;
    if (flow) {
      clearInterval(flow.timer);
      if (flow.request) { flow.request.abort(); }
      if (flow.sourceCheck) { flow.sourceCheck.abort(); }
      if (flow.panel && flow.panel.parentNode) { flow.panel.parentNode.removeChild(flow.panel); }
    }
    document.getElementById('player-actions').hidden = false;
    ['previous-episode', 'next-episode'].forEach(function (id) { var control = document.getElementById(id); control.hidden = true; control.disabled = true; });
  }
  function currentEpisodeFlow(flow) {
    return episodeFlow === flow && session === flow.target.session && server === flow.target.server && !player.hidden;
  }
  function retryableQueueError(error) {
    return error && !error.missingSource && (error.retryable || !error.status || error.status === 408 || error.status === 429 || error.status >= 500);
  }
  function loadFollowingEpisode(flow) {
    if (flow.request) { flow.request.abort(); }
    flow.progress = Object.create(null);
    flow.nextReady = false; flow.previousReady = false; flow.nextError = null; flow.previousError = null;
    flow.previous = null; flow.next = null;
    document.getElementById('previous-episode').disabled = true;
    document.getElementById('next-episode').disabled = true;
    function previousReady(error, previous) {
      if (!currentEpisodeFlow(flow)) { return; }
      flow.previousReady = true; flow.previousError = error; flow.previous = error ? null : previous;
      document.getElementById('previous-episode').disabled = !flow.previous && !retryableQueueError(error);
      if (flow.finished) { showFollowingEpisode(flow); }
      else if (flow.options.pendingSkip && flow.options.pendingSkip.previous) { applySkip(flow); }
    }
    function nextReady(error, next) {
      if (!currentEpisodeFlow(flow)) { return; }
      flow.nextReady = true; flow.nextError = error; flow.next = error ? null : next;
      document.getElementById('next-episode').disabled = !flow.next && !retryableQueueError(error);
      if (flow.finished) { showFollowingEpisode(flow); }
      else if (flow.options.pendingSkip && !flow.options.pendingSkip.previous) { applySkip(flow); }
    }
    if (flow.options.queue) {
      flow.request = findQueueItems(flow, nextReady, previousReady);
      return;
    }
    capturePendingProgress(flow.progress);
    var requests = [];
    function adjacentReady(error, item, ready) {
      if (!currentEpisodeFlow(flow)) { return; }
      var saved = item && rememberedEpisodeSource(item);
      if (!saved || !saved.Id || mediaSourceById(item, saved.Id)) { ready(error, item); return; }
      // Only use a replacement confirmed by PlaybackInfo if the recording ended.
      // Resolve each direction independently so a slow lookup cannot block the other.
      requests.push(discoverPlaybackSource(item, saved.Id, flow.target, function (failure) {
        ready(failure && !failure.replacement ? failure : null, item);
      }));
    }
    requests.push(findNextEpisode(flow.item, flow.target, function (error, next, previous) {
      adjacentReady(error, previous, previousReady);
      adjacentReady(error, next, nextReady);
    }));
    flow.request = { abort: function () { requests.forEach(function (req) { req.abort(); }); } };
  }
  function queueIndexAt(queue, offset) {
    // A skip counts playable titles. Keep the original slot numbers for
    // the phone's queue and its per-version track selections.
    var index = queue.index, step = offset < 0 ? -1 : 1;
    while (offset && queue.ids[index]) {
      index += step;
      if (!queue.missing || !queue.missing[index]) { offset -= step; }
    }
    return index;
  }
  function findQueueItems(flow, nextReady, previousReady) {
    var queue = flow.options.queue, slots = Object.create(null), stopped = false;
    // A later skip still depends on the entries it crosses. Share in-flight
    // lookups by original queue index until we leave this title.
    function lookup(index) {
      if (!queue.ids[index]) { return null; }
      if (slots[index]) { return slots[index]; }
      var slot = slots[index] = {}, id = queue.ids[index], saved = queue.selections[index];
      var progress = pendingProgress(id);
      slot.request = loadPlaybackItem(id, saved && saved.Id, flow.target, function (failure, item) {
        if (stopped || !currentEpisodeFlow(flow)) { return; }
        slot.request = null;
        var step = index < queue.index ? -1 : 1;
        if (failure && failure.missingItem) {
          var skip = flow.options.pendingSkip;
          if (!queue.missing) { queue.missing = []; }
          queue.missing[index] = true;
          // If deleting a crossed title or the destination pushes a jump
          // past the end, keep the last reachable title in that direction.
          if (skip && skip.offset * step > 1 && !queue.ids[queueIndexAt(queue, skip.offset)]) {
            skip.offset -= step;
          }
        }
        // A finished recording can now be available only as a saved file.
        if (failure && failure.replacement) {
          queue.selections[index] = null;
          failure = null;
        }
        if (!failure) {
          item.queueIndex = index;
          applyProgress(item, pendingProgress(id) || progress);
        }
        slot.error = failure;
        slot.item = item;
        update(step);
      }, 'queue');
      return slot;
    }
    function update(step) {
      var previous = step < 0;
      if (!(previous ? flow.previousReady : flow.nextReady)) {
        var neighbor = lookup(queueIndexAt(queue, step));
        // Running out of titles after deleted entries is normal completion.
        if (!neighbor || !neighbor.request) {
          var ready = previous ? previousReady : nextReady;
          ready(neighbor && neighbor.error, neighbor && neighbor.item);
          return;
        }
      }
      var skip = flow.options.pendingSkip;
      if (skip && skip.previous === previous) {
        if (flow.finished) { showFollowingEpisode(flow); } else { applySkip(flow); }
      }
    }
    function loadSkip(skip) {
      if (!skip) { return; }
      var index = queueIndexAt(queue, skip.offset);
      // A temporary failure is retryable on the next explicit command.
      if (slots[index] && retryableQueueError(slots[index].error)) {
        delete slots[index];
        if (Math.abs(skip.offset) === 1) {
          if (skip.previous) { flow.previousReady = false; flow.previousError = null; }
          else { flow.nextReady = false; flow.nextError = null; }
          document.getElementById(skip.previous ? 'previous-episode' : 'next-episode').disabled = true;
        }
      }
      lookup(index);
    }
    function jumpTarget(skip) {
      var index = queueIndexAt(queue, skip.offset), step = skip.previous ? -1 : 1;
      var destination = lookup(index);
      if (!destination) { return { error: { message: 'The queued title is unavailable.' } }; }
      if (destination.request) { return null; }
      // A missing intermediate title can move the target farther along the
      // queue. At the last slot no later destination is possible.
      if (queue.ids[index + step]) {
        for (var i = queue.index + step; i !== index; i += step) {
          if (queue.missing && queue.missing[i]) { continue; }
          if (lookup(i).request) { return null; }
        }
      }
      return destination;
    }
    update(1); update(-1);
    loadSkip(flow.options.pendingSkip);
    return { loadSkip: loadSkip, jumpTarget: jumpTarget, abort: function () {
      stopped = true;
      Object.keys(slots).forEach(function (key) {
        if (slots[key].request) { slots[key].request.abort(); }
      });
    } };
  }
  function applyWatchedStatus(item, played, newerStop) {
    var id = item.Id, detail = detailPlayback && detailPlayback.item.Id === id ? detailPlayback : null;
    // A newer stop owns the position. Keep its snapshot current for quick replays.
    var progress = newerStop || { PlaybackPositionTicks: 0, PlayedPercentage: played ? 100 : 0 };
    progress.Played = played;
    [item, cachedEpisode(id), detail && detail.item, playbackItem].forEach(function (entry) {
      if (entry && entry.Id === id) { applyProgress(entry, progress); }
    });
    if (pendingDetail && pendingDetail.id === id) { pendingDetail.progress = progress; }
    // The queue lookup may still be in flight or already have a stale neighbor.
    if (episodeFlow) { episodeFlow.progress[id] = progress; }
    if (detail) { detail.refresh(); }
    refreshPosters(item);
    return progress;
  }
  // Jellyfin may apply an earlier UserData write after a more recent Stopped
  // report. Serialize repairs per item, including any explicit watched change.
  function saveRewatchPosition(id, progress, repair) {
    var save = positionSaves[id];
    if (save && save.session === session && save.server === server) {
      // A partial stop owns the position but cannot acknowledge a failed
      // watched change. Keep that change on the retry or the next repair.
      var carry = typeof progress.Played !== 'boolean' && typeof save.progress.Played === 'boolean';
      if (carry) {
        progress.Played = progress.rewatch ? progress.rewatch.Played : save.progress.Played;
      }
      if (!save.failed || (carry && !progress.rewatch && !repair && save.retryPending)) {
        save.progress = progress;
        return;
      }
      delete positionSaves[id];
      if (carry && !progress.rewatch) { repair = true; }
    }
    if (!repair) { return; }
    save = { session: session, server: server, progress: progress };
    positionSaves[id] = save;
    function position() { return (save.progress.rewatch || save.progress).PlaybackPositionTicks; }
    function write() {
      var data = { PlaybackPositionTicks: position() };
      // A completed movie and a manual watched edit can both have position
      // zero. An ordinary stop or rewatch repair only owns the position.
      if (typeof save.progress.Played === 'boolean') { data.Played = save.progress.Played; }
      request('POST', '/UserItems/' + encodeURIComponent(id) + '/UserData', { UserId: save.session.userId },
        data, function (error) {
          if (positionSaves[id] !== save) { return; }
          if (session === save.session && server === save.server) {
            if (position() !== data.PlaybackPositionTicks || save.progress.Played !== data.Played) { write(); return; }
            if (error) {
              save.failed = true;
              showNotice('Could not save the resume position to Jellyfin. It is available for this session.');
              // Retry transient failures once with the latest position.
              if (!save.retried && (!error.status || error.status >= 500)) {
                save.retried = true;
                save.retryPending = true;
                setTimeout(function () {
                  if (positionSaves[id] !== save || session !== save.session || server !== save.server) { return; }
                  save.failed = false; save.retryPending = false;
                  write();
                }, 2000);
              }
              return;
            }
          }
          delete positionSaves[id];
        }, false, save);
    }
    write();
  }
  function saveWatchedEdit(item, played, done, target) {
    var completion = !!target && played;
    var id = item.Id, edit = { session: session, server: server, completed: completion,
      savingCompletion: completion, deleting: !played, stop: target && target.stop };
    // Only stops after a manual request can override its confirmed reset.
    // Keep earlier rewatch progress on the completion in case the edit fails.
    var previous = pendingEdits[id];
    if (!target && previous && previous.completed && previous.session === session && previous.server === server) {
      edit.reserved = previous;
      edit.completed = true;
    }
    pendingEdits[id] = edit;
    request(played ? 'POST' : 'DELETE', '/UserPlayedItems/' + encodeURIComponent(id), { UserId: session.userId }, null, function (error, result) {
      var current = pendingEdits[id];
      edit.deleting = false;
      if (current && current === edit.newerCompletion) {
        // This DELETE arrived after the newer completion. Reassert that
        // completion only if another edit hasn't superseded it in turn.
        delete pendingEdits[id];
        if (!error) { saveCompletion(item, current, done); }
        else { done(); }
        return;
      }
      if (completion && current && current.reserved === edit) {
        // The automatic POST finished first. Apply it with the latest stop
        // and leave the manual request free to supersede it on success.
        if (current.stop) { edit.stop = current.stop; }
        current.reserved = null;
        current.completed = false;
      } else if (current === edit) {
        delete pendingEdits[id];
      } else { done(); return; }
      if (error && edit.reserved) {
        if (edit.stop) { previous.stop = edit.stop; }
        // Only a Stopped callback deferred by this edit needs a new POST.
        if (previous.stopReturned) { saveCompletion(item, previous, done); return; }
        pendingEdits[id] = previous;
      }
      if (error && completion && detailPlayback && detailPlayback.item.Id === id) { detailPlayback.refresh(); }
      if (!error && session === edit.session && server === edit.server) {
        var watched = result && typeof result.Played === 'boolean' ? result.Played : played;
        if (watched && completion && current === edit && target.earlierDelete && target.earlierDelete.deleting) {
          edit.completed = false;
          edit.savingCompletion = false;
          target.earlierDelete.newerCompletion = edit;
          pendingEdits[id] = edit;
        }
        // A completion POST can reach Jellyfin after a confirmed DELETE.
        // Repeat the DELETE only if no newer edit or completion took its place.
        if (edit.restoreUnwatched && watched) { saveWatchedEdit(item, false, done, edit); return; }
        if (!watched && edit.reserved && edit.reserved.savingCompletion) {
          previous.completed = false;
          previous.restoreUnwatched = true;
          previous.stop = edit.stop;
          pendingEdits[id] = previous;
        }
        var confirmed = applyWatchedStatus(item, watched, edit.stop);
        if (!edit.stop) {
          // An older Stopped request can still land after this edit. Keep
          // tracking it so the last response restores the confirmed position.
          var stops = pendingStops[id];
          if (stops && stops.latest.session === session && stops.latest.server === server) {
            edit.progress = confirmed;
            stops.latest = edit;
          }
          saveRewatchPosition(id, confirmed);
        }
        // Either watched-status edit can reset a more recent Stopped position on the server.
        // Keep the open grid usable while the position update propagates.
        if (episodeBrowser && episodeBrowser.rewatch && episodeBrowser.rewatch.id === id) { episodeBrowser.rewatch = null; }
        if (edit.stop && resumePosition(item) && (!result || !result.PlaybackPositionTicks)) {
          // The viewer can leave and reopen the series before this save finishes.
          var progress = { rewatch: edit.stop };
          if (episodeBrowser && episodeBrowser.seriesId === item.SeriesId) { episodeBrowser.rewatch = { id: id, progress: progress }; }
          saveRewatchPosition(id, progress, true);
        }
        // Home shelf membership changes on manual edits too. Keep any newer
        // playback lookup alive and leave a newer rewatch position alone.
        if (!edit.stop && player.hidden) {
          if (route.name === 'home') {
            if (focusShelf(document.activeElement)) { saveScreenFocus(); }
            renderRoute(true);
          } else if (!completion && episodeBrowser && episodeBrowser.seriesId === item.SeriesId && episodeBrowser.refreshNext) {
            // Back may already have restored the series. Keep its grid and cursor.
            episodeBrowser.refreshNext();
          } else if (completion && route.id === item.SeriesId && (route.name === 'episodes' || route.name === 'detail')) {
            renderRoute(true);
          }
        }
      }
      done(error);
    }, false, edit);
  }
  function saveCompletion(item, target, done) {
    if (session !== target.session || server !== target.server) { done({ message: 'Your session changed.' }); return; }
    saveWatchedEdit(item, true, done, target);
  }
  function selectedTrack(source, type, index, allowUntagged) {
    var stream = findTrack(source, type, index);
    if (!stream) { return null; }
    var tag = C.languageTag(stream.Language), language = tag.split('-')[0];
    // On the same recording the index still identifies the selected role,
    // including forced subtitles, even if the stream has no language tag.
    if (!language && !allowUntagged) { return null; }
    return { Type: type, Language: language, variant: tag !== language ? tag : null, IsForced: stream.IsForced,
      audioRole: type === 'Audio' ? C.audioRole(stream) : null };
  }
  function conflictingTrackChange(source, options) {
    var audio = options.trackChange.audio && findTrack(source, null, options.audio);
    var subtitle = options.trackChange.subtitle && options.subtitle >= 0 && findTrack(source, null, options.subtitle);
    return (audio && audio.Type !== 'Audio') || (subtitle && subtitle.Type !== 'Subtitle');
  }
  function selectedFileTracks(item, options) {
    var file = mediaSourceById(item, librarySourceId(item));
    var subtitle = selectedTrack(file, 'Subtitle', options.subtitle, true);
    if (subtitle && !subtitle.Language) {
      if (subtitle.IsForced) { subtitle.preferredIndex = options.subtitle; }
      else { subtitle = null; }
    }
    return [selectedTrack(file, 'Audio', options.audio), subtitle].filter(Boolean);
  }
  function matchDiscoveredTracks(source, tracks, options, matched) {
    // Keep unmatched choices for the playback POST, which may list more tracks.
    return tracks.filter(function (track) {
      var name = track.Type === 'Audio' ? 'audio' : 'subtitle';
      options[name] = matchingTrack(source.MediaStreams, track, options[name]);
      if (!matchesPreference(findTrack(source, track.Type, options[name]), track)) { return true; }
      matched.push(track);
      return false;
    });
  }
  function recordingTrack(source, library, type, index, saved) {
    // copyPlaybackTracks has already merged explicit corrections into the
    // discovery result. The raw POST alone can lack the selected role.
    var listed = selectedTrack(library, type, index, true);
    if (listed && listed.Language) { return listed; }
    var active = selectedTrack(source, type, index, true);
    if (active && active.Language) { return active; }
    return saved || active || listed;
  }
  function restoreRecordingTracks(item, options, source, previousItem) {
    var previous = previousItem && mediaSourceById(previousItem, source.Id);
    var remembered = rememberedTracks(item, options, source.Id);
    var matched = [], unavailable = false;
    function restore(type, name) {
      var index = options[name];
      if (index == null || index < 0) { return; }
      // A manual change in the detail controls takes priority over the last
      // playback. Only reuse its language for the same version and selection.
      var saved = remembered && remembered[name] === index && remembered[name + 'Track'];
      var original = saved || selectedTrack(previous, type, index, true) || { Type: type };
      if (options.trackChange && options.trackChange[name]) {
        var current = findTrack(source, null, index);
        // The old index can still be plausible when a role flag is absent
        // or two regions share a language. Prefer a confirmed match before
        // asking Jellyfin to open a stream at the old index.
        var replacement = matchingTrack(source.MediaStreams, original, index);
        var matchedChoice = matchesPreference(findTrack(source, type, replacement), original);
        if (current && !conflictsWithPreference(current, original) && (replacement === index || !matchedChoice)) {
          // The index can change again between discovery and the playback
          // POST. Carry the selected language through both responses.
          var choice = original.Language ? original : selectedTrack(source, type, index, true);
          if (choice) { matched.push(choice); }
          return;
        }
        if (!matchedChoice) {
          // Keep the working decoder until the requested change is confirmed.
          unavailable = true;
          return;
        }
        options[name] = replacement;
        matched.push(original);
        return;
      }
      options[name] = matchingTrack(source.MediaStreams, original, index);
      // Discovery may list only the default track. Keep the preference for
      // the playback POST even when no index can safely be sent yet.
      if (original.Language || original.audioRole || original.IsForced != null) {
        if (options[name] == null || options[name] < 0) {
          // Use the old index only to break ties on this recording. Never
          // send it unless the playback response confirms the track.
          original = Object.create(original);
          original.preferredIndex = index;
        }
        matched.push(original);
      }
      if (type === 'Audio' && options.audio != null && options.audio !== index) { options.restoredAudio = original; }
    }
    restore('Audio', 'audio');
    restore('Subtitle', 'subtitle');
    return unavailable ? null : matched;
  }
  function conflictsWithPreference(stream, track) {
    if (stream.Type !== track.Type) { return true; }
    var language = C.languageCode(stream.Language);
    if (language && track.Language && language !== C.languageCode(track.Language)) { return true; }
    if (track.Type === 'Subtitle') { return stream.IsForced != null && !!stream.IsForced !== !!track.IsForced; }
    // Missing commentary/description flags do not prove a special track
    // became regular audio. A newly identified special role is definitive.
    var role = C.audioRole(stream);
    if (role !== 'main') { return track.audioRole && role !== track.audioRole; }
    return (track.audioRole === 'description' && stream.IsAudioDescription === false) ||
      (track.audioRole === 'commentary' && stream.IsCommentary === false);
  }
  // A regular soundtrack in the right language is only a fallback until
  // PlaybackInfo confirms whether the requested audio role is available.
  function matchesPreference(stream, track, allowMissingLanguage) {
    if (!stream || stream.Type !== track.Type) { return false; }
    var language = C.languageCode(stream.Language);
    if (track.Language && (language || !allowMissingLanguage) && language !== C.languageCode(track.Language)) { return false; }
    if (track.Type === 'Subtitle') { return !!stream.IsForced === !!track.IsForced; }
    return !track.audioRole || C.audioRole(stream) === track.audioRole;
  }
  function tracksWithSameRole(streams, original) {
    return (streams || []).filter(function (track) {
      if (track.Type !== original.Type || typeof track.Index !== 'number' || track.Index < 0) { return false; }
      if (original.Language && C.languageCode(track.Language)) { return false; }
      if (track.Type === 'Audio') { return C.audioRole(track) === original.audioRole; }
      return original.IsForced != null && track.IsForced === original.IsForced;
    });
  }
  function matchingTrack(streams, original, fallback) {
    var previous = original.preferredIndex != null ? original.preferredIndex : fallback;
    var first = null, exact = null, mainAudio = null, canValidate = false, valid = false;
    var language = C.languageCode(original.Language);
    for (var i = 0; streams && i < streams.length; i++) {
      var stream = streams[i];
      if (stream.Index === fallback && stream.Type && stream.Type !== original.Type) { canValidate = true; }
      // Audio without subtitles confirms the last subtitle disappeared.
      // An empty stream list can just mean the server omitted the metadata.
      if (original.Type === 'Subtitle' && stream.Type === 'Audio') { canValidate = true; }
      if (stream.Type !== original.Type) { continue; }
      canValidate = true;
      var candidate = C.languageCode(stream.Language);
      if (!language || !candidate) {
        if (stream.Index === fallback && !original.audioRole &&
            (original.IsForced == null || stream.IsForced == null)) { valid = true; }
        continue;
      }
      if (candidate !== language || !!stream.IsForced !== !!original.IsForced) { continue; }
      if (stream.Type === 'Audio') {
        var role = C.audioRole(stream);
        // Follow an explicit commentary or description choice when available.
        // Otherwise prefer a regular soundtrack in the selected language.
        if (role === 'main' && mainAudio === null) { mainAudio = stream.Index; }
        if (role !== original.audioRole) { continue; }
      }
      // Prefer the selected script or region within the requested role.
      // A matching index only breaks ties, as recordings can renumber tracks.
      if (original.variant && C.languageTag(stream.Language) === original.variant &&
          (exact === null || stream.Index === previous)) { exact = stream.Index; }
      if (first === null || stream.Index === previous) { first = stream.Index; }
    }
    if (exact !== null) { return exact; }
    if (first !== null) { return first; }
    // If either side lacks a language tag, keep a confirmed index or
    // require a unique role match. Never guess from the order of tracks.
    if (previous != null && previous >= 0) {
      var matches = tracksWithSameRole(streams, original);
      for (var f = 0; f < matches.length; f++) {
        if (matches[f].Index === previous) { return previous; }
      }
      if (matches.length === 1) { return matches[0].Index; }
      if (matches.length > 1) { valid = false; }
    }
    if (mainAudio !== null) { return mainAudio; }
    if (original.preferredIndex != null || (canValidate && !valid)) { return original.Type === 'Audio' ? null : -1; }
    return fallback;
  }
  function followingOptions(flow, next) {
    var previous = flow.item, options = flow.options, skip = options.pendingSkip;
    var queue = options.queue;
    applyProgress(next, flow.progress[next.Id] || pendingProgress(next.Id));
    // The requested slot may have been deleted. Restore and save preferences
    // on the actual destination without renumbering the phone's queue.
    var remembered = queue ? queue.selections[next.queueIndex] : rememberedEpisodeSource(next);
    var source = selectMediaSource(next, skip.checkedSourceId || (remembered && remembered.Id));
    var recheckSource = !skip.checkedSourceId && shouldRecheckSource(next, source);
    var sameCut = remembered && source && sameSourceId(remembered.Id, source.Id);
    // Play can arrive during lookup without changing a paused skip's resume point.
    var resume = resumePosition(next, true);
    var initial = skip.resume || skip.startPaused ? resume : 0;
    if (typeof skip.position === 'number') { initial = skip.position; }
    var position = Math.max(0, initial + (skip.seekOffset || 0));
    var seeking = typeof skip.position === 'number' || !!skip.seekOffset;
    var oldSourceId = flow.source && flow.source.Id || options.mediaSourceId;
    var oldSource = mediaSourceById(previous, oldSourceId);
    // A version can list languages while only the file identifies commentary.
    fillFileTracks(previous, oldSource);
    fillFileTracks(next, source);
    var tracksToMatch = null, needsTrackLookup = false, restoredAudio, matchedTracks = [];
    function track(type, index, fallback) {
      // Track indexes only carry over to the exact version previously played.
      if (sameCut) { fallback = type === 'Audio' ? remembered.audio : remembered.subtitle; }
      // A replay can retain the recording's selected languages even when
      // both the library and PlaybackInfo temporarily omit the tags.
      var selected = type === 'Audio' ? tracks.audioTrack : tracks.subtitleTrack;
      var original = (selected && selected.Language && selected) ||
        selectedTrack(oldSource, type, index) || selectedTrack(flow.source, type, index) ||
        (sameSourceId(oldSourceId, librarySourceId(previous)) && selectedTrack(previous, type, index));
      if (sameCut && fallback !== null && fallback >= 0) {
        // Previous should restore the role chosen on this cut. Only a stable
        // file can identify that choice by its old index alone.
        var recording = shouldRecheckSource(next, source);
        var saved = type === 'Audio' ? remembered.audioTrack : remembered.subtitleTrack;
        if (!recording && type === 'Audio') { saved = selectedTrack(source, type, fallback); }
        if (saved && (!original || (type === 'Audio' &&
            (!saved.Language || saved.Language === original.Language)))) {
          original = saved;
          if (recording && type === 'Audio') { restoredAudio = saved; }
        }
        if (!original && recording) { original = { Type: type }; }
      }
      if (!original) { return fallback; }
      var streams = source && source.MediaStreams;
      if (!skip.checkedSourceId && (!streams || !streams.length)) {
        streams = source && sameSourceId(source.Id, librarySourceId(next)) ? next.MediaStreams || [] : [];
      }
      streams = streams || [];
      var match = matchingTrack(streams, original, fallback);
      // A list containing other languages can still be incomplete. Keep
      // unmatched choices for the first POST without forcing another GET.
      var unmatched = original.Language && !matchesPreference(findTrack({ MediaStreams: streams }, type, match), original);
      var lookup = !skip.checkedSourceId && (recheckSource ||
        !streams.some(function (stream) { return stream.Type === type; }) ||
        (unmatched && streams.some(function (stream) { return stream.Type === type && !C.languageCode(stream.Language); })));
      if (lookup || unmatched) {
        if (!tracksToMatch) { tracksToMatch = []; }
        tracksToMatch.push(original);
        if (lookup) { needsTrackLookup = true; return fallback; }
      } else { matchedTracks.push(original); }
      return match;
    }
    // Match languages from the same working tracks that Previous will restore.
    var tracks = flow.selection || options;
    var implicitRecording = recheckSource && isRecording(next) && !remembered;
    return { mediaSourceId: !implicitRecording && source ? source.Id : null, bitrate: options.bitrate, compatibility: installed ? false : !!options.compatibility,
      audio: track('Audio', tracks.audio, null), subtitle: track('Subtitle', tracks.subtitle, -1),
      tracksToMatch: needsTrackLookup ? tracksToMatch : null,
      tracksForPost: needsTrackLookup ? null : tracksToMatch,
      matchedTracks: matchedTracks,
      restoredAudio: restoredAudio, recheckSource: recheckSource,
      explicitSeek: seeking, resumeOnPause: !seeking && !position ? resume : 0,
      position: position, startPaused: skip.startPaused, autoplay: skip.autoplay && next.Type === 'Episode',
      skippedId: previous.Id,
      queue: queue ? { ids: queue.ids, index: next.queueIndex, selections: queue.selections } : null,
      htmlPlayer: !!options.htmlPlayer, alternateHls: !!options.alternateHls };
  }
  function transitionToEpisode(item, options, fullscreen) {
    var next = { name: 'detail', id: item.Id, seriesId: item.SeriesId }, continuation = { fullscreen: fullscreen };
    // Load fresh controls for the destination while preserving the viewer's filter, including All.
    if (episodeBrowser && item.SeriesId === episodeBrowser.seriesId) {
      next.seasonId = episodeBrowser.selected;
      if (lastPlayerFocus && main.contains(lastPlayerFocus) && lastPlayerFocus.getAttribute('data-focus-key')) {
        continuation.returnFocus = lastPlayerFocus;
      }
    }
    navigate(isLiveChannel(item) ? { name: 'live', page: 0 } : next, true);
    if (pendingDetail && pendingDetail.id === item.Id) { pendingDetail.sources = item.MediaSources; }
    startPlayback(item, options, continuation);
  }
  function startFollowingEpisode(flow, automatic) {
    if (!currentEpisodeFlow(flow) || !flow.finished || flow.nextError || flow.options.pendingSkip) { return; }
    skipEpisode(false, automatic);
  }
  function requestSkip(options, previous, paused) {
    var queue = options.queue, pending = options.pendingSkip;
    // The outgoing decoder stays paused after Play targets a pending skip.
    if (pending) { paused = pending.startPaused; }
    var skip = { previous: previous, startPaused: paused, resume: paused };
    if (queue) {
      skip.offset = (pending ? pending.offset : 0) + (previous ? -1 : 1);
      if (!skip.offset) { options.pendingSkip = null; return true; }
      if (!queue.ids[queueIndexAt(queue, skip.offset)]) { return false; }
      skip.previous = skip.offset < 0;
    } else if (pending && pending.previous !== previous) {
      // A local grid lookup has only the two neighbors of the current episode.
      options.pendingSkip = null;
      return true;
    }
    options.pendingSkip = skip;
    return true;
  }
  function abandonSkip(flow, skip) {
    flow.options.pendingSkip = null;
    // A canceled or failed skip leaves the original stream in charge of Play.
    if (skip && skip.startPaused === false && !flow.finished && !flow.startError && playbackPaused()) { playVideo(); }
    updatePlayButton();
  }
  function holdSkippedStartup() {
    // This internal pause must not start a session at zero and overwrite
    // the resume position on Stop. A canceled skip reports on actual Play.
    reportPausedStart = false;
    pauseVideo();
  }
  function skipEpisode(previous, automatic) {
    var flow = episodeFlow;
    if (!flow || !currentEpisodeFlow(flow) || flow.syncError) { return; }
    if (selectionRequest) {
      // A track change keeps this queue. A new cast must keep its own destination.
      if (!automatic && pendingSelection && (pendingSelection.change || pendingTrackChange())) {
        pendingCastCommand(previous ? 'previoustrack' : 'nexttrack');
      }
      return;
    }
    var pending = flow.options.pendingSkip;
    if (!requestSkip(flow.options, previous, !flow.finished && playbackPaused())) { return; }
    var skip = flow.options.pendingSkip;
    // Capture the destination's play state before silencing a decoder that
    // is still starting. A canceled or failed skip restores it in abandonSkip.
    if (skip && !flow.finished && !playbackStarted && !playbackPaused()) { holdSkippedStartup(); }
    updatePlayButton();
    if (flow.options.queue) { flow.request.loadSkip(skip); }
    else if (skip && retryableQueueError(skip.previous ? flow.previousError : flow.nextError)) {
      // Local playback gets both neighbors in one request. Retry on demand
      // and leave the skip pending until the requested direction is ready.
      loadFollowingEpisode(flow);
    }
    if (skip) { skip.autoplay = !!automatic; }
    else if (flow.finished) { showFollowingEpisode(flow); return; }
    else { abandonSkip(flow, pending); }
    applySkip(flow);
  }
  function applySkip(flow) {
    var skip = flow.options.pendingSkip;
    // A completed neighbor lookup must not navigate away from a newer
    // cast. If validation keeps this queue, keepCurrentQueue resumes it.
    if (selectionRequest || pendingQueueCheck || (flow.finished && (!flow.syncDone || flow.syncError))) { return; }
    if (flow.sourceCheck) {
      if (flow.checkingSkip === skip) { return; }
      flow.sourceCheck.abort(); flow.sourceCheck = null; flow.checkingSkip = null;
    }
    var queue = flow.options.queue, item;
    if (skip && queue && Math.abs(skip.offset) > 1) {
      var destination = flow.request.jumpTarget(skip);
      if (!destination) { return; }
      if (destination.error) {
        abandonSkip(flow, skip);
        showNotice(destination.error.message);
        if (flow.startError) { playbackError(flow.startError, null, true); }
        return;
      }
      item = destination.item;
    } else if (skip) {
      if (skip.previous ? !flow.previousReady : !flow.nextReady) { return; }
      item = skip.previous ? flow.previous : flow.next;
    }
    if (!item) {
      if (skip) {
        var failure = skip.previous ? flow.previousError : flow.nextError;
        if (failure && (failure.missingSource || retryableQueueError(failure))) { showNotice(failure.message); }
      }
      abandonSkip(flow, skip);
      // A rejected stream still needs retry controls if the skip failed or was cancelled.
      if (flow.startError) { playbackError(flow.startError, null, true); }
      return;
    }
    var options = followingOptions(flow, item);
    if (options.recheckSource && !flow.finished) {
      // A prefetched recording can expire. Keep the current player and its
      // controls intact until PlaybackInfo confirms the stream or saved file.
      // The item may be the only indication that these tracks belong to
      // a growing recording. Keep it when merging the refreshed stream list.
      var candidate = { Id: item.Id, Type: item.Type, Status: item.Status, MediaSources: item.MediaSources };
      flow.checkingSkip = skip;
      flow.sourceCheck = discoverPlaybackSource(candidate, options.mediaSourceId, flow.target, function (error) {
        if (!currentEpisodeFlow(flow)) { return; }
        flow.sourceCheck = null; flow.checkingSkip = null;
        if (flow.options.pendingSkip !== skip) { return; }
        if (error && !error.replacement) {
          abandonSkip(flow, skip);
        } else {
          setPlaybackSources(item, candidate.MediaSources);
          skip.checkedSourceId = error ? error.replacement.Id : options.mediaSourceId || candidate.MediaSources[0].Id;
        }
        // Pause and Seek can change the pending skip while the check runs.
        if (flow.finished) { showFollowingEpisode(flow); }
        else { applySkip(flow); }
        if (error && !error.replacement) { showNotice(error.message); }
      });
      return;
    }
    transitionToEpisode(item, options, playerFullscreenState() || flow.fullscreen);
  }
  function showFollowingEpisode(flow) {
    if (!currentEpisodeFlow(flow) || !flow.finished || !flow.syncDone) { return; }
    if (!flow.syncError && flow.options.pendingSkip && !selectionRequest) {
      applySkip(flow);
      if (!currentEpisodeFlow(flow) || flow.options.pendingSkip) { return; }
    }
    if (flow.shown) { return; }
    var finding = flow.options.queue ? 'Finding the next title…' : 'Finding the next episode…';
    var finished = flow.item.Type === 'Episode' ? 'Episode finished.' : 'Finished playing.';
    if (!flow.syncError && !flow.nextReady) { setPlayerState(finding); return; }
    flow.shown = true;
    if (flow.syncError || flow.nextError) {
      flow.options.pendingSkip = null;
      var saving = !!flow.syncError, error = flow.syncError || flow.nextError;
      setPlayerState(finished);
      var loadError = flow.options.queue ? 'Could not load the next title. ' : 'Could not load the next episode. ';
      errorBox(flow.content, (saving ? 'Could not save watched status. ' : loadError) + error.message, function () {
        clear(flow.content); flow.shown = false;
        if (saving) {
          flow.syncDone = false; setPlayerState('Saving watched status…');
          saveCompletion(flow.item, flow.target, function (saveError) {
            if (!currentEpisodeFlow(flow)) { return; } flow.syncDone = true; flow.syncError = saveError; showFollowingEpisode(flow);
          });
        } else { setPlayerState(finding); loadFollowingEpisode(flow); }
      });
      return;
    }
    if (!flow.next) { stopPlayback(true); showNotice(flow.options.queue ? 'Finished playing.' : 'Finished playing. No more episodes.'); return; }
    var isEpisode = flow.next.Type === 'Episode', nextLabel = isEpisode ? 'Next episode' : 'Next title';
    flow.content.appendChild(el('h3', '', 'Up next: ' + (isEpisode ? episodeNumber(flow.next) + ' · ' : '') + flow.next.Name));
    flow.actions.insertBefore(button(isEpisode ? 'Play next episode' : 'Play next title', function () { startFollowingEpisode(flow); }, 'primary'), flow.cancel);
    if (!panel.contains(document.activeElement)) { focus(flow.cancel); }
    if (!autoplayEnabled()) { setPlayerState(finished); return; }
    flow.remaining = 5;
    function tick() {
      if (!currentEpisodeFlow(flow)) { clearInterval(flow.timer); return; }
      if (document.hidden || flow.countdownPaused || flow.options.pendingSkip) { return; }
      if (flow.remaining <= 0) { startFollowingEpisode(flow, true); return; }
      setPlayerState(nextLabel + ' starts in ' + flow.remaining + ' seconds.'); flow.remaining--;
    }
    if (flow.countdownPaused) { setPlayerState('Autoplay paused.'); }
    else { tick(); }
    flow.timer = setInterval(tick, 1000);
  }
  function finishEpisode() {
    var flow = episodeFlow;
    if (!flow || !playbackStarted || !currentEpisodeFlow(flow) || flow.finished) { return; }
    flow.finished = true; flow.fullscreen = playerFullscreenState();
    flow.panel = el('div', 'episode-transition'); flow.content = el('div'); flow.actions = el('div', 'actions');
    flow.cancel = button('Stop', stopSelectionPlayback);
    flow.actions.appendChild(flow.cancel); flow.panel.appendChild(flow.content); flow.panel.appendChild(flow.actions); panel.appendChild(flow.panel);
    stopPlayback(false, true, function (error) {
      if (!currentEpisodeFlow(flow)) { return; }
      flow.syncDone = true; flow.syncError = error; showFollowingEpisode(flow);
    }, { keepPlayer: true, preserveFullscreen: flow.fullscreen });
    document.getElementById('player-actions').hidden = true;
    setPlayerState(flow.item.Type === 'Episode' ? 'Saving watched status…' : 'Finishing playback…'); focus(flow.cancel);
  }
  // A track change can replace a stream before the phone polls. Keep the
  // earlier stream's positions without extending their individual lifetimes.
  function rememberPositions(id, options, stream, seekTicks) {
    var now = playbackClock(), expires = now + trackEchoWindow;
    Object.keys(recentStops).forEach(function (key) {
      if (recentStops[key].expires <= now) { delete recentStops[key]; }
    });
    var positions = recentStops[id] ? recentStops[id].positions : Object.create(null);
    Object.keys(positions).forEach(function (ticks) {
      if (positions[ticks].expires <= now) { delete positions[ticks]; }
    });
    if (stream && stream.reportedPositions) {
      // The incoming cut's PlaybackInfo may omit the outgoing cut entirely.
      // Keep its track indexes with the short-lived phone poll history.
      Object.keys(stream.reportedPositions).forEach(function (ticks) {
        positions[ticks] = { sourceId: stream.source.Id, source: stream.tracks, expires: stream.reportedPositions[ticks] };
      });
    } else {
      var entry = { sourceId: options.mediaSourceId, expires: expires };
      if (options.position > 0) { positions[Math.round(options.position * 10000000)] = entry; }
      if (seekTicks > 0) { positions[seekTicks] = entry; }
    }
    recentStops[id] = { expires: expires, positions: positions };
  }
  function playbackPosition() {
    var active = media();
    // AVPlay drops its seeking flag before reporting a rejected seek.
    // Keep the requested time for both the stop report and decoder recovery.
    if (seekPosition !== null && (active.seeking || (active === nativePlayer && active.error))) { return seekPosition; }
    return isFinite(active.currentTime) ? active.currentTime : lastPosition;
  }
  function reportedPositions(stream, now) {
    var positions = stream.reportedPositions || (stream.reportedPositions = Object.create(null));
    Object.keys(positions).forEach(function (ticks) {
      if (positions[ticks] <= now) { delete positions[ticks]; }
    });
    // Jellyfin advances an unpaused report by one second at a time. Only
    // include values a phone could have polled recently, even after sleep.
    if (stream.advancingSince != null) {
      var elapsed = Math.floor((now - stream.advancingSince) / 1000);
      for (var i = elapsed; i > 0 && i >= elapsed - trackEchoWindow / 1000; i--) {
        var ticks = stream.reportedTicks + i * 10000000;
        var until = Math.min(now, stream.advancingSince + (i + 1) * 1000) + trackEchoWindow;
        positions[ticks] = Math.max(positions[ticks] || 0, until);
      }
    }
    return positions;
  }
  // Progress can make a title active again in Jellyfin. Finish outgoing
  // reports before sending Stop, without blocking the decoder or controls.
  function postReport(kind, body, done, onExit) {
    if (!reportQueue || reportQueue.session !== session || reportQueue.server !== server) {
      reportQueue = { session: session, server: server, pending: [] };
    }
    var queue = reportQueue, last = queue.pending[queue.pending.length - 1];
    // Only the latest unsent progress for a stream is useful on a slow link.
    if (kind === 'Progress' && last && last.kind === kind && last.body.PlaySessionId === body.PlaySessionId) {
      last.body = body; return;
    }
    queue.pending.push({ kind: kind, body: body, done: done });
    if (onExit) { flushQueuedStops(); }
    flushReports(queue);
  }
  function flushReports(queue) {
    if (queue.active || !queue.pending.length) { return; }
    var entry = queue.active = queue.pending.shift(), timer;
    function advance() {
      queue.active = null;
      flushReports(queue);
    }
    // A slow Stop acknowledgement should not leave a new cast invisible
    // to the phone. A late Stop repairs the active session in stopped().
    if (entry.kind === 'Stopped') { timer = setTimeout(advance, 1000); }
    request('POST', '/Sessions/Playing' + (entry.kind ? '/' + entry.kind : ''), null, entry.body, function (error) {
      clearTimeout(timer);
      var late = queue.active !== entry;
      if (!late) { advance(); }
      if (entry.done) { entry.done(error, late); }
    }, false, queue);
  }
  function sendReport(kind, done, completed) {
    if (!playback || !playbackItem || !session || !playbackStarted) { if (done) { done(); } return; }
    var seconds = playbackPosition();
    if (completed) { seconds = Math.max(seconds, playbackItem.RunTimeTicks / 10000000 || 0); }
    var report = C.report(playbackItem.Id, playback, seconds, media().paused);
    // A phone may have polled the old position just before a seek, even
    // after a long pause. Keep every such position for the polling window.
    var now = playbackClock(), expires = now + trackEchoWindow;
    var positions = reportedPositions(playback, now);
    if (typeof playback.reportedTicks === 'number') { positions[playback.reportedTicks] = expires; }
    playback.reportedTicks = report.PositionTicks;
    playback.advancingSince = report.IsPaused || kind === 'Stopped' ? null : now;
    positions[report.PositionTicks] = expires;
    postReport(kind, report, done);
  }
  function exitPlayerFullscreen() {
    var current = document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement || document.mozFullScreenElement || document.msFullscreenElement;
    function exit(receiver, method) {
      if (typeof method !== 'function') { return; }
      try {
        var result = method.call(receiver);
        if (result && typeof result['catch'] === 'function') { result['catch'](function () {}); }
      } catch (ignore) {}
    }
    // Use the exit matching the active API, and leave unrelated fullscreen alone.
    if (current && (current === player || player.contains(current))) {
      if (document.fullscreenElement && document.exitFullscreen) { exit(document, document.exitFullscreen); }
      else if (document.webkitFullscreenElement || document.webkitCurrentFullScreenElement) { exit(document, document.webkitExitFullscreen || document.webkitCancelFullScreen); }
      else if (document.mozFullScreenElement) { exit(document, document.mozCancelFullScreen); }
      else if (document.msFullscreenElement) { exit(document, document.msExitFullscreen); }
    }
    // Native WebKit video fullscreen does not set a document fullscreen element.
    if (video.webkitDisplayingFullscreen) { exit(video, video.webkitExitFullscreen || video.webkitExitFullScreen); }
  }
  function pendingSeekPosition(change) {
    if (!change || typeof change.seekOffset !== 'number') { return null; }
    var base = typeof change.position === 'number' ? change.position :
      (playbackStarted ? playbackPosition() : playerOptions.position);
    return Math.max(0, base + change.seekOffset);
  }
  function trackStopReport() {
    // A second track lookup can own a newer seek while the first switch
    // still holds the only report for the stream that actually played.
    var report = pendingTrackReport, position = pendingSeekPosition(pendingTrackChange(true));
    if (position !== null && (playbackStarted || report)) {
      position = startupPosition(position, playback && media().duration, true);
      if (!report) { return C.report(playbackItem.Id, playback, position, media().paused); }
      report.PositionTicks = Math.round(position * 10000000);
    } else if (report && playerOptions.explicitSeek) {
      report.PositionTicks = Math.round(playerOptions.position * 10000000);
    }
    return report;
  }
  function stopPlayback(returnFocus, completed, done, options) {
    options = options || {};
    var keepPlayer = options.keepPlayer, changingTracks = options.changingTracks;
    var change = completed && pendingTrackChange();
    if (change) {
      cancelSelection();
      restorePendingSkip(change);
    }
    if (!(completed && keepPlayer)) { cancelEpisodeFlow(); }
    if (platform && platform.setPlaybackActive) { platform.setPlaybackActive(false); }
    var wasOpen = !player.hidden;
    var keepFullscreen = wasOpen && options.preserveFullscreen && isPlayerFullscreen();
    recoveryFullscreen = null;
    stopHealthChecks(); startPaused = false; awaitingPlayGesture = false;
    document.getElementById('resync-audio').disabled = true;
    playGeneration++; fullscreenFailure = null; clearInterval(progressTimer); clearTimeout(controlsTimer); controlsTimer = null; clearTimeout(bufferingTimer);
    if (cancelPlayerScript) { cancelPlayerScript(); cancelPlayerScript = null; }
    if (playbackRequest) { playbackRequest.abort(); playbackRequest = null; }
    // A delayed detail response still needs these choices after playback closes.
    if (pendingDetail && playbackItem && pendingDetail.id === playbackItem.Id) { pendingDetail.options = playerOptions; }
    // A track switch replaces the decoder and encoder, but Jellyfin counts
    // every Playing as a new view. Keep a Stop ready if the new stream fails.
    if (changingTracks && playbackStarted) {
      pendingTrackReport = C.report(playbackItem.Id, playback, playbackPosition(), media().paused);
      playbackStarted = false;
    }
    var interrupted = !changingTracks && !completed && trackStopReport();
    if (interrupted) { pendingTrackReport = null; }
    var completedItem = completed && playbackStarted && playbackItem, reportTarget = { server: server, session: session };
    var stoppedId = interrupted ? interrupted.ItemId : playbackStarted && playbackItem && playbackItem.Id;
    if (episodeBrowser && episodeBrowser.rewatch && episodeBrowser.rewatch.id === stoppedId) { episodeBrowser.rewatch = null; }
    // A recast can start the same title before the previous Stop arrives.
    var stops = stoppedId && pendingStops[stoppedId];
    if (stoppedId) {
      if (!stops || stops.latest.session !== session || stops.latest.server !== server) {
        stops = pendingStops[stoppedId] = { remaining: 0 };
      }
      stops.remaining++;
      stops.latest = reportTarget;
    }
    // Reserve the watched edit before Stopped returns. A replay can replace
    // the resume position, but only a newer watched edit supersedes completion.
    if (completedItem) {
      var earlier = pendingEdits[stoppedId];
      var deleting = earlier && earlier.deleting && earlier.session === session && earlier.server === server;
      if (completedItem.Type === 'Episode') {
        reportTarget.completed = true;
        if (deleting) { reportTarget.earlierDelete = earlier; }
        pendingEdits[stoppedId] = reportTarget;
        if (detailPlayback && detailPlayback.item.Id === stoppedId) { detailPlayback.refresh(); }
      } else if (deleting) {
        // Movies normally rely on Stopped. If the earlier DELETE succeeds,
        // reassert completion unless a later edit has taken its place.
        earlier.newerCompletion = reportTarget;
        pendingEdits[stoppedId] = reportTarget;
      } else { delete pendingEdits[stoppedId]; }
    }
    var stoppedGeneration = playGeneration;
    function stopped(error, late) {
      reportTarget.stopReturned = true;
      // Jellyfin clears the whole session on Stop, even for an older stream.
      // Restore the active item and tracks without counting another start.
      if (late && !error && stoppedId && playbackStarted && playGeneration !== stoppedGeneration &&
          session === reportTarget.session && server === reportTarget.server) {
        sendReport('Progress');
      }
      if (stops && pendingStops[stoppedId] === stops && --stops.remaining === 0) {
        delete pendingStops[stoppedId];
        // A failed final report or an older one landing last needs a position
        // repair. Keep the latest progress available while the repair runs.
        var latest = stops.latest;
        if ((error || latest !== reportTarget) && latest.progress && latest.session === session && latest.server === server) {
          saveRewatchPosition(stoppedId, latest.progress, true);
        }
      }
      if (reportTarget.completed && pendingEdits[stoppedId] === reportTarget) {
        delete pendingEdits[stoppedId];
        saveCompletion(completedItem, reportTarget, done || function () {}); return;
      }
      if (done) { done(); }
    }
    if (options.pageHide && (interrupted || playbackStarted)) {
      postReport('Stopped', interrupted || C.report(playbackItem.Id, playback, playbackPosition(), media().paused), stopped, true);
    } else if (interrupted) { postReport('Stopped', interrupted, stopped); }
    else { sendReport('Stopped', stopped, completed); }
    // A dismissed startup needs the same protection even without a Playing report.
    if (playbackItem) { rememberPositions(playbackItem.Id, playerOptions, playback); }
    // Keep the open detail screen in sync immediately, without refetching it
    // (and losing track/quality choices) or waiting for the stopped report.
    // A cancelled startup must not overwrite the existing resume point.
    if (interrupted || (playbackStarted && playbackItem && (!pendingSeek || completed) && (!completed || playbackItem.Type !== 'Episode'))) {
      var position = interrupted ? interrupted.PositionTicks / 10000000 : completed ? 0 : Math.max(0, playbackPosition());
      var userData = playbackItem.UserData || {}; userData.PlaybackPositionTicks = Math.round(position * 10000000);
      if (completed) { userData.Played = true; userData.PlayedPercentage = 100; }
      else if (playbackItem.RunTimeTicks) { userData.PlayedPercentage = Math.min(100, userData.PlaybackPositionTicks / playbackItem.RunTimeTicks * 100); }
      playbackItem.UserData = userData;
      reportTarget.progress = { PlaybackPositionTicks: userData.PlaybackPositionTicks, PlayedPercentage: userData.PlayedPercentage };
      if (completed) { reportTarget.progress.Played = true; }
      if (pendingEdits[stoppedId]) { pendingEdits[stoppedId].stop = reportTarget.progress; }
      saveRewatchPosition(stoppedId, reportTarget.progress);
      // A skip can retire the detail controls before the prefetched player item stops.
      var cached = cachedEpisode(stoppedId);
      if (cached) { applyProgress(cached, reportTarget.progress); }
      // Completed episodes wait for their watched save outside this block.
      refreshPosters(playbackItem);
      if (playerOptions) { playerOptions.position = position; }
      if (pendingDetail && pendingDetail.id === playbackItem.Id) {
        pendingDetail.progress = { PlaybackPositionTicks: userData.PlaybackPositionTicks,
          PlayedPercentage: userData.PlayedPercentage, Played: userData.Played };
      }
      if (detailPlayback && detailPlayback.item.Id === playbackItem.Id) {
        applyProgress(detailPlayback.item, userData);
        detailPlayback.refresh();
      }
    }
    if (playback && playback.playSessionId && session) { request('DELETE', '/Videos/ActiveEncodings', { deviceId: deviceId, playSessionId: playback.playSessionId }, null, function () {}); }
    if (playback && playback.source.LiveStreamId && session) { request('POST', '/LiveStreams/Close', { LiveStreamId: playback.source.LiveStreamId }, null, function () {}); }
    playbackStarted = false; playback = null; playbackItem = null;
    // Request exit before hiding the element or clearing src: old WebKit can
    // otherwise lose the fullscreen state while its fullscreen surface stays up.
    if (wasOpen && !keepPlayer && !keepFullscreen) { exitPlayerFullscreen(); }
    // Episode transitions and decoder recovery both keep the player visible.
    // Retain the old source until replacement when preserving fullscreen.
    player.hidden = !(keepPlayer || keepFullscreen);
    if (hls) { hls.destroy(); hls = null; }
    if (nativePlayer) { nativePlayer.close(); }
    video.pause();
    if (!keepFullscreen) { video.removeAttribute('src'); }
    clear(video); if (wasOpen && !keepFullscreen) { video.load(); }
    pendingSeek = 0; lastPosition = 0; seekPosition = null; updateTimeline(); document.body.className = keepPlayer || keepFullscreen ? 'playing' : '';
    if (returnFocus && !keepFullscreen) {
      if (lastPlayerFocus && lastPlayerFocus !== main && lastPlayerFocus.getClientRects().length) {
        focus(lastPlayerFocus);
        // Watched and resume controls can change the header height during playback.
        if (episodeBrowser && typeof episodeBrowser.focusTop === 'number' && lastPlayerFocus.getAttribute('data-focus-key')) {
          window.scrollBy(0, lastPlayerFocus.getBoundingClientRect().top - episodeBrowser.focusTop);
        }
      }
      else if (detailPlayback) { focus(detailPlayback.button); }
      else { restoreFocus(); }
    }
    if (!keepPlayer) { lastPlayerFocus = null; }
  }
  function stopSelectionPlayback() {
    // Read any pending seek before aborting its lookup.
    stopPlayback(true); cancelSelection();
  }
  function playbackError(message, extra, negotiationFailed) {
    var item = playbackItem, options = playerOptions, nativeStream = playbackTransport === 'Native HLS';
    if (negotiationFailed && episodeFlow && options.pendingSkip) {
      // Let the pending skip finish for both local episodes and cast queues.
      // applySkip restores this error if the destination is unavailable.
      episodeFlow.startError = message;
      setPlayerState('Loading queued title…');
      return;
    }
    var recovery = { budget: recoveryBudget, paused: playbackPaused(),
      returnFocus: lastPlayerFocus, fullscreen: recoveryFullscreen };
    if (installed && session && item && options && !negotiationFailed) {
      installed.forgetStrategy(options);
      var retry = {}, key, retryMessage = '';
      for (key in options) { if (Object.prototype.hasOwnProperty.call(options, key)) { retry[key] = options[key]; } }
      retry.position = options.live ? 0 : playbackStarted ? playbackPosition() : options.position;
      if (!options.compatibility) { retry.compatibility = true; retryMessage = 'Retrying playback with server conversion…'; }
      else if (nativePlayer && !options.htmlPlayer) { retry.htmlPlayer = true; retry.alternateHls = mseHls(); retryMessage = 'Retrying playback…'; }
      else if (!options.alternateHls && mseHls()) { retry.alternateHls = true; retryMessage = 'Retrying playback…'; }
      // A native prepare/seek can remain pending after a startup failure. Do
      // not queue the next attempt behind the same operation that just hung.
      if (retryMessage && nativePlayer && nativePlayer.active && nativePlayer.isBusy()) {
        retry.htmlPlayer = true; retry.alternateHls = mseHls();
      }
      if (retryMessage) {
        // Let startPlayback release the failed decoder as part of the same
        // track switch. A separate Stop here would end the viewing session.
        if (pendingTrackReport) {
          startPlayback(item, retry, { changingTracks: true }, recovery);
          showNotice(retryMessage);
          return;
        }
        stopPlayback(true, false, null, { preserveFullscreen: recovery.fullscreen }); showNotice(retryMessage);
        var retryGeneration = playGeneration, screenGeneration = generation;
        setTimeout(function () {
          if (retryGeneration === playGeneration && screenGeneration === generation && session) { startPlayback(item, retry, false, recovery); }
        }, 0);
        return;
      }
    }
    // Snapshot before stopPlayback unloads the media and clears its error state.
    var codes = ['No media error reported', 'MEDIA_ERR_ABORTED (1)', 'MEDIA_ERR_NETWORK (2)', 'MEDIA_ERR_DECODE (3)', 'MEDIA_ERR_SRC_NOT_SUPPORTED (4)'];
    var code = media().error && media().error.code;
    var details = [
      'TV player diagnostics v2',
      'Media: ' + (codes[code] || codes[0]),
      'Player: ' + playbackTransport + ' / ' + (playback ? playback.method : 'Not negotiated'),
      'Alternate player: ' + (mseHls() ? 'available' : 'unavailable'),
      'Compatibility: ' + (options && options.compatibility ? 'on' : 'off') + ' / Quality: ' + (options ? options.bitrate / 1000000 + ' Mbps' : 'unknown'),
      'Connection: page ' + window.location.protocol + ' / server ' + (server.indexOf('https:') === 0 ? 'https:' : 'http:'),
      'Media state: network ' + media().networkState + ' / ready ' + media().readyState
    ];
    if (extra) { details.push(extra); }
    stopPlayback(true); showNotice(message);
    if (options) { options.startPaused = recovery.paused; }
    var box = errorBox(main, message); playbackErrorBox = box;
    box.appendChild(el('pre', 'playback-details', details.join('\n')));
    if (!installed && item && options && nativeStream) {
      if (mseHls()) {
        box.appendChild(button('Try alternate streaming player', function () { options.alternateHls = true; startPlayback(item, options); }, 'primary'));
      } else { box.appendChild(el('p', 'muted', 'The alternate streaming player is unavailable in this browser.')); }
    }
    if (!installed && item && options && !options.compatibility && canHls()) {
      box.appendChild(button('Try Compatibility playback', function () { options.compatibility = true; startPlayback(item, options); }, 'primary'));
    }
    if (installed && item && options) {
      box.appendChild(button('Try again', function () {
        options.htmlPlayer = false; options.alternateHls = false; options.compatibility = false;
        options.tvAttempt = false; options.ignoreSavedStrategy = true; startPlayback(item, options);
      }, 'primary'));
    }
    box.appendChild(button('Dismiss', function () { clearPlaybackError(); focus(recovery.returnFocus); }));
    focus(box.querySelector('button'));
  }
  function seekPendingTarget(command, data) {
    if (pendingQueueCheck) { deferQueueSeek(command, data); return true; }
    // A fresh cast owns seeks even while the old movie is still playing.
    // A track change keeps the current timeline unless a skip is pending.
    var cast = pendingCastOptions();
    // Natural completion releases playbackItem while the skip is still loading.
    var queued = episodeFlow && episodeFlow.options.pendingSkip && episodeFlow.options;
    var incoming = cast || queued || (!playbackItem && pendingSelection && pendingSelection.options);
    if (!incoming || (playbackItem && (!cast || cast.trackChange) && !incoming.pendingSkip)) { return false; }
    if (cast) { pendingCastCommand(command, data); }
    else { pendingCommand(incoming, command, data); }
    return true;
  }
  function seek(delta) {
    if (seekPendingTarget(delta < 0 ? 'rewind' : 'fastforward')) { return; }
    // A phone seek during a track change can be ahead of the decoder clock.
    var pending = pendingSeekPosition(pendingTrackChange(true));
    if (pending !== null) { seekTo(pending + delta); return; }
    if (playbackItem && !playbackStarted) { seekTo(playerOptions.position + delta); return; }
    if (!playback) { return; }
    var duration = media().duration;
    if (!isFinite(duration) || duration <= 0) { showNotice('Seeking is not available yet.'); return; }
    seekTo((seekPosition === null ? media().currentTime : seekPosition) + delta);
  }
  function playbackClock() {
    return window.performance && typeof window.performance.now === 'function' ? window.performance.now() : new Date().getTime();
  }
  function resetHealth() {
    healthGeneration++; health.reset(); frameSample = null;
    if (frameCallback !== null && typeof video.cancelVideoFrameCallback === 'function') { video.cancelVideoFrameCallback(frameCallback); }
    frameCallback = null;
  }
  function stopHealthChecks() {
    clearInterval(healthTimer); healthTimer = null; resetHealth();
  }
  function sampleVideoFrame(current) {
    if (frameCallback !== null || media() !== video || typeof video.requestVideoFrameCallback !== 'function') { return; }
    var observation = healthGeneration;
    try {
      frameCallback = video.requestVideoFrameCallback(function (now, metadata) {
        if (current !== playGeneration || observation !== healthGeneration || player.hidden) { return; }
        frameCallback = null;
        // Account for a frame scheduled slightly ahead of this callback. The
        // callback and expected display time share the performance clock.
        var ahead = (metadata.expectedDisplayTime - now) / 1000;
        frameSample = isFinite(ahead) && Math.abs(ahead) < 0.25 && typeof metadata.mediaTime === 'number' ? {
          at: playbackClock(), drift: video.currentTime + ahead * (video.playbackRate || 1) - metadata.mediaTime
        } : null;
      });
    } catch (ignore) { frameCallback = null; frameSample = null; }
  }
  function startHealthChecks() {
    if (healthTimer !== null) { return; }
    var current = playGeneration;
    healthTimer = setInterval(function () {
      if (current !== playGeneration || player.hidden) { return; }
      var target = media(), now = playbackClock(), hasData = false, position = target.currentTime;
      var busy = nativePlayer && nativePlayer.active && nativePlayer.isBusy();
      var running = playbackStarted && !document.hidden && !target.paused && !target.error;
      if (target === video) {
        try {
          for (var i = 0; i < video.buffered.length; i++) {
            if (video.buffered.start(i) <= position && video.buffered.end(i) >= position + 2) { hasData = true; break; }
          }
        } catch (ignore) {}
      } else { hasData = target.readyState >= 3 && !busy; }
      var fault = health.sample({
        now: now, position: position, duration: target.duration, playing: running,
        buffering: playbackBuffering, seeking: !!target.seeking || !!pendingSeek || !!busy, hasData: hasData,
        frameDrift: frameSample && now - frameSample.at <= 1500 ? frameSample.drift : null
      });
      if (fault) { resyncAudio(true); return; }
      if (running && !playbackBuffering && !target.seeking && !busy && !pendingSeek) { sampleVideoFrame(current); }
      else { frameSample = null; }
    }, 1000);
  }
  function beginPlaybackReporting() {
    if (playbackStarted) { return; }
    delete playerOptions.resumeOnPause;
    delete playerOptions.explicitSeek;
    reportPausedStart = true;
    playback.idlePositionUntil = playbackClock() + phonePollInterval;
    strategyClock = new Date().getTime(); strategyPosition = media().currentTime;
    var kind = pendingTrackReport ? 'Progress' : '';
    pendingTrackReport = null;
    playbackStarted = true; sendReport(kind); progressTimer = setInterval(function () { sendReport('Progress'); }, 10000);
    document.getElementById('resync-audio').disabled = false; updateTimeline(); startHealthChecks();
  }
  function finishPausedStart() {
    if (!startPaused || player.hidden || !playback || pendingSeek || media().seeking ||
        (nativePlayer && nativePlayer.active && nativePlayer.isBusy())) { return; }
    playbackBuffering = false; clearTimeout(bufferingTimer);
    setPlayerState(''); updatePlayButton();
    // A track change in an existing session still owes a progress update.
    if (reportPausedStart || pendingTrackReport) {
      startPaused = false; beginPlaybackReporting();
    }
    showControls();
  }
  function resyncAudio(automatic) {
    if (!session || player.hidden || !playback || !playbackItem || !playbackStarted || pendingSeek || media().seeking ||
        (nativePlayer && nativePlayer.active && nativePlayer.isBusy())) { return; }
    var now = playbackClock(), budget = recoveryBudget;
    if (automatic && (budget.attempts >= 2 || (budget.lastAt !== null && now - budget.lastAt < 60000))) { return; }
    if (automatic) { budget.attempts++; }
    budget.lastAt = now;
    var item = playbackItem, options = {}, key, paused = media().paused, returnFocus = lastPlayerFocus;
    for (key in playerOptions) { if (Object.prototype.hasOwnProperty.call(playerOptions, key)) { options[key] = playerOptions[key]; } }
    options.position = options.live ? 0 : Math.max(0, isFinite(media().currentTime) ? media().currentTime : lastPosition);
    // Reopen the same strategy and choices. This fully resets the TV decoder,
    // just like exiting and starting again, without making the viewer navigate.
    startPlayback(item, options, false, { budget: budget, paused: paused, returnFocus: returnFocus,
      fullscreen: playerFullscreenState() });
    showNotice(options.live ? 'Resyncing audio at the live edge…' : 'Resyncing audio at your current position…');
  }
  function clearSupersededSeek() {
    // A local seek supersedes phone seeks on this queue, including a
    // proposed track change. Leave a potential fresh cast's start intact.
    var change = pendingTrackChange(true);
    if (change) { delete change.position; delete change.seekOffset; }
  }
  function startupPosition(position, duration, seeking) {
    // A seek past the end lands on the last second. A finished title
    // restarts. Wait for PlaybackInfo or the decoder before limiting seeks.
    if (!(duration > 0)) { return position; }
    if (seeking) { return Math.min(position, Math.max(0, duration - 1)); }
    return position >= duration ? 0 : position;
  }
  function seekTo(position, resuming) {
    if (!playbackItem || playerOptions.live || !isFinite(position)) { return; }
    if (!playbackStarted) {
      // Until the decoder is ready the latest seek replaces the initial resume point.
      delete playerOptions.resumeOnPause;
      playerOptions.explicitSeek = !resuming;
      var runtime = playback && (playback.source.RunTimeTicks / 10000000 || media().duration);
      position = startupPosition(Math.max(0, position), runtime, !resuming);
      rememberPositions(playbackItem.Id, playerOptions);
      pendingSeek = lastPosition = playerOptions.position = position;
      // Restoring progress on Pause is automatic. Keep any explicit seek
      // that arrived while a phone track change was loading.
      if (!resuming) { clearSupersededSeek(); }
      if (playback && media().readyState > 0) {
        try { media().currentTime = position; } catch (ignore) { /* Retry on canplay. */ }
      }
      updateTimeline(); return;
    }
    var duration = media().duration;
    if (!playback || pendingSeek || !isFinite(duration) || duration <= 0) { return; }
    try {
      var target = Math.max(0, Math.min(duration - 1, position));
      seekPosition = target; media().currentTime = target;
      clearSupersededSeek(); updateTimeline(); showControls();
    }
    catch (ignore) { seekPosition = null; updateTimeline(); showNotice('This browser could not seek in this stream.'); }
  }
  function updateTimeline() {
    var duration = isFinite(media().duration) ? media().duration : playbackItem && playbackItem.RunTimeTicks / 10000000 || 0;
    var seconds = seekPosition === null ? (playbackStarted ? media().currentTime : lastPosition) : seekPosition;
    seconds = Math.max(0, Number(seconds) || 0);
    var enabled = !!(playback && playbackStarted && !pendingSeek && !(playerOptions && playerOptions.live) && isFinite(media().duration) && media().duration > 0);
    timeline.tabIndex = enabled ? 0 : -1; timeline.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    timeline.setAttribute('aria-valuemax', String(Math.floor(duration || 0))); timeline.setAttribute('aria-valuenow', String(Math.floor(Math.min(seconds, duration || 0))));
    timeline.setAttribute('aria-valuetext', C.formatTime(seconds) + ' of ' + C.formatTime(duration));
    var percentage = duration ? Math.min(100, seconds / duration * 100) : 0;
    document.getElementById('timeline-progress').style.width = percentage + '%'; document.getElementById('timeline-thumb').style.left = percentage + '%';
    document.getElementById('player-time').textContent = C.formatTime(seconds) + ' / ' + C.formatTime(duration);
  }
  timeline.addEventListener('focus', showControls);
  timeline.addEventListener('blur', scheduleControlsHide);
  timeline.onclick = function (event) {
    if (timeline.tabIndex < 0) { return; } focus(timeline);
    var rect = timeline.getBoundingClientRect(), position = (event.clientX - rect.left) / rect.width * media().duration;
    if (!seekPendingTarget('seek', { SeekPositionTicks: Math.round(position * 10000000) })) { seekTo(position); }
  };
  document.getElementById('previous-episode').onclick = function () { skipEpisode(true); };
  document.getElementById('next-episode').onclick = function () { skipEpisode(false); };
  function pauseVideo() {
    if (episodeFlow && episodeFlow.finished) {
      if (autoplayEnabled()) {
        episodeFlow.countdownPaused = true;
        if (episodeFlow.timer) { setPlayerState('Autoplay paused.'); }
      }
      return;
    }
    clearTimeout(bufferingTimer);
    var active = media(), beforeClock = !playbackStarted &&
      (active === video ? video.readyState >= 1 : !active.paused);
    if (!playbackStarted && playbackItem) {
      startPaused = true;
      // A skip can already be negotiating when Pause arrives. An explicit
      // seek, including zero, takes precedence over the destination's progress.
      if (playerOptions.resumeOnPause) { seekTo(playerOptions.resumeOnPause, true); }
      setPlayerState('Paused');
    }
    active.pause();
    updatePlayButton();
    // HTML metadata may have arrived already. Neither player is guaranteed
    // to emit another startup event while paused.
    if (beforeClock && active.paused) { finishPausedStart(); }
  }
  function setLocalPaused(paused) {
    if (pendingQueueCheck) { applyCastCommand(pendingQueueCheck.options, paused ? 'pause' : 'play'); }
    var incoming = pendingSelection && pendingSelection.options;
    if (incoming) {
      [incoming, pendingSelection.change, pendingSelection.alternate].forEach(function (options) {
        if (!options) { return; }
        options.startPaused = paused;
        setPendingPaused(options, paused);
      });
      // Play targets the incoming cast. Only a track change continues the current title.
      if (!paused && (incoming.pendingSkip || !pendingTrackChange())) {
        pendingSelection.deferredPlay = playbackItem;
        updatePlayButton(); return;
      }
    }
    if (player.hidden) { return; }
    if (episodeFlow && episodeFlow.options.pendingSkip) {
      setPendingPaused(episodeFlow.options, paused);
      if (!paused) { updatePlayButton(); return; }
    }
    if (paused) { pauseVideo(); } else { playVideo(); }
  }
  function playControlPaused() {
    // The button controls the destination even when Next silences the decoder.
    var cast = pendingCastOptions();
    if (cast) { return !!(cast.pendingSkip || cast).startPaused; }
    if (episodeFlow && episodeFlow.options.pendingSkip) { return !!episodeFlow.options.pendingSkip.startPaused; }
    if (episodeFlow && episodeFlow.finished) {
      // With autoplay off, Up next is waiting for Play even though the decoder is closed.
      return episodeFlow.countdownPaused || !autoplayEnabled();
    }
    return playback && media() === video && video.readyState ? video.paused : playbackPaused();
  }
  function updatePlayButton() {
    if (!player.hidden) { document.getElementById('toggle-play').textContent = playControlPaused() ? 'Play' : 'Pause'; }
  }
  function togglePlay() {
    setLocalPaused(!playControlPaused());
    showControls();
  }
  document.getElementById('toggle-play').onclick = togglePlay;
  document.getElementById('seek-back').onclick = function () { seek(-30); };
  document.getElementById('seek-forward').onclick = function () { seek(30); };
  document.getElementById('resync-audio').onclick = function () { resyncAudio(false); };
  document.getElementById('stop-playback').onclick = stopSelectionPlayback;
  document.getElementById('hide-controls').onclick = hideControls;
  function isPlayerFullscreen() {
    var current = document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement || document.mozFullScreenElement || document.msFullscreenElement;
    return !!((current && (current === player || player.contains(current))) || video.webkitDisplayingFullscreen);
  }
  function playerFullscreenState() { return isPlayerFullscreen() ? { nativeVideo: !!video.webkitDisplayingFullscreen } : null; }
  function updateFullscreenButton() {
    var active = isPlayerFullscreen(); if (active) { fullscreenFailure = null; }
    document.getElementById('fullscreen').textContent = active ? 'Exit full screen' : 'Full screen';
  }
  function restoreRecoveryFullscreen() {
    if (!recoveryFullscreen || player.hidden || !playback) { return; }
    var previous = recoveryFullscreen; recoveryFullscreen = null;
    // Native WebKit video fullscreen may end when its source is replaced.
    // Restore it once the replacement is ready, preferring the same API.
    if (!isPlayerFullscreen()) { enterPlayerFullscreen(previous.nativeVideo); }
    else { updateFullscreenButton(); }
  }
  function enterPlayerFullscreen(preferVideo) {
    var attempts = [], index = 0, current = playGeneration;
    function add(receiver, name) { if (typeof receiver[name] === 'function') { attempts.push({ receiver: receiver, method: receiver[name] }); } }
    var videoMethods = ['webkitEnterFullscreen', 'webkitEnterFullScreen', 'requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen'];
    if (preferVideo) { videoMethods.forEach(function (name) { add(video, name); }); }
    ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen', 'mozRequestFullScreen', 'msRequestFullscreen'].forEach(function (name) { add(player, name); });
    if (!preferVideo) { videoMethods.forEach(function (name) { add(video, name); }); }
    function attempt() {
      if (current !== playGeneration || player.hidden) { return; }
      if (index >= attempts.length) { fullscreenFailure = null; showNotice('Video fills the page. This browser cannot hide its toolbar; try Full screen again once playback starts.'); return; }
      var next = attempts[index++], settled = false;
      function failed() { if (!settled) { settled = true; attempt(); } }
      fullscreenFailure = failed;
      try {
        var result = next.method.call(next.receiver);
        if (result && typeof result.then === 'function') { result.then(function () {
          settled = true; if (fullscreenFailure === failed) { fullscreenFailure = null; }
          if (current === playGeneration) { updateFullscreenButton(); }
        }, failed); }
        else { updateFullscreenButton(); }
      } catch (ignore) { failed(); }
    }
    attempt();
  }
  document.getElementById('fullscreen').onclick = function () {
    recoveryFullscreen = null;
    if (episodeFlow && episodeFlow.finished) { episodeFlow.fullscreen = null; }
    if (isPlayerFullscreen()) { exitPlayerFullscreen(); updateFullscreenButton(); }
    else { enterPlayerFullscreen(); }
  };
  ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach(function (name) { document.addEventListener(name, updateFullscreenButton); });
  ['fullscreenerror', 'webkitfullscreenerror', 'mozfullscreenerror', 'MSFullscreenError'].forEach(function (name) {
    document.addEventListener(name, function () { if (fullscreenFailure) { fullscreenFailure(); } });
  });
  video.addEventListener('webkitbeginfullscreen', updateFullscreenButton);
  video.addEventListener('webkitendfullscreen', updateFullscreenButton);
  function applyPendingSeek() {
    if (player.hidden || !playback) { return; }
    var duration = media().duration;
    // The decoder may be the first place the cut's duration is known,
    // including when playback starts at zero and there is no pending seek.
    if (isFinite(duration) && duration > 0 && !(playback.selection.RunTimeTicks > 0) &&
        !playerOptions.live && !playback.source.IsInfiniteStream) {
      rememberPlaybackDuration(playbackItem, playback.selection, Math.round(duration * 10000000));
    }
    if (!pendingSeek) { return; }
    var start = startupPosition(pendingSeek, duration, playerOptions.explicitSeek);
    if (start !== pendingSeek) {
      pendingSeek = lastPosition = playerOptions.position = start;
      updateTimeline();
      if (!pendingSeek) { return; }
    }
    if (Math.abs(media().currentTime - pendingSeek) < 2) { pendingSeek = 0; return; }
    try { media().currentTime = pendingSeek; if (Math.abs(media().currentTime - pendingSeek) < 2) { pendingSeek = 0; } } catch (ignore) {}
  }
  video.addEventListener('loadedmetadata', function () {
    applyPendingSeek();
    // A paused HTML player may preload only metadata and never fire canplay.
    if (media() === video) { finishPausedStart(); }
  });
  video.addEventListener('canplay', function () { applyPendingSeek(); restoreRecoveryFullscreen(); finishPausedStart(); });
  video.addEventListener('playing', function () {
    if (player.hidden || !playback) { return; } clearTimeout(bufferingTimer);
    // A fallback player can start before canplay applies the recovery seek.
    if (pendingSeek && !media().seeking) { applyPendingSeek(); }
    playback.hasPlayed = true;
    restoreRecoveryFullscreen();
    if (platform && platform.setPlaybackActive) { platform.setPlaybackActive(true); }
    playbackBuffering = false;
    setPlayerState(''); updatePlayButton();
    if (playbackStarted) { sendReport('Progress'); }
    else { beginPlaybackReporting(); }
    scheduleControlsHide();
  });
  video.addEventListener('pause', function () {
    resetHealth();
    if (platform && platform.setPlaybackActive) { platform.setPlaybackActive(false); }
    if (installed) { clearTimeout(bufferingTimer); }
    if (!player.hidden) { updatePlayButton(); showControls(); sendReport('Progress'); }
  });
  video.addEventListener('seeking', resetHealth);
  video.addEventListener('seeked', function () { resetHealth(); if (!player.hidden) { applyPendingSeek(); lastPosition = media().currentTime; if (seekPosition !== null && Math.abs(lastPosition - seekPosition) < 2) { seekPosition = null; } updateTimeline(); finishPausedStart(); sendReport('Progress'); } });
  video.addEventListener('waiting', function () { resetHealth(); playbackBuffering = true; if (!player.hidden) { setPlayerState('Buffering…'); } });
  video.addEventListener('timeupdate', function () {
    if (player.hidden) { return; } lastPosition = media().currentTime || lastPosition;
    if (installed && playbackStarted && !strategyRemembered && new Date().getTime() - strategyClock >= 3000 && media().currentTime - strategyPosition >= 2) {
      strategyRemembered = true; installed.rememberStrategy(playerOptions);
    }
    updateTimeline();
  });
  video.addEventListener('ended', function () {
    if (player.hidden || !playback || !playbackStarted) { return; }
    if (episodeFlow) { finishEpisode(); }
    else { stopPlayback(true, true); showNotice('Finished playing.'); }
  });
  video.addEventListener('error', function () {
    if (player.hidden || !playback) { return; }
    var messages = {
      1: 'The browser aborted video loading.',
      2: 'The browser could not download the video stream. Check the connection and server access.',
      3: 'The browser could not decode the video. Try Compatibility playback or a lower streaming quality.',
      4: 'The browser rejected the video source. Its format or media connection may be unsupported.'
    };
    playbackError(installed ? 'Unable to play this title. Check Jellyfin transcoding or try a lower streaming quality.' : messages[media().error && media().error.code] || 'This browser could not play the video. Try Compatibility playback or a lower streaming quality.');
  });
  player.addEventListener('mousemove', function (event) {
    // Old TV pointers can emit stationary/jittering moves throughout playback.
    if (pointerX !== null && Math.abs(event.clientX - pointerX) + Math.abs(event.clientY - pointerY) < 8) { return; }
    pointerX = event.clientX; pointerY = event.clientY; showControls();
  });
  player.addEventListener('click', function (event) { if (event.target === video) { showControls(); focus(document.getElementById('toggle-play')); } });
  // Best effort on tab close: beacon uses a query token because it cannot set an auth header.
  function sendStopBeacon(report) {
    if (!session || !navigator.sendBeacon) { return false; }
    try {
      var body = new Blob([JSON.stringify(report)], { type: 'application/json' });
      return navigator.sendBeacon(C.apiUrl(server, '/Sessions/Playing/Stopped', { ApiKey: session.token }), body);
    } catch (ignore) { return false; }
  }
  function flushQueuedStops() {
    if (!reportQueue || reportQueue.session !== session || reportQueue.server !== server) { return; }
    // A slow Progress can block several titles. Send each Stop in order,
    // retiring its superseded start and progress only after acceptance.
    // A rejected beacon and everything after it stay queued for normal delivery.
    var pending = reportQueue.pending, i = 0;
    while (i < pending.length) {
      var entry = pending[i++];
      if (entry.kind !== 'Stopped') { continue; }
      if (!sendStopBeacon(entry.body)) { return; }
      pending.splice(0, i);
      i = 0;
      if (entry.done) { entry.done(); }
    }
  }
  window.addEventListener('pagehide', function (event) {
    // A browser history entry can resume with the same player and episode queue.
    if (!platform && event.persisted) { return; }
    var activeStream = playbackStarted || !!pendingTrackReport;
    // On TV, pagehide can precede visibilitychange. Close the player once
    // so suspension cannot send a second Stop from the old decoder clock.
    if (platform || (episodeFlow && episodeFlow.finished)) {
      if (!player.hidden) { stopPlayback(false, false, null, { pageHide: true }); }
    } else {
      cancelEpisodeFlow();
      if (activeStream) {
        postReport('Stopped', trackStopReport() || C.report(playbackItem.Id, playback, playbackPosition(), media().paused), null, true);
      }
    }
    // Manual Stop and the episode transition both close the decoder before
    // the final report can leave the queue, regardless of panel visibility.
    if (!activeStream) { flushQueuedStops(); }
    stopRemoteControl();
  });
  // Samsung suspends JavaScript on Home/input changes. Release playback before
  // suspension so audio and server transcodes do not keep running behind Home.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      if (!player.hidden && platform) { stopPlayback(true); }
      stopRemoteControl();
    } else if (session) { startRemoteControl(); }
  });
  function visibleControls() {
    var scope = exitDialog || (selectEdit && selectEdit.popup) || (player.hidden ? document : panel), nodes = scope.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [role="slider"][tabindex="0"]'), result = [], i;
    for (i = 0; i < nodes.length; i++) { if (nodes[i].getClientRects().length && nodes[i].offsetWidth) { result.push(nodes[i]); } }
    return result;
  }
  document.addEventListener('keydown', function (event) {
    if (startup) { dismissStartup(); }
    var code = event.keyCode || event.which, active = document.activeElement;
    if (code === 413 && selectionRequest && player.hidden) { event.preventDefault(); cancelSelection(); return; }
    var incoming = player.hidden && pendingSelection && pendingSelection.options;
    var toggle = code === 10252 || code === 179;
    if ((incoming || !player.hidden) && (code === 412 || code === 417)) {
      event.preventDefault(); seek(code === 412 ? -30 : 30); return;
    }
    if (incoming && (code === 19 || code === 415 || toggle)) {
      event.preventDefault();
      setLocalPaused(toggle ? !incoming.startPaused : code === 19); return;
    }
    if (selectEdit) {
      if (code === 10009 || code === 461 || code === 27 || code === 8) { event.preventDefault(); finishSelectEdit(true); return; }
      if (code === 13 || code === 32) { event.preventDefault(); active.click(); return; }
      if (code === 9 || (code >= 37 && code <= 40)) {
        event.preventDefault(); var choices = visibleControls(), index = choices.indexOf(active);
        var step = code === 37 || code === 38 || (code === 9 && event.shiftKey) ? -1 : 1;
        focus(choices[(index + step + choices.length) % choices.length]); return;
      }
      return;
    }
    if (exitDialog) {
      if (code === 10009 || code === 461 || code === 27 || code === 8) { event.preventDefault(); closeExitDialog(); return; }
      if (code === 9) {
        event.preventDefault(); var dialogControls = visibleControls(), dialogIndex = dialogControls.indexOf(active);
        focus(dialogControls[(dialogIndex + (event.shiftKey ? -1 : 1) + dialogControls.length) % dialogControls.length]); return;
      }
    }
    var editing = active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
    if (editing && active.tagName === 'SELECT') {
      if (code === 13 || code === 32) {
        event.preventDefault(); openSelect(active); return;
      }
    }
    if (!player.hidden) {
      if (code === 9) {
        event.preventDefault(); showControls(); var playerControls = visibleControls(), activeIndex = playerControls.indexOf(active);
        if (playerControls.length) { focus(playerControls[(activeIndex + (event.shiftKey ? -1 : 1) + playerControls.length) % playerControls.length]); }
        return;
      }
      if (code === 413 || code === 10009 || code === 461 || code === 27 || code === 8) { event.preventDefault(); stopSelectionPlayback(); return; }
      if (code === 415) { event.preventDefault(); setLocalPaused(false); return; }
      if (code === 19) { event.preventDefault(); setLocalPaused(true); return; }
      if (toggle || code === 32) { event.preventDefault(); togglePlay(); return; }
      if (panel.hidden && code >= 37 && code <= 40) {
        event.preventDefault(); showControls();
        if (code === 37 || code === 39) { seek(code === 37 ? -30 : 30); }
        focus(code === 38 && timeline.tabIndex === 0 ? timeline : document.getElementById('toggle-play')); return;
      }
      if (panel.hidden && code === 13) { event.preventDefault(); showControls(); focus(document.getElementById('toggle-play')); return; }
      if (!panel.hidden && active === timeline && (code === 37 || code === 39 || code === 13 || code === 38 || code === 40)) {
        event.preventDefault();
        if (code === 37 || code === 39) { seek(code === 37 ? -30 : 30); }
        else if (code === 40 || code === 13) { focus(document.getElementById('toggle-play')); }
        return;
      }
      if (!panel.hidden && code === 38 && timeline.tabIndex === 0) { event.preventDefault(); focus(timeline); return; }
      if (!panel.hidden && code === 40) {
        event.preventDefault(); var downControls = visibleControls(), downRects = [];
        downControls.forEach(function (control) { downRects.push(control.getBoundingClientRect()); });
        var below = C.nextFocus(active.getBoundingClientRect(), downRects, 'down');
        if (below >= 0) { focus(downControls[below]); } else { hideControls(); } return;
      }
      if (code === 70) { event.preventDefault(); document.getElementById('fullscreen').click(); return; }
      showControls();
    }
    if (code === 10009 || code === 461 || code === 27 || (code === 8 && !editing)) { event.preventDefault(); back(); return; }
    if (editing && active.tagName === 'INPUT' && active.type === 'checkbox' && code === 13) {
      event.preventDefault(); active.checked = !active.checked;
      var changed = document.createEvent('HTMLEvents'); changed.initEvent('change', true, false); active.dispatchEvent(changed); return;
    }
    if (editing && (code < 37 || code > 40 || (active.tagName !== 'SELECT' && (code === 37 || code === 39)))) { return; }
    if (code >= 37 && code <= 40) {
      event.preventDefault(); var controls = visibleControls(), rects = [], i;
      if (!controls.length) { return; }
      if (controls.indexOf(active) < 0) { focus(controls[0]); return; }
      for (i = 0; i < controls.length; i++) { rects.push(controls[i].getBoundingClientRect()); }
      var next = C.nextFocus(active.getBoundingClientRect(), rects, { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }[code]);
      if (next >= 0) { focus(controls[next]); }
    }
  });
  function boot() {
    // Reveal the manual server controls if discovery is slow.
    if (startup) { setTimeout(dismissStartup, 2000); }
    if (platform) {
      var exitControl = document.getElementById('exit-app');
      if (exitControl) { exitControl.parentNode.replaceChild(button('Exit Moonfin', showExitDialog), exitControl); }
    }
    var brand = config.brandingName || 'Moonfin'; document.title = brand + ' TV';
    var brandNode = document.getElementById('brand'); clear(brandNode);
    var brandLogo = el('img', 'brand-logo'); brandLogo.src = '../favicon.png?v=red-f-1'; brandLogo.alt = ''; brandLogo.width = 32; brandLogo.height = 32;
    brandNode.appendChild(brandLogo); brandNode.appendChild(document.createTextNode(brand + ' ')); brandNode.appendChild(el('span', '', 'TV'));
    if (platform && window.MoonfinTVInstalled) {
      installed = window.MoonfinTVInstalled({
        main: main, el: el, button: button, field: field, input: input, check: check, selectField: selectField,
        request: request, navigate: navigate, heading: heading, listing: listing, errorBox: errorBox,
        focus: focus, focusMain: focusMain, notice: showNotice, startPlayback: startPlayback,
        state: function () { return { server: server, session: session, generation: generation, route: route }; },
        readStore: readStore, writeStore: writeStore, showConnect: showConnect,
        changeServer: function () { stopRemoteControl(); stopPairing(); stopPlayback(false); session = null; libraries = []; positionSaves = Object.create(null); generation++; showConnect(); }
      }, config);
      installed.autoConnect(function (address) {
        server = address; writeStore('moonfin.tv.server', server); restoreLogin();
      }, function (message) { showConnect(message); });
      return;
    }
    var guessed = '', match = /^(.*)\/Moonfin\/Web\/tv(?:\/|$)/i.exec(window.location.pathname);
    if (match) { guessed = window.location.protocol + '//' + window.location.host + match[1]; }
    try { server = C.normalizeServer(config.forcedServerUrl || readStore('moonfin.tv.server') || config.defaultServerUrl || guessed); }
    catch (ignore) { showConnect(); return; }
    if (window.location.protocol === 'https:' && server.indexOf('http:') === 0) { showConnect('Use an HTTPS server address with this HTTPS page.'); return; }
    restoreLogin();
  }
  var xhr = new XMLHttpRequest(); xhr.open('GET', '../config.json', true); xhr.timeout = 5000;
  var booted = false;
  function finishBoot() { if (booted) { return; } booted = true; try { config = JSON.parse(xhr.responseText) || {}; } catch (ignore) {} boot(); }
  xhr.onreadystatechange = function () { if (xhr.readyState === 4) { finishBoot(); } };
  xhr.onerror = finishBoot; xhr.ontimeout = finishBoot; xhr.send();
}());
