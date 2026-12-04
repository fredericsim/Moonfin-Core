/* A buildless Jellyfin client. Keep ES5 syntax and use XHR, not fetch/Promise. */
(function () {
  'use strict';
  var C = window.MoonfinTV;
  var main = document.getElementById('main'), nav = document.getElementById('navigation');
  var player = document.getElementById('player'), video = document.getElementById('video');
  var panel = document.getElementById('player-panel'), notice = document.getElementById('notice');
  var config = {}, server = '', session = null, libraries = [], generation = 0;
  var route = { name: 'home' }, routes = [], routeIndex = 0, screenFocus = {};
  var pairTimer = null, pairRequest = null, pairExpires = 0, pairGeneration = 0;
  var playback = null, playbackItem = null, playGeneration = 0, playbackRequest = null;
  var progressTimer = null, controlsTimer = null, noticeTimer = null, hls = null;
  var lastPlayerFocus = null, playbackStarted = false, pendingSeek = 0, lastPosition = 0;
  var playerOptions = null, bufferingTimer = null, detailPlayback = null;
  var playbackTransport = 'Not attached', playbackErrorBox = null;
  var cancelPlayerScript = null;
  var pageSize = 6, homeShelf = 0, homePages = [], pointerX = null, pointerY = null;
  var fullscreenFailure = null;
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
  function clear(node) { if (node === main) { finishSelectEdit(false); detailPlayback = null; main.className = ''; } while (node.firstChild) { node.removeChild(node.firstChild); } }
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
    if (!node) { return; }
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
  function request(method, path, params, body, done, anonymous) {
    var xhr = new XMLHttpRequest(), complete = false, requestServer = server, requestSession = session;
    function finish(error, result) {
      if (complete) { return; } complete = true;
      // An expired token returns to sign-in, rather than leaving broken shelves.
      if (error && error.status === 401 && !anonymous && session === requestSession && server === requestServer) {
        forgetSession(); showLogin('Your session expired. Please sign in again.');
      }
      done(error, result);
    }
    try { xhr.open(method, C.apiUrl(server, path, params), true); }
    catch (ignore) { setTimeout(function () { finish({ message: 'The server address is invalid or unsupported by this browser.' }); }, 0); return xhr; }
    xhr.timeout = path.indexOf('/PlaybackInfo') >= 0 ? 90000 : 20000;
    var auth = 'MediaBrowser Client="Moonfin TV Browser", Device="TV Browser", DeviceId="' + quote(deviceId) + '", Version="0.1.0"';
    if (session && !anonymous) { auth += ', Token="' + quote(session.token) + '"'; }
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
    try { window.history.replaceState({ moonfinTv: true, route: route, index: 0 }, '', '#home'); } catch (ignore) {}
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
    nav.appendChild(button('Sign out', function () {
      request('POST', '/Sessions/Logout', null, null, function () {});
      forgetSession(); showLogin();
    }));
    document.getElementById('account').textContent = session.name;
  }
  function showConnect(message) {
    stopPairing(); generation++; clear(main); clear(nav);
    var wrap = el('div', 'welcome');
    wrap.appendChild(el('p', 'eyebrow', 'MADE FOR THE BIG SCREEN'));
    wrap.appendChild(el('h1', '', 'Your library. Your remote.'));
    wrap.appendChild(el('p', 'muted', 'A lightweight way to watch your Jellyfin library, right in your TV browser.'));
    var form = el('form', 'panel'), address = input('url', server, 'server');
    address.placeholder = 'https://your-jellyfin-server'; address.autocomplete = 'url'; address.required = true;
    form.appendChild(field('Jellyfin server address', address));
    form.appendChild(el('p', 'muted', 'Use the server address, not a movie page or a Moonfin screen.'));
    if (message) { errorBox(form, message); }
    var submit = button('Connect to library', null, 'primary'); submit.type = 'submit';
    form.appendChild(submit); wrap.appendChild(form); main.appendChild(wrap);
    function connect() {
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
  function routeKey(value) { return value.name + ':' + (value.id || '') + ':' + (value.term || '') + ':' + (value.page || 0); }
  function navigate(next, replace) {
    if (!session) { return; }
    stopPairing();
    var focused = document.activeElement;
    screenFocus[routeKey(route)] = { key: focused && focused.getAttribute('data-focus-key'), scroll: window.pageYOffset || 0 };
    if (replace) { routes[routeIndex] = next; } else { routes = routes.slice(0, routeIndex + 1); routes.push(next); routeIndex++; }
    route = next;
    try { window.history[replace ? 'replaceState' : 'pushState']({ moonfinTv: true, route: next, index: routeIndex }, '', '#' + next.name + (next.id ? '/' + encodeURIComponent(next.id) : '')); } catch (ignore) {}
    renderRoute();
  }
  function back() {
    if (!player.hidden) { stopPlayback(true); return; }
    if (!session) { showLogin(); return; }
    if (routeIndex > 0) {
      if (window.history && window.history.state && window.history.state.moonfinTv) { window.history.back(); }
      else { route = routes[--routeIndex]; renderRoute(); }
    } else { focus(nav.querySelector('button')); }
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
    if (route.name === 'home') { renderHome(); }
    else if (route.name === 'detail') { renderDetail(route.id); }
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
    var wrap = el('span', 'poster'); wrap.appendChild(el('span', 'poster-placeholder', item.Type === 'Episode' ? 'TV' : 'M'));
    var imageId = item.Id, tag = item.ImageTags && item.ImageTags.Primary;
    if (!tag && item.SeriesPrimaryImageTag) { imageId = item.SeriesId; tag = item.SeriesPrimaryImageTag; }
    if (tag) {
      var image = el('img'); image.alt = ''; image.width = 220; image.height = 330;
      image.src = C.apiUrl(server, '/Items/' + encodeURIComponent(imageId) + '/Images/Primary', { maxWidth: 220, quality: 80, tag: tag, ApiKey: session.token });
      image.onerror = function () { if (image.parentNode) { image.parentNode.removeChild(image); } }; wrap.appendChild(image);
    }
    var percentage = item.UserData && item.UserData.PlayedPercentage;
    if (percentage > 0 && percentage < 100) { var bar = el('span', 'progress'); bar.style.width = percentage + '%'; wrap.appendChild(bar); }
    return wrap;
  }
  function itemLabel(item) { return item.Type === 'Episode' ? (item.SeriesName || '') + ' · ' + item.Name : item.Name; }
  function cards(container, items) {
    var grid = el('div', 'cards');
    items.forEach(function (item) {
      var card = button('', function () { navigate({ name: 'detail', id: item.Id }); }, 'card');
      card.setAttribute('data-focus-key', item.Id); card.setAttribute('aria-label', itemLabel(item)); card.appendChild(poster(item));
      card.appendChild(el('span', 'card-title', item.Name));
      var sub = item.Type === 'Episode' ? (item.SeriesName || '') + ' · S' + (item.ParentIndexNumber || 1) + ' E' + (item.IndexNumber || 1) : item.ProductionYear || (item.Type === 'Series' ? 'Series' : '');
      card.appendChild(el('span', 'card-subtitle', sub)); grid.appendChild(card);
    });
    container.appendChild(grid);
  }
  function renderHome() {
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
              clear(content); cards(content, items.slice(page * pageSize, (page + 1) * pageSize));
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
    shelf('Continue watching', '/Users/' + user + '/Items/Resume', { Limit: 6, MediaTypes: 'Video', Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary' });
    shelf('Up next', '/Shows/NextUp', { UserId: session.userId, Limit: 6, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary' });
    shelf('Recently added movies', '/Users/' + user + '/Items', { Recursive: true, IncludeItemTypes: 'Movie', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 12, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary' });
    shelf('Recently added series', '/Users/' + user + '/Items', { Recursive: true, IncludeItemTypes: 'Series', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 12, Fields: fields, ImageTypeLimit: 1, EnableImageTypes: 'Primary' });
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
    request('GET', '/Users/' + encodeURIComponent(session.userId) + '/Items/' + encodeURIComponent(id), { Fields: 'MediaSources,MediaStreams,Overview' }, null, function (error, item) {
      if (current !== generation) { return; } clear(main);
      main.className = 'screen-detail';
      var backButton = button('Back', back); main.appendChild(backButton);
      if (error || !item) { errorBox(main, error ? error.message : 'This title is unavailable.', function () { renderRoute(); }); focusMain(); return; }
      var details = el('div', 'row'), art = el('div', 'detail-art'); art.appendChild(poster(item)); details.appendChild(art);
      var copy = el('div', 'detail-copy'); copy.appendChild(el('p', 'eyebrow', item.Type === 'Episode' ? item.SeriesName || 'EPISODE' : item.Type || 'YOUR LIBRARY'));
      var title = el('h1', '', item.Name); title.title = item.Name; copy.appendChild(title);
      copy.appendChild(el('p', 'metadata', [item.ProductionYear, item.OfficialRating, item.RunTimeTicks ? Math.round(item.RunTimeTicks / 600000000) + ' min' : ''].filter(function (part) { return !!part; }).join('  ·  ')));
      var overview = el('p', 'overview', item.Overview || ''); copy.appendChild(overview);
      if ((item.Overview || '').length > 60) {
        var more = button('More about this title', function () {
          var expanded = overview.className.indexOf('expanded') >= 0;
          overview.className = expanded ? 'overview' : 'overview expanded'; more.textContent = expanded ? 'More about this title' : 'Less about this title';
          more.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        }, 'overview-toggle'); more.setAttribute('aria-expanded', 'false'); copy.appendChild(more);
      }
      details.appendChild(copy); main.appendChild(details);
      if (item.Type === 'Series' || item.Type === 'Season' || item.IsFolder) {
        main.className = 'screen-children';
        details.className = 'row collection-heading'; details.insertBefore(backButton, art);
        var childContent = el('section'); childContent.appendChild(el('h2', '', item.Type === 'Series' ? 'Seasons' : 'Episodes')); main.appendChild(childContent);
        var path = item.Type === 'Series' ? '/Shows/' + encodeURIComponent(item.Id) + '/Seasons' : '/Shows/' + encodeURIComponent(item.SeriesId || item.Id) + '/Episodes';
        var page = route.page || 0;
        var isSeasons = item.Type === 'Series';
        var params = { UserId: session.userId, SeasonId: item.Type === 'Season' ? item.Id : null, Fields: 'PrimaryImageAspectRatio' };
        // Jellyfin's Seasons endpoint returns the full list; Episodes supports paging.
        if (!isSeasons) { params.StartIndex = page * pageSize; params.Limit = pageSize; params.EnableTotalRecordCount = true; }
        request('GET', path, params, null, function (childError, data) {
          if (current !== generation) { return; }
          if (childError) { errorBox(childContent, childError.message, function () { renderRoute(); }); }
          else if (!data || !data.Items || !data.Items.length) { childContent.appendChild(el('p', 'muted', 'No episodes available.')); }
          else {
            var children = isSeasons ? data.Items.slice(page * pageSize, (page + 1) * pageSize) : data.Items;
            var total = isSeasons ? data.Items.length : data.TotalRecordCount;
            cards(childContent, children); var paging = el('div', 'page-actions');
            if (page > 0) { paging.appendChild(button('Previous page', function () { navigate({ name: 'detail', id: id, page: page - 1 }); })); }
            if (typeof total === 'number' ? (page + 1) * pageSize < total : children.length === pageSize) {
              paging.appendChild(button('Next page', function () { navigate({ name: 'detail', id: id, page: page + 1 }); }));
            }
            childContent.appendChild(paging);
          }
          restoreFocus();
        });
      } else { renderPlayOptions(copy, item); }
      focusMain();
    });
  }
  function renderPlayOptions(container, item) {
    var actions = el('div', 'actions'), options = el('div', 'play-options');
    var source = item.MediaSources && item.MediaSources[0], streams = source && source.MediaStreams || [];
    var audios = [{ label: 'Default audio', value: '' }], subtitles = [{ label: 'Off', value: -1 }];
    streams.forEach(function (stream) {
      var label = stream.DisplayTitle || stream.Title || stream.Language || stream.Codec || 'Track';
      if (stream.Type === 'Audio') { audios.push({ label: label, value: stream.Index }); }
      if (stream.Type === 'Subtitle') { subtitles.push({ label: label, value: stream.Index }); }
    });
    var quality = selectField('Streaming quality', [{ label: '1080p · up to 8 Mbps', value: 8000000 }, { label: '720p · up to 4 Mbps', value: 4000000 }, { label: '480p · up to 2 Mbps', value: 2000000 }], 8000000);
    var audio = selectField('Audio', audios, ''), subtitle = selectField('Subtitles', subtitles, -1);
    var compatible = check('Compatibility playback (convert video on the server)', false);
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
    actions.appendChild(button('Watch full screen', function () { var resume = resumeSeconds(); play(resume > 10 ? resume : 0, true); }));
    options.appendChild(quality.label); if (audios.length > 1) { options.appendChild(audio.label); }
    if (subtitles.length > 1) { options.appendChild(subtitle.label); } options.appendChild(compatible.label);
    container.appendChild(actions); container.appendChild(options);
  }
  function canHls() {
    return nativeHls() || mseHls();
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
    clearTimeout(controlsTimer); controlsTimer = null;
    panel.hidden = true; player.className = 'controls-hidden'; video.focus();
  }
  function scheduleControlsHide() {
    if (controlsTimer || panel.hidden || player.hidden) { return; }
    controlsTimer = setTimeout(function () {
      controlsTimer = null;
      if (!video.paused && !video.error && playbackStarted && !document.getElementById('player-state').textContent) { hideControls(); }
    }, 4000);
  }
  function showControls() {
    if (player.hidden) { return; }
    panel.hidden = false; player.className = ''; clearTimeout(controlsTimer); controlsTimer = null;
    scheduleControlsHide();
  }
  function setPlayerState(text) { document.getElementById('player-state').textContent = text; if (text) { showControls(); } }
  function startPlayback(item, options) {
    stopPlayback(false); var current = ++playGeneration;
    clearTimeout(noticeTimer); notice.hidden = true;
    if (playbackErrorBox && playbackErrorBox.parentNode) { playbackErrorBox.parentNode.removeChild(playbackErrorBox); } playbackErrorBox = null;
    playbackTransport = 'Not attached';
    lastPlayerFocus = document.activeElement; playerOptions = options; playbackItem = item; playbackStarted = false;
    pendingSeek = options.position; lastPosition = options.position;
    player.hidden = false; document.body.className = 'playing'; video.tabIndex = -1;
    pointerX = null; pointerY = null; updateFullscreenButton();
    document.getElementById('player-title').textContent = itemLabel(item);
    document.getElementById('toggle-play').textContent = 'Pause';
    document.getElementById('player-time').textContent = C.formatTime(options.position);
    document.getElementById('timeline-progress').style.width = '0%';
    setPlayerState('Preparing playback…'); focus(document.getElementById('stop-playback'));
    function negotiate() {
      var body = C.playbackRequest(session.userId, options, canHls());
      // Match the quality label with a real resolution constraint, not bitrate alone.
      var conditions = body.DeviceProfile.CodecProfiles[0].Conditions;
      conditions[0].Value = options.bitrate <= 2000000 ? '854' : options.bitrate <= 4000000 ? '1280' : '1920';
      conditions[1].Value = options.bitrate <= 2000000 ? '480' : options.bitrate <= 4000000 ? '720' : '1080';
      playbackRequest = request('POST', '/Items/' + encodeURIComponent(item.Id) + '/PlaybackInfo', null, body, function (error, info) {
        if (current !== playGeneration || player.hidden) { return; } playbackRequest = null;
        if (error) { playbackError(error.message); return; }
        try { playback = C.playbackSource(info || {}, server, item.Id, session.token, deviceId, options); }
        catch (failure) { playbackError(failure.message); return; }
        playback.audio = options.audio === null ? playback.source.DefaultAudioStreamIndex : options.audio;
        playback.subtitle = options.subtitle;
        addSubtitles(playback.source, options.subtitle);
        attachStream(playback.url, current);
      });
    }
    if (options.mediaSourceId) { negotiate(); }
    else {
      // Even an explicit subtitles=Off choice is scoped to a media source by
      // Jellyfin. Discover a source before posting if item details omitted it.
      playbackRequest = request('GET', '/Items/' + encodeURIComponent(item.Id) + '/PlaybackInfo', null, null, function (error, info) {
        if (current !== playGeneration || player.hidden) { return; } playbackRequest = null;
        var source = info && info.MediaSources && info.MediaSources[0];
        if (error || !source || !source.Id) { playbackError(error ? error.message : 'No media source is available for this title.'); return; }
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
  function attachStream(url, current) {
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
      setPlayerState('Loading video…'); playVideo();
      if (current !== playGeneration) { return; }
      clearTimeout(bufferingTimer); bufferingTimer = setTimeout(function () {
        if (current === playGeneration && !playbackStarted) { playbackError('The video did not start. Try a lower quality or Compatibility playback, and check the server’s transcoding settings.'); }
      }, 45000);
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
    var current = playGeneration;
    function failed(error) {
      if (current !== playGeneration || player.hidden || (error && error.name === 'AbortError')) { return; }
      if (error && (error.name === 'NotSupportedError' || error.name === 'SecurityError')) {
        playbackError(error.name === 'NotSupportedError' ? 'This browser rejected the video stream.' : 'The browser blocked access to the video stream.', 'Play: ' + error.name); return;
      }
      setPlayerState('Press Play to start the video.'); document.getElementById('toggle-play').textContent = 'Play'; focus(document.getElementById('toggle-play'));
    }
    try {
      var promise = video.play();
      if (promise && promise['catch']) { promise['catch'](failed); }
    } catch (error) { failed(error); }
  }
  function sendReport(kind, done) {
    if (!playback || !playbackItem || !session || !playbackStarted) { if (done) { done(); } return; }
    var seconds = isFinite(video.currentTime) ? video.currentTime : lastPosition;
    request('POST', '/Sessions/Playing' + (kind ? '/' + kind : ''), null, C.report(playbackItem.Id, playback, seconds, video.paused), done || function () {});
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
  function stopPlayback(returnFocus, completed) {
    var wasOpen = !player.hidden;
    playGeneration++; fullscreenFailure = null; clearInterval(progressTimer); clearTimeout(controlsTimer); controlsTimer = null; clearTimeout(bufferingTimer);
    if (cancelPlayerScript) { cancelPlayerScript(); cancelPlayerScript = null; }
    if (playbackRequest) { playbackRequest.abort(); playbackRequest = null; }
    sendReport('Stopped');
    // Keep the open detail screen in sync immediately, without refetching it
    // (and losing track/quality choices) or waiting for the stopped report.
    // A cancelled startup must not overwrite the existing resume point.
    if (playbackStarted && playbackItem && (!pendingSeek || completed)) {
      var position = completed ? 0 : Math.max(0, isFinite(video.currentTime) ? video.currentTime : lastPosition);
      var userData = playbackItem.UserData || {}; userData.PlaybackPositionTicks = Math.round(position * 10000000);
      if (completed) { userData.Played = true; userData.PlayedPercentage = 100; }
      else if (playbackItem.RunTimeTicks) { userData.PlayedPercentage = Math.min(100, userData.PlaybackPositionTicks / playbackItem.RunTimeTicks * 100); }
      playbackItem.UserData = userData;
      if (playerOptions) { playerOptions.position = position; }
      if (detailPlayback && detailPlayback.item === playbackItem) { detailPlayback.refresh(); }
    }
    if (playback && playback.playSessionId && session) { request('DELETE', '/Videos/ActiveEncodings', { deviceId: deviceId, playSessionId: playback.playSessionId }, null, function () {}); }
    playbackStarted = false; playback = null; playbackItem = null;
    // Request exit before hiding the element or clearing src: old WebKit can
    // otherwise lose the fullscreen state while its fullscreen surface stays up.
    if (wasOpen) { exitPlayerFullscreen(); }
    player.hidden = true;
    if (hls) { hls.destroy(); hls = null; }
    video.pause(); video.removeAttribute('src'); clear(video); if (wasOpen) { video.load(); }
    pendingSeek = 0; lastPosition = 0; document.body.className = '';
    if (returnFocus) { focus(lastPlayerFocus && lastPlayerFocus.getClientRects().length ? lastPlayerFocus : detailPlayback ? detailPlayback.button : main); }
  }
  function playbackError(message, extra) {
    var item = playbackItem, options = playerOptions, nativeStream = playbackTransport === 'Native HLS';
    // Snapshot before stopPlayback unloads the media and clears its error state.
    var codes = ['No media error reported', 'MEDIA_ERR_ABORTED (1)', 'MEDIA_ERR_NETWORK (2)', 'MEDIA_ERR_DECODE (3)', 'MEDIA_ERR_SRC_NOT_SUPPORTED (4)'];
    var code = video.error && video.error.code;
    var details = [
      'TV player diagnostics v2',
      'Media: ' + (codes[code] || codes[0]),
      'Player: ' + playbackTransport + ' / ' + (playback ? playback.method : 'Not negotiated'),
      'Alternate player: ' + (mseHls() ? 'available' : 'unavailable'),
      'Compatibility: ' + (options && options.compatibility ? 'on' : 'off') + ' / Quality: ' + (options ? options.bitrate / 1000000 + ' Mbps' : 'unknown'),
      'Connection: page ' + window.location.protocol + ' / server ' + (server.indexOf('https:') === 0 ? 'https:' : 'http:'),
      'Media state: network ' + video.networkState + ' / ready ' + video.readyState
    ];
    if (extra) { details.push(extra); }
    stopPlayback(true); showNotice(message);
    var box = errorBox(main, message); playbackErrorBox = box;
    box.appendChild(el('pre', 'playback-details', details.join('\n')));
    if (item && options && nativeStream) {
      if (mseHls()) {
        box.appendChild(button('Try alternate streaming player', function () { options.alternateHls = true; startPlayback(item, options); }, 'primary'));
      } else { box.appendChild(el('p', 'muted', 'The alternate streaming player is unavailable in this browser.')); }
    }
    if (item && options && !options.compatibility && canHls()) {
      box.appendChild(button('Try Compatibility playback', function () { options.compatibility = true; startPlayback(item, options); }, 'primary'));
    }
    box.appendChild(button('Dismiss', function () { if (box.parentNode) { box.parentNode.removeChild(box); } focus(lastPlayerFocus); }));
    focus(box.querySelector('button'));
  }
  function seek(delta) {
    if (!playback) { return; }
    var duration = video.duration;
    if (!isFinite(duration) || duration <= 0) { showNotice('Seeking is not available yet.'); return; }
    try { video.currentTime = Math.max(0, Math.min(duration - 1, video.currentTime + delta)); showControls(); }
    catch (ignore) { showNotice('This browser could not seek in this stream.'); }
  }
  function togglePlay() { if (video.paused) { playVideo(); } else { video.pause(); } showControls(); }
  document.getElementById('toggle-play').onclick = togglePlay;
  document.getElementById('seek-back').onclick = function () { seek(-30); };
  document.getElementById('seek-forward').onclick = function () { seek(30); };
  document.getElementById('stop-playback').onclick = function () { stopPlayback(true); };
  document.getElementById('hide-controls').onclick = hideControls;
  function isPlayerFullscreen() {
    var current = document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement || document.mozFullScreenElement || document.msFullscreenElement;
    return !!((current && (current === player || player.contains(current))) || video.webkitDisplayingFullscreen);
  }
  function updateFullscreenButton() {
    var active = isPlayerFullscreen(); if (active) { fullscreenFailure = null; }
    document.getElementById('fullscreen').textContent = active ? 'Exit full screen' : 'Full screen';
  }
  function enterPlayerFullscreen() {
    var attempts = [], index = 0, current = playGeneration;
    function add(receiver, name) { if (typeof receiver[name] === 'function') { attempts.push({ receiver: receiver, method: receiver[name] }); } }
    ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen', 'mozRequestFullScreen', 'msRequestFullscreen'].forEach(function (name) { add(player, name); });
    ['webkitEnterFullscreen', 'webkitEnterFullScreen', 'requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen'].forEach(function (name) { add(video, name); });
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
    try { video.currentTime = pendingSeek; if (Math.abs(video.currentTime - pendingSeek) < 2) { pendingSeek = 0; } } catch (ignore) {}
  }
  video.addEventListener('loadedmetadata', applyPendingSeek);
  video.addEventListener('canplay', applyPendingSeek);
  video.addEventListener('playing', function () {
    if (player.hidden || !playback) { return; } clearTimeout(bufferingTimer);
    setPlayerState(''); document.getElementById('toggle-play').textContent = 'Pause';
    if (!playbackStarted) {
      playbackStarted = true; sendReport(''); progressTimer = setInterval(function () { sendReport('Progress'); }, 10000);
    }
    scheduleControlsHide();
  });
  video.addEventListener('pause', function () { if (!player.hidden) { document.getElementById('toggle-play').textContent = 'Play'; showControls(); sendReport('Progress'); } });
  video.addEventListener('seeked', function () { if (!player.hidden) { lastPosition = video.currentTime; sendReport('Progress'); } });
  video.addEventListener('waiting', function () { if (!player.hidden) { setPlayerState('Buffering…'); } });
  video.addEventListener('timeupdate', function () {
    if (player.hidden) { return; } lastPosition = video.currentTime || lastPosition;
    var duration = isFinite(video.duration) ? video.duration : playbackItem && playbackItem.RunTimeTicks / 10000000 || 0;
    document.getElementById('player-time').textContent = C.formatTime(video.currentTime) + ' / ' + C.formatTime(duration);
    document.getElementById('timeline-progress').style.width = (duration ? Math.min(100, video.currentTime / duration * 100) : 0) + '%';
  });
  video.addEventListener('ended', function () { stopPlayback(true, true); showNotice('Finished playing.'); });
  video.addEventListener('error', function () {
    if (player.hidden || !playback) { return; }
    var messages = {
      1: 'The browser aborted video loading.',
      2: 'The browser could not download the video stream. Check the connection and server access.',
      3: 'The browser could not decode the video. Try Compatibility playback or a lower streaming quality.',
      4: 'The browser rejected the video source. Its format or media connection may be unsupported.'
    };
    playbackError(messages[video.error && video.error.code] || 'This browser could not play the video. Try Compatibility playback or a lower streaming quality.');
  });
  player.addEventListener('mousemove', function (event) {
    // Old TV pointers can emit stationary/jittering moves throughout playback.
    if (pointerX !== null && Math.abs(event.clientX - pointerX) + Math.abs(event.clientY - pointerY) < 8) { return; }
    pointerX = event.clientX; pointerY = event.clientY; showControls();
  });
  player.addEventListener('click', function (event) { if (event.target === video) { showControls(); focus(document.getElementById('toggle-play')); } });
  // Best effort on tab close: beacon uses a query token because it cannot set an auth header.
  window.addEventListener('pagehide', function () {
    if (!playback || !playbackStarted || !session || !navigator.sendBeacon) { return; }
    try {
      var body = new Blob([JSON.stringify(C.report(playbackItem.Id, playback, isFinite(video.currentTime) ? video.currentTime : lastPosition, video.paused))], { type: 'application/json' });
      navigator.sendBeacon(C.apiUrl(server, '/Sessions/Playing/Stopped', { ApiKey: session.token }), body);
    } catch (ignore) {}
  });
  function visibleControls() {
    var scope = player.hidden ? document : panel, nodes = scope.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled])'), result = [], i;
    for (i = 0; i < nodes.length; i++) { if (nodes[i].getClientRects().length && nodes[i].offsetWidth) { result.push(nodes[i]); } }
    return result;
  }
  document.addEventListener('keydown', function (event) {
    var code = event.keyCode || event.which, active = document.activeElement;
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
      if (code === 19) { event.preventDefault(); video.pause(); return; }
      if (code === 10252 || code === 179 || code === 32) { event.preventDefault(); togglePlay(); return; }
      if (code === 412 || code === 417) { event.preventDefault(); seek(code === 412 ? -30 : 30); return; }
      if (panel.hidden && code >= 37 && code <= 40) {
        event.preventDefault(); showControls();
        if (code === 37 || code === 39) { seek(code === 37 ? -30 : 30); }
        focus(document.getElementById('toggle-play')); return;
      }
      if (panel.hidden && code === 13) { event.preventDefault(); showControls(); focus(document.getElementById('toggle-play')); return; }
      if (!panel.hidden && code === 40) { event.preventDefault(); hideControls(); return; }
      if (code === 70) { event.preventDefault(); document.getElementById('fullscreen').click(); return; }
      showControls();
    }
    if (code === 10009 || code === 461 || code === 27 || (code === 8 && !editing)) { event.preventDefault(); back(); return; }
    if (editing && active.tagName === 'INPUT' && active.type === 'checkbox' && code === 13) { event.preventDefault(); active.checked = !active.checked; return; }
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
    var brand = config.brandingName || 'Moonfin'; document.title = brand + ' TV';
    var brandNode = document.getElementById('brand'); clear(brandNode); brandNode.appendChild(document.createTextNode(brand + ' ')); brandNode.appendChild(el('span', '', 'TV'));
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
