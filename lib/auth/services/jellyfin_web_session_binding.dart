import 'package:server_core/server_core.dart';
import 'package:uuid/uuid.dart';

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

/// Restore the saved identity before REST, sockets or offline restoration use
/// the token. The installation's original ID remains the fallback for a login
/// that has never completed migration.
DeviceInfo restoreJellyfinWebSessionDevice(
  DeviceInfo device,
  PrivateUser user,
) {
  final id = user.jellyfinSessionDeviceId;
  if (id == null ||
      id.isEmpty ||
      user.jellyfinSessionClient != device.appName) {
    return device;
  }
  return DeviceInfo(
    id: id,
    name: device.name,
    appName: device.appName,
    appVersion: device.appVersion,
  );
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
  required void Function(DeviceInfo) updateDeviceInfo,
}) async {
  final device = client.deviceInfo;
  if (user.jellyfinSessionDeviceId?.isNotEmpty == true &&
      user.jellyfinSessionClient == device.appName) {
    updateDeviceInfo(restoreJellyfinWebSessionDevice(device, user));
    return user;
  }

  final originalToken = client.accessToken;
  if (originalToken == null || originalToken.isEmpty) {
    throw StateError('A signed-in account is required to bind its session');
  }
  var expectedDeviceId = device.id;
  void checkAccount() {
    if (client.accessToken != originalToken ||
        client.userId != user.id ||
        client.deviceInfo.id != expectedDeviceId) {
      throw StateError('The account changed while binding its browser session');
    }
  }

  checkAccount();
  // Authorize issues the replacement token immediately and revokes any login
  // already using its device ID. Missing metadata does not prove a legacy
  // token was imported: it may already belong to this installation. Always
  // exchange into a fresh identity, leaving that original credential valid.
  final exchangeDevice = DeviceInfo(
    id: const Uuid().v4(),
    name: device.name,
    appName: device.appName,
    appVersion: device.appVersion,
  );
  var committed = false;
  try {
    expectedDeviceId = exchangeDevice.id;
    updateDeviceInfo(exchangeDevice);
    checkAccount();
    final request = await client.authApi.initiateQuickConnect();
    checkAccount();
    final code = request['Code'];
    final secret = request['Secret'];
    if (code is! String ||
        code.isEmpty ||
        secret is! String ||
        secret.isEmpty) {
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
        !jellyfinAuthResultMatchesDevice(result, exchangeDevice)) {
      throw StateError(
        'The exchanged login does not match this account/device',
      );
    }

    final boundUser = user.copyWith(
      accessToken: token,
      oidcHandoffToken: user.oidcHandoffToken,
      jellyfinSessionDeviceId: exchangeDevice.id,
      jellyfinSessionClient: exchangeDevice.appName,
    );
    await saveUser(boundUser);
    checkAccount();
    client.accessToken = token;
    committed = true;
    ServerLog.network('Bound Jellyfin browser login to this Moonfin device');
    return boundUser;
  } finally {
    if (!committed &&
        client.accessToken == originalToken &&
        client.userId == user.id &&
        client.deviceInfo.id == exchangeDevice.id) {
      updateDeviceInfo(device);
    }
  }
}
