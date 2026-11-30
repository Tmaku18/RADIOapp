import 'package:shared_preferences/shared_preferences.dart';

/// Local choices for whether the radio and the Feed start with sound.
class PlaybackPreferences {
  static const _muteOnAppOpenKey = 'playback_mute_on_app_open';
  static const _muteOnFeedOpenKey = 'playback_mute_on_feed_open';

  static bool? _muteOnAppOpen;
  static bool? _muteOnFeedOpen;

  /// Radio stays quiet after a cold start until the listener presses play.
  static Future<bool> muteOnAppOpen() async {
    if (_muteOnAppOpen != null) return _muteOnAppOpen!;
    final prefs = await SharedPreferences.getInstance();
    _muteOnAppOpen = prefs.getBool(_muteOnAppOpenKey) ?? false;
    return _muteOnAppOpen!;
  }

  static Future<void> setMuteOnAppOpen(bool value) async {
    _muteOnAppOpen = value;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_muteOnAppOpenKey, value);
  }

  /// Opening Feed leaves the radio playing until the listener turns clip sound on.
  static Future<bool> muteOnFeedOpen() async {
    if (_muteOnFeedOpen != null) return _muteOnFeedOpen!;
    final prefs = await SharedPreferences.getInstance();
    _muteOnFeedOpen = prefs.getBool(_muteOnFeedOpenKey) ?? false;
    return _muteOnFeedOpen!;
  }

  static Future<void> setMuteOnFeedOpen(bool value) async {
    _muteOnFeedOpen = value;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_muteOnFeedOpenKey, value);
  }
}
