import 'dart:js_interop';

import 'package:web/web.dart' as web;

String? oidcBrowserPageOrigin() {
  final uri = Uri.tryParse(web.window.location.href);
  return uri?.origin;
}

bool openOidcInCurrentTab(Uri uri) {
  web.window.location.assign(uri.toString());
  return true;
}

@JS('navigator.standalone')
external JSBoolean? get _standalone;

bool oidcNeedsBrowserHandoff() {
  final nav = web.window.navigator;
  final apple =
      RegExp(r'iPhone|iPad|iPod').hasMatch(nav.userAgent) ||
      (nav.platform == 'MacIntel' && nav.maxTouchPoints > 1);
  return apple &&
      ((_standalone?.toDart ?? false) ||
          web.window.matchMedia('(display-mode: standalone)').matches);
}

bool openOidcInSystemBrowser(Uri uri) {
  if (uri.scheme != 'https' || uri.userInfo.isNotEmpty) return false;
  // Safari owns this scheme on iOS. Invoke synchronously from the button tap;
  // preparing the handoff asynchronously first would lose user activation.
  web.window.location.assign(uri.replace(scheme: 'x-safari-https').toString());
  return true;
}

const _pendingHandoffKey = 'moonfin_oidc_pending_handoff';
String? readOidcPendingHandoff() {
  try {
    return web.window.localStorage.getItem(_pendingHandoffKey);
  } catch (_) {
    return null;
  }
}

void writeOidcPendingHandoff(String? value) {
  try {
    if (value == null) {
      web.window.localStorage.removeItem(_pendingHandoffKey);
    } else {
      web.window.localStorage.setItem(_pendingHandoffKey, value);
    }
  } catch (_) {
    /* The in-memory attempt still works when storage is unavailable. */
  }
}
