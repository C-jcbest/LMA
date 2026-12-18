import { useContext, useEffect, useState, type FC } from 'react';
import { formatInspectionRecency, isInspectionFromToday } from './inspection-date';
import { ArrowRightIcon, RefreshCwIcon, SquareIcon } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { useNavigation } from '@/app/navigation';
import { LmaClientContext } from '@/app/providers/LmaClientContext';
import { Button } from '@/components/ui/button';
import { EASE_IN, EASE_OUT } from '@/components/ui/motion-primitives';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { FindingChips } from '@/features/inspection/findings';
import { useInspection } from '@/features/inspection/InspectionContext';
import { formatShanghaiMonthDay } from '@/features/monitoring/format';
import { investigationStatusLabel } from '@/features/monitoring/investigation';
import { formatMillimeters, largestChange, StatusDot } from '@/features/monitoring/status';
import { cn } from 'cn';
import type { InspectionStation, LatestInspection } from '@/services/api';

const TodaySkeleton: FC = () => (
  <div aria-hidden className="animate-in fade-in fill-mode-both [animation-delay:150ms] [animation-duration:200ms]">
    <Skeleton className="h-8 w-3/5" />
    <Skeleton className="mt-3 h-4 w-40" />
    <div className="mt-7 space-y-3">
      <Skeleton className="h-16 w-full rounded-xl" />
      <Skeleton className="h-16 w-full rounded-xl" />
    </div>
  </div>
);

function useInspectionFinishedWhileOpen(latest: LatestInspection | null) {
  const [baselineInspectionId, setBaselineInspectionId] = useState<string | null | undefined>(undefined);
  const currentId = latest?.inspection?.id ?? null;
  const changed = baselineInspectionId !== undefined && currentId !== null && currentId !== baselineInspectionId;
  useEffect(() => {
    if (baselineInspectionId === undefined && latest) {
      setBaselineInspectionId(currentId);
      return;
    }
    if (!changed) return;
    const timer = window.setTimeout(() => setBaselineInspectionId(currentId), 2400);
    return () => window.clearTimeout(timer);
  }, [latest, baselineInspectionId, currentId, changed]);
  return changed;
}

function investigationProgress(station: InspectionStation, inspectionFinishedAt: string | undefined) {
  const conclusion = station.last_conclusion;
  if (!conclusion) {
    return null;
  }
  const isAfterInspection = inspectionFinishedAt !== undefined
    && new Date(conclusion.created_at).getTime() >= new Date(inspectionFinishedAt).getTime();
  return { isAfterInspection, status: investigationStatusLabel(conclusion.status) };
}

const AttentionRow: FC<{ station: InspectionStation; inspectionFinishedAt: string | undefined; highlightChange: boolean; index: number }> = ({ station, inspectionFinishedAt, highlightChange, index }) => {
  const { openStation, startConversation } = useNavigation();
  const change = largestChange(station);
  const isScreeningChanged = station.previous_screening !== station.screening;
  const isNew = station.previous_screening !== null && isScreeningChanged;
  const progress = investigationProgress(station, station.rechecked_at ?? inspectionFinishedAt);

  return (
    <motion.li
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...EASE_OUT, delay: Math.min(index, 6) * 0.025 }}
    >
      <div
        className={cn(
          'today-row attention-row relative w-full rounded-lg text-start transition-colors hover:bg-muted/60',
          highlightChange && isScreeningChanged && 'row-changed',
        )}
      >
        <span className="attention-summary min-w-0">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <StatusDot status={station.screening} />
            <button
              type="button"
              aria-label={'查看 ' + station.station_name}
              onClick={() => openStation(station.station_uuid)}
              className="min-w-0 max-w-full text-start text-base font-semibold wrap-anywhere after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {station.station_name}
            </button>
            <span className="text-muted-foreground min-w-0 truncate text-xs">{station.group_name}</span>
            {isNew && <span className="text-status-attention shrink-0 text-xs font-medium">新出现</span>}
          </span>
          <span className="attention-findings mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 ps-4.5">
            <FindingChips findings={station.findings} showAmount={false} limit={1} qualityLimit={1} />
            {station.rechecked_at && (
              <time dateTime={station.rechecked_at} className="text-xs text-muted-foreground">
                {formatShanghaiMonthDay(new Date(station.rechecked_at))} 复查
              </time>
            )}
            {progress && (
              <span className={cn('text-xs', progress.isAfterInspection ? 'text-foreground' : 'text-muted-foreground')}>
                {progress.isAfterInspection ? `已调查 · ${progress.status}` : `上次调查 · ${progress.status}`}
              </span>
            )}
          </span>
        </span>
        {!change && <span className="today-row-change text-muted-foreground" aria-label="净变化未知">—</span>}
        {change && (
          <span className="today-row-change text-base font-medium tabular-nums">
            <span className="block text-xs font-normal text-muted-foreground">
              <span className="today-change-period">90 天</span>{change.axis}净变化
            </span>
            {formatMillimeters(change.millimeters)}
            <span className="ms-1 text-xs font-normal text-muted-foreground">mm</span>
          </span>
        )}
        <Button
          variant="outline"
          size="sm"
          className="relative justify-self-end rounded-full"
          aria-label={'发起调查 ' + station.station_name}
          onClick={() => startConversation('调查 ' + station.station_name + ' 的近期变化')}
        >
          调查<ArrowRightIcon className="size-3.5" aria-hidden />
        </Button>
      </div>
    </motion.li>
  );
};

export const TodayAttention: FC<{ onOpenScopedInspection?: () => void }> = ({ onOpenScopedInspection }) => {
  const { goStations } = useNavigation();
  const client = useContext(LmaClientContext);
  const directoryQuery = useQuery({
    queryKey: ['stations'],
    queryFn: ({ signal }) => client!.listStations(signal),
    enabled: Boolean(client),
  });
  const labInspectionsQuery = useQuery({
    queryKey: ['lab-inspections'],
    queryFn: ({ signal }) => client!.listLabInspections(signal),
    enabled: Boolean(client && typeof client.listLabInspections === 'function'),
    refetchInterval: (query) => (
      query.state.data?.some((item) => item.status === 'running') ? 3000 : false
    ),
  });
  const runningLab = labInspectionsQuery.data?.find((item) => item.status === 'running');
  const { latest, isLoading, hasLoadError, isStarting, isCancelling, hasStartError, reload, start, cancel } = useInspection();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 60000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  const historical = Boolean(latest?.inspection && !isInspectionFromToday(latest.inspection.finished_at, now));
  const isInspectionFinishedWhileOpen = useInspectionFinishedWhileOpen(latest);

  if (!latest && isLoading) {
    return (
      <section aria-label="今日" aria-busy className="aui-thread-welcome-root today mb-8">
        <TodaySkeleton />
      </section>
    );
  }

  const stations = latest?.stations ?? [];
  const hasResults = stations.length > 0;
  const isRunning = latest?.running != null;
  const reviewed = (station: InspectionStation) =>
    Boolean(investigationProgress(station, station.rechecked_at ?? latest?.inspection?.finished_at)?.isAfterInspection);
  const needsLook = stations.filter((station) => station.screening === '建议调查')
    .sort((a, b) => Number(reviewed(a)) - Number(reviewed(b)));
  const quietCount = stations.filter((station) => station.screening === '未见明显变化').length;
  const unavailableCount = stations.length - needsLook.length - quietCount;
  const unscreenedCount = directoryQuery.data && hasResults ? Math.max(0, directoryQuery.data.length - stations.length) : 0;
  const investigatedCount = needsLook.filter(reviewed).length;

  let startLabel = '巡检';
  if (latest?.running) {
    startLabel = `巡检中 ${latest.running.completed_stations}/${latest.running.total_stations}`;
  } else if (runningLab) {
    startLabel = `${runningLab.label || '范围巡检'}中 · 查看`;
  }

  let headline = <>今日巡检</>;
  if (hasResults && needsLook.length > 0) {
    headline = (
      <>
        <span className="whitespace-nowrap">{stations.length} 个测点，</span>
        <span className="whitespace-nowrap"><em className="text-status-attention not-italic">{needsLook.length} 个</em>建议调查</span>
      </>
    );
  } else if (hasResults && quietCount === stations.length) {
    headline = <>{stations.length} 个测点未见明显变化</>;
  } else if (hasResults) {
    headline = <>{unavailableCount} 个测点的数据待核查</>;
  }

  return (
    <section aria-label="今日" className="aui-thread-welcome-root today mb-8">
      {historical && latest?.inspection && (
        <time dateTime={latest.inspection.finished_at} className="mb-2 block text-sm font-medium text-muted-foreground tabular-nums">
          {formatInspectionRecency(latest.inspection.finished_at, now)}
        </time>
      )}
      <h1 className="text-2xl tracking-tight leading-snug font-semibold text-balance sm:text-3xl">{headline}</h1>
      <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-2 text-sm text-muted-foreground">
        {!historical && latest?.inspection && (
          <time dateTime={latest.inspection.finished_at} className="tabular-nums">
            {formatInspectionRecency(latest.inspection.finished_at, now)}
          </time>
        )}
        {needsLook.length > 0 && investigatedCount > 0 && (
          <span className="tabular-nums">已调查 {investigatedCount}/{needsLook.length}</span>
        )}
        <div className="flex flex-wrap items-center gap-1.5 ms-auto">
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={isRunning || isStarting || isLoading}
            onClick={onOpenScopedInspection ?? start}
            className="min-h-9 rounded-full px-4"
          >
            <RefreshCwIcon className={cn('size-3.5', (isRunning || isStarting || Boolean(runningLab)) && 'animate-spin')} aria-hidden />
            {startLabel}
          </Button>
          {isRunning && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isCancelling}
              onClick={cancel}
              className="text-muted-foreground hover:text-foreground"
            >
              <SquareIcon className="size-3 fill-current" aria-hidden />
              {isCancelling ? '正在停止…' : '停止'}
            </Button>
          )}
        </div>
      </div>
      <AnimatePresence initial={false}>
        {latest?.running && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto', transition: EASE_OUT }}
            exit={{ opacity: 0, height: 0, transition: EASE_IN }}
            className="overflow-hidden"
          >
            <Progress
              className="mt-4 h-1 bg-muted"
              aria-label="巡检进度"
              value={(latest.running.completed_stations / Math.max(1, latest.running.total_stations)) * 100}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {hasLoadError && (
        <p role="alert" className="text-muted-foreground mt-3 text-sm">
          巡检结果尚未载入。
          <Button type="button" variant="link" className="ms-1 h-auto p-0 align-baseline text-sm text-foreground underline" disabled={isLoading || isStarting} onClick={reload}>重试</Button>
        </p>
      )}
      {hasStartError && <p role="alert" className="text-destructive mt-3 text-sm">巡检未能启动，请稍后重试。</p>}
      {latest?.latest_attempt?.status === 'error' && (
        <p role="alert" className="text-destructive mt-3 text-sm">
          {latest.inspection ? '本次巡检未更新结果，当前显示上次记录。' : '本次巡检未完成。'}
        </p>
      )}
      {latest?.latest_attempt?.status === 'interrupted' && (
        <p role="alert" className="text-destructive mt-3 text-sm">
          {latest.inspection ? '巡检已中断，当前显示上次记录。' : '巡检已中断。'}
        </p>
      )}

      {needsLook.length > 0 && (
        <ul aria-label="建议调查的测点" className="mt-4 divide-y border-b sm:mt-7">
          <li aria-hidden className="today-row today-columns text-xs text-muted-foreground">
            <span className="ps-4.5">测点与线索</span>
            <span className="text-end">90 天最大净变化</span>
            <span aria-hidden />
          </li>
          {needsLook.map((station, index) => (
            <AttentionRow key={station.station_uuid} station={station} inspectionFinishedAt={latest?.inspection?.finished_at} highlightChange={isInspectionFinishedWhileOpen} index={index} />
          ))}
        </ul>
      )}

      {hasResults && (
        <button
          type="button"
          onClick={goStations}
          className="group/all mt-2 flex min-h-12 w-full flex-wrap items-center gap-x-5 gap-y-2 rounded-lg px-3 py-2 text-start text-sm text-muted-foreground transition-colors hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {quietCount > 0 && (
            <span className="inline-flex items-center gap-2"><StatusDot status="未见明显变化" />{quietCount} 个未见明显变化</span>
          )}
          {unavailableCount > 0 && (
            <span className="inline-flex items-center gap-2"><StatusDot status={null} />{unavailableCount} 个数据待核查</span>
          )}
          {unscreenedCount > 0 && (
            <span>另有 {unscreenedCount} 个未参与上次巡检</span>
          )}
          <span className="text-foreground ms-auto inline-flex items-center gap-1 font-medium">
            全部测点<ArrowRightIcon className="size-3.5" aria-hidden />
          </span>
        </button>
      )}
    </section>
  );
};
