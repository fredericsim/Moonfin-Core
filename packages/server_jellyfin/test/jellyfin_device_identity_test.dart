import 'package:dio/dio.dart';
import 'package:server_core/server_core.dart';
import 'package:server_jellyfin/server_jellyfin.dart';
import 'package:test/test.dart';

void main() {
  test(
    'requests follow a restored or migrated browser device identity',
    () async {
      const original = DeviceInfo(
        id: 'installation-device',
        name: 'Desktop',
        appName: 'Moonfin for Web',
        appVersion: 'test',
      );
      final headers = <String>[];
      final client = JellyfinMediaServerClient(
        baseUrl: 'https://jellyfin.test',
        deviceInfo: original,
        interceptors: [
          InterceptorsWrapper(
            onRequest: (options, handler) {
              headers.add(options.headers['Authorization'] as String);
              handler.resolve(Response(requestOptions: options, data: []));
            },
          ),
        ],
      );
      addTearDown(client.dispose);
      client.accessToken = 'original-token';
      await client.sessionApi.getSessions();

      client.deviceInfo = const DeviceInfo(
        id: 'fresh-migration-device',
        name: 'Desktop',
        appName: 'Moonfin for Web',
        appVersion: 'test',
      );
      await client.sessionApi.getSessions();

      // Collection/storage can fail after authorization. Returning to the old
      // identity must also restore the headers on subsequent REST requests.
      client.deviceInfo = original;
      await client.sessionApi.getSessions();
      expect(headers[0], contains('DeviceId="installation-device"'));
      expect(headers[1], contains('DeviceId="fresh-migration-device"'));
      expect(headers[2], headers[0]);
      expect(client.accessToken, 'original-token');
    },
  );
}
