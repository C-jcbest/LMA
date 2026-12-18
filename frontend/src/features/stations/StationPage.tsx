import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FC } from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, MapPinIcon, Maximize2, Minimize2, PlusIcon, XIcon } from 'lucide-react';
import { PanelResizeHandle, usePanelResize } from '@/components/ui/panel-resize-handle';
import { useNavigation } from '@/app/navigation';
import { useLmaClient } from '@/app/providers/LmaClientContext';
import { useConversationLoading } from '@/app/providers/AssistantProvider';
import { StationConversation } from './StationConversation';
import { Thread } from '@/components/assistant-ui/elements/thread.aui';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { ComparePicker } from './ComparePicker';
import { askTargetsOfRunConfig, clearAskTargets, setAskTargets, type AskTarget } from '@/features/monitoring/ask-targets';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { FindingChips, triggersOf } from '@/features/inspection/findings';
import { useInspection } from '@/features/inspection/InspectionContext';
import { useChartColors } from '@/features/monitoring/chartColors';
import { investigationStatusLabel } from '@/features/monitoring/investigation';
import { useSessions } from '@/features/records/Sessions';
import { useSessionUndo } from '@/features/records/SessionUndo';
import { WindowMetrics } from '@/features/monitoring/WindowMetrics';
import { chartClock, chartDay, chartMillis } from '@/features/monitoring/chart-time';
import { useStationInspector } from '@/features/monitoring/StationInspectorContext';
import { statusColorToken, StatusDot } from '@/features/monitoring/status';
import { buildTimelineOption, displacementBasis, displacementBasisLabel, formatChartTime, compareStations, referenceOf, type DailyRainfall, type ComparisonMetric, type StationComparison } from '@/features/monitoring/timeline';
import { formatShanghaiDay, formatShanghaiMonthDay, formatSigned } from '@/features/monitoring/format';
import { RainEvents } from '@/features/monitoring/RainEvents';
import type { MapStation, ReferenceStation } from '@/features/monitoring/StationMap';
import type { ChartRange, ChartSelection } from '@/features/monitoring/TimelineChart';
import { useMediaQuery } from '@/hooks/use-media-query';
import { cn } from 'cn';
import { ApiRequestError } from '@/services/api';
import type { ScreeningFinding, StationRecord, StationWindow, TimelineDays } from '@/services/api';
import type { GnssArtifactData, RainEvent } from '@/types/envelope';

const TimelineChart = lazy(() => import('@/features/monitoring/TimelineChart'));
const StationMap = lazy(() => import('@/features/monitoring/StationMap'));

const seriesDateRange = (data: GnssArtifactData) => {
  const start = chartClock(chartMillis(data.begin_time)).slice(0, 10);
  const end = chartClock(chartMillis(data.end_time)).slice(0, 10);
  return start === end ? start : start + ' 至 ' + end;
};

const WINDOW_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '7', label: '7 天' },
  { value: '30', label: '30 天' },
  { value: '90', label: '90 天' },
];

const DAY_MILLIS = 86400e3;
const MAX_RANGE_DAYS = 366;
const toDateInput = formatShanghaiDay;

function customRangeDays(begin: string, end: string) {
  return (Date.parse(end) - Date.parse(begin)) / DAY_MILLIS + 1;
}

function storedWindow(stationUuid: string): StationWindow {
  try {
    const saved = JSON.parse(sessionStorage.getItem('lma-station-window:' + stationUuid) ?? 'null');
    if (saved && [7, 30, 90].includes(saved.days)) return { days: saved.days };
    if (typeof saved?.begin === 'string' && typeof saved.end === 'string') {
      const span = customRangeDays(saved.begin, saved.end);
      if (span >= 1 && span <= MAX_RANGE_DAYS && saved.end <= toDateInput(new Date())) {
        return { begin: saved.begin, end: saved.end };
      }
    }
  } catch {
  }
  return { days: 90 };
}

const CustomRangeForm: FC<{
  initial?: { begin: string; end: string };
  onApply: (range: { begin: string; end: string }) => void;
  onCancel: () => void;
}> = ({ initial, onApply, onCancel }) => {
  const today = toDateInput(new Date());
  const [begin, setBegin] = useState(initial?.begin ?? toDateInput(new Date(Date.now() - 30 * DAY_MILLIS)));
  const [end, setEnd] = useState(initial?.end ?? today);
  const span = customRangeDays(begin, end);
  let errorMessage: string | null = null;
  if (!begin || !end) {
    errorMessage = '请选择开始和结束日期';
  } else if (span < 1) {
    errorMessage = '结束日期不能早于开始日期';
  } else if (end > today) {
    errorMessage = '结束日期不能晚于今天';
  } else if (span > MAX_RANGE_DAYS) {
    errorMessage = '最多 366 天（含起止日）';
  }
  const isValid = errorMessage === null;
  return (
    <form
      className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onCancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (isValid) {
          onApply({ begin, end });
        }
      }}
    >
      <div className="grid w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:w-auto">
        <Input type="date" aria-label="开始日期" value={begin} max={end || today} onChange={(event) => setBegin(event.target.value)} className="min-w-0 px-2" />
        <span aria-hidden className="text-muted-foreground">至</span>
        <Input type="date" aria-label="结束日期" value={end} min={begin} max={today} onChange={(event) => setEnd(event.target.value)} className="min-w-0 px-2" />
      </div>
      <div className="ms-auto flex shrink-0 items-center gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>取消</Button>
        <Button type="submit" disabled={!isValid}>查看</Button>
      </div>
      {errorMessage && <p role="alert" className="w-full text-xs text-muted-foreground">{errorMessage}</p>}
    </form>
  );
};

type Panel = 'data' | 'chat';

function StationInvestigationTitle() {
  const title = useAuiState((state) => {
    const current = state.threads.threadItems.find((item) => item.id === state.threads.mainThreadId);
    return current?.title || '新调查';
  });
  return <span className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>{title}</span>;
}

function NewStationInvestigationButton({ onStarted }: { onStarted: () => void }) {
  const aui = useAui();
  const running = useAuiState((state) => state.thread.isRunning);
  const [failed, setFailed] = useState(false);
  return (
    <>
      {failed && <span role="alert" className="text-xs">请重试</span>}
      <Button variant="ghost" size="icon" title="新调查" aria-label="开始新的测点调查" disabled={running} onClick={async () => {
        setFailed(false);
        try {
          await aui.threads().switchToNewThread();
          onStarted();
        } catch {
          setFailed(true);
        }
      }}><PlusIcon className="size-4" /></Button>
    </>
  );
}

function StationChatActions({ stationName, expanded, onBack, onExpand, onClose, onNewInvestigation }: {
  stationName: string;
  expanded: boolean;
  onBack: () => void;
  onExpand: () => void;
  onClose: () => void;
  onNewInvestigation: () => void;
}) {
  return (
    <div className="flex min-h-11 shrink-0 items-center gap-1 border-b px-3">
      {expanded && (
        <>
          <Button type="button" variant="ghost" size="icon" className="-ms-1 size-8 text-muted-foreground" aria-label="返回" onClick={onBack}>
            <ArrowLeftIcon className="size-4" />
          </Button>
          <span className="shrink-0 text-sm font-semibold">{stationName}</span>
          <span aria-hidden className="px-0.5 text-muted-foreground">/</span>
        </>
      )}
      <StationInvestigationTitle />
      <NewStationInvestigationButton onStarted={onNewInvestigation} />
      <Button variant="ghost" size="icon" title={expanded ? '恢复分栏' : '展开调查'} aria-label={expanded ? '恢复分栏' : '展开调查'} onClick={onExpand}>
        {expanded ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
      </Button>
      <Button variant="ghost" size="icon" title="关闭调查面板" aria-label="关闭调查面板" onClick={onClose}><XIcon className="size-4" /></Button>
    </div>
  );
}

function StationRecords({ records, anchorId, onOpened }: { records: readonly StationRecord[]; anchorId?: string; onOpened: (anchorId: string) => void }) {
  const aui = useAui();
  const sessionId = useAuiState((state) => state.threads.threadItems.find((item) => item.id === state.threads.mainThreadId)?.remoteId);
  return (
    <RecordList records={records} selected={{ sessionId, anchorId }} onOpen={async (record) => {
      await aui.threads().switchToThread(record.session_id);
      onOpened(record.anchor_id);
    }} />
  );
}

const formatRecordDate = (value: string) => formatShanghaiMonthDay(new Date(value));

const DisplacementChart: FC<{
  stationName: string;
  data: GnssArtifactData;
  rainfall: readonly DailyRainfall[];
  rainEvents?: readonly RainEvent[];
  rainfallDaily?: ReadonlyArray<{ date: string; value: number | null }>;
  rainThresholdMm?: number;
  comparison?: StationComparison;
  findings: readonly ScreeningFinding[];
  onAsk: () => void;
  disabled: boolean;
}> = ({ stationName, data, rainfall, rainEvents, rainfallDaily, rainThresholdMm, comparison, findings, onAsk, disabled }) => {
  const { attachAskTarget, composerInputRef } = useStationInspector();
  const isLoading = useConversationLoading();
  const chartColors = useChartColors();
  const [range, setRange] = useState<ChartRange | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const aui = useAui();
  const option = useMemo(
    () => buildTimelineOption({ data, rainfall, peers: [], mode: 'components', comparison, findings }, chartColors),
    [data, rainfall, comparison, findings, chartColors],
  );

  const askAbout = (target: ChartRange | ChartSelection) => {
    if (target.kind === 'rainfall') {
      attachAskTarget({ kind: 'rainfall', stationUuid: data.station_uuid, stationName, start: target.start, end: target.end });
    } else {
      setAskTargets(aui, windowTargets(data, comparison, target));
    }
    onAsk();
    requestAnimationFrame(() => composerInputRef.current?.focus());
  };

  const askAboutRainEvent = (event: RainEvent) => {
    const start = chartDay(chartMillis(event.start)).start;
    const end = chartDay(chartMillis(event.end)).end;
    askAbout({ kind: 'rainfall', start, end });
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="text-muted-foreground min-w-0 text-sm tabular-nums">
            {range && `${formatChartTime(range.start)} 至 ${formatChartTime(range.end)}`}
            {!range && displacementBasis(data) !== 'fixed' && displacementBasisLabel(data)}
          </p>
          {range && (
            <div className="ms-auto flex shrink-0 items-center gap-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => setResetSignal((value) => value + 1)}>还原</Button>
              <Button type="button" variant="outline" size="sm" disabled={isLoading || disabled} onClick={() => askAbout(range)}>{range.kind === 'rainfall' ? '问当前降雨' : '问当前范围'}</Button>
            </div>
          )}
        </div>
        <ErrorBoundary fallbackTitle="时间轴渲染异常">
          <Suspense fallback={<Skeleton className="h-96 w-full" />}>
            <TimelineChart
              viewKey={`${data.station_uuid}:${data.begin_time}:${data.end_time}:${comparison?.metric ?? 'components'}`}
              option={option}
              label={`${stationName} 位移时间轴`}
              resetSignal={resetSignal}
              onRangeChange={setRange}
              onAsk={askAbout}
              hasRainfall={rainfall.length > 0}
              askDisabled={isLoading || disabled}
            />
          </Suspense>
        </ErrorBoundary>
      </div>
      {rainEvents && rainfallDaily && (
        <RainEvents
          events={rainEvents}
          daily={rainfallDaily}
          thresholdMm={rainThresholdMm ?? 25}
          onAskEvent={askAboutRainEvent}
          askDisabled={isLoading || disabled}
        />
      )}
    </div>
  );
};

const RecordList: FC<{ records: readonly StationRecord[]; selected: { sessionId?: string; anchorId?: string }; onOpen: (record: StationRecord) => Promise<void> }> = ({ records, selected, onOpen }) => {
  const [opening, setOpening] = useState<string | null>(null);
  const [hasError, setHasError] = useState(false);

  if (records.length === 0) {
    return <p className="text-muted-foreground text-sm">暂无关联的调查记录。</p>;
  }
  return (
    <div>
    {hasError && <p role="alert" className="text-sm text-muted-foreground">这次调查尚未打开，请重试。</p>}
    <ul className="-mx-3">
      {records.map((record) => {
        let statusLabel = '调查';
        if (record.status) {
          statusLabel = investigationStatusLabel(record.status);
        } else if (record.validated === false) {
          statusLabel = '历史结果待复核';
        }
        return (
        <li key={`${record.session_id}:${record.anchor_id}`}>
          <button
            type="button"
            disabled={opening !== null}
            aria-current={record.session_id === selected.sessionId && record.anchor_id === selected.anchorId ? 'true' : undefined}
            onClick={async () => {
              setOpening(record.anchor_id);
              setHasError(false);
              try {
                await onOpen(record);
              } catch {
                setHasError(true);
              } finally {
                setOpening(null);
              }
            }}
            className="record-row w-full rounded-lg text-start text-sm transition hover:bg-muted/60 active:scale-99 disabled:opacity-50 aria-[current=true]:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="text-muted-foreground tabular-nums">{formatRecordDate(record.created_at)}</span>
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              <StatusDot status={record.status} />{statusLabel}
            </span>
            <span className="min-w-0">
              <span className="block truncate">{record.session_name}</span>
              <span className="block truncate text-muted-foreground">{record.reason}</span>
            </span>
          </button>
          {record.questions.length > 1 && (
            <Collapsible className="ms-4 text-sm">
              <CollapsibleTrigger className="group/qs inline-flex min-h-7 items-center gap-1 rounded-md py-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                <ChevronRightIcon className="size-3.5 shrink-0 transition-transform duration-200 group-data-[state=open]/qs:rotate-90" aria-hidden />
                <span>{record.questions.length} 次提问</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-0.5 pt-0.5">
                {record.questions.map(({ anchor_id, question }) => (
                  <button
                    key={anchor_id}
                    type="button"
                    disabled={opening !== null}
                    className="block w-full truncate rounded-lg p-2 text-left text-sm transition-colors hover:bg-muted disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    onClick={async () => {
                      setHasError(false);
                      setOpening(`${record.session_id}:${anchor_id}`);
                      try {
                        await onOpen({ ...record, anchor_id });
                      } catch {
                        setHasError(true);
                      } finally {
                        setOpening(null);
                      }
                    }}
                  >
                    {question}
                  </button>
                ))}
              </CollapsibleContent>
            </Collapsible>
          )}
        </li>
        );
      })}
    </ul>
    </div>
  );
};

function windowTargets(data: GnssArtifactData, comparison?: StationComparison, range?: ChartRange): AskTarget[] {
  const axis = comparison?.lines.length ? comparison.metric : undefined;
  const stations = comparison?.lines.length ? comparison.lines : [{ id: data.station_uuid, name: data.station_name }];
  const times = comparison?.lines.length ? comparison.times : undefined;
  const start = range?.start ?? chartMillis(times?.[0] ?? data.begin_time);
  const end = range?.end ?? chartMillis(times?.at(-1) ?? data.end_time);
  return stations.map((item) => ({
    stationUuid: item.id, stationName: item.name, kind: 'displacement', axis, start, end,
  }));
}

function StationWindowContext({ data, comparison, enabled }: {
  data?: GnssArtifactData | null;
  comparison?: StationComparison;
  enabled: boolean;
}) {
  const aui = useAui();
  const loading = useConversationLoading();
  const thread = useAuiState((s) => s.threads.mainThreadId);
  const started = useAuiState((s) => s.thread.messages.length > 0);
  // 必须返回原始值，避免 useAuiState 每次产生新数组触发无限重渲染。
  const composerTargetCount = useAuiState((s) => askTargetsOfRunConfig(s.composer.runConfig).length);
  const prevCount = useRef(composerTargetCount);
  const lastAuto = useRef<{ key: string; targets: AskTarget[] } | null>(null);
  const dismissedKey = useRef<string | null>(null);

  const targets = useMemo(() => (data?.points.length ? windowTargets(data, comparison) : []), [data, comparison]);
  const scopeKey = useMemo(
    () => `${thread}:${targets.map((t) => `${t.stationUuid ?? t.stationName}:${t.axis ?? ''}:${t.start}:${t.end}`).join('|')}`,
    [thread, targets],
  );

  useEffect(() => {
    const cleared = prevCount.current > 0 && composerTargetCount === 0;
    prevCount.current = composerTargetCount;
    if (cleared && enabled && !loading && !started && lastAuto.current?.key === scopeKey) {
      dismissedKey.current = scopeKey;
    }
  }, [composerTargetCount, enabled, loading, scopeKey, started]);

  useEffect(() => {
    if (!enabled || loading || started || !targets.length) return;
    if (dismissedKey.current === scopeKey) return;
    const current = askTargetsOfRunConfig(aui.composer().getState().runConfig);
    // 用户框选或引用的范围优先于自动带入的窗口。
    if (current.some((target) => !(lastAuto.current?.targets.includes(target)))) return;
    if (lastAuto.current?.key === scopeKey && current.length === targets.length) return;
    lastAuto.current = { key: scopeKey, targets };
    setAskTargets(aui, targets);
  }, [aui, targets, scopeKey, enabled, loading, started]);
  return null;
}

function StationAsk({ comparing }: { comparing: boolean }) {
  const aui = useAui();
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const hasDraft = useAuiState((s) => s.composer.text.trim().length > 0);
  if (hasDraft) return null;
  const question = comparing ? '这些测点在所选时段的变化是否同步？' : '这段时间的位移有什么变化？';
  return (
    <div className="aui-thread-welcome-root py-5">
      <Button
        type="button"
        variant="outline"
        disabled={isRunning}
        className="rounded-full font-normal"
        onClick={() => {
          const thread = aui.thread();
          if (thread.getState().isRunning) return;
          const runConfig = thread.composer().getState().runConfig;
          thread.append({
            role: 'user',
            content: [{ type: 'text', text: question }],
            runConfig,
          });
          clearAskTargets(aui);
        }}
      >
        {question}
      </Button>
    </div>
  );
}

function retryStationRequest(failures: number, error: Error) {
  if (error instanceof ApiRequestError && [400, 401, 403, 404, 422].includes(error.status)) {
    return false;
  }
  return failures === 0;
}

const VALID_COMPARISON_METRICS = new Set<ComparisonMetric>(['horizontal', 'n', 'e', 'u', 'fixed']);

function readComparisonUrl(stationUuid: string): { selected: string[]; metric: ComparisonMetric } {
  const params = new URL(window.location.href).searchParams;
  if (params.get('station') !== stationUuid) {
    return { selected: [], metric: 'horizontal' };
  }
  const rawCompare = params.get('compare') ?? '';
  const selected = [...new Set(rawCompare.split(',').map((item) => item.trim()).filter((id) => id && id !== stationUuid))].slice(0, 3);
  const rawMetric = params.get('metric') as ComparisonMetric | null;
  const metric = rawMetric && VALID_COMPARISON_METRICS.has(rawMetric) ? rawMetric : 'horizontal';
  return { selected, metric };
}

function writeComparisonUrl(stationUuid: string, selected: readonly string[], metric: ComparisonMetric): void {
  const url = new URL(window.location.href);
  if (url.searchParams.get('station') !== stationUuid) return;
  if (selected.length > 0) {
    url.searchParams.set('compare', selected.join(','));
    if (metric !== 'horizontal') {
      url.searchParams.set('metric', metric);
    } else {
      url.searchParams.delete('metric');
    }
  } else {
    url.searchParams.delete('compare');
    url.searchParams.delete('metric');
  }
  if (url.href !== window.location.href) {
    window.history.replaceState(null, '', url);
  }
}

export const StationPage: FC<{ stationUuid: string; active: boolean; onRunningChange: (running: boolean) => void }> = ({ stationUuid, active, onRunningChange }) => {
  const client = useLmaClient();
  const globalAui = useAui();
  const { goStations, openStation, returnFromStation, resultAnchor: recordAnchor, showStationResult: setRecordAnchor } = useNavigation();
  const { latest } = useInspection();
  const { refresh } = useSessions();
  const { pendingIds } = useSessionUndo();
  const records = useQuery({
    queryKey: ['station-records', stationUuid],
    queryFn: ({ signal }) => client.getStationRecords(stationUuid, signal),
  });
  const isSideBySide = useMediaQuery('(min-width: 1100px)');
  const queryClient = useQueryClient();
  const [timeWindow, updateTimeWindow] = useState<StationWindow>(() => storedWindow(stationUuid));
  const setTimeWindow = (next: StationWindow) => {
    updateTimeWindow(next);
    try {
      sessionStorage.setItem('lma-station-window:' + stationUuid, JSON.stringify(next));
    } catch {
    }
  };
  const [isEditingRange, setIsEditingRange] = useState(false);
  const initialComparison = useMemo(() => readComparisonUrl(stationUuid), [stationUuid]);
  const [selected, setSelected] = useState<string[]>(initialComparison.selected);
  const [metric, setMetric] = useState<ComparisonMetric>(initialComparison.metric);
  useEffect(() => {
    if (active) {
      writeComparisonUrl(stationUuid, selected, metric);
    }
  }, [active, stationUuid, selected, metric]);
  const [showLocationMap, setShowLocationMap] = useState(false);
  const timelineQuery = useQuery({
    queryKey: ['station-timeline', stationUuid, timeWindow],
    queryFn: ({ signal }) => client.getStationTimeline(stationUuid, timeWindow, signal),
    retry: retryStationRequest,
    placeholderData: keepPreviousData,
  });
  const timeline = timelineQuery.data ?? null;
  const rainfallQuery = useQuery({
    queryKey: ['station-rainfall', stationUuid, timeWindow],
    queryFn: ({ signal }) => client.getStationRainfall(stationUuid, timeWindow, signal),
    placeholderData: keepPreviousData,
    staleTime: 30 * 60 * 1000,
    retry: retryStationRequest,
  });
  const rainfall = rainfallQuery.data;
  const dailyRainfall = useMemo<DailyRainfall[]>(
    () => (rainfall?.daily ?? []).flatMap((day) => (day.value === null ? [] : [{ date: day.date, value: day.value, isForecast: false }])),
    [rainfall],
  );
  const isSwitchingWindow = timelineQuery.isPlaceholderData;
  const hasError = timelineQuery.isError;
  const missingStation = timelineQuery.error instanceof ApiRequestError && timelineQuery.error.status === 404;
  const [panel, setPanel] = useState<Panel>(() => new URL(window.location.href).searchParams.has('stationThread') ? 'chat' : 'data');
  const [chatMode, setChatMode] = useState<'split' | 'closed' | 'expanded'>(() => panel === 'chat' ? 'split' : 'closed');
  const chatRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const chatResize = usePanelResize({
    storageKey: 'lma-station-chat-width', defaultWidth: 416, minWidth: 320, maxWidth: 1000,
    side: 'right', panelRef: chatRef,
    availableWidth: () => (layoutRef.current?.clientWidth ?? window.innerWidth) - 360,
  });
  const investigationCompleted = () => {
    void queryClient.invalidateQueries({ queryKey: ['station-timeline', stationUuid] });
    refresh();
    void globalAui.threads().reload();

  };

  const directoryQuery = useQuery({ queryKey: ['stations'], queryFn: ({ signal }) => client.listStations(signal) });
  const directory = directoryQuery.data ?? [];
  const self = directory.find((station) => station.station_uuid === stationUuid);
  const sameGroupStations = useMemo(
    () => (self ? directory.filter((station) => station.group_name === self.group_name) : []),
    [directory, self],
  );
  const siblingOrder = sameGroupStations.length > 1 ? sameGroupStations : directory;
  const siblingIndex = siblingOrder.findIndex((station) => station.station_uuid === stationUuid);
  const prevSibling = siblingIndex > 0 ? siblingOrder[siblingIndex - 1] : undefined;
  const nextSibling = siblingIndex >= 0 && siblingIndex < siblingOrder.length - 1 ? siblingOrder[siblingIndex + 1] : undefined;
  const candidates = directory.filter((station) =>
    station.station_uuid !== stationUuid && station.station_type?.startsWith('移动站'));
  const statusByStation = useMemo(
    () => new Map((latest?.stations ?? []).map((item) => [item.station_uuid, item.screening])),
    [latest?.stations],
  );
  const chartColors = useChartColors();
  const comparisonPalette = [chartColors.primary, chartColors.north, chartColors.east, chartColors.up];
  const peerQueries = useQueries({
    queries: selected.map((id) => ({
      queryKey: ['station-timeline', id, timeWindow],
      queryFn: ({ signal }: { signal: AbortSignal }) => client.getStationTimeline(id, timeWindow, signal),
      retry: retryStationRequest,
      placeholderData: keepPreviousData,
    })),
  });
  const isPeersLoading = peerQueries.some((query) => query.isPending || query.isPlaceholderData);
  const failedPeers = selected.filter((_, index) => peerQueries[index]!.isError);
  const emptyPeers = selected.filter((_, index) => {
    const result = peerQueries[index]!;
    return !result.isPending && !result.isError && !result.data?.series;
  });
  const peerDataKey = peerQueries.map((query, index) => selected[index] + ':' + query.dataUpdatedAt + query.status).join();
  const loadedPeerSeries = useMemo(
    () => peerQueries.flatMap((query) => (query.data?.series ? [query.data.series] : [])),
    [peerDataKey],
  );
  const comparison = useMemo(() => {
    const data = timeline?.series;
    if (!data || isSwitchingWindow || selected.length === 0 || loadedPeerSeries.length === 0) return;
    return compareStations([data, ...loadedPeerSeries], metric);
  }, [timeline, isSwitchingWindow, selected, loadedPeerSeries, metric]);
  const missingFixedRefNames = useMemo(() => {
    if (metric !== 'fixed' || !timeline?.series || loadedPeerSeries.length === 0) return [];
    return [timeline.series, ...loadedPeerSeries]
      .filter((item) => {
        const ref = referenceOf(item);
        return ref.n === null || ref.e === null;
      })
      .map((item) => item.station_name);
  }, [metric, timeline?.series, loadedPeerSeries]);

  const inspection = latest?.stations.find((station) => station.station_uuid === stationUuid);
  const dateOf = (time: string) => chartClock(chartMillis(time)).slice(0, 10);
  const series = timeline?.series;
  const lastObservation = useMemo(() => {
    const points = series?.points;
    if (!points) return undefined;
    for (let i = points.length - 1; i >= 0; i -= 1) {
      const point = points[i]!;
      if (point.n !== null || point.e !== null || point.u !== null) return point.time;
    }
    return undefined;
  }, [series]);
  const inspectedObservation = inspection?.metrics.last_observed_at;
  const inspectedDate = inspectedObservation ? dateOf(inspectedObservation) : null;
  const viewedCurrentWindow = 'days' in timeWindow;
  const findings = useMemo(() => {
    if (!inspection || !series || isSwitchingWindow) return [];
    const start = chartMillis(series.begin_time);
    const end = chartMillis(series.end_time);
    return triggersOf(inspection.findings).filter((finding) => {
      if (finding.time) {
        const time = chartMillis(finding.time);
        return time >= start && time <= end;
      }
      return 'days' in timeWindow && timeWindow.days === 90 && finding.window === 'long';
    });
  }, [inspection, series, isSwitchingWindow, timeWindow]);
  const stationName = timeline?.station_name ?? inspection?.station_name;
  const groupName = timeline?.group_name ?? inspection?.group_name;

  const showChat = () => {
    setPanel('chat');
    setChatMode('split');
  };

  const hasCoordinates = self?.latitude != null && self?.longitude != null;
  const stationMapData = useMemo(() => {
    if (!self || self.latitude == null || self.longitude == null) return null;
    const north = inspection?.metrics?.net_change_mm?.n;
    const east = inspection?.metrics?.net_change_mm?.e;
    const hasHorizontal = typeof north === 'number' && typeof east === 'number';
    const status = inspection?.last_conclusion?.status ?? inspection?.screening ?? null;
    const primary: MapStation = {
      id: self.station_uuid,
      name: self.station_name,
      stationType: self.station_type,
      latitude: self.latitude,
      longitude: self.longitude,
      northMillimeters: hasHorizontal ? north : null,
      eastMillimeters: hasHorizontal ? east : null,
      period: '90 天水平变化',
      status: status ? investigationStatusLabel(status) : null,
      reason: inspection?.last_conclusion?.reason ?? null,
      colorToken: statusColorToken(status),
    };
    const references: ReferenceStation[] = sameGroupStations
      .filter((peer) => peer.station_uuid !== self.station_uuid && peer.latitude != null && peer.longitude != null)
      .map((peer) => ({
        id: peer.station_uuid,
        name: peer.station_name,
        stationType: peer.station_type,
        latitude: peer.latitude!,
        longitude: peer.longitude!,
      }));
    return { stations: [primary], references };
  }, [self, inspection, sameGroupStations]);

  const hasDisplacementSeries = !timeline || timeline.series !== null;
  const dataPanel = (conversationReady: boolean) => (
    <section aria-label="测点数据" className="h-full min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      <div className="station-data">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {(isSideBySide || !stationName) && <Button type="button" variant="ghost" size="icon" className="-ms-2 size-9 text-muted-foreground" aria-label="返回" onClick={returnFromStation}>
            <ArrowLeftIcon className="size-4" />
          </Button>}
          {(isSideBySide || !stationName) && <h1 className="min-w-0 text-2xl font-semibold tracking-tight wrap-anywhere">{stationName ?? '测点'}</h1>}
          {groupName && <span className="text-muted-foreground text-sm">{groupName}</span>}
          {viewedCurrentWindow && inspection && (
            <span className="bg-muted inline-flex min-h-7 items-center gap-2 rounded-full px-3 text-xs">
              <StatusDot status={inspection.screening} />{investigationStatusLabel(inspection.screening)}
            </span>
          )}
          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            {siblingOrder.length > 1 && (
              <div className="hidden items-center sm:flex">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground hover:text-foreground"
                  disabled={!prevSibling}
                  title={prevSibling ? `上一站：${prevSibling.station_name}` : '已是第一站'}
                  aria-label="上一站"
                  onClick={() => prevSibling && openStation(prevSibling.station_uuid)}
                >
                  <ChevronLeftIcon className="size-4" />
                </Button>
                <span className="px-1 text-xs text-muted-foreground tabular-nums">
                  {siblingIndex + 1}/{siblingOrder.length}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground hover:text-foreground"
                  disabled={!nextSibling}
                  title={nextSibling ? `下一站：${nextSibling.station_name}` : '已是最后一站'}
                  aria-label="下一站"
                  onClick={() => nextSibling && openStation(nextSibling.station_uuid)}
                >
                  <ChevronRightIcon className="size-4" />
                </Button>
              </div>
            )}
            {isSideBySide && chatMode === 'closed' && <Button variant="outline" size="sm" onClick={showChat}>AI 调查</Button>}
          </div>
        </div>
        {hasDisplacementSeries && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <Segmented
                label="时间范围"
                value={'days' in timeWindow && !isEditingRange ? String(timeWindow.days) : ''}
                options={WINDOW_OPTIONS}
                onValueChange={(value) => {
                  setIsEditingRange(false);
                  setTimeWindow({ days: Number(value) as TimelineDays });
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={isEditingRange}
                className={cn('px-2.5 font-normal', isEditingRange || 'begin' in timeWindow ? 'bg-muted' : 'text-muted-foreground')}
                onClick={() => setIsEditingRange((editing) => !editing)}
              >自定义</Button>
            </div>
            {self && candidates.length > 0 && (
              <ComparePicker station={self} options={candidates} selected={selected} statusByStation={statusByStation} onChange={setSelected} />
            )}
            {selected.length > 0 && (
              <Select value={metric} onValueChange={(value) => setMetric(value as ComparisonMetric)}>
                <SelectTrigger size="sm" aria-label="对比指标" className="h-8 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="horizontal">水平净位移</SelectItem>
                  <SelectItem value="n">北向变化</SelectItem>
                  <SelectItem value="e">东向变化</SelectItem>
                  <SelectItem value="u">垂直变化</SelectItem>
                  <SelectItem value="fixed">累计水平偏移</SelectItem>
                </SelectContent>
              </Select>
            )}
            {isPeersLoading && <Spinner aria-label="加载对比测点" />}
            {selected.length > 0 && <Button size="sm" variant="ghost" onClick={() => setSelected([])}>退出对比</Button>}
          </div>
        )}
        {hasDisplacementSeries && isEditingRange && (
          <CustomRangeForm
            initial={'begin' in timeWindow ? timeWindow : undefined}
            onApply={(range) => {
              setTimeWindow(range);
              setIsEditingRange(false);
            }}
            onCancel={() => setIsEditingRange(false)}
          />
        )}
        {viewedCurrentWindow && findings.some((finding) => !finding.time) && <FindingChips showAmount={false} findings={findings.filter((finding) => !finding.time)} className="mt-3" />}
        {viewedCurrentWindow && inspection && inspection.findings.length === 0 && inspection.reasons.length > 0 && (
          <p className="text-muted-foreground mt-2 text-sm wrap-anywhere">{inspection.reasons[0]}</p>
        )}

        <div className="mt-7 space-y-5">
          {'begin' in timeWindow && (
            <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm text-muted-foreground tabular-nums">
              <span>{timeWindow.begin === timeWindow.end ? timeWindow.begin : timeWindow.begin + ' 至 ' + timeWindow.end}</span>
              {!isSwitchingWindow && lastObservation && <span>最后观测 {formatChartTime(chartMillis(lastObservation))}</span>}
            </div>
          )}
          {missingStation && (
            <div role="alert" className="space-y-3">
              <p>找不到这个测点，请从测点列表重新选择。</p>
              <Button type="button" variant="outline" onClick={goStations}>查看测点列表</Button>
            </div>
          )}
          {hasError && !missingStation && (
            <p role="alert" className="text-muted-foreground text-sm">
              监测数据尚未载入。
              <Button type="button" variant="link" className="ms-1 h-auto p-0 align-baseline text-sm text-foreground underline" onClick={() => void timelineQuery.refetch()}>重试</Button>
            </p>
          )}
          {!timeline && !hasError && <Skeleton className="h-120 w-full" />}
          {timeline && !timeline.series && (
            <p className="text-muted-foreground text-sm">这个测点是基准站或中继站，没有位移序列。</p>
          )}
          {typeof timeline?.series?.quality?.coordinate_note === 'string' && (
            <p role="status" className="text-sm text-muted-foreground">{timeline.series.quality.coordinate_note}</p>
          )}
          {timeline?.series && !lastObservation && !timeline.series.quality?.coordinate_note && (
            <div className="text-muted-foreground text-sm">
              这段时间没有监测数据。
              {!isSwitchingWindow && inspectedDate && (viewedCurrentWindow || inspectedDate < timeWindow.begin || inspectedDate > timeWindow.end) && (
                <Button type="button" variant="link" className="h-auto px-1" onClick={() => setTimeWindow({ begin: inspectedDate, end: inspectedDate })}>
                  查看 {inspectedDate} 巡检观测
                </Button>
              )}
            </div>
          )}
          {timeline?.series && lastObservation && (
            <div
              aria-busy={isSwitchingWindow}
              className={cn('space-y-5 transition-opacity duration-200', isSwitchingWindow && 'opacity-50 delay-150')}
            >
              {'days' in timeWindow && (
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm text-muted-foreground tabular-nums">
                  <span>{seriesDateRange(timeline.series)}</span>
                  {lastObservation && <span>最后观测 {formatChartTime(chartMillis(lastObservation))}</span>}
                </div>
              )}
              {failedPeers.length > 0 && (
                <p role="alert" className="text-sm text-destructive">
                  {failedPeers.map((id) => candidates.find((item) => item.station_uuid === id)?.station_name).join('、')} 未能载入，{loadedPeerSeries.length > 0 ? '当前对比其余已载入测点。' : '当前仅显示本站。'}
                  <Button size="sm" variant="link" onClick={() => {
                    for (const query of peerQueries) {
                      if (query.isError) void query.refetch();
                    }
                  }}>重试</Button>
                </p>
              )}
              {emptyPeers.length > 0 && (
                <p role="status" className="text-sm text-muted-foreground">
                  {emptyPeers.map((id) => candidates.find((item) => item.station_uuid === id)?.station_name).join('、')} 在当前时段暂无可对比位移序列。
                </p>
              )}
              {comparison && !comparison.lines.length && (
                <p role="status" className="text-sm text-muted-foreground">
                  {comparison.times.length < 2
                    ? '共同有效观测不足两个时刻，当前仅显示本站。'
                    : `${missingFixedRefNames.length > 0 ? missingFixedRefNames.join('、') : '部分测点'} 缺少固定参考坐标，请切换为相对变化指标。`}
                </p>
              )}
              {comparison?.lines.length ? (
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground tabular-nums">共同观测 {comparison.times.length} 次 · {comparison.times[0]} 至 {comparison.times.at(-1)}</p>
                  <dl className="flex flex-wrap gap-x-8 gap-y-2.5">
                    {comparison.lines.map((line, index) => {
                      const latestValue = line.values.at(-1)!;
                      const formatted = metric === 'horizontal' || metric === 'fixed'
                        ? latestValue.toFixed(1)
                        : formatSigned(latestValue, 1);
                      return (
                        <div key={line.id}>
                          <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
                            <span
                              aria-hidden
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: comparisonPalette[index] ?? chartColors.peer }}
                            />
                            <span>{line.name}</span>
                          </dt>
                          <dd className="mt-0.5 text-xl font-medium tabular-nums">
                            {formatted} <span className="text-sm font-normal text-muted-foreground">mm</span>
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>
              ) : <WindowMetrics data={timeline.series} />}
              <DisplacementChart
                stationName={timeline.station_name}
                data={timeline.series}
                rainfall={dailyRainfall}
                rainEvents={rainfall?.events}
                rainfallDaily={rainfall?.daily}
                rainThresholdMm={rainfall?.threshold_mm}
                comparison={comparison}
                findings={findings}
                onAsk={showChat}
                disabled={!conversationReady || isSwitchingWindow}
              />
              {rainfallQuery.isError && (
                <p className="text-muted-foreground text-sm">
                  降雨资料暂不可用。
                  <Button type="button" variant="link" className="ms-1 h-auto p-0 align-baseline text-sm text-foreground underline" onClick={() => void rainfallQuery.refetch()}>重试</Button>
                </p>
              )}
            </div>
          )}
        </div>

        {hasCoordinates && stationMapData && active && (
          <Collapsible open={showLocationMap} onOpenChange={setShowLocationMap} className="mt-7 rounded-lg bg-muted/40">
            <CollapsibleTrigger className="group/map flex min-h-10 w-full items-center gap-2 px-3 text-start text-sm font-medium text-foreground/90 transition hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
              <MapPinIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="shrink-0">位置与同组分布</span>
              <span className="min-w-0 truncate text-xs font-normal text-muted-foreground tabular-nums">
                {self!.latitude!.toFixed(4)}, {self!.longitude!.toFixed(4)}
              </span>
              <ChevronDownIcon className="ms-auto size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=closed]/map:-rotate-90" aria-hidden />
            </CollapsibleTrigger>
            <CollapsibleContent className="border-t border-border/60">
              {showLocationMap && (
                <ErrorBoundary fallbackTitle="地图渲染异常">
                  <Suspense fallback={<Skeleton className="h-72 w-full rounded-none" />}>
                    <StationMap
                      stations={stationMapData.stations}
                      references={stationMapData.references}
                      onSelect={openStation}
                      selectLabel="打开测点 →"
                      framed={false}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
            </CollapsibleContent>
          </Collapsible>
        )}

        {records.isError && <Button variant="ghost" onClick={() => void records.refetch()}>重新载入调查记录</Button>}
        {records.data && (
          <div className="mt-9">
            <h2 className="mb-2 text-sm font-medium">调查记录</h2>
            <StationRecords records={records.data.filter((record) => !pendingIds.has(record.session_id))} anchorId={recordAnchor} onOpened={(anchorId) => {
              setRecordAnchor(anchorId);
              showChat();
            }} />
          </div>
        )}
      </div>
    </section>
  );

  const chatPanel = (
    <aside aria-label="AI 调查" className="h-full min-w-0">
      <Thread
        autoFocus={false}
        resultAnchor={recordAnchor}
        placeholder={stationName ? `问问 ${stationName}…` : undefined}
        welcome={series?.points.length ? <StationAsk comparing={Boolean(comparison?.lines.length)} /> : (
          timeline && !timeline.series ? (
            <div className="aui-thread-welcome-root py-5">
              <p className="text-sm leading-relaxed text-muted-foreground">
                该测点为基准站或中继站，无移动站位移序列；可直接询问站点概况或同组移动站情况。
              </p>
            </div>
          ) : null
        )}
      />
    </aside>
  );

  if (!stationName) {
    return dataPanel(false);
  }
  return (
    <StationConversation stationUuid={stationUuid} stationName={stationName} onComplete={investigationCompleted} active={active} onRunningChange={onRunningChange}>
        <StationWindowContext data={series} comparison={comparison}
          enabled={!recordAnchor && !isSwitchingWindow && !isPeersLoading && (isSideBySide ? chatMode !== 'closed' : panel === 'chat')} />
        <div className="flex h-full min-h-0 flex-col">
          {!isSideBySide && <div className="flex shrink-0 items-center gap-1 border-b px-3 py-1.5">
            <Button type="button" variant="ghost" size="icon" aria-label="返回" onClick={returnFromStation}><ArrowLeftIcon className="size-4" /></Button>
            {panel === 'chat' ? <StationInvestigationTitle /> : <h1 className="me-auto min-w-0 truncate text-sm font-medium">{stationName}</h1>}
            {panel === 'chat' && <NewStationInvestigationButton onStarted={() => setRecordAnchor(undefined)} />}
            <Segmented
              label="测点页内容"
              value={panel}
              options={[{ value: 'data', label: '数据' }, { value: 'chat', label: 'AI 调查' }]}
              onValueChange={(value) => {
                const next = value as Panel;
                setPanel(next);
                if (next === 'chat' && chatMode === 'closed') {
                  setChatMode('split');
                }
              }}
            />
          </div>}
          <div ref={layoutRef} className="flex min-h-0 flex-1">
            <div
              inert={isSideBySide && chatMode === 'expanded'}
              aria-hidden={isSideBySide && chatMode === 'expanded' ? true : undefined}
              className={cn('h-full min-w-0 flex-1 overflow-hidden', !isSideBySide && panel !== 'data' && 'hidden')}
            >
              {dataPanel(true)}
            </div>
            <div ref={chatRef} id={`station-chat-${stationUuid}`} style={isSideBySide ? chatResize.style : undefined}
              data-mode={isSideBySide ? chatMode : undefined}
              inert={isSideBySide && chatMode === 'closed'}
              aria-hidden={isSideBySide && chatMode === 'closed' ? true : undefined}
              className={cn('relative flex h-full min-w-0 flex-col', isSideBySide ? 'station-chat-panel' : 'flex-1', !isSideBySide && panel !== 'chat' && 'hidden')}>
              {isSideBySide && <StationChatActions
                stationName={stationName}
                expanded={chatMode === 'expanded'}
                onBack={returnFromStation}
                onExpand={() => setChatMode(chatMode === 'expanded' ? 'split' : 'expanded')}
                onClose={() => setChatMode('closed')}
                onNewInvestigation={() => setRecordAnchor(undefined)}
              />}
              {isSideBySide && chatMode === 'split' && <PanelResizeHandle label="调整数据与调查宽度" panelId={`station-chat-${stationUuid}`} edge="left" {...chatResize.handleProps} />}
              <div className="min-h-0 flex-1">{chatPanel}</div>
            </div>
          </div>
        </div>
    </StationConversation>
  );
};
