import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../auth/role_helpers.dart';

/// First-login / replayable app walkthrough state.
class AppTutorialService {
  AppTutorialService._();
  static final AppTutorialService instance = AppTutorialService._();

  /// Bump the suffix when tour copy/steps change so returning users see the
  /// updated walkthrough once (Settings → Help → App tour still replays anytime).
  /// Keyed by account so a second person on this phone still gets their own tour.
  static const _completedPrefix = 'app_tutorial_completed_v8_';

  static String _key(String userId) => '$_completedPrefix$userId';

  /// Bumped from Settings so [HomeScreen] can present the tour.
  final ValueNotifier<int> requestShow = ValueNotifier<int>(0);

  /// Creator roles get the artist tour; everyone else gets the listener tour.
  bool isCreatorRole(String? role) => hasArtistCapability(role);

  Future<bool> hasCompleted(String userId) async {
    if (userId.isEmpty) return false;
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_key(userId)) ?? false;
  }

  Future<void> markCompleted(String userId) async {
    if (userId.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_key(userId), true);
  }

  Future<void> reset(String userId) async {
    if (userId.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_key(userId), false);
  }

  /// Ask Home to show the tour (Settings → Help → App tour).
  void requestReplay() {
    requestShow.value = requestShow.value + 1;
  }
}
