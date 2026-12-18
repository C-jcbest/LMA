import type { FC } from 'react';
import { ArrowUpIcon } from 'lucide-react';
import type { GnssArtifactData } from '@/types/envelope';
import { azimuthOf, directionName } from './map-markers';
import { formatMillimeters } from './status';
import { displacementOf, horizontalChange, referenceOf } from './timeline';

const MILLIMETERS_PER_METER = 1000;

const METRIC_AXES = [
  { axis: 'n', label: '北向' },
  { axis: 'e', label: '东向' },
  { axis: 'u', label: '垂直' },
] as const;

const formatNullableMillimeters = (millimeters: number | null | undefined) =>
  millimeters === null || millimeters === undefined ? '—' : formatMillimeters(millimeters);

export const WindowMetrics: FC<{ data: GnssArtifactData }> = ({ data }) => {
  const reference = referenceOf(data);
  const displacement = displacementOf(data);
  const coordinateNote = data.quality?.coordinate_note;
  const horizontal = horizontalChange(data);
  const horizontalMagnitude = horizontal ? Math.hypot(horizontal.north, horizontal.east) : 0;
  const horizontalAzimuth = horizontal && horizontalMagnitude >= 0.5
    ? azimuthOf(horizontal.north, horizontal.east)
    : null;
  const latestOf = (axis: 'n' | 'e' | 'u') => {
    for (let index = displacement.length - 1; index >= 0; index -= 1) {
      const value = displacement[index]![axis];
      if (value !== null) return value;
    }
    return null;
  };
  const windowChange = (axis: 'n' | 'e' | 'u') => {
    const meters = data.summary[axis].change;
    return meters === null || meters === undefined ? null : meters * MILLIMETERS_PER_METER;
  };
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>本窗口净变化</span>
        {horizontalAzimuth !== null && (
          <span
            className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums"
            title={`本窗口水平位移方向：正北顺时针 ${horizontalAzimuth.toFixed(0)}°`}
          >
            <ArrowUpIcon
              className="size-3.5 text-foreground/75"
              style={{ transform: `rotate(${horizontalAzimuth.toFixed(1)}deg)` }}
              aria-hidden
            />
            <span>水平 {directionName(horizontalAzimuth)} {horizontalAzimuth.toFixed(0)}°</span>
          </span>
        )}
      </div>
      <dl className="grid grid-cols-3 gap-x-3 gap-y-3 sm:grid-cols-4">
        {METRIC_AXES.map(({ axis, label }) => {
          const hasReference = reference[axis] !== null;
          return (
            <div key={axis} className="min-w-0">
              <dt className="text-sm text-muted-foreground">
                {label}
              </dt>
              <dd className="mt-0.5 text-xl font-medium tabular-nums">
                {formatNullableMillimeters(windowChange(axis))}
                <span className="ms-1 text-sm font-normal text-muted-foreground">mm</span>
              </dd>
              {hasReference && (
                <dd className="text-xs text-muted-foreground tabular-nums">累计 {formatNullableMillimeters(latestOf(axis))} mm</dd>
              )}
            </div>
          );
        })}
        {data.summary.gaps.length > 0 && (
          <div className="min-w-0">
            <dt className="text-sm text-muted-foreground">{coordinateNote ? '观测空缺' : '缺测'}</dt>
            <dd className="mt-0.5 text-xl font-medium tabular-nums text-status-attention">
              {data.summary.gaps.length}<span className="ms-1 text-sm font-normal text-muted-foreground">段</span>
            </dd>
          </div>
        )}
      </dl>
      {typeof coordinateNote === 'string' && (
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{coordinateNote}</p>
      )}
    </div>
  );
};
