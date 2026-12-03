import 'package:flutter_test/flutter_test.dart';
import 'package:jellyfin_preference/jellyfin_preference.dart';
import 'package:moonfin/preference/user_preferences.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  Future<UserPreferences> open(Map<String, Object> values) async {
    SharedPreferences.setMockInitialValues({
      'pref_last_server_id': 'server',
      'pref_last_user_id': 'viewer',
      ...values,
    });
    final store = PreferenceStore();
    await store.init();
    return UserPreferences(store);
  }

  test('an uncustomized account starts with MAKD, peek and limited controls',
      () async {
    final prefs = await open({});
    expect(
      prefs.get(UserPreferences.mediaBarMode),
      UserPreferences.mediaBarModeMakd,
    );
    expect(prefs.get(UserPreferences.mediaBarRowPeek), isTrue);
    expect(UserPreferences.normalizeMediaBarMode(null), UserPreferences.mediaBarModeMakd);
    for (final pref in [
      UserPreferences.hiddenOsdButtonsDesktop,
      UserPreferences.hiddenOsdButtonsMobile,
      UserPreferences.hiddenOsdButtonsTv,
    ]) {
      expect(prefs.get(pref).split(',').toSet(), {
        'favorite',
        'speed',
        'castAndCrew',
        'cast',
        'castControls',
        'zoom',
        'orientation',
        'info',
        'floatOnTop',
      });
      expect(
        prefs.containsPreference(pref),
        isFalse,
        reason: 'a default must not be stored as a customization',
      );
    }
    expect(prefs.containsPreference(UserPreferences.mediaBarMode), isFalse);
    expect(prefs.containsPreference(UserPreferences.mediaBarRowPeek), isFalse);
  });

  test('saved choices survive reopening, including disabled peek and show all',
      () async {
    final prefs = await open({
      'mediaBarMode_server_viewer': 'gallery',
      'mediaBarRowPeek_server_viewer': false,
      'hiddenOsdButtonsDesktop_server_viewer': '',
      'hiddenOsdButtonsMobile_server_viewer': 'speed,info',
    });
    expect(
      prefs.get(UserPreferences.mediaBarMode),
      UserPreferences.mediaBarModeGallery,
    );
    expect(prefs.get(UserPreferences.mediaBarRowPeek), isFalse);
    expect(prefs.get(UserPreferences.hiddenOsdButtonsDesktop), isEmpty);
    expect(prefs.get(UserPreferences.hiddenOsdButtonsMobile), 'speed,info');
  });
}
