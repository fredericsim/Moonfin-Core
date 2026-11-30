import 'package:shared_preferences_platform_interface/shared_preferences_platform_interface.dart';

/// Real preferences storage with a controllable platform write boundary.
class ControlledPreferencesStore extends InMemorySharedPreferencesStore {
  ControlledPreferencesStore() : super.empty();

  Future<bool> Function()? onWrite;

  @override
  Future<bool> setValue(String valueType, String key, Object value) async {
    final callback = onWrite;
    if (callback != null && !await callback()) return false;
    return super.setValue(valueType, key, value);
  }
}
