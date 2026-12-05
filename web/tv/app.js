/* A buildless Jellyfin client. Keep ES5 syntax and use XHR, not fetch/Promise. */
(function () {
  'use strict';
  var C = window.MoonfinTV;
  var platform = window.MoonfinTVPlatform, exitDialog = null, exitFocus = null;
  var installed = null;
  var main = document.getElementById('main'), nav = document.getElementById('navigation');
  var player = document.getElementById('player'), video = document.getElementById('video');
  var panel = document.getElementById('player-panel'), notice = document.getElementById('notice');
  var nativePlayer = platform && window.MoonfinTVAVPlay ? window.MoonfinTVAVPlay(video, document.getElementById('av-player')) : null;
  function media() { return nativePlayer && nativePlayer.active ? nativePlayer : video; }
  var config = {}, server = '', session = null, libraries = [], generation = 0;
  var route = { name: 'home' }, routes = [], routeIndex = 0, screenFocus = {};
  var pairTimer = null, pairRequest = null, pairExpires = 0, pairGeneration = 0;
  var playback = null, playbackItem = null, playGeneration = 0, playbackRequest = null;
  var progressTimer = null, controlsTimer = null, noticeTimer = null, hls = null;
  var lastPlayerFocus = null, playbackStarted = false, pendingSeek = 0, lastPosition = 0;
  var playerOptions = null, bufferingTimer = null, detailPlayback = null, pendingDetail = null;
  var playbackTransport = 'Not attached', playbackErrorBox = null;
  var strategyClock = 0, strategyPosition = 0, strategyRemembered = false;
  var cancelPlayerScript = null;
  var health = C.playbackHealth(), healthTimer = null, frameCallback = null, frameSample = null, healthGeneration = 0;
  var playbackBuffering = true, recoveryPaused = false, recoveryBudget = null;
  var pageSize = 6, homeShelf = 0, homePages = [], pointerX = null, pointerY = null;
  var fullscreenFailure = null;
  var recoveryFullscreen = null;
  var episodeFlow = null;
  var progressRead = 0;
  var timeline = document.getElementById('timeline'), seekPosition = null;
  var fieldId = 0, selectEdit = null;
  var deviceId = readStore('moonfin.tv.device') || ('tv-' + new Date().getTime().toString(36) + '-' + Math.random().toString(36).substring(2, 12));
  writeStore('moonfin.tv.device', deviceId);

  function readStore(key) { try { return window.localStorage.getItem(key); } catch (ignore) { return null; } }
  function writeStore(key, value) { try { window.localStorage.setItem(key, value); } catch (ignore) {} }
  function removeStore(key) { try { window.localStorage.removeItem(key); } catch (ignore) {} }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) { node.className = className; }
    if (typeof text !== 'undefined') { node.appendChild(document.createTextNode(String(text))); }
    return node;
  }
  function clear(node) { if (node === main) { finishSelectEdit(false); detailPlayback = null; pendingDetail = null; main.className = ''; } while (node.firstChild) { node.removeChild(node.firstChild); } }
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
    return { label: wrapper, input: control };
  }
  function finishSelectEdit(cancel) {
    if (!selectEdit) { return; }
    var edit = selectEdit; selectEdit = null;
    edit.control.removeAttribute('data-tv-editing'); edit.hint.textContent = 'OK to change. Arrows to move.';
    if (cancel) { edit.control.value = edit.original; }
    else if (edit.control.value !== edit.original) {
      var event = document.createEvent('HTMLEvents'); event.initEvent('change', true, false); edit.control.dispatchEvent(event);
    }
  }
  document.addEventListener('blur', function (event) { if (selectEdit && event.target === selectEdit.control) { finishSelectEdit(false); } }, true);
  function showNotice(message) {
    notice.textContent = message; notice.hidden = false; clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () { notice.hidden = true; }, 6500);
  }
  function focus(node) {
    // Background requests can finish while the exit confirmation is open.
    if (!node || (exitDialog && !exitDialog.contains(node)) || (!player.hidden && !player.contains(node))) { return; }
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
    var auth = 'MediaBrowser Client="' + (platform ? 'Moonfin TV' : 'Moonfin TV Browser') + '", Device="' + (platform ? 'Samsung TV' : 'TV Browser') + '", DeviceId="' + quote(deviceId) + '", Version="' + (platform ? '0.2.8' : '0.1.0') + '"';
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
    xhr.onerror = function () { finish({ message: 'Cannot reach the server. Check its address, network access and HTTPS certificate. A different server origin must allow browser connections (CORS).' }); };
    xhr.ontimeout = function () { finish({ message: 'The server took too long to respond. Please try again.' }); };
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
    stopPairing(); stopPlayback(false); removeStore(sessionKey()); session = null; libraries = [];
    generation++; clear(nav); document.getElementById('account').textContent = '';
  }
  function acceptLogin(result, remember) {
    if (!result || !result.AccessToken || !result.User || !result.User.Id) {
      showLogin('The server did not return a valid Jellyfin login.'); return;
    }
    stopPairing(); session = { token: result.AccessToken, userId: result.User.Id, name: result.User.Name || 'Viewer' };
    if (remember) { writeStore(sessionKey(), JSON.stringify(session)); }
    else { removeStore(sessionKey()); }
    signedIn();
  }
  function signedIn() {
    homeShelf = 0; homePages = [];
    generation++; routes = [{ name: 'home' }]; routeIndex = 0; route = routes[0];
    try { window.history.replaceState({ moonfinTv: true, route: route, index: 0 }, '', window.location.href.split('#')[0] + '#home'); } catch (ignore) {}
    renderNav(); renderRoute();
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
    var names = { home: 'Home', search: 'Search', favorites: 'Favorites', live: 'Live TV', settings: 'Settings' }, section = route, i;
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
      session.name = user.Name; signedIn();
    });
  }
  function showLogin(message) {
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
  function navigate(next, replace) {
    if (!session) { return; }
    stopPairing();
    var focused = document.activeElement;
    screenFocus[routeKey(route)] = { key: focused && focused.getAttribute('data-focus-key'), scroll: window.pageYOffset || 0 };
    if (replace) { routes[routeIndex] = next; } else { routes = routes.slice(0, routeIndex + 1); routes.push(next); routeIndex++; }
    route = next;
    // Resolve against the actual entry URL: the installed page has a <base>
    // for assets, which must not move navigation/reloads into client/.
    try { window.history[replace ? 'replaceState' : 'pushState']({ moonfinTv: true, route: next, index: routeIndex }, '', window.location.href.split('#')[0] + '#' + next.name + (next.id ? '/' + encodeURIComponent(next.id) : '')); } catch (ignore) {}
    renderRoute();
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
    if (!player.hidden) { stopPlayback(true); return; }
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
  function renderRoute() {
    generation++; clear(main); window.scrollTo(0, 0); focus(main);
    main.className = 'screen-' + route.name;
    markNavigation();
    if (installed && installed.renderRoute(route)) { return; }
    if (route.name === 'home') { renderHome(); }
    else if (route.name === 'detail') { renderDetail(route.id); }
    else if (route.name === 'episodes') { renderEpisodes(); }
    else if (route.name === 'search') { renderSearch(); }
    else { renderLibrary(); }
  }
  function restoreFocus() {
    var saved = screenFocus[routeKey(route)], nodes = main.querySelectorAll('[data-focus-key]'), i;
    if (saved && saved.key) {
      for (i = 0; i < nodes.length; i++) { if (nodes[i].getAttribute('data-focus-key') === saved.key && nodes[i].getClientRects().length) { focus(nodes[i]); window.scrollTo(0, saved.scroll); return; } }
    }
    if (document.activeElement === document.body || document.activeElement === main) { focusMain(); }
  }
  function heading(title, description) {
    main.appendChild(el('p', 'eyebrow', 'YOUR PERSONAL CINEMA')); main.appendChild(el('h1', '', title));
    if (description) { main.appendChild(el('p', 'muted', description)); }
  }
  function poster(item) {
    var wrap = el('span', 'poster'); wrap.appendChild(el('span', 'poster-placeholder', item.Type === 'Episode' ? 'TV' : item.Type === 'Season' ? 'S' : 'M'));
    var imageId = item.Id, tag = item.ImageTags && item.ImageTags.Primary;
    if (!tag && item.SeriesPrimaryImageTag) { imageId = item.SeriesId; tag = item.SeriesPrimaryImageTag; }
    if (!tag && item.Type === 'Season' && item.SeriesId) { imageId = item.SeriesId; }
    if (tag || (item.Type === 'Season' && item.SeriesId)) {
      var image = el('img'); image.alt = ''; image.width = 220; image.height = 330;
      image.src = C.apiUrl(server, '/Items/' + encodeURIComponent(imageId) + '/Images/Primary', { maxWidth: 220, quality: 80, tag: tag, ApiKey: session.token });
      image.onerror = function () { if (image.parentNode) { image.parentNode.removeChild(image); } }; wrap.appendChild(image);
    }
    var percentage = item.UserData && item.UserData.PlayedPercentage;
    if (percentage > 0 && percentage < 100) { var bar = el('span', 'progress'); bar.style.width = percentage + '%'; wrap.appendChild(bar); }
    if (item.UserData && item.UserData.Played) { wrap.appendChild(el('span', 'watched-badge', 'Watched')); }
    return wrap;
  }
  function episodeNumber(item) {
    return 'S' + (typeof item.ParentIndexNumber === 'number' ? item.ParentIndexNumber : 1) + ' E' + (typeof item.IndexNumber === 'number' ? item.IndexNumber : '?');
  }
  function itemLabel(item) { return item.Type === 'Episode' ? (item.SeriesName || '') + ' · ' + item.Name : item.Name; }
  function cards(container, items, onFocused) {
    var grid = el('div', 'cards' + (items.length && items[0].Type === 'Episode' ? ' episode-gallery' : ''));
    items.forEach(function (item) {
      var card = button('', function () { navigate({ name: 'detail', id: item.Id }); }, 'card' + (item.Type === 'Episode' ? ' episode-card' : ''));
      if (onFocused) { card.addEventListener('focus', function () { onFocused(item); }); }
      card.setAttribute('data-focus-key', item.Id); card.setAttribute('aria-label', itemLabel(item)); card.appendChild(poster(item));
      card.appendChild(el('span', 'card-title', item.Name));
      var sub = item.Type === 'Episode' ? episodeNumber(item) + ' · ' + (item.SeriesName || '') : item.ProductionYear || (item.Type === 'Series' ? 'Series' : '');
      card.appendChild(el('span', 'card-subtitle', sub)); grid.appendChild(card);
    });
    container.appendChild(grid);
  }
  function homeAmbience() {
    var current = generation, selected = '', picture = null, pending = null;
    var wrap = el('div', 'home-ambient'); wrap.hidden = true; wrap.setAttribute('aria-hidden', 'true');
    wrap.appendChild(el('div', 'ambient-side')); wrap.appendChild(el('div', 'ambient-bottom'));
    main.appendChild(wrap);
    function select(item) {
      if (current !== generation || !session) { return; }
      var id = item.Id, tags = item.BackdropImageTags, type = 'Backdrop/0';
      if ((!tags || !tags.length) && item.ParentBackdropItemId && item.ParentBackdropImageTags) {
        id = item.ParentBackdropItemId; tags = item.ParentBackdropImageTags;
      }
      var tag = tags && tags[0];
      if (!tag) { id = item.Id; tag = item.ImageTags && item.ImageTags.Primary; type = 'Primary'; }
      if (!id || !tag) {
        selected = ''; wrap.hidden = true;
        if (pending) { pending.onload = null; pending.onerror = null; pending.removeAttribute('src'); pending = null; }
        return;
      }
      var key = id + ':' + type + ':' + tag;
      if (key === selected) { return; } selected = key; select.hasSelection = true;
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
    var ambience = homeAmbience();
    heading('What are we watching?', 'Pick up where you left off, or find your next favorite.');
    var current = generation, user = encodeURIComponent(session.userId), shelves = [], tabs = el('div', 'shelf-tabs');
    tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', 'Home shelves'); main.appendChild(tabs);
    function selectShelf(index) {
      homeShelf = index;
      shelves.forEach(function (shelf, i) { shelf.section.hidden = i !== index; shelf.tab.setAttribute('aria-pressed', i === index ? 'true' : 'false'); });
    }
    function shelf(title, path, params) {
      var section = el('section', 'row'); section.appendChild(el('h2', '', title));
      var index = shelves.length, tab = button(title, function () { selectShelf(index); });
      shelves.push({ section: section, tab: tab }); tabs.appendChild(tab); selectShelf(homeShelf);
      var content = el('div', '', 'Loading…'); section.appendChild(content); main.appendChild(section);
      request('GET', path, params, null, function (error, result) {
        if (current !== generation) { return; } clear(content);
        if (error) { errorBox(content, error.message, function () { renderRoute(); }); }
        else {
          var items = result && result.Items || [];
          if (!items.length) { content.appendChild(el('p', 'muted', 'Nothing here yet.')); }
          else {
            var page = Math.min(homePages[index] || 0, Math.floor((items.length - 1) / pageSize));
            function draw() {
              homePages[index] = page;
              clear(content); cards(content, items.slice(page * pageSize, (page + 1) * pageSize), ambience);
              if (!ambience.hasSelection && index === homeShelf) { ambience(items[page * pageSize]); }
              var paging = el('div', 'page-actions');
              if (page > 0) { paging.appendChild(button('Previous titles', function () { page--; draw(); focus(content.querySelector('.card')); })); }
              if ((page + 1) * pageSize < items.length) { paging.appendChild(button('More titles', function () { page++; draw(); focus(content.querySelector('.card')); })); }
              content.appendChild(paging);
            }
            draw();
          }
        }
        restoreFocus();
      });
    }
    var fields = 'PrimaryImageAspectRatio,Overview';
    shelf('Continue watching', '/Users/' + user + '/Items/Resume', { Limit: 6, MediaTypes: 'Video', Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop' });
    shelf('Up next', '/Shows/NextUp', { UserId: session.userId, Limit: 6, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop' });
    shelf('Recently added movies', '/Users/' + user + '/Items', { Recursive: true, IncludeItemTypes: 'Movie', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 12, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop' });
    shelf('Recently added series', '/Users/' + user + '/Items', { Recursive: true, IncludeItemTypes: 'Series', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 12, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary,Backdrop' });
  }
  function listing(container, params, pageRoute) {
    var current = generation, page = pageRoute.page || 0;
    params.StartIndex = page * pageSize; params.Limit = pageSize; params.EnableTotalRecordCount = true;
    params.Fields = 'PrimaryImageAspectRatio'; params.ImageTypeLimit = 1; params.EnableImageTypes = 'Primary';
    var status = el('p', 'muted', 'Loading titles…'); container.appendChild(status);
    request('GET', '/Users/' + encodeURIComponent(session.userId) + '/Items', params, null, function (error, result) {
      if (current !== generation) { return; } clear(container);
      if (error) { errorBox(container, error.message, function () { renderRoute(); }); return; }
      var items = result && result.Items || [];
      if (!items.length) { container.appendChild(el('p', 'muted', 'No titles found.')); }
      else { cards(container, items); }
      var actions = el('div', 'page-actions');
      function pageButton(label, nextPage) {
        actions.appendChild(button(label, function () {
          var next = {}, key; for (key in pageRoute) { if (Object.prototype.hasOwnProperty.call(pageRoute, key)) { next[key] = pageRoute[key]; } }
          next.page = nextPage; navigate(next);
        }));
      }
      if (page > 0) { pageButton('Previous page', page - 1); }
      if (result && (typeof result.TotalRecordCount === 'number' ? (page + 1) * pageSize < result.TotalRecordCount : items.length === pageSize)) { pageButton('Next page', page + 1); }
      if (items.length) { actions.appendChild(el('span', 'muted', 'Page ' + (page + 1))); }
      container.appendChild(actions); restoreFocus();
    });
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
  function renderDetail(id) {
    var current = generation, status = el('p', 'muted', 'Loading title…'); main.appendChild(status);
    var loading = { id: id, progress: null, options: null }; pendingDetail = loading;
    request('GET', '/Users/' + encodeURIComponent(session.userId) + '/Items/' + encodeURIComponent(id), { Fields: 'MediaSources,MediaStreams,Overview' }, null, function (error, item) {
      if (current !== generation) { return; } clear(main);
      main.className = 'screen-detail screen-media' + (item && item.Type === 'Episode' ? ' screen-episode' : '');
      var backButton = button('Back', back, 'detail-back');
      if (error || !item) { main.appendChild(backButton); errorBox(main, error ? error.message : 'This title is unavailable.', function () { renderRoute(); }); focusMain(); return; }
      // Episode switching starts playback before this response arrives. A stop
      // in the meantime is newer than the server snapshot being rendered.
      if (loading.progress && item.Id === loading.id) {
        item.UserData = item.UserData || {};
        ['PlaybackPositionTicks', 'PlayedPercentage', 'Played'].forEach(function (key) {
          if (typeof loading.progress[key] !== 'undefined') { item.UserData[key] = loading.progress[key]; }
        });
      }
      var hero = el('section', 'detail-hero'); main.appendChild(hero);
      detailBackdrop(hero, item); hero.appendChild(backButton);
      var details = el('div', 'row detail-hero-content'), art = el('div', 'detail-art'); art.appendChild(poster(item)); details.appendChild(art);
      var copy = el('div', 'detail-copy'); copy.appendChild(el('p', 'eyebrow', item.Type === 'Episode' ? item.SeriesName || 'EPISODE' : item.Type || 'YOUR LIBRARY'));
      var title = el('h1', '', item.Name); title.title = item.Name; copy.appendChild(title);
      copy.appendChild(el('p', 'metadata', [item.Type === 'Episode' ? episodeNumber(item) : '', item.ProductionYear, item.OfficialRating, item.RunTimeTicks ? Math.round(item.RunTimeTicks / 600000000) + ' min' : ''].filter(function (part) { return !!part; }).join('  ·  ')));
      var description = el('div', 'detail-description'), overview = el('p', 'overview', item.Overview || '');
      description.appendChild(overview); copy.appendChild(description);
      if ((item.Overview || '').length > 60) {
        description.className += ' has-more';
        var more = button('More about this title', function () {
          var expanded = overview.className.indexOf('expanded') >= 0;
          overview.className = expanded ? 'overview' : 'overview expanded'; more.textContent = expanded ? 'More about this title' : 'Less about this title';
          description.className = expanded ? 'detail-description has-more' : 'detail-description has-more expanded';
          more.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        }, 'overview-toggle'); more.setAttribute('aria-expanded', 'false'); description.appendChild(more);
      }
      if (installed) {
        installed.itemActions(copy, item, function () {
          if (detailPlayback && detailPlayback.item === item) { detailPlayback.refresh(); }
        });
      }
      details.appendChild(copy); hero.appendChild(details);
      if (item.Type !== 'Series' && item.Type !== 'Season' && !item.IsFolder) { renderPlayOptions(copy, item, item.Id === loading.id ? loading.options : null); }
      renderEpisodeLinks(copy, item);
      if (item.Type === 'Series' || item.Type === 'Season' || item.Type === 'Episode' || item.IsFolder) {
        if (item.Type !== 'Episode') { main.className = 'screen-children screen-media'; }
        var isSeasons = item.Type === 'Series' && route.tab !== 'episodes';
        var tabs = el('div', 'detail-tabs'); tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', 'Title sections');
        (item.Type === 'Series' ? ['Seasons', 'Episodes'] : ['Episodes']).forEach(function (label) {
          var selected = isSeasons ? label === 'Seasons' : label === 'Episodes';
          var tab = button(label, function () { navigate({ name: 'detail', id: item.Id, tab: label.toLowerCase(), page: 0 }, true); });
          tab.setAttribute('aria-pressed', selected ? 'true' : 'false'); tabs.appendChild(tab);
        });
        main.appendChild(tabs);
        var childContent = el('section', 'media-browser'); main.appendChild(childContent);
        if (!isSeasons) {
          renderEpisodePicker(childContent, { name: 'detail', id: item.Id, seriesId: item.SeriesId || item.Id,
            seasonId: typeof route.seasonId === 'string' ? route.seasonId : (item.Type === 'Season' ? item.Id : item.SeasonId),
            seasonNumber: typeof route.seasonId === 'string' ? null : item.ParentIndexNumber, page: route.page || 0, tab: 'episodes' }, function (next, replace) {
            if (item.Type === 'Season' && next.seasonId !== item.Id) { next.id = next.seasonId || item.SeriesId; }
            navigate(next, replace);
          });
          focusMain(); return;
        }
        var page = route.page || 0;
        // Jellyfin returns every season; page this small list locally.
        request('GET', '/Shows/' + encodeURIComponent(item.Id) + '/Seasons', { UserId: session.userId, Fields: 'PrimaryImageAspectRatio' }, null, function (childError, data) {
          if (current !== generation) { return; }
          if (childError) { errorBox(childContent, childError.message, function () { renderRoute(); }); }
          else if (!data || !data.Items || !data.Items.length) { childContent.appendChild(el('p', 'muted', 'No seasons available.')); }
          else {
            var children = data.Items.slice(page * pageSize, (page + 1) * pageSize), total = data.Items.length;
            cards(childContent, children); var paging = el('div', 'page-actions');
            if (page > 0) { paging.appendChild(button('Previous page', function () { navigate({ name: 'detail', id: id, page: page - 1 }); })); }
            if (typeof total === 'number' ? (page + 1) * pageSize < total : children.length === pageSize) {
              paging.appendChild(button('Next page', function () { navigate({ name: 'detail', id: id, page: page + 1 }); }));
            }
            childContent.appendChild(paging);
          }
          restoreFocus();
        });
      }
      focusMain();
    });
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
  function renderEpisodeLinks(container, item) {
    var seriesId = item.Type === 'Series' ? item.Id : item.SeriesId;
    if (!seriesId || ['Series', 'Season', 'Episode'].indexOf(item.Type) < 0) { return; }
    var actions = el('div', 'actions episode-links'), current = generation;
    actions.appendChild(button('Choose episode', function () {
      navigate({ name: 'episodes', id: seriesId, title: item.SeriesName || item.Name,
        seasonId: item.Type === 'Season' ? item.Id : item.SeasonId, seasonNumber: item.ParentIndexNumber, page: 0 });
    }));
    if (item.Type === 'Episode') { actions.appendChild(button('View series', function () { navigate({ name: 'detail', id: seriesId }); })); }
    container.appendChild(actions);
    function showNext(error, next, previous) {
      if (current !== generation || error) { return; }
      if (previous) { actions.appendChild(button('Previous episode: ' + episodeNumber(previous) + ' · ' + previous.Name, function () { navigate({ name: 'detail', id: previous.Id }); }, 'episode-next-link')); }
      if (!next) { return; }
      actions.appendChild(button((item.Type === 'Episode' ? 'Next episode: ' : 'Next up: ') + episodeNumber(next) + ' · ' + next.Name,
        function () { navigate({ name: 'detail', id: next.Id }); }, item.Type === 'Episode' ? 'episode-next-link' : 'primary episode-next-link'));
    }
    if (item.Type === 'Episode') { findNextEpisode(item, { server: server, session: session }, showNext); }
    else {
      request('GET', '/Shows/NextUp', { UserId: session.userId, SeriesId: seriesId, Limit: 1, EnableUserData: true }, null,
        function (error, data) { showNext(error, data && data.Items && data.Items[0]); });
    }
  }
  function renderEpisodes() {
    main.className = 'screen-children screen-episodes';
    var headingRow = el('div', 'row collection-heading'), title = el('div', 'detail-copy');
    headingRow.appendChild(button('Back', back)); title.appendChild(el('h1', '', route.title || 'Episodes'));
    headingRow.appendChild(title); main.appendChild(headingRow);
    renderEpisodePicker(main, route, function (next, replace) { navigate(next, replace); });
  }
  function renderEpisodePicker(container, episodeRoute, go) {
    var current = generation, page = episodeRoute.page || 0, seriesId = episodeRoute.seriesId || episodeRoute.id;
    var controls = el('div', 'episode-picker'), content = el('section', '', 'Loading episodes…');
    container.appendChild(controls); container.appendChild(content);
    function change(seasonId, nextPage, replace) {
      var next = {}, key;
      for (key in episodeRoute) { if (Object.prototype.hasOwnProperty.call(episodeRoute, key)) { next[key] = episodeRoute[key]; } }
      next.seasonId = seasonId; delete next.seasonNumber; next.page = nextPage; go(next, replace);
    }
    request('GET', '/Shows/' + encodeURIComponent(seriesId) + '/Seasons', { UserId: session.userId, IsMissing: false }, null, function (error, data) {
      if (current !== generation) { return; }
      if (error) { clear(content); errorBox(content, error.message, function () { renderRoute(); }); focusMain(); return; }
      var seasons = data && data.Items || [], selected = episodeRoute.seasonId || '';
      if (!selected && typeof episodeRoute.seasonNumber === 'number') {
        seasons.forEach(function (season) { if (season.IndexNumber === episodeRoute.seasonNumber) { selected = season.Id; } });
      }
      if (selected && !seasons.some(function (season) { return season.Id === selected; })) { selected = ''; }
      var entries = [{ label: 'All seasons', value: '' }];
      seasons.forEach(function (season) { entries.push({ label: season.Name, value: season.Id }); });
      var choice = selectField('Season', entries, selected); controls.appendChild(choice.label);
      choice.input.onchange = function () {
        change(choice.input.value, 0, true);
      };
      request('GET', '/Shows/' + encodeURIComponent(seriesId) + '/Episodes', {
        UserId: session.userId, SeasonId: selected || null, IsMissing: false, EnableUserData: true,
        StartIndex: page * pageSize, Limit: pageSize, EnableTotalRecordCount: true, Fields: 'PrimaryImageAspectRatio'
      }, null, function (episodeError, result) {
        if (current !== generation) { return; } clear(content);
        if (episodeError) { errorBox(content, episodeError.message, function () { renderRoute(); }); restoreFocus(); return; }
        var items = result && result.Items || [];
        if (!items.length) { content.appendChild(el('p', 'muted', 'No episodes available.')); }
        else { cards(content, items); }
        var paging = el('div', 'page-actions');
        function move(label, nextPage) {
          paging.appendChild(button(label, function () {
            change(selected, nextPage, false);
          }));
        }
        if (page > 0) { move('Previous page', page - 1); }
        if (result && (typeof result.TotalRecordCount === 'number' ? (page + 1) * pageSize < result.TotalRecordCount : items.length === pageSize)) { move('Next page', page + 1); }
        content.appendChild(paging); restoreFocus();
      });
    });
  }
  function renderPlayOptions(container, item, savedOptions) {
    var actions = el('div', 'actions play-actions'), options = el('div', 'play-options');
    options.hidden = true;
    var source = item.MediaSources && item.MediaSources[0], streams = source && source.MediaStreams || [];
    var audios = [{ label: 'Default audio', value: '' }], subtitles = [{ label: 'Off', value: -1 }];
    streams.forEach(function (stream) {
      var label = stream.DisplayTitle || stream.Title || stream.Language || stream.Codec || 'Track';
      if (stream.Type === 'Audio') { audios.push({ label: label, value: stream.Index }); }
      if (stream.Type === 'Subtitle') { subtitles.push({ label: label, value: stream.Index }); }
    });
    var defaults = installed ? installed.playbackDefaults() : { bitrate: 8000000, compatibility: false };
    var selectedOptions = playbackItem && playbackItem.Id === item.Id && !player.hidden ? playerOptions : savedOptions;
    if (selectedOptions) { defaults.bitrate = selectedOptions.bitrate; defaults.compatibility = selectedOptions.compatibility; }
    var quality = selectField('Streaming quality', [{ label: '1080p · up to 8 Mbps', value: 8000000 }, { label: '720p · up to 4 Mbps', value: 4000000 }, { label: '480p · up to 2 Mbps', value: 2000000 }], defaults.bitrate);
    var audio = selectField('Audio', audios, selectedOptions && selectedOptions.audio !== null ? selectedOptions.audio : ''), subtitle = selectField('Subtitles', subtitles, selectedOptions ? selectedOptions.subtitle : -1);
    var compatible = check('Compatibility playback (convert video on the server)', defaults.compatibility);
    function resumeSeconds() { return item.UserData && item.UserData.PlaybackPositionTicks / 10000000 || 0; }
    function play(position, fullscreen) {
      startPlayback(item, { mediaSourceId: source && source.Id, bitrate: Number(quality.input.value), audio: audio.input.value === '' ? null : Number(audio.input.value), subtitle: Number(subtitle.input.value), compatibility: compatible.input.checked, position: position });
      if (fullscreen) { enterPlayerFullscreen(); }
    }
    var playButton = button('', function () { var resume = resumeSeconds(); play(resume > 10 ? resume : 0); }, 'primary');
    var restartButton = button('Play from beginning', function () { play(0); });
    function refreshResume() {
      var resume = resumeSeconds(); playButton.textContent = resume > 10 ? 'Resume at ' + C.formatTime(resume) : 'Play';
      restartButton.hidden = resume <= 10;
    }
    detailPlayback = { item: item, button: playButton, refresh: refreshResume }; refreshResume();
    actions.appendChild(playButton); actions.appendChild(restartButton);
    if (!installed) { options.appendChild(button('Watch full screen', function () { var resume = resumeSeconds(); play(resume > 10 ? resume : 0, true); })); }
    var configure = button('Playback options', function () {
      options.hidden = !options.hidden; configure.setAttribute('aria-expanded', options.hidden ? 'false' : 'true');
    }); configure.setAttribute('aria-expanded', 'false'); actions.appendChild(configure);
    options.appendChild(quality.label); if (audios.length > 1) { options.appendChild(audio.label); }
    if (subtitles.length > 1) { options.appendChild(subtitle.label); } if (!installed) { options.appendChild(compatible.label); }
    if (item.Type === 'Episode') {
      var autoplay = check('Play next episode automatically', readStore('moonfin.tv.autoplay-next') !== 'false');
      autoplay.input.onchange = function () { writeStore('moonfin.tv.autoplay-next', autoplay.input.checked ? 'true' : 'false'); };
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
  function startPlayback(item, options, continuingEpisode, recovery) {
    var fullscreen = recovery ? recovery.fullscreen : continuingEpisode && continuingEpisode.fullscreen;
    stopPlayback(false, false, null, !!continuingEpisode, fullscreen); var current = ++playGeneration;
    recoveryFullscreen = fullscreen;
    recoveryBudget = recovery ? recovery.budget : { attempts: 0, lastAt: null };
    recoveryPaused = !!(recovery && recovery.paused); playbackBuffering = true;
    if (installed) { installed.preparePlayback(item, options, !!nativePlayer); }
    strategyClock = 0; strategyPosition = 0; strategyRemembered = false;
    clearTimeout(noticeTimer); notice.hidden = true;
    if (playbackErrorBox && playbackErrorBox.parentNode) { playbackErrorBox.parentNode.removeChild(playbackErrorBox); } playbackErrorBox = null;
    playbackTransport = 'Not attached';
    lastPlayerFocus = recovery ? recovery.returnFocus : continuingEpisode ? null : document.activeElement; playerOptions = options; playbackItem = item; playbackStarted = false;
    document.getElementById('resync-audio').disabled = true;
    pendingSeek = options.position; lastPosition = options.position; seekPosition = null; updateTimeline();
    player.hidden = false; document.body.className = 'playing'; video.tabIndex = -1;
    pointerX = null; pointerY = null; updateFullscreenButton();
    document.getElementById('player-title').textContent = itemLabel(item);
    document.getElementById('toggle-play').textContent = 'Pause';
    document.getElementById('player-time').textContent = C.formatTime(options.position);
    document.getElementById('timeline-progress').style.width = '0%';
    setPlayerState('Preparing playback…'); focus(document.getElementById('stop-playback'));
    if (item.Type === 'Episode' && item.SeriesId) {
      episodeFlow = { item: item, options: options, target: { server: server, session: session } };
      document.getElementById('previous-episode').hidden = false; document.getElementById('next-episode').hidden = false;
      loadFollowingEpisode(episodeFlow);
    }
    function negotiate() {
      var body = C.playbackRequest(session.userId, options, canHls());
      var target = { server: server, session: session };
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
        if (error) { playbackError(error.message, null, true); return; }
        try { playback = C.playbackSource(info || {}, server, item.Id, session.token, deviceId, options); }
        catch (failure) {
          // Negotiation may have already opened a tuner or encoder even when
          // the returned media source is unusable. Release those resources.
          releasePlaybackInfo(info, target);
          playbackError(failure.message); return;
        }
        playback.audio = options.audio === null ? playback.source.DefaultAudioStreamIndex : options.audio;
        playback.subtitle = options.subtitle;
        if (!nativePlayer || options.htmlPlayer) { addSubtitles(playback.source, options.subtitle); }
        attachStream(playback.url, current);
      });
      // Aborting an auto-open request does not cancel Jellyfin's tuner allocation.
      // Consume its response after cancellation so the stale stream can be closed.
      if (!options.live) { playbackRequest = negotiation; }
    }
    if (options.mediaSourceId) { negotiate(); }
    else {
      // Even an explicit subtitles=Off choice is scoped to a media source by
      // Jellyfin. Discover a source before posting if item details omitted it.
      playbackRequest = request('GET', '/Items/' + encodeURIComponent(item.Id) + '/PlaybackInfo', null, null, function (error, info) {
        if (current !== playGeneration || player.hidden) { return; } playbackRequest = null;
        var source = info && info.MediaSources && info.MediaSources[0];
        if (error || !source || !source.Id) { playbackError(error ? error.message : 'No media source is available for this title.', null, true); return; }
        options.mediaSourceId = source.Id; negotiate();
      });
    }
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
    var started = new Date().getTime(), converting = playerOptions && playerOptions.compatibility;
    var delay = installed ? (converting ? 12000 : 8000) : 45000;
    function check() {
      if (current !== playGeneration || player.hidden || playbackStarted) { return; }
      var now = new Date().getTime();
      // Give a visibly advancing native buffer a little extra time, with a
      // hard cap. A stream stuck at the same percentage gets no extension.
      if (installed && nativePlayer && nativePlayer.active && nativePlayer.lastBufferProgress &&
          now - nativePlayer.lastBufferProgress < 3000 && now - started < (converting ? 20000 : 12000)) {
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
      nativePlayer.open(url);
      if (current !== playGeneration || player.hidden) { return; }
      playVideo();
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
      setPlayerState('Loading video…'); watchStartup(current); playVideo();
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
  function playVideo() {
    if (episodeFlow && episodeFlow.finished) { startFollowingEpisode(episodeFlow); return; }
    if (recoveryPaused) { return; }
    var current = playGeneration;
    if (installed && !player.hidden && !playbackStarted) { watchStartup(current); }
    function failed(error) {
      if (current !== playGeneration || player.hidden || (error && error.name === 'AbortError')) { return; }
      if (error && (error.name === 'NotSupportedError' || error.name === 'SecurityError')) {
        playbackError(error.name === 'NotSupportedError' ? 'This browser rejected the video stream.' : 'The browser blocked access to the video stream.', 'Play: ' + error.name); return;
      }
      setPlayerState('Press Play to start the video.'); document.getElementById('toggle-play').textContent = 'Play'; focus(document.getElementById('toggle-play'));
    }
    try {
      var promise = media().play();
      if (promise && promise['catch']) { promise['catch'](failed); }
    } catch (error) { failed(error); }
  }
  function cancelEpisodeFlow() {
    var flow = episodeFlow; episodeFlow = null;
    if (flow) {
      clearInterval(flow.timer);
      if (flow.request) { flow.request.abort(); }
      if (flow.panel && flow.panel.parentNode) { flow.panel.parentNode.removeChild(flow.panel); }
    }
    document.getElementById('player-actions').hidden = false;
    ['previous-episode', 'next-episode'].forEach(function (id) { var control = document.getElementById(id); control.hidden = true; control.disabled = true; });
  }
  function currentEpisodeFlow(flow) {
    return episodeFlow === flow && session === flow.target.session && server === flow.target.server && !player.hidden;
  }
  function loadFollowingEpisode(flow) {
    flow.nextReady = false; flow.nextError = null;
    flow.request = findNextEpisode(flow.item, flow.target, function (error, next, previous) {
      if (!currentEpisodeFlow(flow)) { return; }
      flow.request = null; flow.nextReady = true; flow.nextError = error; flow.next = next;
      flow.previous = previous;
      document.getElementById('previous-episode').disabled = !!error || !previous;
      document.getElementById('next-episode').disabled = !!error || !next;
      showFollowingEpisode(flow);
    });
  }
  function markEpisodePlayed(item, target, done) {
    if (session !== target.session || server !== target.server) { done({ message: 'Your session changed.' }); return; }
    request('POST', '/UserPlayedItems/' + encodeURIComponent(item.Id), { UserId: target.session.userId }, null, function (error, result) {
      // Back can return Home before a slow save finishes. Refresh its shelves
      // once the write is confirmed rather than leaving the finished episode up.
      if (!error && session === target.session && server === target.server && player.hidden &&
          (route.name === 'home' || (route.id === item.SeriesId && (route.name === 'episodes' || route.name === 'detail')))) { renderRoute(); }
      done(error, result);
    }, false, target);
  }
  function followingOptions(flow, destination) {
    var previous = flow.item, next = destination || flow.next, options = flow.options;
    var source = next.MediaSources && next.MediaSources[0];
    function track(type, index, fallback) {
      if (index === null || index === -1) { return index; }
      var original = null, selected = fallback;
      var oldStreams = previous.MediaSources && previous.MediaSources[0] && previous.MediaSources[0].MediaStreams || previous.MediaStreams || [];
      oldStreams.forEach(function (stream) { if (stream.Type === type && stream.Index === index) { original = stream; } });
      if (!original || !original.Language) { return fallback; }
      (source && source.MediaStreams || next.MediaStreams || []).some(function (stream) {
        if (stream.Type === type && stream.Language === original.Language && !!stream.IsForced === !!original.IsForced) { selected = stream.Index; return true; }
        return false;
      });
      return selected;
    }
    return { mediaSourceId: source && source.Id, bitrate: options.bitrate, compatibility: installed ? false : !!options.compatibility,
      audio: track('Audio', options.audio, null), subtitle: track('Subtitle', options.subtitle, -1), position: 0,
      htmlPlayer: !!options.htmlPlayer, alternateHls: !!options.alternateHls };
  }
  function startFollowingEpisode(flow) {
    if (!currentEpisodeFlow(flow) || !flow.finished || !flow.syncDone || !flow.nextReady || !flow.next || flow.syncError) { return; }
    var next = flow.next, options = followingOptions(flow);
    var continuation = { fullscreen: playerFullscreenState() || flow.fullscreen };
    navigate({ name: 'detail', id: next.Id }, true);
    startPlayback(next, options, continuation);
  }
  function skipEpisode(previous) {
    var flow = episodeFlow, item = flow && (previous ? flow.previous : flow.next);
    if (!flow || flow.finished || !currentEpisodeFlow(flow) || !flow.nextReady || flow.nextError || !item) { return; }
    var options = followingOptions(flow, item), continuation = { fullscreen: playerFullscreenState() };
    navigate({ name: 'detail', id: item.Id }, true); startPlayback(item, options, continuation);
  }
  function showFollowingEpisode(flow) {
    if (!currentEpisodeFlow(flow) || !flow.finished || !flow.syncDone || flow.shown) { return; }
    if (!flow.syncError && !flow.nextReady) { setPlayerState('Finding the next episode…'); return; }
    flow.shown = true;
    if (flow.syncError || flow.nextError) {
      var saving = !!flow.syncError, error = flow.syncError || flow.nextError;
      setPlayerState('Episode finished.');
      errorBox(flow.content, (saving ? 'Could not save watched status. ' : 'Could not load the next episode. ') + error.message, function () {
        clear(flow.content); flow.shown = false;
        if (saving) {
          flow.syncDone = false; setPlayerState('Saving watched status…');
          markEpisodePlayed(flow.item, flow.target, function (saveError) {
            if (!currentEpisodeFlow(flow)) { return; } flow.syncDone = true; flow.syncError = saveError; showFollowingEpisode(flow);
          });
        } else { setPlayerState('Finding the next episode…'); loadFollowingEpisode(flow); }
      });
      return;
    }
    if (!flow.next) { stopPlayback(true); showNotice('Finished playing. No more episodes.'); return; }
    flow.content.appendChild(el('h3', '', 'Up next: ' + episodeNumber(flow.next) + ' · ' + flow.next.Name));
    flow.actions.insertBefore(button('Play next episode', function () { startFollowingEpisode(flow); }, 'primary'), flow.cancel);
    if (!panel.contains(document.activeElement)) { focus(flow.cancel); }
    if (readStore('moonfin.tv.autoplay-next') === 'false') { setPlayerState('Episode finished.'); return; }
    flow.remaining = 5;
    function tick() {
      if (!currentEpisodeFlow(flow)) { clearInterval(flow.timer); return; }
      if (flow.remaining <= 0) { startFollowingEpisode(flow); return; }
      setPlayerState('Next episode starts in ' + flow.remaining + ' seconds.'); flow.remaining--;
    }
    tick(); flow.timer = setInterval(tick, 1000);
  }
  function finishEpisode() {
    var flow = episodeFlow;
    if (!flow || !playbackStarted || !currentEpisodeFlow(flow) || flow.finished) { return; }
    flow.finished = true; flow.fullscreen = playerFullscreenState();
    flow.panel = el('div', 'episode-transition'); flow.content = el('div'); flow.actions = el('div', 'actions');
    flow.cancel = button('Stop', function () { stopPlayback(true); });
    flow.actions.appendChild(flow.cancel); flow.panel.appendChild(flow.content); flow.panel.appendChild(flow.actions); panel.appendChild(flow.panel);
    stopPlayback(false, true, function (error) {
      if (!currentEpisodeFlow(flow)) { return; }
      flow.syncDone = true; flow.syncError = error; showFollowingEpisode(flow);
    }, true, flow.fullscreen);
    document.getElementById('player-actions').hidden = true;
    setPlayerState('Saving watched status…'); focus(flow.cancel);
  }
  function sendReport(kind, done, completed) {
    if (!playback || !playbackItem || !session || !playbackStarted) { if (done) { done(); } return; }
    var seconds = isFinite(media().currentTime) ? media().currentTime : lastPosition;
    if (completed) { seconds = Math.max(seconds, playbackItem.RunTimeTicks / 10000000 || 0); }
    request('POST', '/Sessions/Playing' + (kind ? '/' + kind : ''), null, C.report(playbackItem.Id, playback, seconds, media().paused), done || function () {});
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
  function stopPlayback(returnFocus, completed, done, keepPlayer, preserveFullscreen) {
    if (!(completed && keepPlayer)) { cancelEpisodeFlow(); }
    if (platform && platform.setPlaybackActive) { platform.setPlaybackActive(false); }
    var wasOpen = !player.hidden;
    var keepFullscreen = wasOpen && preserveFullscreen && isPlayerFullscreen();
    recoveryFullscreen = null;
    stopHealthChecks(); recoveryPaused = false;
    document.getElementById('resync-audio').disabled = true;
    playGeneration++; fullscreenFailure = null; clearInterval(progressTimer); clearTimeout(controlsTimer); controlsTimer = null; clearTimeout(bufferingTimer);
    if (cancelPlayerScript) { cancelPlayerScript(); cancelPlayerScript = null; }
    if (playbackRequest) { playbackRequest.abort(); playbackRequest = null; }
    // A delayed detail response still needs these choices after playback closes.
    if (pendingDetail && playbackItem && pendingDetail.id === playbackItem.Id) { pendingDetail.options = playerOptions; }
    var completedItem = completed && playbackStarted && playbackItem, reportTarget = { server: server, session: session };
    sendReport('Stopped', function () {
      if (completedItem && completedItem.Type === 'Episode') { markEpisodePlayed(completedItem, reportTarget, done || function () {}); }
      else if (done) { done(); }
    }, completed);
    // Keep the open detail screen in sync immediately, without refetching it
    // (and losing track/quality choices) or waiting for the stopped report.
    // A cancelled startup must not overwrite the existing resume point.
    if (playbackStarted && playbackItem && (!pendingSeek || completed)) {
      var position = completed ? 0 : Math.max(0, isFinite(media().currentTime) ? media().currentTime : lastPosition);
      var userData = playbackItem.UserData || {}; userData.PlaybackPositionTicks = Math.round(position * 10000000);
      if (completed) { userData.Played = true; userData.PlayedPercentage = 100; }
      else if (playbackItem.RunTimeTicks) { userData.PlayedPercentage = Math.min(100, userData.PlaybackPositionTicks / playbackItem.RunTimeTicks * 100); }
      playbackItem.UserData = userData;
      if (playerOptions) { playerOptions.position = position; }
      if (pendingDetail && pendingDetail.id === playbackItem.Id) {
        pendingDetail.progress = { PlaybackPositionTicks: userData.PlaybackPositionTicks,
          PlayedPercentage: userData.PlayedPercentage, Played: userData.Played };
      }
      if (detailPlayback && detailPlayback.item.Id === playbackItem.Id) {
        // Watched/favorite controls retain this object from the detail render.
        var detailData = detailPlayback.item.UserData || (detailPlayback.item.UserData = {});
        ['PlaybackPositionTicks', 'PlayedPercentage', 'Played'].forEach(function (key) {
          if (typeof userData[key] !== 'undefined') { detailData[key] = userData[key]; }
        });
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
    if (returnFocus && !keepFullscreen) { focus(lastPlayerFocus && lastPlayerFocus.getClientRects().length ? lastPlayerFocus : detailPlayback ? detailPlayback.button : main); }
  }
  function playbackError(message, extra, negotiationFailed) {
    var item = playbackItem, options = playerOptions, nativeStream = playbackTransport === 'Native HLS';
    var recovery = { budget: recoveryBudget, paused: recoveryPaused, returnFocus: lastPlayerFocus, fullscreen: recoveryFullscreen };
    if (installed && session && item && options && !negotiationFailed) {
      installed.forgetStrategy(options);
      var retry = {}, key, retryMessage = '';
      for (key in options) { if (Object.prototype.hasOwnProperty.call(options, key)) { retry[key] = options[key]; } }
      retry.position = options.live ? 0 : playbackStarted && isFinite(media().currentTime) ? media().currentTime : options.position;
      if (!options.compatibility) { retry.compatibility = true; retryMessage = 'Retrying playback with server conversion…'; }
      else if (nativePlayer && !options.htmlPlayer) { retry.htmlPlayer = true; retry.alternateHls = mseHls(); retryMessage = 'Retrying playback…'; }
      else if (!options.alternateHls && mseHls()) { retry.alternateHls = true; retryMessage = 'Retrying playback…'; }
      // A native prepare/seek can remain pending after a startup failure. Do
      // not queue the next attempt behind the same operation that just hung.
      if (retryMessage && nativePlayer && nativePlayer.active && nativePlayer.isBusy()) {
        retry.htmlPlayer = true; retry.alternateHls = mseHls();
      }
      if (retryMessage) {
        stopPlayback(true, false, null, false, recovery.fullscreen); showNotice(retryMessage);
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
    box.appendChild(button('Dismiss', function () { if (box.parentNode) { box.parentNode.removeChild(box); } focus(lastPlayerFocus); }));
    focus(box.querySelector('button'));
  }
  function seek(delta) {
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
    strategyClock = new Date().getTime(); strategyPosition = media().currentTime;
    playbackStarted = true; sendReport(''); progressTimer = setInterval(function () { sendReport('Progress'); }, 10000);
    document.getElementById('resync-audio').disabled = false; updateTimeline(); startHealthChecks();
  }
  function finishPausedRecovery() {
    if (!recoveryPaused || player.hidden || !playback || pendingSeek || media().seeking ||
        (nativePlayer && nativePlayer.active && nativePlayer.isBusy())) { return; }
    recoveryPaused = false; playbackBuffering = false; clearTimeout(bufferingTimer);
    setPlayerState(''); document.getElementById('toggle-play').textContent = 'Play';
    beginPlaybackReporting(); showControls();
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
  function seekTo(position) {
    var duration = media().duration;
    if (!playback || !playbackStarted || pendingSeek || (playerOptions && playerOptions.live) || !isFinite(duration) || duration <= 0) { return; }
    try { seekPosition = Math.max(0, Math.min(duration - 1, position)); media().currentTime = seekPosition; updateTimeline(); showControls(); }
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
    var rect = timeline.getBoundingClientRect(); seekTo((event.clientX - rect.left) / rect.width * media().duration);
  };
  document.getElementById('previous-episode').onclick = function () { skipEpisode(true); };
  document.getElementById('next-episode').onclick = function () { skipEpisode(false); };
  function togglePlay() { if (media().paused) { playVideo(); } else { media().pause(); } showControls(); }
  document.getElementById('toggle-play').onclick = togglePlay;
  document.getElementById('seek-back').onclick = function () { seek(-30); };
  document.getElementById('seek-forward').onclick = function () { seek(30); };
  document.getElementById('resync-audio').onclick = function () { resyncAudio(false); };
  document.getElementById('stop-playback').onclick = function () { stopPlayback(true); };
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
    if (!pendingSeek || player.hidden) { return; }
    if (Math.abs(media().currentTime - pendingSeek) < 2) { pendingSeek = 0; return; }
    try { media().currentTime = pendingSeek; if (Math.abs(media().currentTime - pendingSeek) < 2) { pendingSeek = 0; } } catch (ignore) {}
  }
  video.addEventListener('loadedmetadata', applyPendingSeek);
  video.addEventListener('canplay', function () { applyPendingSeek(); restoreRecoveryFullscreen(); finishPausedRecovery(); });
  video.addEventListener('playing', function () {
    if (player.hidden || !playback) { return; } clearTimeout(bufferingTimer);
    restoreRecoveryFullscreen();
    if (platform && platform.setPlaybackActive) { platform.setPlaybackActive(true); }
    playbackBuffering = false;
    setPlayerState(''); document.getElementById('toggle-play').textContent = 'Pause';
    beginPlaybackReporting();
    scheduleControlsHide();
  });
  video.addEventListener('pause', function () {
    resetHealth();
    if (platform && platform.setPlaybackActive) { platform.setPlaybackActive(false); }
    if (installed) { clearTimeout(bufferingTimer); }
    if (!player.hidden) { document.getElementById('toggle-play').textContent = 'Play'; showControls(); sendReport('Progress'); }
  });
  video.addEventListener('seeking', resetHealth);
  video.addEventListener('seeked', function () { resetHealth(); if (!player.hidden) { applyPendingSeek(); lastPosition = media().currentTime; if (seekPosition !== null && Math.abs(lastPosition - seekPosition) < 2) { seekPosition = null; } updateTimeline(); finishPausedRecovery(); sendReport('Progress'); } });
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
  window.addEventListener('pagehide', function () {
    if (episodeFlow && episodeFlow.finished) { stopPlayback(false); }
    else { cancelEpisodeFlow(); }
    if (!playback || !playbackStarted || !session || !navigator.sendBeacon) { return; }
    try {
      var body = new Blob([JSON.stringify(C.report(playbackItem.Id, playback, isFinite(media().currentTime) ? media().currentTime : lastPosition, media().paused))], { type: 'application/json' });
      navigator.sendBeacon(C.apiUrl(server, '/Sessions/Playing/Stopped', { ApiKey: session.token }), body);
    } catch (ignore) {}
  });
  // Samsung suspends JavaScript on Home/input changes. Release playback before
  // suspension so audio and server transcodes do not keep running behind Home.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && !player.hidden && (platform || (episodeFlow && episodeFlow.finished))) { stopPlayback(true); }
  });
  function visibleControls() {
    var scope = exitDialog || (player.hidden ? document : panel), nodes = scope.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [role="slider"][tabindex="0"]'), result = [], i;
    for (i = 0; i < nodes.length; i++) { if (nodes[i].getClientRects().length && nodes[i].offsetWidth) { result.push(nodes[i]); } }
    return result;
  }
  document.addEventListener('keydown', function (event) {
    var code = event.keyCode || event.which, active = document.activeElement;
    if (exitDialog) {
      if (code === 10009 || code === 461 || code === 27 || code === 8) { event.preventDefault(); closeExitDialog(); return; }
      if (code === 9) {
        event.preventDefault(); var dialogControls = visibleControls(), dialogIndex = dialogControls.indexOf(active);
        focus(dialogControls[(dialogIndex + (event.shiftKey ? -1 : 1) + dialogControls.length) % dialogControls.length]); return;
      }
    }
    var editing = active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
    if (editing && active.tagName === 'SELECT') {
      if (selectEdit && (code === 10009 || code === 461 || code === 27 || code === 8)) { event.preventDefault(); finishSelectEdit(true); return; }
      if (code === 13 || code === 32) {
        event.preventDefault();
        if (selectEdit) { finishSelectEdit(false); }
        else {
          var hint = document.getElementById(active.getAttribute('aria-describedby'));
          selectEdit = { control: active, original: active.value, hint: hint };
          active.setAttribute('data-tv-editing', 'true'); hint.textContent = 'Up/down to choose. OK to confirm. Back to cancel.';
        }
        return;
      }
      if (selectEdit && code >= 37 && code <= 40) {
        event.preventDefault(); var step = code === 37 || code === 38 ? -1 : 1;
        active.selectedIndex = Math.max(0, Math.min(active.options.length - 1, active.selectedIndex + step)); return;
      }
    }
    if (!player.hidden) {
      if (code === 9) {
        event.preventDefault(); showControls(); var playerControls = visibleControls(), activeIndex = playerControls.indexOf(active);
        if (playerControls.length) { focus(playerControls[(activeIndex + (event.shiftKey ? -1 : 1) + playerControls.length) % playerControls.length]); }
        return;
      }
      if (code === 413 || code === 10009 || code === 461 || code === 27 || code === 8) { event.preventDefault(); stopPlayback(true); return; }
      if (code === 415) { event.preventDefault(); playVideo(); return; }
      if (code === 19) { event.preventDefault(); media().pause(); return; }
      if (code === 10252 || code === 179 || code === 32) { event.preventDefault(); togglePlay(); return; }
      if (code === 412 || code === 417) { event.preventDefault(); seek(code === 412 ? -30 : 30); return; }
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
    if (platform) {
      var exitControl = document.getElementById('exit-app');
      if (exitControl) { exitControl.parentNode.replaceChild(button('Exit Moonfin', showExitDialog), exitControl); }
    }
    var brand = config.brandingName || 'Moonfin'; document.title = brand + ' TV';
    var brandNode = document.getElementById('brand'); clear(brandNode); brandNode.appendChild(document.createTextNode(brand + ' ')); brandNode.appendChild(el('span', '', 'TV'));
    if (platform && window.MoonfinTVInstalled) {
      installed = window.MoonfinTVInstalled({
        main: main, el: el, button: button, field: field, input: input, check: check, selectField: selectField,
        request: request, navigate: navigate, heading: heading, listing: listing, errorBox: errorBox,
        focus: focus, focusMain: focusMain, notice: showNotice, startPlayback: startPlayback,
        state: function () { return { server: server, session: session, generation: generation, route: route }; },
        readStore: readStore, writeStore: writeStore, showConnect: showConnect,
        changeServer: function () { stopPairing(); stopPlayback(false); session = null; libraries = []; generation++; showConnect(); }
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
