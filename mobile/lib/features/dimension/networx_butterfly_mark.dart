import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import '../../core/theme/dimension_tokens.dart';

/// Logo butterfly in local canvas space. Origin is the body, y grows downward.
/// Keep these numbers in sync with
/// web/src/components/dimension/networx-butterfly-mark.ts
/// and web/public/images/networx-butterfly-mark.svg.
class NetworxButterflyMark {
  static const upperSwoosh = <Offset>[
    Offset(0, 0),
    Offset(12, -24),
    Offset(40, -34),
    Offset(54, -10),
  ];

  static const lowerSwoosh = <Offset>[
    Offset(0, 2),
    Offset(18, 20),
    Offset(40, 32),
    Offset(52, 8),
  ];

  /// Right antenna. Starts at the top of the body and curls up and out.
  static const antenna = <Offset>[
    Offset(1.5, -6),
    Offset(7, -18),
    Offset(13, -26),
    Offset(18, -31),
  ];

  /// x, top, height. Right wing; the painter mirrors it.
  static const upperBars = <(double, double, double)>[
    (8, -9, 10),
    (14, -15, 16),
    (20, -19, 20),
    (26, -21, 22),
    (32, -22, 23),
    (38, -21, 22),
    (44, -18, 19),
    (50, -14, 15),
  ];

  static const lowerBars = <(double, double, double)>[
    (12, 3, 7),
    (16, 3, 10),
    (22, 3, 13),
    (28, 4, 15),
    (34, 4, 16),
    (40, 4, 14),
    (46, 5, 10),
  ];

  /// Hero wing span: logo x of 54 maps to three.js x of 2.
  static const heroScale = 2 / 54;

  static Path _cubic(List<Offset> pts) {
    return Path()
      ..moveTo(pts[0].dx, pts[0].dy)
      ..cubicTo(
        pts[1].dx,
        pts[1].dy,
        pts[2].dx,
        pts[2].dy,
        pts[3].dx,
        pts[3].dy,
      );
  }

  static void paint(
    Canvas canvas, {
    required double flap,
    required double alpha,
    Color? color,
  }) {
    final cyan = color ?? DimensionTokens.neonCyan;
    final pulse = 0.9 + 0.1 * flap;

    final glow = Paint()
      ..color = cyan.withValues(alpha: alpha * 0.45)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 7
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5);

    final stroke = Paint()
      ..color = cyan.withValues(alpha: alpha)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.2
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;

    final fill = Paint()
      ..shader = ui.Gradient.linear(
        const Offset(0, -34),
        const Offset(0, 28),
        [
          Colors.white.withValues(alpha: alpha),
          cyan.withValues(alpha: alpha * 0.95),
        ],
      )
      ..style = PaintingStyle.fill;

    canvas.save();
    canvas.scale(flap, 1);
    for (final side in [1.0, -1.0]) {
      canvas.save();
      canvas.scale(side, 1);
      final upper = _cubic(upperSwoosh);
      final lower = _cubic(lowerSwoosh);
      canvas.drawPath(upper, glow);
      canvas.drawPath(lower, glow);
      canvas.drawPath(upper, stroke);
      canvas.drawPath(lower, stroke);
      for (final bars in [upperBars, lowerBars]) {
        for (final (x, top, h) in bars) {
          final height = h * pulse;
          canvas.drawRRect(
            RRect.fromRectAndRadius(
              Rect.fromLTWH(x - 1.3, top, 2.6, height),
              const Radius.circular(1.3),
            ),
            fill,
          );
        }
      }
      canvas.restore();
    }
    canvas.restore();

    final body = Paint()
      ..color = cyan.withValues(alpha: alpha)
      ..style = PaintingStyle.fill;
    canvas.drawOval(
      Rect.fromCenter(center: const Offset(0, 2), width: 6, height: 12),
      body,
    );

    for (final side in [1.0, -1.0]) {
      canvas.save();
      canvas.scale(side, 1);
      final feeler = _cubic(antenna);
      canvas.drawPath(feeler, glow);
      canvas.drawPath(feeler, stroke);
      final tip = antenna.last;
      canvas.drawCircle(tip, 1.8, body);
      canvas.restore();
    }
  }
}
