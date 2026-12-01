import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/navigation/app_routes.dart';
import '../../core/services/app_tutorial_service.dart';
import '../../core/theme/dimension_tokens.dart';
import '../../core/theme/networx_extensions.dart';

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
  proRadio,
  nearby,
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

  static List<TutorialStep> stepsForRole(String? role) {
    final creator = AppTutorialService.instance.isCreatorRole(role);
    return creator ? _artistSteps : _listenerSteps;
  }

  static const _betaWelcome = TutorialStep(
    title: 'Welcome to the beta',
    body:
        'Thank you for testing NETWORX, and for the feedback you send. When '
        'the beta ends, every tester gets one month free.\n\n'
        'The whole app is open while you test. After the beta, some features '
        'are only for Pro subscribers.',
    nav: TutorialNavTarget.home,
  );

  static const _reactStep = TutorialStep(
    title: 'React, save, share',
    body:
        'Under the progress bar, the speaker sits in the center. 💩 is on its '
        'left and 🔥 is on its right. Those votes, plus how long people listen, '
        'help choose what plays next.\n\n'
        'On the title row, the chat bubble opens The Room. Tap the name at '
        'the top to switch Comments and Live Chat. Comments stay with the '
        'song and come back the next time it plays. Live Chat is the station, '
        'and each message notes the song that was on. The bell turns on a '
        'play alert for when this song is about to air. 🔥 does not send that '
        'alert. Rate, the playlist icon, and share sit on that same row.',
    nav: TutorialNavTarget.radio,
  );

  static const _storiesStep = TutorialStep(
    title: 'Song stories',
    body:
        'The camera is at the right end of the song stories row, just under '
        'the progress bar. Tap a face on that row, or the ring around a '
        'profile photo, to watch a story.\n\n'
        'Hold the circle to record and let go to stop. A short tap takes a '
        'photo. Slide up to zoom in and down to zoom out. Slide left onto the '
        'lock to keep recording, then tap the circle to stop. Flip the camera '
        'from the top right, and turn the flash off if you do not need it.\n\n'
        'After the take, flip it upright, mirror it, or crop it to original, '
        '4:5, or square. Post to feed keeps it on your profile. Post as story '
        'lasts 24 hours. Public shows on the radio while this song plays. '
        'Private is for friends. Hidden is only you.\n\n'
        'The song starts once the microphone is on. The radio stays quiet '
        'while that clip plays.',
    nav: TutorialNavTarget.radio,
  );

  static const _listenerSteps = <TutorialStep>[
    _betaWelcome,
    TutorialStep(
      title: 'Welcome to Networx',
      body:
          'This is your home. Tap the menu (☰) anytime to open Radio, Feed, '
          'Discover, Vote, Pro-Radio, Pro-Networx, and more.\n\n'
          'Refer a friend, in the top bar, opens a text with the flier link.',
      nav: TutorialNavTarget.home,
    ),
    TutorialStep(
      title: 'Radio',
      body:
          'Listen to live stations with everyone else in sync. The station '
          'picker is at the top. Swipe the artwork sideways to change station. '
          'The mini player stays at the bottom while you browse.\n\n'
          'On the player, the big speaker button in the center mutes and '
          'unmutes the station.',
      nav: TutorialNavTarget.radio,
    ),
    _reactStep,
    _storiesStep,
    TutorialStep(
      title: 'Pro-Radio',
      body:
          'Want on-demand listening? Open Pro-Radio for full tracks, personal '
          'playlists, and your own queue.\n\n'
          'Pricing: Pro-Radio alone is \$1.99 first month, then \$4.99/mo. '
          'Need Pro-Networx too? Get the Pro Bundle for \$12.99/mo '
          '(both Pros — save vs paying \$14.98 separately).',
      nav: TutorialNavTarget.proRadio,
    ),
    TutorialStep(
      title: 'Feed',
      body:
          'Reels and Photos slide sideways. A post’s sound plays on this tab, '
          'and the radio comes back when you leave. The mini player can bring '
          'the radio back too.\n\n'
          'Tap Post, then Record with a song. Pick the section first. That '
          'part plays while you record and again while you review. You can '
          'also take or choose a photo, crop it, tag people, or attach a '
          'liked song. Delete your own post from the title bar.',
      nav: TutorialNavTarget.feed,
    ),
    TutorialStep(
      title: 'Discover',
      body:
          'Discover has three tabs.\n\n'
          'Swipe plays short clips, ranked from what you play and skip. Swipe '
          'right to like and left to pass. Filter by genre. Reset preferences '
          'clears that filter and what Discover has learned. Likes you already '
          'saved stay in your library. This tab has no search bar.\n\n'
          'Artists keeps the search bar.\n\n'
          'Library opens on Liked, then Favorites, then My Music. Favorites '
          'are songs you asked to be alerted about. Liked clips are the ones '
          'you swiped right. On an artist page, drag the bar to move inside a '
          '30-second sample or a full song.',
      nav: TutorialNavTarget.discover,
    ),
    TutorialStep(
      title: 'Vote & Trial by Fire',
      body:
          'Vote helps you climb as a listener. Ready to upload? Use Upload in '
          'the menu — Trial by Fire can upgrade you to artist when you qualify.\n\n'
          'Becoming an artist or producer also gifts you 10 free Discovery '
          'placements to promote your songs.',
      nav: TutorialNavTarget.voteOrPro,
    ),
    TutorialStep(
      title: 'Studios',
      body:
          'Open Studios in the Radio menu to browse rooms. Nearby has a list '
          'and a map. Tap + to add your studio with photos from your camera roll.',
      nav: TutorialNavTarget.nearby,
    ),
    TutorialStep(
      title: 'Pro-Networx',
      body:
          'Browse creators, services, jobs, and messages. Tap a person’s card '
          'to open their profile. Offering your own '
          'services needs a creator account — upgrade when you’re ready, then '
          'finish your Pro profile.\n\n'
          'Pro-Networx alone is \$4.99 first month, then \$9.99/mo. '
          'Pro Bundle is \$12.99/mo for Pro-Radio + Pro-Networx together.',
      nav: TutorialNavTarget.proNetworx,
    ),
    TutorialStep(
      title: 'Songs vs beats',
      body:
          'Songs are for radio and Discover — you hear a short sample, then can '
          'buy the full track (or stream it with Pro-Radio when the artist opted in). '
          'Beats are instrumentals for sale in Pro-Networx: you can play the whole '
          'beat before you buy. Artists set a sale price on upload '
          '(songs default \$0.99, beats \$9.99). '
          'Submit approved songs to The Refinery from Studio for in-depth reviews '
          '(\$4.99/month in the app store).',
      nav: TutorialNavTarget.proNetworx,
    ),
    TutorialStep(
      title: 'You’re set',
      body: 'That’s the tour.\n\n$replayHint',
      nav: TutorialNavTarget.home,
    ),
  ];

  static const _artistSteps = <TutorialStep>[
    _betaWelcome,
    TutorialStep(
      title: 'Welcome, creator',
      body:
          'Home is your dashboard. Open the menu (☰) for Upload, My Songs, '
          'Pro-Radio, Pro-Networx, Analytics, and more. Refer a friend, in '
          'the top bar, opens a text with the flier link.\n\n'
          'From your artist profile you can go live with the phone camera. A '
          'connected microphone is used when one is plugged in.',
      nav: TutorialNavTarget.home,
    ),
    TutorialStep(
      title: 'Radio',
      body:
          'Listen to live stations. The station picker is at the top, and a '
          'sideways swipe on the artwork changes station. The big speaker '
          'button in the center of the player mutes and unmutes the station.',
      nav: TutorialNavTarget.radio,
    ),
    _reactStep,
    _storiesStep,
    TutorialStep(
      title: 'Pro-Radio',
      body:
          'Listeners use Pro-Radio for on-demand play of songs you’ve opted in. '
          'Opt your tracks into Pro-Radio on upload or song settings.\n\n'
          'Listener pricing: \$4.99/mo (\$1.99 first month), or Pro Bundle '
          '\$12.99/mo for Pro-Radio + Pro-Networx.',
      nav: TutorialNavTarget.proRadio,
    ),
    TutorialStep(
      title: 'Feed',
      body:
          'Reels and Photos slide sideways. Sound from a post plays on this '
          'tab, and the radio comes back when you leave.\n\n'
          'Tap Post, then Record with a song. Pick the section first, up to '
          'a minute. That part plays while you record and again on review. '
          'You can also crop a photo, tag people, or attach a liked song. '
          'Delete a post from the title bar, or from Profile → Your posts.',
      nav: TutorialNavTarget.feed,
    ),
    TutorialStep(
      title: 'Discover',
      body:
          'Swipe plays short clips, ranked from listens and skips. Swipe right '
          'to like and left to pass. Filter by genre, or reset preferences to '
          'clear that filter and start the deck over. Likes you saved stay. '
          'Artists has the search bar. Library opens on Liked, then Favorites, '
          'then My Music.\n\n'
          'Your Discover clips show in Swipe after review.',
      nav: TutorialNavTarget.discover,
    ),
    TutorialStep(
      title: 'Songs vs beats',
      body:
          'On Upload, pick Song or Beat. Songs go toward radio and Discover — '
          'listeners get a short sample, then can buy the full track or stream '
          'with Pro-Radio if you opt in. Beats are instrumentals for the Beat '
          'Marketplace: buyers hear the whole beat before checkout. '
          'Set a sale price on upload (song default \$0.99, beat \$9.99) and '
          'toggle “List for sale”.',
      nav: TutorialNavTarget.upload,
    ),
    TutorialStep(
      title: 'Upload a song',
      body:
          'For a Song: add your audio, title, city & state, pick stations, and '
          'accept the full-song radio opt-in. Add your ZIP in Profile for '
          'Nearby — map areas stay approximate, never a street address.',
      nav: TutorialNavTarget.upload,
    ),
    TutorialStep(
      title: 'Sample clip (required)',
      body:
          'For songs, tap “Set preview sample”. Drag the green start and the '
          'red end. The window opens around 15 seconds and can run up to 30. '
          'Play follows that part of the song, and the button returns to play '
          'when the part ends. That clip is the preview before buying or '
          'streaming the full song. Beats skip this.',
      nav: TutorialNavTarget.upload,
    ),
    TutorialStep(
      title: 'Discover clip (required)',
      body:
          'For songs, tap “Set Discover clip” and drag the same green and red '
          'edges. The clip is 5–15 seconds and is what people hear in Swipe. '
          'Both clips are required before you can submit a song.',
      nav: TutorialNavTarget.upload,
    ),
    TutorialStep(
      title: 'Submit & My Songs',
      body:
          'Submit songs for review and rotation, or list beats for sale. Find '
          'uploads under My Songs → Tracks. From there you can rename a song '
          'or delete one of your own.\n\n'
          'Liked is every song you tapped 🔥 on. That button sits to the right '
          'of the speaker. A play alert is the bell on the title row. Only the '
          'bell sends on-air and up-next notifications.',
      nav: TutorialNavTarget.studio,
    ),
    TutorialStep(
      title: 'Analytics',
      body:
          'Ears reached is how many people heard a song. The same account '
          'counts once, and that number does not reset. A guest counts once '
          'for that visit, even if the station loops back to the song.\n\n'
          'Unique listeners count every time someone hears it: all time, each '
          'day, this week, and this month.',
      nav: TutorialNavTarget.analytics,
    ),
    TutorialStep(
      title: '10 free Discovery plays',
      body:
          'Signing up as an artist or producer comes with 10 free Discovery '
          'placements (a \$17.99 value — each targets ~100 verified listener '
          'exposures).\n\n'
          'They stay in your account until you spend them. '
          'Open My Songs → a song → Buy placements and use the '
          '– / + picker to send as many as you want to that track. Uploaded '
          'several songs? Split the 10 however you like — 5 here, 3 there — '
          'the rest stay banked for later.',
      nav: TutorialNavTarget.studio,
    ),
    TutorialStep(
      title: 'Studios',
      body:
          'Open Studios in the Radio menu (or Pro-Networx). Nearby has a list '
          'and a map. Tap + to publish your room with uploaded photos.',
      nav: TutorialNavTarget.nearby,
    ),
    TutorialStep(
      title: 'Pro-Networx setup',
      body:
          'Open Pro-Networx and tap someone’s card to open their profile. Finish '
          'yours — headline, skills, and '
          'availability — so you show in Explore and can offer services.\n\n'
          'Subscriptions: Pro-Networx \$9.99/mo (\$4.99 intro), or Pro Bundle '
          '\$12.99/mo for Pro-Radio + Pro-Networx (save vs \$14.98 for both).',
      nav: TutorialNavTarget.proNetworx,
    ),
    TutorialStep(
      title: 'You’re set',
      body: 'That’s the creator tour.\n\n$replayHint',
      nav: TutorialNavTarget.home,
    ),
  ];

  /// Present the tour as a top overlay so tab/route changes stay visible underneath.
  static Future<void> show(
    BuildContext context, {
    required String? role,
    required void Function(int index) selectTab,
    required Future<void> Function(String route, [Object? arguments]) openRoute,
    Future<void> Function()? popToHome,
    int? proNetworxTabIndex,
    int? voteTabIndex,
    VoidCallback? onFinished,
  }) async {
    if (!context.mounted || isShowing) return;
    final steps = stepsForRole(role);
    if (steps.isEmpty) return;

    final overlay = Overlay.maybeOf(context, rootOverlay: true);
    if (overlay == null) return;

    final completer = Completer<void>();

    late OverlayEntry entry;
    entry = OverlayEntry(
      builder: (ctx) => _TutorialOverlay(
        steps: steps,
        selectTab: selectTab,
        openRoute: openRoute,
        popToHome: popToHome,
        proNetworxTabIndex: proNetworxTabIndex,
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
    required this.steps,
    required this.selectTab,
    required this.openRoute,
    required this.onClose,
    this.popToHome,
    this.proNetworxTabIndex,
    this.voteTabIndex,
  });

  final List<TutorialStep> steps;
  final void Function(int index) selectTab;
  final Future<void> Function(String route, [Object? arguments]) openRoute;
  final Future<void> Function()? popToHome;
  final int? proNetworxTabIndex;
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
        final proTab = widget.proNetworxTabIndex;
        if (proTab != null) {
          widget.selectTab(proTab);
        } else {
          await widget.openRoute(AppRoutes.proNetworxLanding);
        }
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
      await AppTutorialService.instance.markCompleted();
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
                        backgroundColor:
                            surfaces.border.withValues(alpha: 0.4),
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
                          onPressed:
                              _busy ? null : () => _finish(skipped: true),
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
