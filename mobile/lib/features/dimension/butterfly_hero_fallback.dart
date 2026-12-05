import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../core/theme/dimension_tokens.dart';
import 'networx_butterfly_mark.dart';

/// 2D butterfly hero — used when three_js / flutter_angle is unavailable.
class ButterflyHeroFallback extends StatefulWidget {
  const ButterflyHeroFallback({super.key});

  @override
  State<ButterflyHeroFallback> createState() => _ButterflyHeroFallbackState();
}

class _ButterflyHeroFallbackState extends State<ButterflyHeroFallback>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 4),
    )..repeat();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _controller,
      builder: (context, _) {
        return CustomPaint(
          painter: _ButterflyPainter(t: _controller.value),
          size: Size.infinite,
        );
      },
    );
  }
}

class _ButterflyPainter extends CustomPainter {
  _ButterflyPainter({required this.t});
  final double t;

  @override
  void paint(Canvas canvas, Size size) {
    final cx = size.width * 0.62;
    final cy = size.height * 0.45;
    final flap = math.sin(t * math.pi * 2 * 2.2) * 0.35 + 0.65;

    canvas.save();
    canvas.translate(cx, cy);
    canvas.scale(2.6);
    NetworxButterflyMark.paint(canvas, flap: flap, alpha: 0.92);
    canvas.restore();

    final dust = Paint()
      ..color = DimensionTokens.neonCyan.withValues(alpha: 0.35);
    final rand = math.Random(42);
    for (var i = 0; i < 120; i++) {
      final angle = rand.nextDouble() * math.pi * 2 + t * 2;
      final r = 40 + rand.nextDouble() * 140;
      canvas.drawCircle(
        Offset(cx + math.cos(angle) * r, cy + math.sin(angle) * r),
        1.2,
        dust,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _ButterflyPainter oldDelegate) =>
      oldDelegate.t != t;
}
