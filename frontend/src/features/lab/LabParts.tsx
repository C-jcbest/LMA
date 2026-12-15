import { useState, type CSSProperties, type FC } from 'react';
import type { DataMessagePartProps } from '@assistant-ui/react';
import { ChevronDownIcon } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useNavigation } from '@/app/navigation';
import { EASE_IN, EASE_OUT, SPRING_SNAPPY } from '@/components/ui/motion-primitives';
import { Progress } from '@/components/ui/progress';
import { formatMillimeters, StatusDot } from '@/features/monitoring/status';
import { TrendLine } from '@/features/monitoring/TrendLine';
import { cn } from 'cn';

export const SUMMARY_COMPONENT = 'inspection_summary';
export const ROW_COMPONENT = 'station_row';

interface SummaryProps {
  label?: string;
  total?: number;
  screened?: number;
  attention?: number;
  judged?: number;
  skipped?: number;
  vision_failed?: number;
  visual_only?: number;
  status?: 'running' | 'done' | 'error' | 'cancelled' | 'unsaved';
  vision_enabled?: boolean;
  stage?: string;
  elapsed_seconds?: number;
  common_mode_checked?: boolean;
}

interface Trigger {
  kind?: string;
  axis?: string | null;
  window?: 'long' | 'recent' | null;
  text: string;
}

interface QualityNote {
  kind?: string;
  text: string;
}

interface VisionProps {
  status: 'skipped' | 'unavailable' | 'running' | 'done' | 'error';
  additional?: boolean;
  shape?: string;
  summary?: string;
  data_quality?: '正常' | '可疑';
  confidence?: '低' | '中' | '高';
  image?: string;
}

interface RowProps {
  station_uuid: string;
  station_name: string;
  group_name: string;
  status: 'pending' | 'screened';
  screening?: string;
  change?: { axis: string; millimeters: number; window_days: number } | null;
  trend?: Array<number | null>;
  triggers?: Trigger[];
  quality?: QualityNote[];
  vision?: VisionProps;
  navr?: import('@/types/envelope').NavrData;
  context_notes?: string[];
}

const ROW_ORDER: Record<string, number> = { 建议调查: 1, 数据不足: 2, 暂无法分析: 2, 未见明显变化: 3 };
const PENDING_ORDER = 4;

const WINDOW_LABEL = { long: '90 天', recent: '近 7 天' } as const;
const RECENT_PREFIXES = ['近期小时序列：', '近 7 天：'] as const;

const triggerText = (trigger: Trigger) => {
  for (const prefix of RECENT_PREFIXES) {
    if (trigger.text.startsWith(prefix)) {
      return trigger.text.slice(prefix.length);
    }
  }
  return trigger.text;
};

function qualitySummary(notes: readonly QualityNote[]): string {
  const spikes = notes.filter((note) => note.kind === 'spike').length;
  const gaps = notes.filter((note) => note.kind === 'gap').length;
  const others = notes.filter((note) => note.kind !== 'spike' && note.kind !== 'gap').map((note) => note.text);
  const parts: string[] = [];
  if (spikes > 0) {
    parts.push(`异常跳点 ${spikes} 处`);
  }
  if (gaps > 0) {
    parts.push(`缺测跨越 ${gaps} 处`);
  }
  return [...parts, ...others].join(' · ');
}

export const InspectionSummaryPart: FC<DataMessagePartProps<SummaryProps>> = ({ data }) => {
  const total = data.total ?? 0;
  const screened = data.screened ?? 0;
  const attention = data.attention ?? 0;
  const judged = data.judged ?? 0;
  const skipped = data.skipped ?? 0;
  const failed = data.vision_failed ?? 0;
  const totalSteps = data.vision_enabled ? total * 2 : total;
  const completedSteps = screened + judged + failed + skipped;
  const progressValue = totalSteps > 0 ? Math.min(100, completedSteps / totalSteps * 100) : 0;

  let statusText = <span className="text-shimmer">{data.stage === 'review' ? '复核长期变化' : '巡检中'}</span>;
  if (data.status === 'done') {
    statusText = <span>完成 · 用时 {data.elapsed_seconds ?? 0} 秒</span>;
  } else if (data.status === 'unsaved') {
    statusText = <span className="text-destructive">结果未同步至今日页</span>;
  } else if (data.status === 'cancelled') {
    statusText = <span>已停止 · 已显示的结果保留</span>;
  } else if (data.status === 'error') {
    statusText = <span className="text-destructive">未完成，已显示的结果保留</span>;
  }
  return (
    <section aria-label="巡检汇总" style={{ order: 0 }} className="mb-3 rounded-lg bg-muted/50 px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold">{data.label ?? '准备巡检'}</h2>
        <p className="text-sm text-muted-foreground tabular-nums">{statusText}</p>
      </div>
      {data.status === 'running' && (
        <Progress className="mt-3 h-1 bg-muted" aria-label="巡检进度" value={progressValue} />
      )}
      <p className="mt-2 text-sm text-muted-foreground tabular-nums">
        已初筛 {screened} / {total}
        <span className="mx-2">·</span>
        <span className={cn(attention > 0 && 'text-status-attention')}>建议调查 {attention}</span>
        {data.vision_enabled && (
          <><span className="mx-2">·</span>视觉初判 {judged}{data.status === 'running' ? ' / ' + (total - skipped) : ' 个'}</>
        )}
        {skipped > 0 && <span> · 无观测 {skipped}</span>}
        {failed > 0 && <span className="text-destructive"> · 判读失败 {failed}</span>}
        {!!data.visual_only && <span className="font-medium text-foreground"> · 视觉补充线索 {data.visual_only}</span>}
      </p>
      {data.vision_enabled === false && (
        <p className="mt-1 text-xs text-muted-foreground">未进行曲线初判。</p>
      )}
      {data.status === 'done' && data.common_mode_checked === false && (
        <p className="mt-1 text-xs text-muted-foreground">单站结果未作同组对照。</p>
      )}
    </section>
  );
};

const VisionVerdict: FC<{ vision: VisionProps }> = ({ vision }) => {
  const [showImage, setShowImage] = useState(false);
  if (vision.status === 'skipped') {
    return null;
  }
  if (vision.status === 'running') {
    return <p className="text-shimmer mt-2 text-sm">视觉模型判读曲线中…</p>;
  }
  if (vision.status === 'unavailable') {
    return null;
  }
  if (vision.status === 'error') {
    return <p className="mt-2 text-xs text-muted-foreground">视觉初判未完成，以初筛结果为准。</p>;
  }
  return (
    <div className="mt-2 rounded-md bg-muted/60 px-3 py-2 animate-in fade-in duration-200">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className={cn('font-medium text-foreground', vision.additional && 'text-status-attention')}>
          {vision.additional ? '视觉补充线索' : '视觉初判'} · {vision.shape}
        </span>
        <span>把握 {vision.confidence}</span>
        {vision.data_quality === '可疑' && <span className="text-status-attention">数据可疑</span>}
      </p>
      <p className="mt-1 text-sm leading-relaxed">{vision.summary}</p>
      {vision.image && (
        <>
          <button
            type="button"
            aria-expanded={showImage}
            onClick={(event) => {
              event.stopPropagation();
              setShowImage((current) => !current);
            }}
            className="mt-1 inline-flex min-h-8 items-center gap-1 rounded-md text-xs text-muted-foreground transition hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            查看曲线
            <ChevronDownIcon aria-hidden className={cn('size-3.5 transition-transform duration-200', showImage && 'rotate-180')} />
          </button>
          <AnimatePresence initial={false}>
            {showImage && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto', transition: EASE_OUT }}
                exit={{ opacity: 0, height: 0, transition: EASE_IN }}
                className="overflow-hidden"
              >
                <img
                  src={vision.image}
                  alt="视觉模型判读的位移曲线"
                  className="mt-1 w-full rounded-md border dark:invert-[0.91] dark:hue-rotate-180"
                />
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}
    </div>
  );
};

export const StationRowPart: FC<DataMessagePartProps<RowProps>> = ({ data }: { data: RowProps }) => {
  const { openStation } = useNavigation();
  const [showAll, setShowAll] = useState(false);
  const isPending = data.status === 'pending';
  const triggers: Trigger[] = data.triggers ?? [];
  const visibleTriggers = showAll ? triggers : triggers.slice(0, 2);
  const qualityNotes: QualityNote[] = data.quality ?? [];
  const quality = qualitySummary(qualityNotes);
  const style: CSSProperties = { order: isPending ? PENDING_ORDER : ROW_ORDER[data.screening ?? ''] ?? 3 };

  return (
    <motion.article
      layout="position"
      transition={SPRING_SNAPPY}
      aria-label={data.station_name}
      style={style}
      onClick={(event) => {
        if ((event.target as Element).closest('button, a')) return;
        openStation(data.station_uuid);
      }}
      className="today-row inspection-row cursor-pointer rounded-lg transition-colors hover:bg-muted/50"
    >
      <div className="contents">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <StatusDot status={isPending ? null : data.screening} className={cn(isPending && 'animate-pulse')} />
          <button
            type="button"
            onClick={() => openStation(data.station_uuid)}
            className="min-w-0 truncate rounded-sm text-start text-base font-semibold underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {data.station_name}
          </button>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{data.group_name}</span>
          {!isPending && data.screening !== '建议调查' && (
            <span className="shrink-0 text-xs text-muted-foreground">{data.screening}</span>
          )}
        </div>
        <div className="col-span-full min-w-0 ps-4.5">
          {isPending && <p className="text-shimmer mt-1 text-sm">读取数据并初筛…</p>}
          {visibleTriggers.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-sm">
              {visibleTriggers.map((trigger) => (
                <li key={trigger.text} className="flex gap-2">
                  <span className="shrink-0 text-xs leading-5 text-muted-foreground">{WINDOW_LABEL[trigger.window ?? 'long']}</span>
                  <span className="min-w-0 wrap-anywhere">{triggerText(trigger)}</span>
                </li>
              ))}
            </ul>
          )}
          {triggers.length > 2 && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setShowAll((current) => !current);
              }}
              className="mt-0.5 min-h-7 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {showAll ? '收起' : `另有 ${triggers.length - 2} 条线索`}
            </button>
          )}
          {quality && <p className="mt-0.5 text-xs text-muted-foreground wrap-anywhere">数据质量：{quality}</p>}
          {data.vision && <VisionVerdict vision={data.vision} />}
          {(data.navr || data.context_notes) && (
            <details className="mt-2 text-sm" onClick={(event) => event.stopPropagation()}>
              <summary className="cursor-pointer font-medium">长期复核</summary>
              {data.navr && data.navr.state !== 'insufficient' && !data.navr.intervals.length && (
                <p>可评估时段内未检出长期活动区间。</p>
              )}
              {data.navr?.intervals.map((period) => <p key={period}>{period}</p>)}
              {data.navr?.images.map((src, i) => <img key={i} loading="lazy" src={src} alt={i ? '候选局部图' : '日位移总览'} className="my-2 rounded-lg" />)}
              {data.navr?.limitations.map((note) => <p key={note}>{note}</p>)}
              {data.context_notes?.map((note) => <p key={note}>{note}</p>)}
            </details>
          )}
        </div>
      </div>
      {data.trend && data.trend.filter((value) => value !== null).length >= 2 && (
        <span className="today-row-trend">
          <span className="text-xs whitespace-nowrap text-muted-foreground">90 天水平变化</span>
          <TrendLine values={data.trend} emphasized={data.screening === '建议调查'} />
        </span>
      )}
      <span className="today-row-change col-start-2 row-start-1 tabular-nums">
        {data.change && (
          <>
            <span className="text-base font-medium">{formatMillimeters(data.change.millimeters)}</span>
            <span className="ms-1 text-xs text-muted-foreground">mm {data.change.axis}</span>
            <span className="block text-xs text-muted-foreground">{data.change.window_days} 天变化</span>
          </>
        )}
      </span>
    </motion.article>
  );
};
