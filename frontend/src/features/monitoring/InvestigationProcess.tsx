import { useContext, useEffect, useMemo, useState, type FC } from 'react';
import { ModelRetryContext } from '@/app/providers/AssistantProvider';
import { ActionBarPrimitive, useAuiState, type AssistantState } from '@assistant-ui/react';
import { AlertCircleIcon, CheckIcon, ChevronRightIcon, Loader2Icon, MinusIcon, RefreshCwIcon } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Button } from '@/components/ui/button';
import { EASE_IN, EASE_OUT } from '@/components/ui/motion-primitives';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { cn } from 'cn';
import type { ToolArtifactEnvelope } from '@/types/envelope';
import { ComputationResultView } from './tools/ComputationResultView';
import { EmptyResultView } from './tools/EmptyResultView';
import { StationResultView } from './tools/StationResultView';
import { WeatherResultView } from './tools/WeatherResultView';
import {
  buildSteps,
  collectStations,
  findConclusions,
  splitAnswerParts,
  type InvestigationStep,
  type StationEvidence,
  type StepState,
} from './investigation';
import { ConclusionStatusStrip } from './InvestigationReport';
import { useStationInspector } from './StationInspectorContext';
import { displacementOf, seriesDuration, seriesLabel } from './timeline';

const MAX_VISIBLE_STATIONS = 6;
const SPARKLINE_WIDTH = 40;
const SPARKLINE_HEIGHT = 14;

const isMessageRunning = (state: AssistantState) => state.message.status?.type === 'running';

const LEAVE_HINT_AFTER_SECONDS = 30;

const runStartTimes = new Map<string, number>();

const RunElapsed: FC<{ messageId: string }> = ({ messageId }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  let startedAt = runStartTimes.get(messageId);
  if (startedAt === undefined) {
    startedAt = Date.now();
    runStartTimes.set(messageId, startedAt);
  }
  const seconds = Math.floor((now - startedAt) / 1000);
  if (seconds < 1) {
    return null;
  }
  return (
    <span className="shrink-0 text-muted-foreground tabular-nums">
      {seconds} 秒
      {seconds >= LEAVE_HINT_AFTER_SECONDS && (
        <span className="animate-in fade-in duration-300"> · 可先离开，调查会继续</span>
      )}
    </span>
  );
};

export const StationSparkline: FC<{ station: StationEvidence }> = ({ station }) => {
  const longest = [...station.series].sort((a, b) => seriesDuration(b.data) - seriesDuration(a.data))[0];
  const values = useMemo(
    () => (longest ? displacementOf(longest.data).map((point) => point.h) : []),
    [longest],
  );
  return <Sparkline values={values} />;
};

export const Sparkline: FC<{ values: readonly (number | null)[] }> = ({ values }) => {
  const validValues = values.filter((value): value is number => value !== null);
  if (validValues.length < 2) return null;

  const max = Math.max(...validValues);
  const min = Math.min(...validValues);
  const span = max - min || 1;
  let startsSegment = true;
  const coordinates = values.map((value, index) => {
    if (value === null) {
      startsSegment = true;
      return '';
    }
    const x = (index / (values.length - 1)) * SPARKLINE_WIDTH;
    const y = SPARKLINE_HEIGHT - 1 - ((value - min) / span) * (SPARKLINE_HEIGHT - 2);
    const command = startsSegment ? 'M' : 'L';
    startsSegment = false;
    return `${command}${x.toFixed(1)},${y.toFixed(1)}`;
  });

  return (
    <svg
      width={SPARKLINE_WIDTH}
      height={SPARKLINE_HEIGHT}
      viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
      className="shrink-0 text-muted-foreground"
      aria-hidden
    >
      <path d={coordinates.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
};

const StepIcon: FC<{ state: StepState }> = ({ state }) => {
  switch (state) {
    case 'running':
      return <Loader2Icon className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />;
    case 'failed':
      return <AlertCircleIcon className="size-3.5 shrink-0 text-destructive" aria-hidden />;
    case 'cancelled':
      return <MinusIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case 'complete':
      return <CheckIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  }
};

export const InlineEvidenceResult: FC<{ envelope: ToolArtifactEnvelope | undefined }> = ({ envelope }) => {
  if (envelope?.kind === 'station_list') {
    return <StationResultView data={envelope.data} />;
  }
  if (envelope?.kind === 'weather') {
    return <WeatherResultView data={envelope.data} />;
  }
  if (envelope?.kind === 'computation') {
    return <ComputationResultView data={envelope.data} />;
  }
  return null;
};

const StepText: FC<{ step: InvestigationStep }> = ({ step }) => (
  <>
    <StepIcon state={step.state} />
    <span className="min-w-0 shrink-0">{step.label}</span>
    {step.detail && <span className="min-w-0 truncate text-muted-foreground">{step.detail}</span>}
    {step.summary && (
      <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">{step.summary}</span>
    )}
  </>
);

const STEP_ROW_CLASS = 'flex min-h-8 w-full items-center gap-2 rounded-md px-1.5 text-start text-sm';
const STEP_ACTION_CLASS = cn(STEP_ROW_CLASS, 'transition-colors hover:bg-muted active:bg-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring');

const StepRow: FC<{ step: InvestigationStep; onOpenStation: (name: string) => void }> = ({
  step,
  onOpenStation,
}) => {
  const stationId = step.stationId;
  if (stationId) {
    return (
      <button type="button" className={STEP_ACTION_CLASS} onClick={() => onOpenStation(stationId)}>
        <StepText step={step} />
      </button>
    );
  }
  if (step.inlineEnvelope) {
    return (
      <Collapsible>
        <CollapsibleTrigger className={cn(STEP_ACTION_CLASS, 'group/step')}>
          <StepText step={step} />
          <ChevronRightIcon className="ms-auto size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/step:rotate-90" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent className="py-2 ps-7">
          <InlineEvidenceResult envelope={step.inlineEnvelope} />
        </CollapsibleContent>
      </Collapsible>
    );
  }
  return (
    <div className={STEP_ROW_CLASS}>
      <StepText step={step} />
      {step.notice && <EmptyResultView>{step.notice}</EmptyResultView>}
    </div>
  );
};

const headlineOf = (steps: readonly InvestigationStep[], stationCount: number, isRunning: boolean) => {
  const finishedCount = steps.filter((step) => step.state === 'complete').length;
  if (isRunning) {
    const running = steps.filter((step) => step.state === 'running');
    const current = running.at(-1);
    const activeLabel = current
      ? (current.detail ? `${current.label} · ${current.detail}` : current.label)
      : '正在综合分析证据…';
    const progress = finishedCount > 0 ? ` · 已完成 ${finishedCount} 项` : '';
    return `${activeLabel}${progress}`;
  }
  if (steps.some((step) => step.state === 'cancelled')) {
    return `已停止 · 完成 ${finishedCount} 项查询`;
  }
  if (steps.some((step) => step.state === 'failed')) {
    return `查询记录 · ${finishedCount} 项已获取`;
  }
  if (steps.some((step) => step.envelope?.kind === 'gnss_series' && step.envelope.data.comparisons?.common_period)) {
    return `多测点对比 · ${finishedCount} 项查询`;
  }
  return stationCount > 0
    ? `已调查 ${stationCount} 个测点 · ${steps.length} 项查询`
    : `已完成 ${steps.length} 项查询`;
};

const LiveObservationPill: FC<{ steps: InvestigationStep[]; messageId: string }> = ({ steps, messageId }) => {
  const { openEvidence } = useStationInspector();
  const step = steps.find(
    (item) => item.state === 'complete' && item.stationId && item.envelope?.kind === 'gnss_series' && item.envelope.data.points.length > 0,
  );
  if (!step || step.envelope?.kind !== 'gnss_series') return null;
  const { data } = step.envelope;
  return (
    <button
      type="button"
      onClick={() => openEvidence({ messageId, stationId: step.stationId, toolCallId: step.toolCallId })}
      className="flex min-h-9 w-full items-center gap-2 rounded-lg bg-muted/50 px-3 py-1.5 text-start text-xs transition-colors hover:bg-muted active:bg-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="font-medium text-foreground">{data.station_name}</span>
      <span className="min-w-0 truncate text-muted-foreground tabular-nums">{seriesLabel(data)}</span>
      {step.summary && <span className="ms-auto shrink-0 font-medium text-foreground/85 tabular-nums">{step.summary}</span>}
      <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
};

export const InvestigationProcess: FC = () => {
  const messageId = useAuiState((state) => state.message.id);
  const parts = useAuiState((state) => state.message.parts);
  const isRunning = useAuiState(isMessageRunning);
  const reconnecting = useContext(ModelRetryContext);
  const { selection, openStation, closeInspector } = useStationInspector();
  const [isExpanded, setIsExpanded] = useState(false);
  const [showFailures, setShowFailures] = useState(true);

  const stations = useMemo(() => collectStations(parts), [parts]);
  const conclusions = useMemo(() => findConclusions(parts), [parts]);
  const steps = useMemo(() => buildSteps(parts, stations), [parts, stations]);
  const { narrationNotes, firstAnswerTextIndex } = useMemo(() => splitAnswerParts(parts, isRunning), [parts, isRunning]);
  const failures = steps.filter((step) => step.state === 'failed' && step.envelope?.error);

  if (steps.length === 0) return null;

  const toggleStation = (stationId: string) => {
    if (selection?.messageId === messageId && selection.stationId === stationId) {
      closeInspector();
      return;
    }
    openStation({ messageId, stationId });
  };
  let headlineState: StepState = 'complete';
  if (isRunning) {
    headlineState = 'running';
  } else if (steps.some((step) => step.state === 'cancelled')) {
    headlineState = 'cancelled';
  } else if (steps.some((step) => step.state === 'failed')) {
    headlineState = 'failed';
  }

  const hasAnswerBelow = !isRunning && firstAnswerTextIndex >= 0;

  return (
    <div
      data-slot="investigation"
      className={cn(
        'investigation-process mb-3 flex flex-col gap-1.5 sm:gap-2',
        hasAnswerBelow && 'mb-4 border-b border-border/50 pb-0.5 sm:pb-2.5',
      )}
    >
      <Collapsible open={isExpanded} onOpenChange={setIsExpanded}>
        <CollapsibleTrigger className="group/process flex min-h-9 max-w-full items-center gap-2 rounded-lg px-1 text-start text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <StepIcon state={headlineState} />
          <span className={cn('min-w-0 truncate', isRunning && 'text-shimmer')} role={isRunning ? 'status' : undefined}>
            {isRunning && reconnecting ? '正在重新连接…' : headlineOf(steps, stations.length, isRunning)}
          </span>
          {isRunning && <RunElapsed messageId={messageId} />}
          <ChevronRightIcon className="size-3.5 shrink-0 transition-transform duration-200 group-data-[state=open]/process:rotate-90" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="-ms-1.5 flex flex-col py-1">
            {steps.map((step) => (
              <StepRow key={step.toolCallId} step={step} onOpenStation={toggleStation} />
            ))}
            {narrationNotes.length > 0 && (
              <div className="mt-1.5 space-y-1 border-t pt-2 ps-6 pe-2 text-xs leading-relaxed text-muted-foreground">
                {narrationNotes.map((note, index) => (
                  <p key={index} className="wrap-break-word">{note}</p>
                ))}
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
      <AnimatePresence initial={false}>
        {isRunning && firstAnswerTextIndex < 0 && !isExpanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto', transition: EASE_OUT }}
            exit={{ opacity: 0, height: 0, transition: EASE_IN }}
            className="overflow-hidden"
          >
            <LiveObservationPill steps={steps} messageId={messageId} />
          </motion.div>
        )}
      </AnimatePresence>

      {failures.length > 0 && (
        <Collapsible open={showFailures} onOpenChange={setShowFailures}>
          <CollapsibleTrigger className="group/failures flex min-h-9 items-center gap-2 text-start text-sm text-muted-foreground">
            {failures.length} 项查询未完成
            <ChevronRightIcon className="size-3.5 transition-transform duration-200 group-data-[state=open]/failures:rotate-90" aria-hidden />
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-1.5 text-sm text-muted-foreground">
            {failures.map((step) => {
              const message = step.envelope!.error!.message;
              const subject = step.detail ? `${step.label} · ${step.detail}` : step.label;
              return (
                <p key={step.toolCallId} className="leading-relaxed wrap-break-word">
                  <span className="text-foreground">{subject}</span>：{message}
                </p>
              );
            })}
            {!isRunning && (
              <ActionBarPrimitive.Reload asChild>
                <Button type="button" variant="outline" size="sm">
                  <RefreshCwIcon aria-hidden />重新生成
                </Button>
              </ActionBarPrimitive.Reload>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}

      {!isRunning && conclusions && (
        <div className="animate-in fade-in duration-200">
          <ConclusionStatusStrip conclusions={conclusions} />
        </div>
      )}
      {!isRunning && !conclusions && stations.length > 0 && (
        <div className="animate-in fade-in flex flex-wrap items-center gap-1.5 duration-200">
          {stations.slice(0, MAX_VISIBLE_STATIONS).map((station) => {
            const isSelected = selection?.messageId === messageId && selection.stationId === station.id;
            return (
              <button
                key={station.id}
                type="button"
                aria-label={`查看 ${station.name} 的依据`}
                aria-pressed={isSelected}
                onClick={() => toggleStation(station.id)}
                className={cn(
                  'flex min-h-9 max-w-full items-center gap-2 rounded-full border px-3 text-sm transition hover:bg-muted active:scale-98 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isSelected && 'border-foreground/40 bg-muted',
                )}
              >
                <span className="min-w-0 truncate">{station.name}</span>
                <StationSparkline station={station} />
              </button>
            );
          })}
          {stations.length > MAX_VISIBLE_STATIONS && (
            <button
              type="button"
              onClick={() => setIsExpanded(true)}
              className="flex min-h-9 items-center rounded-full px-2 text-sm text-muted-foreground transition hover:text-foreground active:scale-98 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              另外 {stations.length - MAX_VISIBLE_STATIONS} 个
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export const InvestigationIndicator: FC = () => {
  const reconnecting = useContext(ModelRetryContext);
  const messageId = useAuiState((state) => state.message.id);
  const hasToolCall = useAuiState((state) => state.message.parts.some((part) => part.type === 'tool-call'));
  if (hasToolCall) return null;
  return (
    <span className="flex items-center gap-2 text-sm">
      <span role="status" className="text-shimmer">{reconnecting ? '正在重新连接…' : '正在分析问题…'}</span>
      <RunElapsed messageId={messageId} />
    </span>
  );
};
