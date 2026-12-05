import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Optional first-run dialog. Home does not open this, and it must not mark
/// the app tour complete — the role tour is the first-run walkthrough.
class CoachTips {
  static const _key = 'coach_tips_home_v2';

  static Future<void> showOnce(BuildContext context) async {
    final prefs = await SharedPreferences.getInstance();
    if (prefs.getBool(_key) == true) return;
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('A quick look around'),
        content: const Text(
          'Radio is the live station. Swipe the artwork sideways to change '
          'station. 🔥 and 💩 sit to the right of the song title. The star to '
          'the right of the speaker button saves a song and turns on play '
          'alerts. Discover is where you meet artists.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Got it'),
          ),
        ],
      ),
    );
    await prefs.setBool(_key, true);
  }
}
