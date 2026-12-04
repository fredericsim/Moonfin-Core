/* Anonymous, bounded Jellyfin probes. No credentials are sent during discovery. */
(function () {
  'use strict';
  var C = window.MoonfinTV;
  function normalize(value) { try { return C.normalizeServer(value); } catch (ignore) { return ''; } }
  function candidates(ip, seeds) {
    var result = [], seen = {}, parts = String(ip || '').split('.'), i, j;
    function add(value) { value = normalize(value); if (value && !seen[value]) { seen[value] = true; result.push(value); } }
    for (i = 0; i < seeds.length; i++) { add(seeds[i]); }
    if (parts.length !== 4) { return result; }
    for (i = 0; i < 4; i++) { if (!/^\d{1,3}$/.test(parts[i]) || Number(parts[i]) > 255) { return result; } }
    if (!(parts[0] === '10' || (parts[0] === '192' && parts[1] === '168') || (parts[0] === '172' && Number(parts[1]) >= 16 && Number(parts[1]) <= 31))) { return result; }
    // Only the TV's own private /24, common Jellyfin ports, and explicitly
    // configured addresses. No public subnet or arbitrary port scanning.
    for (i = 1; i < 255; i++) {
      if (i === Number(parts[3])) { continue; }
      for (j = 0; j < 2; j++) { add((j ? 'https://' : 'http://') + parts.slice(0, 3).join('.') + '.' + i + (j ? ':8920' : ':8096')); }
    }
    return result;
  }
  function scan(addresses, found, done, options) {
    options = options || {};
    var stopped = false, index = 0, running = 0, requests = [], seen = {};
    var parallel = options.parallel || 8, timeout = options.timeout || 1000;
    // Budget for every batch timing out, with room for event-loop scheduling.
    var deadline = setTimeout(finish, options.duration || Math.ceil(addresses.length / parallel) * (timeout + 50) + 1000);
    function cancel() {
      if (stopped) { return; } stopped = true; clearTimeout(deadline);
      var pending = requests.slice(); requests = [];
      pending.forEach(function (xhr) { xhr.abort(); });
    }
    function finish() { if (stopped) { return; } cancel(); done(); }
    function pump() {
      if (stopped) { return; }
      while (running < parallel && index < addresses.length) { probe(addresses[index++]); }
      if (!running && index >= addresses.length) { finish(); }
    }
    function probe(address) {
      address = normalize(address);
      if (!address) { return; }
      var xhr = new XMLHttpRequest(), complete = false; running++; requests.push(xhr);
      function end() {
        if (complete || stopped) { return; } complete = true; running--; requests.splice(requests.indexOf(xhr), 1);
        if (xhr.status >= 200 && xhr.status < 300) {
          var info;
          try { info = JSON.parse(xhr.responseText); } catch (ignore) {}
          if (info && info.Id && info.Version && info.ServerName && !seen[String(info.Id)]) {
            seen[String(info.Id)] = true; found({ id: String(info.Id), name: String(info.ServerName), address: address });
          }
        }
        // Yield between batches, including errors that arrive synchronously.
        setTimeout(pump, 0);
      }
      try {
        xhr.open('GET', C.apiUrl(address, '/System/Info/Public'), true); xhr.timeout = timeout;
        xhr.onreadystatechange = function () { if (xhr.readyState === 4) { end(); } };
        xhr.onerror = end; xhr.ontimeout = end; xhr.send();
      } catch (ignore) { end(); }
    }
    pump(); return cancel;
  }
  window.MoonfinTVDiscovery = { normalize: normalize, candidates: candidates, scan: scan };
}());
