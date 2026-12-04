/* Loaded only in the packaged app. Keep ES5 for the 2016 Tizen 2.4 engine. */
(function () {
  'use strict';
  var desired = false, applied = null, pending = false, retries = 0, retryTimer = null, serial = 0;
  function syncScreenSaver() {
    if (pending || applied === desired) { return; }
    var api = window.webapis && window.webapis.appcommon;
    if (!api || !api.setScreenSaver || !api.AppCommonScreenSaverState) { return; }
    var playing = desired, complete = false, ticket = ++serial;
    pending = true;
    function finish(ok) {
      if (complete) {
        // The API may complete after our timeout and after the app paused.
        if (ok && desired !== playing) { applied = null; syncScreenSaver(); }
        return;
      }
      complete = true; clearTimeout(timeout);
      if (ticket !== serial) {
        if (ok && desired !== playing) { applied = null; syncScreenSaver(); }
        return;
      }
      pending = false;
      applied = ok ? playing : null;
      if (desired !== playing) { retries = 0; syncScreenSaver(); }
      else if (!ok && retries++ < 2) { retryTimer = setTimeout(syncScreenSaver, 1000); }
    }
    var timeout = setTimeout(function () { finish(false); }, 2000);
    try {
      api.setScreenSaver(playing ? api.AppCommonScreenSaverState.SCREEN_SAVER_OFF : api.AppCommonScreenSaverState.SCREEN_SAVER_ON,
        function () { finish(true); }, function () { finish(false); });
    } catch (ignore) { finish(false); }
  }
  function setPlaybackActive(active) {
    active = !!active && !document.hidden;
    if (desired !== active) {
      desired = active; retries = 0; clearTimeout(retryTimer);
      // Hide/exit can suspend JavaScript before an earlier callback arrives.
      // Send ON immediately; a late OFF completion is reconciled above.
      if (!active && pending) { pending = false; applied = null; }
    }
    syncScreenSaver();
  }
  window.MoonfinTVPlatform = {
    setPlaybackActive: setPlaybackActive,
    localAddress: function () {
      try { return window.webapis.network.getIp(); } catch (ignore) { return ''; }
    },
    exit: function () {
      setPlaybackActive(false);
      try { window.tizen.application.getCurrentApplication().exit(); return true; }
      catch (ignore) { return false; }
    }
  };
  document.addEventListener('visibilitychange', function () { if (document.hidden) { setPlaybackActive(false); } });
  window.addEventListener('pagehide', function () { setPlaybackActive(false); });
  setPlaybackActive(false);
  var keys = ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop', 'MediaRewind', 'MediaFastForward'];
  var i;
  for (i = 0; i < keys.length; i++) {
    // A missing key or API must not prevent launch or the remaining registrations.
    try { window.tizen.tvinputdevice.registerKey(keys[i]); } catch (ignore) {}
  }
}());
