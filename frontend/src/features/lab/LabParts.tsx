import { ReviewFigures } from '../monitoring/ReviewFigures';
import type { CSSProperties, FC } from 'react';
import type { DataMessagePartProps } from '@assistant-ui/react';
import { ChevronRightIcon, Maximize2 } from 'lucide-react';
import { motion } from 'motion/react';
import { useNavigation } from '@/app/navigation';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { SPRING_SNAPPY } from '@/components/ui/motion-primitives';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { formatMillimeters, SCREENING_ORDER, StatusDot } from '@/features/monitoring/status';
import type { Screening } from '@/services/api';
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

const VisionVerdict: FC<{ vision: VisionProps; station: string }> = ({ vision, station }) => {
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
        {vision.confidence === '低' && <span>置信度低</span>}
        {vision.data_quality === '可疑' && <span className="text-status-attention">数据可疑</span>}
      </p>
      <p className="mt-1 text-sm leading-relaxed">{vision.summary}</p>
      {vision.image && (
        <Dialog>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={'查看曲线 · ' + station}
              className="mt-1 gap-1 text-muted-foreground"
            >
              查看曲线 <Maximize2 className="size-3.5" aria-hidden />
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[92dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 p-4 sm:max-w-[min(95vw,78rem)] sm:p-6">
            <DialogTitle className="pe-8 text-base">{station} · 巡检曲线</DialogTitle>
            <div className="min-w-0 overflow-auto overscroll-contain rounded-lg" tabIndex={0}>
              <img src={vision.image} alt="巡检时的位移曲线" className="w-full min-w-160" />
            </div>
            <DialogDescription>{vision.summary}</DialogDescription>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
};

function TriggerList({ triggers }: { triggers: Trigger[] }) {
  return (
    <ul className="space-y-0.5">
      {triggers.map((trigger, index) => (
        <li key={index} className="flex gap-2">
          <span className="shrink-0 text-xs leading-5 text-muted-foreground">{WINDOW_LABEL[trigger.window ?? 'long']}</span>
          <span className="min-w-0 wrap-anywhere">{triggerText(trigger)}</span>
        </li>
      ))}
    </ul>
  );
}

export const StationRowPart: FC<DataMessagePartProps<RowProps>> = ({ data }: { data: RowProps }) => {
  const { openStation } = useNavigation();
  const isPending = data.status === 'pending';
  const triggers: Trigger[] = data.triggers ?? [];
  const qualityNotes: QualityNote[] = data.quality ?? [];
  const quality = qualitySummary(qualityNotes);
  const order = data.screening && data.screening in SCREENING_ORDER
    ? SCREENING_ORDER[data.screening as Screening] + 1
    : 3;
  const style: CSSProperties = { order: isPending ? PENDING_ORDER : order };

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
          <Button
            variant="link"
            type="button"
            onClick={() => openStation(data.station_uuid)}
            className="h-auto min-w-0 max-w-full shrink p-0 text-start text-base font-semibold"
          >
            <span className="truncate">{data.station_name}</span>
          </Button>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{data.group_name}</span>
          {!isPending && data.screening !== '建议调查' && (
            <span className="shrink-0 text-xs text-muted-foreground">{data.screening}</span>
          )}
        </div>
        <div className="col-span-full min-w-0 ps-4.5">
          {isPending && <p className="text-shimmer mt-1 text-sm">读取数据并初筛…</p>}
          {triggers.length > 0 && (
            <Collapsible className="mt-1 text-sm">
              <TriggerList triggers={triggers.slice(0, 2)} />
              {triggers.length > 2 && (
                <>
                  <CollapsibleContent className="pt-0.5">
                    <TriggerList triggers={triggers.slice(2)} />
                  </CollapsibleContent>
                  <CollapsibleTrigger asChild>
                    <Button type="button" variant="ghost" size="sm" className="group mt-0.5 text-xs text-muted-foreground">
                      <span className="group-data-[state=open]:hidden">另有 {triggers.length - 2} 条线索</span>
                      <span className="hidden group-data-[state=open]:inline">收起</span>
                    </Button>
                  </CollapsibleTrigger>
                </>
              )}
            </Collapsible>
          )}
          {quality && <p className="mt-0.5 text-xs text-muted-foreground wrap-anywhere">数据质量：{quality}</p>}
          {data.vision && <VisionVerdict vision={data.vision} station={data.station_name} />}
          {(data.navr || data.context_notes) && (
            <Collapsible className="mt-2 text-sm" onClick={(event) => event.stopPropagation()}>
              <CollapsibleTrigger className="group/navr inline-flex min-h-7 items-center gap-1 rounded-md font-medium text-foreground/90 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]/navr:rotate-90" aria-hidden />
                <span>长期复核</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-1 space-y-1">
                {data.navr && data.navr.state !== 'insufficient' && !data.navr.intervals.length && (
                  <p>可评估时段内未检出长期活动区间。</p>
                )}
                {data.navr?.intervals.map((period) => <p key={period}>{period}</p>)}
                {data.navr && <ReviewFigures review={data.navr} />}
                {data.navr?.limitations.map((note) => <p key={note}>{note}</p>)}
                {data.context_notes?.map((note) => <p key={note}>{note}</p>)}
              </CollapsibleContent>
            </Collapsible>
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
