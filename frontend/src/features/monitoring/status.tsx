import type { FC } from 'react';
import { cn } from 'cn';
import { formatSigned, MILLIMETER_DIGITS } from './format';
import type { InspectionStation, Screening } from '@/services/api';

const STATUS_DOT_CLASS: Record<string, string> = {
  需人工复核: 'bg-status-critical',
  建议调查: 'bg-status-attention',
  持续关注: 'bg-status-attention',
  未见明显变化: 'bg-status-normal',
};

const STATUS_COLOR_TOKENS: Record<string, string> = {
  需人工复核: '--status-critical',
  建议调查: '--status-attention',
  持续关注: '--status-attention',
  未见明显变化: '--status-normal',
};

export const SCREENING_ORDER: Record<Screening, number> = {
  建议调查: 0,
  数据不足: 1,
  暂无法分析: 1,
  未见明显变化: 2,
};

export const statusColorToken = (status: string | null | undefined): string =>
  (status && STATUS_COLOR_TOKENS[status]) || '--status-unknown';

export const StatusDot: FC<{ status: string | null | undefined; className?: string }> = ({ status, className }) => (
  <span
    aria-hidden
    className={cn(
      'size-2 shrink-0 rounded-full transition-colors duration-200',
      (status && STATUS_DOT_CLASS[status]) || 'bg-status-unknown',
      className,
    )}
  />
);

const AXIS_LABELS = { n: '北向', e: '东向', u: '垂直' } as const;

export function largestChange(station: Pick<InspectionStation, 'metrics'>): { axis: string; millimeters: number } | null {
  const changes = station.metrics?.net_change_mm;
  if (!changes) {
    return null;
  }
  let largest: { axis: string; millimeters: number } | null = null;
  for (const axis of ['n', 'e', 'u'] as const) {
    const millimeters = changes[axis];
    if (typeof millimeters !== 'number') {
      continue;
    }
    if (largest === null || Math.abs(millimeters) > Math.abs(largest.millimeters)) {
      largest = { axis: AXIS_LABELS[axis], millimeters };
    }
  }
  return largest;
}

export const formatMillimeters = (millimeters: number) => formatSigned(millimeters, MILLIMETER_DIGITS);
