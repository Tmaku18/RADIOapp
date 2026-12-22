import 'dart:async';

import 'package:flutter/material.dart';

import 'butterfly_hero_fallback.dart';
import 'butterfly_hero_webview.dart';
import 'dimension_scene_utils.dart';

/// Butterfly hero — 2D base always visible; the real web Three.js scene
/// (via WebView) overlays only after it loads and paints, avoiding any blank
/// flash and falling back to the polished 2D hero if the embed can't load.
class DimensionCanvas extends StatefulWidget {
  const DimensionCanvas({super.key});

  @override
  State<DimensionCanvas> createState() => _DimensionCanvasState();
}

class _DimensionCanvasState extends State<DimensionCanvas> {
  static const _initTimeout = Duration(seconds: 20);

  bool _show3d = false;
  bool _disable3d = false;
  bool _fallbackMounted = true;
  bool _scrolling = false;
  Timer? _initTimer;
  Timer? _fallbackTimer;
  ScrollPosition? _scrollPosition;
  String _status = 'init';

  @override
  void initState() {
    super.initState();
    _initTimer = Timer(_initTimeout, () {
      if (!mounted || _show3d || _disable3d) return;
      debugPrint('DimensionCanvas: 3D init timed out — keeping 2D hero');
      _setStatus('timeout');
      _onSceneFailed();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final next = Scrollable.maybeOf(context)?.position;
    if (identical(next, _scrollPosition)) return;
    _scrollPosition?.isScrollingNotifier.removeListener(_onScrollChanged);
    _scrollPosition = next;
    _scrollPosition?.isScrollingNotifier.addListener(_onScrollChanged);
    _onScrollChanged();
  }

  void _onScrollChanged() {
    final scrolling = _scrollPosition?.isScrollingNotifier.value ?? false;
    if (!mounted || scrolling == _scrolling) return;
    setState(() => _scrolling = scrolling);
  }

  @override
  void dispose() {
    _initTimer?.cancel();
    _fallbackTimer?.cancel();
    _scrollPosition?.isScrollingNotifier.removeListener(_onScrollChanged);
    super.dispose();
  }

  void _setStatus(String status) {
    if (!mounted) return;
    setState(() => _status = status);
  }

  void _onSceneReady() {
    _initTimer?.cancel();
    if (!mounted || _disable3d) return;
    setState(() => _show3d = true);
    // Keep the 2D hero only for the crossfade. Leaving it mounted keeps a
    // second animation painting under the WebView for the rest of the visit.
    _fallbackTimer?.cancel();
    _fallbackTimer = Timer(const Duration(milliseconds: 750), () {
      if (!mounted || !_show3d) return;
      setState(() => _fallbackMounted = false);
    });
  }

  void _onSceneFailed() {
    _initTimer?.cancel();
    if (!mounted) return;
    setState(() {
      _disable3d = true;
      _show3d = false;
      _fallbackMounted = true;
    });
  }

  @override
  Widget build(BuildContext context) {
    final showFallback = !_show3d || _disable3d;
    return Stack(
      fit: StackFit.expand,
      children: [
        // 3D WebView sits at the bottom and is rendered plainly — never wrapped
        // in Opacity/AnimatedOpacity. Android hybrid-composition platform views
        // fail to composite under an opacity layer (they paint transparent/black,
        // revealing the widgets behind them), which previously left the 2D hero
        // showing through instead of the 3D scene.
        if (!_disable3d)
          Positioned.fill(
            child: ButterflyHeroWebView(
              onReady: _onSceneReady,
              onFailed: _onSceneFailed,
              onStatus: _setStatus,
              paused: _scrolling,
            ),
          ),
        // 2D fallback overlays the WebView until 3D is ready, then fades out.
        // Fading a normal widget (not the platform view) is safe and keeps the
        // covered WebView from flashing blank while it loads.
        if (_fallbackMounted)
          Positioned.fill(
            child: IgnorePointer(
              ignoring: _show3d && !_disable3d,
              child: AnimatedOpacity(
                opacity: showFallback ? 1 : 0,
                duration: const Duration(milliseconds: 700),
                child: const ButterflyHeroFallback(),
              ),
            ),
          ),
        if (kDimensionDebugBadge)
          Positioned(
            left: 8,
            top: 8,
            child: IgnorePointer(
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: Colors.black.withValues(alpha: 0.55),
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  '3D:$_status ${_show3d ? "shown" : "hidden"}',
                  style: const TextStyle(color: Colors.white, fontSize: 10),
                ),
              ),
            ),
          ),
      ],
    );
  }
}
