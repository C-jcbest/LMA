import type { FC, ReactNode } from 'react';
import type { GnssArtifactData } from '@/types/envelope';
import { formatSigned, MILLIMETER_DIGITS, RATE_DIGITS } from '../format';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

const AXIS_NAMES: Record<string, string> = { n: '北向', e: '东向', u: '垂直', h: '水平合成', d: '三维合成' };

type Feature = Record<string, unknown>;

const isRecord = (value: unknown): value is Feature =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const formatNumber = (value: unknown, digits = 1) =>
  typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: digits })
    : '—';

const formatSignedValue = (value: unknown, digits = MILLIMETER_DIGITS) =>
  typeof value === 'number' && Number.isFinite(value) ? formatSigned(value, digits) : '—';

const SimpleTable: FC<{ head: ReactNode[]; rows: ReactNode[][]; label: string }> = ({ head, rows, label }) => (
  <Table aria-label={label} containerClassName="rounded-lg border" className="min-w-lg">
    <TableHeader className="text-xs">
      <TableRow>{head.map((cell, index) => <TableHead key={index}>{cell}</TableHead>)}</TableRow>
    </TableHeader>
    <TableBody>
      {rows.map((row, index) => (
        <TableRow key={index}>
          {row.map((cell, cellIndex) => (
            <TableCell key={cellIndex} className={cellIndex === 0 ? 'whitespace-nowrap text-muted-foreground' : undefined}>{cell}</TableCell>
          ))}
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

const slopeText = (feature: Feature) =>
  `${formatSignedValue(feature.robust_slope_mm_day, RATE_DIGITS)}${feature.trend_supported ? '' : '（描述）'}`;

const featureRow = (label: string, feature: Feature): ReactNode[] => [
  label,
  formatSignedValue(feature.cum_end_mm),
  formatSignedValue(feature.net_change_mm),
  slopeText(feature),
  formatNumber(feature.max_step_mm),
  `${formatNumber(feature.count, 0)}`,
];

const FEATURE_HEAD = ['方向', '累计 (mm)', '本窗口 (mm)', '速率 (mm/天)', '最大单步 (mm)', '有效点'];

const heldText = (event: Feature) => {
  const held = `${formatNumber(event.held_hours, 0)} 小时`;
  const hasLaterGap = Array.isArray(event.later_unknown_intervals) && event.later_unknown_intervals.length > 0;
  return hasLaterGap ? `${held}，之后有缺测` : held;
};

const eventsOf = (features: Record<string, Feature>) =>
  Object.entries(features).flatMap(([axis, feature]) => (
    Array.isArray(feature.events)
      ? feature.events.filter(isRecord).map((event) => ({ axis, event }))
      : []
  ));

export function CommonPeriodChanges({ data }: { data: GnssArtifactData }) {
  const comparisons = data.comparisons;
  const common = comparisons?.common_period;
  const names = comparisons?.station_names;
  if (!isRecord(common) || !isRecord(names)) {
    return null;
  }
  const failures = isRecord(comparisons?.failures) ? comparisons.failures : {};
  const axes = ['n', 'e', 'u'];
  const rows = Object.entries(names).map(([id, name]) => {
    const changes = axes.map((axis) => {
      const stations = common[axis];
      const feature = isRecord(stations) ? stations[id] : undefined;
      if (!isRecord(feature) || typeof feature.count !== 'number' || feature.count < 2) {
        return '—';
      }
      return formatSignedValue(feature.net_change_mm);
    });
    return (
      <TableRow key={id}>
        <TableHead scope="row" className="h-auto max-w-40 whitespace-normal wrap-anywhere py-2">
          {String(name)}
          {typeof failures[id] === 'string' && <span className="block text-xs text-muted-foreground">{failures[id]}</span>}
        </TableHead>
        {changes.map((value, index) => <TableCell key={axes[index]} className="text-end tabular-nums">{value}</TableCell>)}
      </TableRow>
    );
  });
  return (
    <Table aria-label="共同观测时刻净变化（mm）">
      <TableHeader>
        <TableRow>
          <TableHead className="whitespace-normal">共同观测净变化 (mm)</TableHead>
          {axes.map((axis) => <TableHead key={axis} className="text-end">{AXIS_NAMES[axis]}</TableHead>)}
        </TableRow>
      </TableHeader>
      <TableBody>{rows}</TableBody>
    </Table>
  );
}

export function NumericalResultView({ data }: { data: GnssArtifactData }) {
  const features = (data.features ?? {}) as Record<string, Feature>;
  const comparisons = data.comparisons ?? {};
  const common = comparisons.common_period;
  const stationNames = isRecord(comparisons.station_names) ? comparisons.station_names : {};
  const events = eventsOf(features);
  const windowComparisons = Object.entries(features)
    .map(([axis]) => [axis, comparisons[axis]] as const)
    .filter((entry): entry is readonly [string, Feature] => isRecord(entry[1]) && isRecord(entry[1].first) && isRecord(entry[1].second));

  return (
    <div className="space-y-5 text-sm wrap-break-word">
      <SimpleTable
        label="各方向数值特征"
        head={FEATURE_HEAD}
        rows={Object.entries(features).map(([axis, feature]) => featureRow(AXIS_NAMES[axis] ?? axis, feature))}
      />

      {events.length > 0 && (
        <section className="space-y-2">
          <h4 className="font-medium">台阶候选</h4>
          <SimpleTable
            label="台阶候选"
            head={['方向', '发生时刻', '单步 (mm)', '相对跳前 (mm)', '末段相对跳前 (mm)', '已观察保持']}
            rows={events.map(({ axis, event }) => [
              AXIS_NAMES[axis] ?? axis,
              String(event.time ?? '—').slice(0, 16),
              formatSignedValue(event.step_mm),
              formatSignedValue(event.level_shift_mm),
              formatSignedValue(event.tail_shift_mm),
              heldText(event),
            ])}
          />
        </section>
      )}

      {windowComparisons.length > 0 && (
        <section className="space-y-2">
          <h4 className="font-medium">前后两段比较</h4>
          <SimpleTable
            label="前后两段比较"
            head={['方向', '前段速率', '后段速率', '速度差 (mm/天)', '倍率']}
            rows={windowComparisons.map(([axis, windows]) => [
              AXIS_NAMES[axis] ?? axis,
              slopeText(windows.first as Feature),
              slopeText(windows.second as Feature),
              formatSignedValue(windows.velocity_difference_mm_day, RATE_DIGITS),
              formatNumber(windows.speed_ratio, 2),
            ])}
          />
        </section>
      )}

      {isRecord(common) && (
        <section className="space-y-2">
          <h4 className="font-medium">同组共同时段</h4>
          <p className="text-xs text-muted-foreground">只比较各测点都有有效观测的同一时刻，缺测不插值。</p>
          {Object.entries(common).map(([axis, stations]) => isRecord(stations) && (
            <SimpleTable
              key={axis}
              label={`${AXIS_NAMES[axis] ?? axis}共同时段`}
              head={[AXIS_NAMES[axis] ?? axis, ...FEATURE_HEAD.slice(1)]}
              rows={Object.entries(stations).filter(([, feature]) => isRecord(feature)).map(([stationId, feature]) => (
                featureRow(String(stationNames[stationId] ?? '未命名测点'), feature as Feature)
              ))}
            />
          ))}
        </section>
      )}
    </div>
  );
}
