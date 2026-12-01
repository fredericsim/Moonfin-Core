/* Keep this entry point ES5: it must run before Flutter on old TV browsers. */
(function (root) {
  'use strict';
  function isTvBrowser(userAgent) {
    return /smart[- ]?tv|hbbtv|netcast|web[o0]s|tizen|viera|googletv|google tv|android tv|bravia|aft[a-z0-9]+/i.test(userAgent || '');
  }
  function shouldUseTv(userAgent, search, preference) {
    if (/(?:^|[?&])tv=1(?:&|$)/.test(search || '')) { return true; }
    if (/(?:^|[?&])tv=0(?:&|$)/.test(search || '')) { return false; }
    return preference !== 'full' && isTvBrowser(userAgent);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = { isTvBrowser: isTvBrowser, shouldUseTv: shouldUseTv };
    return;
  }
  var preference = '';
  try {
    if (/(?:^|[?&])tv=0(?:&|$)/.test(root.location.search)) {
      root.sessionStorage.setItem('moonfin.browserMode', 'full');
    }
    preference = root.sessionStorage.getItem('moonfin.browserMode');
  } catch (ignore) {}
  if (shouldUseTv(root.navigator.userAgent, root.location.search, preference)) {
    var target = root.document.createElement('a');
    target.href = 'tv/index.html';
    root.__moonfinTvRedirect = true;
    root.location.replace(target.href);
  }
}(typeof window !== 'undefined' ? window : this));
