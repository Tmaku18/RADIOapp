import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import '../navigation/app_routes.dart';
import 'api_service.dart';

/// Tells the server which screen a signed-in person is on.
class AppPresence {
  AppPresence._();

  static final AppPresence instance = AppPresence._();

  final ApiService _api = ApiService();
  Timer? _timer;
  String _screen = 'Home';
  String homePlace = 'Home';
  bool _onHome = true;
  bool _started = false;

  void start() {
    if (_started) return;
    _started = true;
    _timer = Timer.periodic(const Duration(seconds: 25), (_) => _send());
    unawaited(_send());
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
    _started = false;
  }

  /// Home tabs (Home, Radio, Feed, Discover, Vote, Pro).
  void setHomePlace(String place) {
    final next = place.trim();
    if (next.isEmpty) return;
    homePlace = next;
    if (_onHome) _setScreen(next);
  }

  void noteRoute(String? name) {
    _onHome =
        name == null ||
        name.isEmpty ||
        name == AppRoutes.home ||
        name == AppRoutes.root;
    _setScreen(_onHome ? homePlace : labelForRoute(name!));
  }

  void _setScreen(String screen) {
    if (screen == _screen) return;
    _screen = screen;
    if (_started) unawaited(_send());
  }

  Future<void> _send() async {
    if (!_started) return;
    try {
      await _api.post('presence', {
        'screen': _screen,
        'platform': _platform,
      });
    } catch (_) {}
  }
}

String get _platform {
  if (kIsWeb) return 'web';
  switch (defaultTargetPlatform) {
    case TargetPlatform.iOS:
      return 'ios';
    case TargetPlatform.android:
      return 'android';
    default:
      return 'app';
  }
}

String labelForRoute(String name) {
  switch (name) {
    case AppRoutes.player:
      return 'Radio';
    case AppRoutes.messages:
    case AppRoutes.thread:
      return 'Messages';
    case AppRoutes.discovery:
      return 'Discover';
    case AppRoutes.profile:
    case AppRoutes.artistProfile:
      return 'Profile';
    case AppRoutes.notifications:
      return 'Notifications';
    case AppRoutes.search:
      return 'Search';
    case AppRoutes.upload:
      return 'Upload';
    case AppRoutes.settings:
    case AppRoutes.notificationPrefs:
      return 'Settings';
    case AppRoutes.goLive:
    case AppRoutes.watchLive:
    case AppRoutes.liveSessions:
    case AppRoutes.liveDj:
    case AppRoutes.livePerformances:
      return 'Live';
    case AppRoutes.adminDashboard:
    case AppRoutes.adminDjBooth:
      return 'Admin';
    case AppRoutes.proNetworxShell:
    case AppRoutes.proDirectory:
    case AppRoutes.proNetworxLanding:
      return 'Pro';
    case AppRoutes.competition:
      return 'Vote';
    default:
      return 'In the app';
  }
}

class PresenceNavigatorObserver extends NavigatorObserver {
  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    AppPresence.instance.noteRoute(route.settings.name);
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    AppPresence.instance.noteRoute(previousRoute?.settings.name);
  }

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) {
    AppPresence.instance.noteRoute(newRoute?.settings.name);
  }
}
