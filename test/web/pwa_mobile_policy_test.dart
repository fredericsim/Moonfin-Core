import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jellyfin_preference/jellyfin_preference.dart';
import 'package:moonfin/data/services/plugin_sync_service.dart';
import 'package:moonfin/preference/user_preferences.dart';
import 'package:moonfin/ui/screens/playback/osd_buttons.dart';
import 'package:moonfin/ui/widgets/navigation_layout.dart';
import 'package:moonfin/util/fullscreen_helper.dart';
import 'package:moonfin/util/platform_detection.dart';
import 'package:moonfin/util/playback_back_policy.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  Future<UserPreferences> savedPreferences() async {
    SharedPreferences.setMockInitialValues({
      'pref_last_server_id': 'server',
      'pref_last_user_id': 'viewer',
      'hiddenOsdButtonsDesktop_server_viewer': 'favorite,speed,info',
      'hiddenOsdButtonsMobile_server_viewer': 'cast',
    });
    final store = PreferenceStore();
    await store.init();
    return UserPreferences(store);
  }

  testWidgets('desktop web keeps its saved controls in a compact window', (
    tester,
  ) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1400, 500);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    final prefs = await savedPreferences();

    expect(PlatformDetection.useMobileUi, isTrue);
    expect(PlatformDetection.isMobileDevice, isFalse);
    expect(
      osdButtonLayout.hiddenPreference,
      UserPreferences.hiddenOsdButtonsDesktop,
    );
    expect(osdButtonLayout.hidden(prefs), {'favorite', 'speed', 'info'});
    expect(
      prefs.get(UserPreferences.mediaBarMode),
      UserPreferences.mediaBarModeMoonfin,
    );

    await prefs.set(
      UserPreferences.mediaBarMode,
      UserPreferences.mediaBarModeBanner,
    );

    tester.view.physicalSize = const Size(1400, 900);
    await tester.pump();
    expect(PlatformDetection.useMobileUi, isFalse);
    expect(osdButtonLayout.hidden(prefs), {'favorite', 'speed', 'info'});
    expect(prefs.get(UserPreferences.hiddenOsdButtonsMobile), 'cast');
    expect(
      prefs.get(UserPreferences.mediaBarMode),
      UserPreferences.mediaBarModeBanner,
    );

    await prefs.set(UserPreferences.hiddenOsdButtonsDesktop, '');
    expect(
      osdButtonLayout.hidden(prefs),
      isEmpty,
      reason: 'an intentional show-all selection is preserved',
    );
  }, skip: !kIsWeb);

  testWidgets('desktop sync profile survives resize and recreation', (
    tester,
  ) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.windows;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1400, 900);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    SharedPreferences.setMockInitialValues({});
    final store = PreferenceStore();
    await store.init();
    final prefs = UserPreferences(store);
    final service = PluginSyncService(prefs, store, dio: Dio());
    addTearDown(service.dispose);

    expect(service.syncProfile, 'desktop');
    tester.view.physicalSize = const Size(400, 900);
    await tester.pump();
    expect(PlatformDetection.useMobileUi, isTrue);
    expect(service.syncProfile, 'desktop');

    final reopened = PluginSyncService(UserPreferences(store), store, dio: Dio());
    addTearDown(reopened.dispose);
    expect(reopened.syncProfile, 'desktop');
    await prefs.set(UserPreferences.pluginSyncProfile, 'mobile');
    expect(
      service.syncProfile,
      'mobile',
      reason: 'an explicit profile choice still wins',
    );
  }, skip: !kIsWeb);

  testWidgets('phone web keeps mobile settings in a wide viewport', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1200, 900);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    final prefs = await savedPreferences();

    expect(PlatformDetection.useMobileUi, isFalse);
    expect(PlatformDetection.isMobileDevice, isTrue);
    expect(
      osdButtonLayout.hiddenPreference,
      UserPreferences.hiddenOsdButtonsMobile,
    );
    expect(osdButtonLayout.hidden(prefs), {'cast'});
  }, skip: !kIsWeb);

  testWidgets('phone-sized web uses mobile PWA controls', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);

    expect(PlatformDetection.useMobileUi, isTrue);
    expect(PlatformDetection.useDesktopUi, isFalse);
    expect(NavigationLayout.allowBottomNavbar, isTrue);
    expect(FullscreenHelper.isSupported, isTrue);
    expect(OsdButton.fullscreen.isOffered, isTrue);
    expect(dismissPlaybackChromeBeforeBack(), isFalse);
  }, skip: !kIsWeb);

  test('native playback may dismiss chrome before popping', () {
    expect(dismissPlaybackChromeBeforeBack(), isTrue);
  }, skip: kIsWeb);
}
