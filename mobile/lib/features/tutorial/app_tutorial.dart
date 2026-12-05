import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/navigation/app_routes.dart';
import '../../core/services/app_tutorial_service.dart';
import '../../core/theme/dimension_tokens.dart';
import '../../core/theme/networx_extensions.dart';
import '../pro_networx/pro_networx_shell_screen.dart';

enum TutorialNavTarget {
  home,
  radio,
  feed,
  discover,
  voteOrPro,
  analytics,
  upload,
  studio,
  proNetworx,
  beats,
  proRadio,
  nearby,
  refinery,
  none,
}

class TutorialStep {
  const TutorialStep({
    required this.title,
    required this.body,
    this.nav = TutorialNavTarget.none,
  });

  final String title;
  final String body;
  final TutorialNavTarget nav;
}

/// Role-specific guided tour (overlay tip card + tab/route navigation).
class AppTutorial {
  AppTutorial._();

  static const replayHint =
      'You can replay this anytime from the menu: More → Help & Legal → App tour.';

  static OverlayEntry? _entry;
  static bool get isShowing => _entry != null;

  static List<TutorialStep> stepsFor({
    String? role,
    List<String> userRoles = const [],
  }) {
    final roles = <String>{
      for (final raw in userRoles) raw.trim().toLowerCase(),
      if (role != null && role.trim().isNotEmpty) role.trim().toLowerCase(),
    };
    final artist = roles.contains('artist') || roles.contains('musician');
    final producer = roles.contains('service_provider');
    final dj = roles.contains('dj');
    final maker = artist || producer || dj;
    final steps = <TutorialStep>[];
    if (!maker) {
      steps.addAll(const [_radio, _discover, _feed, _review]);
      return steps;
    }
    if (artist) steps.addAll(const [_uploadSong, _clips, _refinerySubmit]);
    if (producer) steps.addAll(const [_proProfile, _uploadBeat]);
    steps.add(_proNetworx);
    if (artist || producer) steps.add(_beats);
    steps.add(_studios);
    return steps;
  }

  static const _radio = TutorialStep(
    title: 'Radio',
    body:
        'This is the live station. Swipe the artwork sideways to change station. The speaker button in the center mutes it.',
    nav: TutorialNavTarget.radio,
  );

  static const _discover = TutorialStep(
    title: 'Discover',
    body:
        'Swipe right to like a short clip and left to pass. Search for artists on the Artists tab.',
    nav: TutorialNavTarget.discover,
  );

  static const _feed = TutorialStep(
    title: 'Feed',
    body:
        'Reels and photos slide sideways. Tap Post, then Record with a song, to share a clip.',
    nav: TutorialNavTarget.feed,
  );

  static const _review = TutorialStep(
    title: 'Review songs',
    body: 'Open The Refinery to sign up and review songs.',
    nav: TutorialNavTarget.refinery,
  );

  static const _uploadSong = TutorialStep(
    title: 'Upload a song',
    body: 'Add your audio, a title, and the stations it should play on.',
    nav: TutorialNavTarget.upload,
  );

  static const _clips = TutorialStep(
    title: 'Set your clips',
    body:
        'Before you submit, set a preview sample and a shorter Discover clip. Both are required.',
    nav: TutorialNavTarget.upload,
  );

  static const _refinerySubmit = TutorialStep(
    title: 'The Refinery',
    body:
        'After a song is approved, submit it from My Songs for a full review.',
    nav: TutorialNavTarget.refinery,
  );

  static const _proProfile = TutorialStep(
    title: 'Your Pro profile',
    body:
        'Add a headline, your skills, and when you are available so people can find you.',
    nav: TutorialNavTarget.proNetworx,
  );

  static const _uploadBeat = TutorialStep(
    title: 'Upload a beat',
    body:
        'On Upload, pick Beat, set a price, and list it for sale. Buyers can hear the whole beat first.',
    nav: TutorialNavTarget.upload,
  );

  static const _proNetworx = TutorialStep(
    title: 'Pro-Networx',
    body: 'Tap a person’s card to open their profile and connect.',
    nav: TutorialNavTarget.proNetworx,
  );

  static const _beats = TutorialStep(
    title: 'Beats',
    body: 'Open the Beats tab in Pro-Networx to listen, buy, or sell.',
    nav: TutorialNavTarget.beats,
  );

  static const _studios = TutorialStep(
    title: 'Studios',
    body:
        'Studios are in the menu and in Pro-Networx. Browse rooms, or tap + to add yours with photos.',
    nav: TutorialNavTarget.nearby,
  );

  /// Present the tour as a top overlay so tab/route changes stay visible underneath.
  static Future<void> show(
    BuildContext context, {
    required String userId,
    required String? role,
    List<String> userRoles = const [],
    required void Function(int index) selectTab,
    required Future<void> Function(String route, [Object? arguments]) openRoute,
    Future<void> Function()? popToHome,
    int? voteTabIndex,
    VoidCallback? onFinished,
  }) async {
    if (!context.mounted || isShowing) return;
    final steps = stepsFor(role: role, userRoles: userRoles);
    if (steps.isEmpty) return;

    final overlay = Overlay.maybeOf(context, rootOverlay: true);
    if (overlay == null) return;

    final completer = Completer<void>();

    late OverlayEntry entry;
    entry = OverlayEntry(
      builder: (ctx) => _TutorialOverlay(
        userId: userId,
        steps: steps,
        selectTab: selectTab,
        openRoute: openRoute,
        popToHome: popToHome,
        voteTabIndex: voteTabIndex,
        onClose: () {
          entry.remove();
          _entry = null;
          onFinished?.call();
          if (!completer.isCompleted) completer.complete();
        },
      ),
    );
    _entry = entry;
    overlay.insert(entry);
    return completer.future;
  }
}

class _TutorialOverlay extends StatefulWidget {
  const _TutorialOverlay({
    required this.userId,
    required this.steps,
    required this.selectTab,
    required this.openRoute,
    required this.onClose,
    this.popToHome,
    this.voteTabIndex,
  });

  final String userId;
  final List<TutorialStep> steps;
  final void Function(int index) selectTab;
  final Future<void> Function(String route, [Object? arguments]) openRoute;
  final Future<void> Function()? popToHome;
  final int? voteTabIndex;
  final VoidCallback onClose;

  @override
  State<_TutorialOverlay> createState() => _TutorialOverlayState();
}

class _TutorialOverlayState extends State<_TutorialOverlay> {
  int _index = 0;
  bool _busy = false;
  bool _openedUpload = false;
  bool _openedProRadio = false;
  bool _openedNearby = false;

  TutorialStep get _step => widget.steps[_index];
  bool get _isLast => _index >= widget.steps.length - 1;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_applyNav(_step.nav));
    });
  }

  Future<void> _popExtraRoutes() async {
    if (widget.popToHome != null) {
      await widget.popToHome!();
    }
    _openedUpload = false;
    _openedProRadio = false;
    _openedNearby = false;
  }

  Future<void> _applyNav(TutorialNavTarget nav) async {
    switch (nav) {
      case TutorialNavTarget.home:
        await _popExtraRoutes();
        widget.selectTab(0);
      case TutorialNavTarget.radio:
        await _popExtraRoutes();
        widget.selectTab(1);
      case TutorialNavTarget.feed:
        await _popExtraRoutes();
        widget.selectTab(2);
      case TutorialNavTarget.discover:
        await _popExtraRoutes();
        widget.selectTab(3);
      case TutorialNavTarget.voteOrPro:
        await _popExtraRoutes();
        final vote = widget.voteTabIndex;
        if (vote != null) {
          widget.selectTab(vote);
        } else {
          await widget.openRoute(AppRoutes.competition);
        }
      case TutorialNavTarget.upload:
        if (!_openedUpload) {
          await _popExtraRoutes();
          _openedUpload = true;
          await widget.openRoute(AppRoutes.upload);
        }
      case TutorialNavTarget.studio:
        await _popExtraRoutes();
        await widget.openRoute(AppRoutes.studio);
      case TutorialNavTarget.analytics:
        await _popExtraRoutes();
        await widget.openRoute(AppRoutes.analytics);
      case TutorialNavTarget.proNetworx:
        await _popExtraRoutes();
        await widget.openRoute(
          AppRoutes.proNetworxShell,
          ProNetworxShellScreen.tabDiscover,
        );
      case TutorialNavTarget.beats:
        await _popExtraRoutes();
        await widget.openRoute(
          AppRoutes.proNetworxShell,
          ProNetworxShellScreen.tabBeats,
        );
      case TutorialNavTarget.proRadio:
        if (!_openedProRadio) {
          await _popExtraRoutes();
          _openedProRadio = true;
          await widget.openRoute(AppRoutes.proRadio);
        }
      case TutorialNavTarget.nearby:
        if (!_openedNearby) {
          await _popExtraRoutes();
          _openedNearby = true;
          await widget.openRoute(AppRoutes.studios);
        }
      case TutorialNavTarget.refinery:
        await _popExtraRoutes();
        await widget.openRoute(AppRoutes.refinery);
      case TutorialNavTarget.none:
        break;
    }
  }

  Future<void> _finish({required bool skipped}) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      if (skipped && mounted) {
        await showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Tour saved for later'),
            content: const Text(AppTutorial.replayHint),
            actions: [
              FilledButton(
                onPressed: () => Navigator.of(ctx).pop(),
                child: const Text('Got it'),
              ),
            ],
          ),
        );
      }
      await AppTutorialService.instance.markCompleted(widget.userId);
      await _popExtraRoutes();
      widget.selectTab(0);
      widget.onClose();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _next() async {
    if (_busy) return;
    if (_isLast) {
      await _finish(skipped: false);
      return;
    }
    setState(() => _index += 1);
    await _applyNav(_step.nav);
  }

  Future<void> _back() async {
    if (_busy || _index == 0) return;
    setState(() => _index -= 1);
    await _applyNav(_step.nav);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final surfaces = context.networxSurfaces;
    final step = _step;
    final progress = (_index + 1) / widget.steps.length;

    return Material(
      type: MaterialType.transparency,
      child: SafeArea(
        child: Align(
          alignment: Alignment.bottomCenter,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
            child: Material(
              elevation: 12,
              color: surfaces.elevated,
              borderRadius: BorderRadius.circular(16),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 16, 20, 16),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Text(
                          'App tour',
                          style: theme.textTheme.labelLarge?.copyWith(
                            color: DimensionTokens.neonCyan,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const Spacer(),
                        Text(
                          '${_index + 1} / ${widget.steps.length}',
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: surfaces.textSecondary,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(
                        value: progress,
                        minHeight: 4,
                        backgroundColor: surfaces.border.withValues(alpha: 0.4),
                        color: DimensionTokens.neonCyan,
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      step.title,
                      style: theme.textTheme.titleLarge?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 8),
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxHeight: 240),
                      child: SingleChildScrollView(
                        child: Text(
                          step.body,
                          style: theme.textTheme.bodyMedium?.copyWith(
                            color: surfaces.textSecondary,
                            height: 1.35,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(height: 20),
                    Row(
                      children: [
                        TextButton(
                          onPressed: _busy
                              ? null
                              : () => _finish(skipped: true),
                          child: const Text('Skip'),
                        ),
                        const Spacer(),
                        if (_index > 0)
                          TextButton(
                            onPressed: _busy ? null : _back,
                            child: const Text('Back'),
                          ),
                        const SizedBox(width: 8),
                        FilledButton(
                          onPressed: _busy ? null : _next,
                          child: Text(_isLast ? 'Finish' : 'Next'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
