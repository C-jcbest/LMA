import type { FC } from 'react';
import { cn } from 'cn';

const VIEW_WIDTH = 200;
const VIEW_HEIGHT = 40;
const PADDING = 3;
const MIN_SPAN_MM = 3;

export function sparklinePath(
  values: readonly (number | null)[],
  {
    width,
    height,
    padding = 0,
    minSpan = 0,
  }: { width: number; height: number; padding?: number; minSpan?: number },
): { path: string; validCount: number } | null {
  let min = Infinity;
  let max = -Infinity;
  let validCount = 0;
  for (const value of values) {
    if (value === null) continue;
    validCount += 1;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (validCount < 2) {
    return null;
  }
  const span = Math.max(max - min, minSpan) || 1;
  const xDenominator = Math.max(1, values.length - 1);
  const innerWidth = width - padding * 2;
  const innerHeight = height - padding * 2;
  let startsSegment = true;
  const commands: string[] = [];
  values.forEach((value, index) => {
    if (value === null) {
      startsSegment = true;
      return;
    }
    const x = padding + (index / xDenominator) * innerWidth;
    const y = padding + (1 - (value - min) / span) * innerHeight;
    commands.push(`${startsSegment ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    startsSegment = false;
  });
  return { path: commands.join(' '), validCount };
}

interface TrendLineProps {
  values: readonly (number | null)[];
  emphasized?: boolean;
  className?: string;
}

export const TrendLine: FC<TrendLineProps> = ({ values, emphasized = false, className }) => {
  const built = sparklinePath(values, {
    width: VIEW_WIDTH,
    height: VIEW_HEIGHT,
    padding: PADDING,
    minSpan: MIN_SPAN_MM,
  });
  if (!built) {
    return null;
  }
  const isContinuous = built.validCount === values.length;

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="90 天水平变化，相对首个北东共同有效观测"
      className={cn('block h-10 w-full', emphasized ? 'text-chart-north' : 'text-status-unknown', className)}
    >
      <title>90 天水平变化，相对首个北东共同有效观测</title>
      {emphasized && isContinuous && (
        <path
          d={`${built.path} L${VIEW_WIDTH - PADDING},${VIEW_HEIGHT} L${PADDING},${VIEW_HEIGHT} Z`}
          fill="currentColor"
          opacity="0.1"
        />
      )}
      <path d={built.path} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
};
