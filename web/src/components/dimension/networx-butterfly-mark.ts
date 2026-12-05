/**
 * NETWORX logo butterfly, traced once and shared by the 2D pattern and 3D heroes.
 * Local space: origin at the body, x to the right, y downward (same as Flutter).
 * Keep these numbers in sync with
 * mobile/lib/features/dimension/networx_butterfly_mark.dart
 * and web/public/images/networx-butterfly-mark.svg.
 */

export type MarkPoint = readonly [number, number];

/** Cubic: start, control1, control2, end. Right wing; mirror for the left. */
export const UPPER_SWOOSH: readonly MarkPoint[] = [
  [0, 0],
  [12, -24],
  [40, -34],
  [54, -10],
];

export const LOWER_SWOOSH: readonly MarkPoint[] = [
  [0, 2],
  [18, 20],
  [40, 32],
  [52, 8],
];

/** Right antenna. Starts at the top of the body and curls up and out. */
export const ANTENNA: readonly MarkPoint[] = [
  [1.5, -6],
  [7, -18],
  [13, -26],
  [18, -31],
];

/** x, top, height. Right wing only. Tallest under the high part of each swoosh. */
export const UPPER_BARS: readonly (readonly [number, number, number])[] = [
  [8, -9, 10],
  [14, -15, 16],
  [20, -19, 20],
  [26, -21, 22],
  [32, -22, 23],
  [38, -21, 22],
  [44, -18, 19],
  [50, -14, 15],
];

export const LOWER_BARS: readonly (readonly [number, number, number])[] = [
  [12, 3, 7],
  [16, 3, 10],
  [22, 3, 13],
  [28, 4, 15],
  [34, 4, 16],
  [40, 4, 14],
  [46, 5, 10],
];

/** Pattern tile origin so the body sits in the middle of a 140 cell. */
export const PATTERN_ORIGIN = { x: 70, y: 70 };

function cubicPath(pts: readonly MarkPoint[], ox: number, oy: number, side: number): string {
  const [p0, c1, c2, p3] = pts;
  const x = (n: number) => ox + side * n;
  const y = (n: number) => oy + n;
  return `M ${x(p0[0])} ${y(p0[1])} C ${x(c1[0])} ${y(c1[1])}, ${x(c2[0])} ${y(c2[1])}, ${x(p3[0])} ${y(p3[1])}`;
}

export function patternSwooshes(): string[] {
  const { x, y } = PATTERN_ORIGIN;
  return [
    cubicPath(UPPER_SWOOSH, x, y, 1),
    cubicPath(UPPER_SWOOSH, x, y, -1),
    cubicPath(LOWER_SWOOSH, x, y, 1),
    cubicPath(LOWER_SWOOSH, x, y, -1),
  ];
}

export function patternAntennae(): string[] {
  const { x, y } = PATTERN_ORIGIN;
  return [cubicPath(ANTENNA, x, y, 1), cubicPath(ANTENNA, x, y, -1)];
}

export function patternAntennaTips(): { cx: number; cy: number }[] {
  const { x, y } = PATTERN_ORIGIN;
  const tip = ANTENNA[3];
  return [
    { cx: x + tip[0], cy: y + tip[1] },
    { cx: x - tip[0], cy: y + tip[1] },
  ];
}

export function patternBars(): { x: number; y: number; h: number }[] {
  const { x: ox, y: oy } = PATTERN_ORIGIN;
  const rects: { x: number; y: number; h: number }[] = [];
  for (const bars of [UPPER_BARS, LOWER_BARS]) {
    for (const [lx, top, h] of bars) {
      rects.push({ x: ox + lx - 1.3, y: oy + top, h });
      rects.push({ x: ox - lx - 1.3, y: oy + top, h });
    }
  }
  return rects;
}

/** Maps local logo units into the hero's wing span (tip ≈ 2). y is flipped. */
export function markToThree(point: MarkPoint, scale: number): [number, number, number] {
  return [point[0] * scale, -point[1] * scale, 0];
}

/** Maps local logo units into the hero's wing span (tip ≈ 2). */
export const HERO_MARK_SCALE = 2 / 54;

/** Slightly smaller so the lore stage keeps its previous wingspan. */
export const LORE_MARK_SCALE = 1.75 / 54;
