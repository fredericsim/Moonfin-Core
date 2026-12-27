/* Samsung's installed-app video engine. No browser APIs or modern JS needed. */
(function () {
  'use strict';
  window.MoonfinTVAVPlay = function (video, surface) {
    var api = window.webapis && window.webapis.avplay;
    if (!api || !api.open || !api.prepareAsync || !surface) { return null; }
    var ticket = 0, ready = false, wantsPlay = false, seconds = 0, seekPending = false, nextSeek = null;
    var busy = false, opened = false, needsClose = false, queuedOpen = null, awaitingClock = false;
    var control = { active: false, paused: true, duration: NaN, error: null, networkState: 0, readyState: 0 };
    control.isBusy = function () { return busy; };
    // Keep the requested state through prepare, seek and error callbacks. The
    // decoder's physical pause state can lag until the operation completes.
    control.isPauseRequested = function () { return !wantsPlay; };
    function emit(type) {
      var event = document.createEvent('Event'); event.initEvent(type, false, false); video.dispatchEvent(event);
    }
    function failed(code, current) {
      if (!control.active || current !== ticket) { return; }
      control.error = { code: code }; emit('error');
    }
    function seek(value) {
      if (!ready || !control.active) { return; }
      nextSeek = Math.max(0, Number(value) || 0);
      if (seekPending) { return; }
      function run() {
        var target = nextSeek, current = ticket; nextSeek = null; seekPending = true; busy = true;
        try {
          api.seekTo(Math.round(target * 1000), function () {
            busy = false;
            if (current !== ticket || !control.active) { drain(); return; }
            seconds = target;
            if (nextSeek !== null && Math.abs(nextSeek - seconds) > 0.1) { run(); return; }
            nextSeek = null; seekPending = false;
            // Seek completion can trigger the first session report. Apply a deferred Pause first.
            if (!wantsPlay) { control.pause(); }
            emit('seeked'); emit('timeupdate');
            if (wantsPlay && control.paused) { control.play(); }
          }, function () {
            busy = false;
            if (current !== ticket || !control.active) { drain(); return; }
            seekPending = false; nextSeek = null; failed(3, current);
          });
        } catch (ignore) { busy = false; seekPending = false; nextSeek = null; failed(3, current); }
      }
      run();
    }
    Object.defineProperty(control, 'currentTime', { get: function () { return seconds; }, set: seek });
    Object.defineProperty(control, 'seeking', { get: function () { return seekPending; } });
    control.close = function () {
      ticket++; wantsPlay = false; ready = false; seekPending = false; nextSeek = null; awaitingClock = false;
      queuedOpen = null; needsClose = needsClose || opened;
      control.active = false; control.paused = true; control.error = null;
      surface.hidden = true; video.hidden = false; drain();
    };
    control.play = function () {
      wantsPlay = true; if (!ready || !control.active || seekPending) { return; }
      try { awaitingClock = true; api.play(); control.paused = false; }
      catch (ignore) { failed(4, ticket); }
    };
    control.pause = function () {
      wantsPlay = false;
      if (!control.active || (seekPending && !control.paused)) { return; }
      if (ready && !control.paused && !busy) {
        try { api.pause(); control.paused = true; } catch (ignore) {}
      }
      // Pause intent cancels the startup watchdog even while prepare/seek is
      // pending. Defer the native call until its callback permits API calls.
      emit('pause');
    };
    control.open = function (url, paused, autoplay) {
      control.close(); wantsPlay = !paused; control.active = true; control.error = null; seconds = 0;
      control.duration = NaN; control.networkState = 2; control.readyState = 0;
      control.bufferedPercent = 0; control.lastBufferProgress = 0;
      surface.hidden = false; video.hidden = true;
      queuedOpen = { url: url, current: ticket, autoplay: autoplay }; drain();
    };
    // AVPlay forbids other API calls during prepare/seek. Delay cleanup and
    // replacement opens until their callback, even when Back has hidden the UI.
    function drain() {
      if (busy) { return; }
      if (needsClose) {
        try { api.stop(); } catch (ignore) {}
        try { api.close(); } catch (ignore) {}
        needsClose = false; opened = false;
      }
      if (!queuedOpen) { return; }
      var request = queuedOpen, current = request.current; queuedOpen = null;
      try {
        opened = true; api.open(request.url);
        api.setDisplayRect(0, 0, 1920, 1080);
        try { api.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX'); } catch (ignore) {}
        // Selected subtitles are burned by Jellyfin; suppress native auto-selection.
        try { api.setSilentSubtitle(true); } catch (ignore) {}
        // Give automatically started episodes more buffered video before the
        // first frame and after a stall. Keep direct starts responsive.
        var secondsToBuffer = request.autoplay ? 8 : 4;
        try { api.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', secondsToBuffer); } catch (ignore) {}
        try { api.setBufferingParam('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', secondsToBuffer); } catch (ignore) {}
        try { api.setTimeoutForBuffering(request.autoplay ? 10 : 5); } catch (ignore) {}
        api.setListener({
          onbufferingstart: function () {
            if (current === ticket && control.active) {
              control.bufferedPercent = 0; control.lastBufferProgress = 0;
              awaitingClock = true; emit('waiting');
            }
          },
          onbufferingprogress: function (percent) {
            if (current !== ticket || !control.active) { return; }
            percent = Number(percent);
            if (isFinite(percent) && percent > control.bufferedPercent && percent <= 100) {
              control.bufferedPercent = percent; control.lastBufferProgress = new Date().getTime();
            }
          },
          oncurrentplaytime: function (ms) {
            if (current !== ticket || !control.active) { return; }
            var next = Math.max(0, Number(ms) || 0) / 1000;
            // play() returning or buffering completing does not prove that a
            // black screen is playing. Keep the startup watchdog until time moves.
            if (!control.paused && !seekPending && next > seconds && awaitingClock) {
              awaitingClock = false; emit('playing');
            }
            seconds = next; emit('timeupdate');
          },
          onstreamcompleted: function () { if (current === ticket && control.active) { emit('ended'); } },
          onerror: function () { failed(4, current); }
        });
        busy = true;
        api.prepareAsync(function () {
          busy = false;
          if (current !== ticket || !control.active) { drain(); return; }
          ready = true; control.readyState = 4; control.networkState = 1;
          try { control.duration = api.getDuration() / 1000; } catch (ignore) {}
          emit('loadedmetadata'); emit('canplay');
          if (wantsPlay) { control.play(); }
        }, function () {
          busy = false;
          if (current !== ticket || !control.active) { drain(); return; }
          failed(4, current);
        });
      } catch (ignore) { busy = false; failed(4, current); }
    }
    return control;
  };
}());
