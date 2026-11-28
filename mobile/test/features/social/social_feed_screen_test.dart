import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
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

  testWidgets('navigation bar grows by the home-indicator inset', (tester) async {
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

  testWidgets('home feed has no Social bar and floats controls under the status bar', (
    tester,
  ) async {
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
  });

  testWidgets('embedded Pro feed keeps its own controls and no status-bar override', (
    tester,
  ) async {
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
  });
}

/// Drop the feed, then let the offline host fallbacks time out.
Future<void> _disposeFeed(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump(const Duration(minutes: 3));
}
