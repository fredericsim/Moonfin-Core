String? oidcBrowserPageOrigin() => null;

bool openOidcInCurrentTab(Uri uri) => false;

bool oidcNeedsBrowserHandoff() => false;
bool openOidcInSystemBrowser(Uri uri) => false;
String? readOidcPendingHandoff() => null;
void writeOidcPendingHandoff(String? value) {}
