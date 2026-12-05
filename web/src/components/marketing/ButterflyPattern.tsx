'use client';

import { useId } from 'react';
import {
  PATTERN_ORIGIN,
  patternAntennae,
  patternAntennaTips,
  patternBars,
  patternSwooshes,
} from '@/components/dimension/networx-butterfly-mark';

type ButterflyPatternProps = {
  /** Extra classes for the wrapper (e.g. positioning). */
  className?: string;
  /**
   * Tailwind text-color class that sets the butterfly color via `currentColor`.
   * Pick one that contrasts the section background so the pattern doesn't blend.
   */
  colorClassName?: string;
  /** Size (px) of one repeating tile. Larger = more spacing between butterflies. */
  tile?: number;
  /** Overall opacity of the pattern (kept subtle so content stays readable). */
  opacity?: number;
};

/**
 * Decorative, tiled NETWORX butterfly pattern for filling blank section
 * backgrounds. Rendered as an inline SVG `<pattern>` using `currentColor`, so
 * the color is controlled with a Tailwind text-* class and can be made to
 * contrast (not blend into) whatever background it sits on.
 *
 * Always render this as an absolutely-positioned, pointer-events-none layer
 * behind the section content (give the content `relative z-10`).
 */
export function ButterflyPattern({
  className,
  colorClassName = 'text-primary',
  tile = 150,
  opacity = 0.12,
}: ButterflyPatternProps) {
  const patternId = useId();

  return (
    <div
      aria-hidden
      className={`pointer-events-none ${colorClassName} ${className ?? ''}`}
    >
      <svg
        className="h-full w-full"
        xmlns="http://www.w3.org/2000/svg"
        style={{ opacity }}
      >
        <defs>
          <pattern
            id={patternId}
            patternUnits="userSpaceOnUse"
            width={tile}
            height={tile}
            patternTransform="rotate(0)"
          >
            {/* viewBox-equivalent: butterfly drawn within a 140x140 cell, scaled to `tile`. */}
            <g transform={`scale(${tile / 140})`} fill="none" stroke="currentColor">
              <g strokeWidth={7} strokeLinecap="round" opacity={0.35}>
                {patternSwooshes().map((d) => (
                  <path key={`glow-${d}`} d={d} />
                ))}
                {patternAntennae().map((d) => (
                  <path key={`glow-${d}`} d={d} />
                ))}
              </g>
              <g strokeWidth={2.2} strokeLinecap="round">
                {patternSwooshes().map((d) => (
                  <path key={d} d={d} />
                ))}
                {patternAntennae().map((d) => (
                  <path key={d} d={d} />
                ))}
              </g>
              <g fill="currentColor" stroke="none">
                {patternBars().map((bar) => (
                  <rect
                    key={`${bar.x}-${bar.y}`}
                    x={bar.x}
                    y={bar.y}
                    width={2.6}
                    height={bar.h}
                    rx={1.3}
                  />
                ))}
                <ellipse
                  cx={PATTERN_ORIGIN.x}
                  cy={PATTERN_ORIGIN.y + 2}
                  rx={3}
                  ry={6}
                />
                {patternAntennaTips().map((tip) => (
                  <circle key={`${tip.cx}-${tip.cy}`} cx={tip.cx} cy={tip.cy} r={1.8} />
                ))}
              </g>
            </g>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${patternId})`} />
      </svg>
    </div>
  );
}
