import { useQueryClient } from '@tanstack/react-query';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ChevronDown, Download } from 'lucide-react';
import { ReviewFigures } from '../monitoring/ReviewFigures';
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LmaClientContext } from '@/app/providers/LmaClientContext';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import type { InspectionReport } from '@/types/envelope';
import { downloadReport } from '../monitoring/download-report';

type Row = InspectionReport['rows'][number];
const FORMATS = [
  { format: 'pdf', label: '简版 PDF' },
  { format: 'illustrated', label: '含附图 PDF' },
  { format: 'markdown', label: 'Markdown' },
] as const;
type Format = typeof FORMATS[number]['format'];

function stationNotes(row: Row, detailed: boolean) {
  const notes: string[] = [];
  if (row.triggers.length) {
    notes.push(row.triggers.map((item) => item.text).join('；'));
  }
  if (row.vision?.summary) {
    notes.push('曲线初判　' + row.vision.summary);
  } else if (row.vision?.status === 'error' || row.vision?.status === 'unavailable') {
    notes.push('未取得视觉初判。');
  }
  if (row.navr) {
    const periods = row.navr.intervals.join('、');
    if (row.navr.state !== 'insufficient') {
      notes.push('长期活动区间　' + (periods || '未检出'));
    }
    notes.push(...row.navr.limitations);
  }
  const spikes = row.quality.filter((item) => item.kind === 'spike');
  const compact = !detailed && spikes.length > 1;
  const quality = row.quality.filter((item) => !compact || item.kind !== 'spike').map((item) => item.text);
  if (compact) {
    quality.push(spikes.length + ' 项瞬时跳点，随后恢复');
  }
  if (quality.length) notes.push('观测质量　' + quality.join('；'));
  return [...new Set([...notes, ...(row.context_notes ?? [])])];
}

function cutoffText(report: InspectionReport) {
  if (report.cutoff) {
    return '巡检截止　' + report.cutoff.replace('T', ' ') + '（北京时间）';
  }
  if (report.finished_at) {
    const finished = new Date(report.finished_at).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
    return '巡检完成　' + finished + '（北京时间）　未记录数据截止时间';
  }
  return '未记录数据截止时间';
}

function overview(report: InspectionReport) {
  const counts = new Map<string, number>();
  for (const row of report.rows) {
    counts.set(row.screening, (counts.get(row.screening) ?? 0) + 1);
  }
  const statuses = Array.from(counts, ([label, count]) => count + ' 个' + label);
  return [report.label, report.total + ' 个测点', ...statuses].join('　');
}

function reportSections(report: InspectionReport, detailed: boolean) {
  const groups = new Map<string, Row[]>();
  for (const row of report.rows) {
    const title = row.screening === '建议调查' ? '优先复核' : row.screening;
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title)!.push(row);
  }
  return Array.from(groups, ([title, rows]) => {
    const entries = [];
    const shared = new Map<string, string[]>();
    for (const row of rows) {
      const notes = stationNotes(row, detailed);
      const group = row.group_name !== report.label ? row.group_name : '';
      const names = [row.station_name];
      const change = row.change ? '90 天净变化最大分量　' + row.change.axis + ' ' + row.change.millimeters + ' mm' : '';
      // 仅合并同组、同一状态、原因完全一致且无独立判读的缺数据测点。
      if (['数据不足', '暂无法分析'].includes(row.screening) && !change && !row.triggers.length
        && !row.navr && !row.vision?.summary && !row.context_notes?.length && row.quality.length) {
        const key = JSON.stringify([group, notes]);
        const prior = shared.get(key);
        if (prior) {
          prior.push(row.station_name);
          continue;
        }
        shared.set(key, names);
      }
      entries.push({ names, group, change, notes });
    }
    return { title, entries };
  });
}

export function inspectionMarkdown(report: InspectionReport) {
  const lines = ['# 监测巡检报告', overview(report), cutoffText(report)];
  for (const { title, entries } of reportSections(report, false)) {
    lines.push('## ' + title);
    for (const { names, group, change, notes } of entries) {
      const label = [names.join('、'), group, change].filter(Boolean).join(' · ');
      lines.push('### ' + label, ...notes);
    }
  }
  return lines.map((line) => line.replaceAll('<', '&lt;').replaceAll('![', '\\![')).join('\n\n');
}

function BatchContents({ report, illustrated }: { report: InspectionReport; illustrated: boolean }) {
  const figures = illustrated ? report.rows.filter(
    (row) => row.navr?.images.length || (row.screening === '建议调查' && row.vision?.image),
  ) : [];
  return (
    <>
      <header>
        <h1>监测巡检报告</h1>
        <p>{overview(report)}</p>
        <p className="print-muted">{cutoffText(report)}</p>
      </header>
      {reportSections(report, illustrated).map(({ title, entries }) => (
        <section className="print-batch" key={title}>
          {entries.map(({ names, group, change, notes }, index) => (
            <div data-keep-together key={index}>
              {index === 0 && <h2>{title}</h2>}
              <div className="print-batch-row">
                <div>
                  <b>{names.join('、')}　<span className="print-muted">{group}</span></b>
                  {change && <span>{change}</span>}
                </div>
                {notes.map((note) => <p key={note}>{note}</p>)}
              </div>
            </div>
          ))}
        </section>
      ))}
      {figures.map((row, index) => (
        <section key={index}>
          {row.screening === '建议调查' && row.vision?.image && (
            <figure>
              <img src={row.vision.image} alt="位移曲线" />
              <figcaption>{row.group_name}　{row.station_name}　巡检时的位移曲线</figcaption>
            </figure>
          )}
          {row.navr && <ReviewFigures review={row.navr} print />}
        </section>
      ))}
    </>
  );
}

export function InspectionDownloads({ id }: { id: string }) {
  const client = useContext(LmaClientContext);
  const [report, setReport] = useState<InspectionReport>();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<Format>();
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function download(format: Format) {
    if (!client || busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(format);
    setFailed(false);
    try {
      const withImages = format === 'illustrated';
      const batch = await queryClient.fetchQuery({
        queryKey: ['inspection-report', id, withImages],
        queryFn: ({ signal }) => client.inspectionReport(id, withImages, signal),
        staleTime: 60_000,
        gcTime: 60_000,
      });
      if (controller.signal.aborted) return;
      if (format !== 'markdown') {
        setReport(batch);
        return;
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([inspectionMarkdown(batch)], { type: 'text/markdown;charset=utf-8' }));
      link.download = '监测巡检报告.md';
      link.click();
      URL.revokeObjectURL(link.href);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    }
    setBusy(undefined);
  }

  useEffect(() => {
    if (!ref.current || !report) return;
    const controller = new AbortController();
    const filename = busy === 'illustrated' ? '监测巡检报告（含附图）.pdf' : '监测巡检报告.pdf';
    void downloadReport(ref.current, controller.signal, filename).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) {
        setBusy(undefined);
        setReport(undefined);
      }
    });
    return () => controller.abort();
  }, [report, busy]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="sm" disabled={!!busy} aria-busy={!!busy}>
            {busy ? <Spinner aria-hidden /> : <Download aria-hidden />}
            {busy ? '正在导出' : '导出巡检报告'}
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {FORMATS.map(({ format, label }) => (
            <DropdownMenuItem key={format} onSelect={() => void download(format)}>
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {failed && <span role="alert" className="text-sm text-destructive">报告未能导出，请重试。</span>}
      {report && createPortal(
        <div className="print-report" aria-hidden>
          <article ref={ref} className="print-report-body">
            <BatchContents report={report} illustrated={busy === 'illustrated'} />
          </article>
        </div>, document.body,
      )}
    </div>
  );
}
