import 'oidc_browser_navigation_stub.dart'
    if (dart.library.js_interop) 'oidc_browser_navigation_web.dart'
    as impl;

String? oidcBrowserPageOrigin() => impl.oidcBrowserPageOrigin();

bool openOidcInCurrentTab(Uri uri) => impl.openOidcInCurrentTab(uri);

bool oidcNeedsBrowserHandoff() => impl.oidcNeedsBrowserHandoff();
bool openOidcInSystemBrowser(Uri uri) => impl.openOidcInSystemBrowser(uri);
String? readOidcPendingHandoff() => impl.readOidcPendingHandoff();
void writeOidcPendingHandoff(String? value) =>
    impl.writeOidcPendingHandoff(value);
