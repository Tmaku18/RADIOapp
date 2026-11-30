import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:radio_app/core/auth/auth_service.dart';
import 'package:radio_app/core/models/pro_networx_models.dart';
import 'package:radio_app/features/pro_networx/widgets/pro_feed_post_card.dart';
import 'package:radio_app/features/pro_networx/widgets/pro_feed_reel_item.dart';
import 'package:radio_app/features/social/social_feed_screen.dart';

/// Sends every request at a closed port so feed loads fail immediately.
class _OfflineHttpOverrides extends HttpOverrides {
  @override
  HttpClient createHttpClient(SecurityContext? context) {
    final client = super.createHttpClient(context);
    client.findProxy = (_) => 'PROXY 127.0.0.1:1';
    client.connectionTimeout = const Duration(milliseconds: 200);
    return client;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() {
    HttpOverrides.global = _OfflineHttpOverrides();
  });

  tearDownAll(() {
    HttpOverrides.global = null;
  });

  Future<void> pumpFeed(
    WidgetTester tester, {
    bool embedded = false,
    VoidCallback? onOpenNavDrawer,
  }) async {
    tester.view.physicalSize = const Size(402, 874);
    tester.view.devicePixelRatio = 1;
    tester.view.padding = const FakeViewPadding(top: 59, bottom: 34);
    tester.view.viewPadding = const FakeViewPadding(top: 59, bottom: 34);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      MaterialApp(
        home: SocialFeedScreen(
          embeddedInProShell: embedded,
          onOpenNavDrawer: onOpenNavDrawer,
        ),
      ),
    );
    await tester.pump();
  }

  testWidgets('navigation bar grows by the home-indicator inset', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(402, 874);
    tester.view.devicePixelRatio = 1;
    tester.view.padding = const FakeViewPadding(top: 59, bottom: 34);
    tester.view.viewPadding = const FakeViewPadding(top: 59, bottom: 34);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          extendBody: true,
          body: const SizedBox.expand(),
          bottomNavigationBar: NavigationBar(
            selectedIndex: 0,
            destinations: [
              NavigationDestination(icon: Icon(Icons.home), label: 'Home'),
              NavigationDestination(icon: Icon(Icons.feed), label: 'Feed'),
            ],
          ),
        ),
      ),
    );

    expect(tester.getSize(find.byType(NavigationBar)).height, 80 + 34);
  });

  testWidgets(
    'home feed has no Social bar and floats controls under the status bar',
    (tester) async {
      var opened = false;
      await pumpFeed(tester, onOpenNavDrawer: () => opened = true);

      expect(find.byType(AppBar), findsNothing);
      expect(find.text('Social'), findsNothing);
      expect(find.text('Post'), findsOneWidget);
      expect(find.byTooltip('Refresh'), findsOneWidget);

      final menu = find.byTooltip('Menu');
      expect(menu, findsOneWidget);
      expect(tester.getTopLeft(menu).dy, greaterThanOrEqualTo(59));

      await tester.tap(menu);
      await tester.pump();
      expect(opened, isTrue);

      final region = tester.widget<AnnotatedRegion<SystemUiOverlayStyle>>(
        find.byWidgetPredicate(
          (widget) =>
              widget is AnnotatedRegion<SystemUiOverlayStyle> &&
              widget.value.statusBarBrightness == Brightness.dark,
        ),
      );
      expect(region.value.statusBarIconBrightness, Brightness.light);
      expect(region.value.systemNavigationBarColor, Colors.transparent);
      expect(region.value.systemNavigationBarContrastEnforced, isFalse);

      await _disposeFeed(tester);
    },
  );

  testWidgets(
    'embedded Pro feed keeps its own controls and no status-bar override',
    (tester) async {
      await pumpFeed(tester, embedded: true, onOpenNavDrawer: () {});

      expect(find.byType(AppBar), findsNothing);
      expect(find.byTooltip('Menu'), findsNothing);
      expect(find.text('Post'), findsOneWidget);
      expect(find.byTooltip('Refresh'), findsOneWidget);
      expect(tester.getTopLeft(find.text('Post')).dy, lessThan(59));
      expect(
        find.byWidgetPredicate(
          (widget) =>
              widget is AnnotatedRegion<SystemUiOverlayStyle> &&
              widget.value.statusBarBrightness == Brightness.dark,
        ),
        findsNothing,
      );

      await _disposeFeed(tester);
    },
  );

  testWidgets('Reels shows videos and Photos shows photos and audio', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(402, 2400);
    tester.view.devicePixelRatio = 1;
    tester.view.padding = const FakeViewPadding(top: 59, bottom: 34);
    tester.view.viewPadding = const FakeViewPadding(top: 59, bottom: 34);
    addTearDown(tester.view.reset);

    final auth = AuthService(firebaseInitialized: false);
    addTearDown(auth.dispose);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ChangeNotifierProvider<AuthService>.value(
            value: auth,
            child: SocialFeedScreen(
              onOpenNavDrawer: () {},
              previewPosts: [
                _post('video-1', 'Video Author', 'video'),
                _post('photo-1', 'Photo Author', 'image'),
                _post(
                  'audio-1',
                  'Audio Author',
                  'audio',
                  audioUrl: 'https://example.com/a.mp3',
                ),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(find.text('Reels'), findsOneWidget);
    expect(find.text('Photos'), findsOneWidget);
    expect(find.text('Video Author'), findsOneWidget);
    expect(find.text('Photo Author'), findsNothing);
    expect(find.byType(ProFeedReelItem), findsOneWidget);

    await tester.tap(find.text('Photos'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    expect(find.text('Photo Author'), findsOneWidget);
    expect(find.text('Audio Author'), findsOneWidget);
    expect(find.text('Video Author'), findsNothing);
    expect(find.byType(ProFeedPostCard), findsNWidgets(2));
    expect(find.byType(ProFeedReelItem), findsNothing);
    expect(
      find.byWidgetPredicate(
        (widget) =>
            widget is AnnotatedRegion<SystemUiOverlayStyle> &&
            widget.value.statusBarBrightness == Brightness.dark,
      ),
      findsNothing,
    );

    await tester.tap(find.text('Reels'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('Video Author'), findsOneWidget);
    expect(find.byType(ProFeedPostCard), findsNothing);

    await tester.fling(
      find.byType(SocialFeedScreen),
      const Offset(-320, 0),
      1200,
    );
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('Photo Author'), findsOneWidget);

    await tester.fling(
      find.byType(SocialFeedScreen),
      const Offset(320, 0),
      1200,
    );
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('Video Author'), findsOneWidget);

    await tester.tap(find.text('Post'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('New post'), findsOneWidget);
    expect(find.text('Tap to add a photo, video, or audio'), findsOneWidget);

    await _disposeFeed(tester);
  });
}

ProFeedPost _post(
  String id,
  String name,
  String mediaType, {
  String? audioUrl,
}) {
  return ProFeedPost(
    id: id,
    authorUserId: 'user-$id',
    authorDisplayName: name,
    authorAvatarUrl: null,
    authorHeadline: null,
    imageUrl: 'https://example.com/$id.jpg',
    audioUrl: audioUrl,
    mediaType: mediaType,
    caption: '$name caption',
    createdAt: '2026-01-01T00:00:00Z',
    likeCount: 0,
    commentCount: 0,
    likedByMe: false,
  );
}

/// Drop the feed, then let the offline host fallbacks time out.
Future<void> _disposeFeed(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump(const Duration(minutes: 3));
}
