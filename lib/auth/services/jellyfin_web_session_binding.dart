import 'package:server_core/server_core.dart';

import '../models/user.dart';

bool jellyfinAuthResultMatchesDevice(
  Map<String, dynamic> result,
  DeviceInfo device,
) {
  final session = result['SessionInfo'];
  return session is Map &&
      session['DeviceId'] == device.id &&
      session['Client'] == device.appName;
}

/// An imported Jellyfin Web/SSO token authenticates REST requests with Moonfin's
/// headers, but a browser socket cannot send those headers. Jellyfin therefore
/// attaches that socket to the token's original client/device instead of the
/// session reporting playback. Quick Connect exchanges the existing login for
/// one issued to this device, without asking for the user's password.
Future<PrivateUser> bindJellyfinWebSession({
  required MediaServerClient client,
  required PrivateUser user,
  required Future<void> Function(PrivateUser) saveUser,
}) async {
  final device = client.deviceInfo;
  if (user.jellyfinSessionDeviceId == device.id &&
      user.jellyfinSessionClient == device.appName) {
    return user;
  }

  final originalToken = client.accessToken;
  if (originalToken == null || originalToken.isEmpty) {
    throw StateError('A signed-in account is required to bind its session');
  }
  void checkAccount() {
    if (client.accessToken != originalToken || client.userId != user.id) {
      throw StateError('The account changed while binding its browser session');
    }
  }

  checkAccount();
  final request = await client.authApi.initiateQuickConnect();
  checkAccount();
  final code = request['Code'];
  final secret = request['Secret'];
  if (code is! String || code.isEmpty || secret is! String || secret.isEmpty) {
    throw StateError('Invalid Quick Connect request');
  }
  if (!await client.authApi.authorizeQuickConnect(code)) {
    throw StateError('The browser session exchange was not authorized');
  }
  checkAccount();
  final result = await client.authApi.authenticateWithQuickConnect(secret);
  checkAccount();
  final token = result['AccessToken'];
  final resultUser = result['User'];
  final userId = resultUser is Map ? resultUser['Id'] : result['UserId'];
  if (token is! String ||
      token.isEmpty ||
      userId != user.id ||
      !jellyfinAuthResultMatchesDevice(result, device)) {
    throw StateError('The exchanged login does not match this account/device');
  }

  final boundUser = user.copyWith(
    accessToken: token,
    jellyfinSessionDeviceId: device.id,
    jellyfinSessionClient: device.appName,
  );
  // Persist before opening the socket, so the next launch restores this login.
  // Keep the imported token alive: its original Jellyfin client may still use it.
  await saveUser(boundUser);
  checkAccount();
  client.accessToken = token;
  ServerLog.network('Bound Jellyfin browser login to this Moonfin device');
  return boundUser;
}
