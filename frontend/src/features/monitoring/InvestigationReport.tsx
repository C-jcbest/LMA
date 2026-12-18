import { lazy, Suspense, useCallback, useMemo, useState, type FC } from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';
import { CheckIcon, ChevronRightIcon, CopyIcon, DownloadIcon, FileTextIcon, Loader2Icon } from 'lucide-react';
import { TooltipIconButton } from '@/components/tooltip-icon-button';
import { MorphIcon } from '@/components/ui/motion-primitives';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from 'cn';
import type { ConclusionsArtifactData } from '@/types/envelope';
import {
  investigationReport,
  collectStations,
  findConclusions,
  investigationStatusLabel,
  STATUS_PRIORITY,
} from './investigation';
import { exportReport } from './report-content';
import { useStationInspector } from './StationInspectorContext';
import { StatusDot } from './status';

const PrintReport = lazy(() => import('./PrintReport').then((module) => ({ default: module.PrintReport })));

const orderedStations = (conclusions: ConclusionsArtifactData) =>
  [...conclusions.stations].sort((a, b) => STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status]);

const sanitizeFilename = (name: string) =>
  name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

export const ConclusionStatusStrip: FC<{ conclusions: ConclusionsArtifactData }> = ({ conclusions }) => {
  const messageId = useAuiState((state) => state.message.id);
  const parts = useAuiState((state) => state.message.parts);
  const { selection, openStation, closeInspector } = useStationInspector();
  const stationIds = useMemo(() => new Set(collectStations(parts).map((station) => station.id)), [parts]);

  return (
    <ul aria-label="测点状态" className="flex flex-wrap gap-1.5">
      {orderedStations(conclusions).map((item) => {
        const label = `${item.station_name} ${investigationStatusLabel(item.status)}`;
        const content = (
          <>
            <StatusDot status={item.status} />
            <span className="min-w-0 truncate font-medium">{item.station_name}</span>
            <span className="text-muted-foreground shrink-0">{investigationStatusLabel(item.status)}</span>
          </>
        );
        if (!stationIds.has(item.station_uuid)) {
          return (
            <li
              key={item.station_uuid}
              title={item.reason}
              className="flex min-h-8 max-w-full items-center gap-2 rounded-full bg-muted/60 px-3 text-sm"
            >
              {content}
            </li>
          );
        }
        const isSelected = selection?.messageId === messageId && selection.stationId === item.station_uuid;
        return (
          <li key={item.station_uuid} className="max-w-full">
            <button
              type="button"
              title={item.reason}
              aria-label={`查看 ${label} 的依据`}
              aria-pressed={isSelected}
              onClick={() => (isSelected ? closeInspector() : openStation({ messageId, stationId: item.station_uuid }))}
              className={cn(
                'flex min-h-8 max-w-full items-center gap-1.5 rounded-full border bg-background px-3 text-sm transition hover:bg-muted active:scale-98 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                isSelected && 'border-foreground/40 bg-muted',
              )}
            >
              {content}
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
};

export const ConclusionsFallback: FC = () => {
  const parts = useAuiState((state) => state.message.parts);
  const conclusions = useMemo(() => findConclusions(parts), [parts]);
  const hasText = parts.some((part) => part.type === 'text' && part.text.trim());
  if (!conclusions || hasText) return null;

  return (
    <section data-slot="conclusions-fallback" aria-label="测点结论">
      <ul className="ms-5 list-disc space-y-1.5 leading-7 marker:text-muted-foreground">
        {orderedStations(conclusions).map((item) => (
          <li key={item.station_uuid} className="wrap-anywhere">
            {item.station_name}（{investigationStatusLabel(item.status)}）：{item.reason}
          </li>
        ))}
      </ul>
    </section>
  );
};

export const AnswerActions: FC = () => {
  const aui = useAui();
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const [report, setReport] = useState<ReturnType<typeof exportReport>>();
  const [exportFailed, setExportFailed] = useState(false);

  function collectAnswer() {
    const { id, parts } = aui.message().getState();
    const messages = aui.thread().getState().messages;
    const index = messages.findIndex((item) => item.id === id);
    const previous = messages.slice(0, Math.max(0, index));
    const history = previous.filter((m) => m.role === 'assistant').map((m) => [...m.content]);
    const question = previous.reverse().find((m) => m.role === 'user')?.content
      .flatMap((item) => item.type === 'text' ? [item.text] : []).join(' ').trim();
    return { answer: investigationReport(parts, history), question };
  }

  function buildReport() {
    const { answer, question } = collectAnswer();
    return exportReport(answer, question);
  }

  const finishPrinting = useCallback((error = false) => {
    setReport(undefined);
    setExportFailed(error);
  }, []);

  const download = () => {
    const threads = aui.threads().getState();
    const threadTitle = threads.threadItems.find((item) => item.id === threads.mainThreadId)?.title;
    const filename = sanitizeFilename(threadTitle && threadTitle !== '新会话' ? threadTitle : '') || '调查回答';
    const url = URL.createObjectURL(new Blob([buildReport().markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${filename}.md`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <TooltipIconButton tooltip={isCopied ? '已复制' : '复制'} onClick={() => copyToClipboard(collectAnswer().answer.markdown)}>
        <MorphIcon activeKey={isCopied ? 'copied' : 'copy'}>
          {isCopied ? <CheckIcon /> : <CopyIcon />}
        </MorphIcon>
      </TooltipIconButton>
      <TooltipIconButton tooltip="导出为 Markdown" onClick={download}>
        <DownloadIcon />
      </TooltipIconButton>
      <TooltipIconButton
        tooltip={report ? '正在生成 PDF…' : '导出调查 PDF'}
        disabled={!!report}
        onClick={() => {
          setExportFailed(false);
          setReport(buildReport());
        }}
      >
        {report ? <Loader2Icon className="animate-spin" /> : <FileTextIcon />}
      </TooltipIconButton>
      {report && <span role="status" className="text-xs text-muted-foreground">正在生成 PDF…</span>}
      {exportFailed && <span role="alert" className="text-xs text-destructive">PDF 未能导出，请重试</span>}
      {report && (
        <Suspense fallback={null}>
          <PrintReport report={report} onDone={finishPrinting} />
        </Suspense>
      )}
    </>
  );
};
