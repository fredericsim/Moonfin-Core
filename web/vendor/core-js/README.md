# core-js compatibility bundle

The TV browser client loads this bundle only when the hls.js playback path needs
JavaScript built-ins missing from an older browser, including Promise, Map, Set,
Symbol and Object.entries. Native playback and library browsing do not load it.

- Version: `core-js-bundle@3.47.0`
- Source: https://registry.npmjs.org/core-js-bundle/-/core-js-bundle-3.47.0.tgz
- Upstream: https://github.com/zloirock/core-js/tree/v3.47.0
- License: MIT, included in `LICENSE`
- File: unmodified `package/minified.js`, stored as `core-js-bundle.min.js`
- Bundle SHA-256: `673fdd3f6a07abfa7902371b94830cb345523dc0743b6f3c8b7e9a5a7a76294b`
- npm tarball integrity: `sha512-fR5sOe4kTETolar7OcKMvz/p+yIuJ4vvvQe1cFXeGcsVxXS66Zj8lfS26Uu+zM+iqyi+isCHe1ON51jtFeZ71A==`

To update, download a pinned npm release without running package scripts, verify
its integrity, and copy only `minified.js` and `LICENSE`. Update this record and
run the TV browser suite, including ES5 parsing and legacy runtime playback.
