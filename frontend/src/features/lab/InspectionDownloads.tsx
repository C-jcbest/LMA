import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LmaClientContext } from '@/app/providers/LmaClientContext';
import { Button } from '@/components/ui/button';
import type { InspectionReport } from '@/types/envelope';
import { downloadReport } from '../monitoring/download-report';

function stationNotes(row: InspectionReport['rows'][number]) {
  const notes = row.triggers.map((item) => item.text);
  if (row.quality.length) {
    notes.push('观测质量　' + row.quality.map((item) => item.text).join('；'));
  }
  if (row.change) {
    notes.unshift('90 天窗口内净变化最大的分量　' + row.change.axis + ' ' + row.change.millimeters + ' mm');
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
    if (row.navr.origin) {
      notes.push('首个三向有效日 ' + row.navr.origin + '，可评估 ' + row.navr.supported_days + ' 天。');
    }
    notes.push(...row.navr.limitations);
  }
  return [...notes, ...(row.context_notes ?? [])];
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

function priorities(report: InspectionReport) {
  return report.rows.filter((row) => row.screening === '建议调查').map((row) => ({
    name: [row.group_name, row.station_name].filter(Boolean).join(' · '),
    reason: row.triggers[0]?.text ?? row.quality[0]?.text ?? '待人工核对',
  }));
}

function qualityOnly(row: InspectionReport['rows'][number]) {
  return ['数据不足', '暂无法分析'].includes(row.screening)
    && !row.change && !row.triggers.length && row.quality.length > 0
    && !row.vision?.summary && !row.navr && !row.context_notes?.length;
}

function stationTitle(row: InspectionReport['rows'][number]) {
  return [row.group_name, row.station_name, row.screening].filter(Boolean).join(' · ');
}

export function inspectionMarkdown(report: InspectionReport) {
  const lines = ['# 监测巡检报告', overview(report), cutoffText(report)];
  const focus = priorities(report);
  if (focus.length) {
    lines.push('## 优先复核', focus.map((item) => '- ' + item.name + '　' + item.reason).join('\n'));
  }
  for (const row of report.rows) {
    lines.push('## ' + stationTitle(row), ...stationNotes(row));
  }
  return lines.map((line) => line.replaceAll('<', '&lt;').replaceAll('![', '\\![')).join('\n\n');
}

export function InspectionDownloads({ id }: { id: string }) {
  const client = useContext(LmaClientContext);
  const [report, setReport] = useState<InspectionReport>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function download(pdf: boolean) {
    if (!client || busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      const batch = await client.inspectionReport(id, controller.signal);
      if (pdf) {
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
    setBusy(false);
  }

  useEffect(() => {
    if (!ref.current || !report) return;
    const controller = new AbortController();
    void downloadReport(ref.current, controller.signal, '监测巡检报告.pdf').catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) {
        setBusy(false);
        setReport(undefined);
      }
    });
    return () => controller.abort();
  }, [report]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void download(true)}>导出巡检 PDF</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void download(false)}>Markdown</Button>
      {failed && <span role="alert" className="text-sm text-destructive">报告未能导出，请重试。</span>}
      {report && createPortal(
        <div className="print-report" aria-hidden>
          <article ref={ref} className="print-report-body">
            <header>
              <h1>监测巡检报告</h1>
              <p>{overview(report)}</p>
              <p className="print-muted">{cutoffText(report)}</p>
            </header>
            {report.attention > 0 && (
              <table className="print-priorities">
                <thead><tr><th>优先复核</th><th>主要线索</th></tr></thead>
                <tbody>
                  {priorities(report).map((item, index) => (
                    <tr key={index}><td>{item.name}</td><td>{item.reason}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            {report.rows.some(qualityOnly) && (
              <table className="print-quality">
                <thead><tr><th>观测受限</th><th>原因</th></tr></thead>
                <tbody>
                  {report.rows.filter(qualityOnly).map((row, index) => (
                    <tr key={index}>
                      <td>{stationTitle(row)}</td>
                      <td>{row.quality.map((item) => item.text).join('；')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {report.rows.filter((row) => !qualityOnly(row)).map((row, i) => (
              <section className="aui-md print-station" data-keep-together key={i}>
                <h2>{stationTitle(row)}</h2>
                {stationNotes(row).map((note, j) => <p key={j}>{note}</p>)}
                {row.screening === '建议调查' && row.vision?.image && (
                  <figure><img src={row.vision.image} alt="位移曲线" /><figcaption>{row.station_name}　巡检时的位移曲线</figcaption></figure>
                )}
                {row.navr?.images.map((src, j) => (
                  <figure key={j}><img src={src} alt="长期形变" /><figcaption>{row.station_name}　{j ? '候选局部图' : '日位移总览'}，第 0 天为 {row.navr?.origin}</figcaption></figure>
                ))}
              </section>
            ))}
          </article>
        </div>, document.body,
      )}
    </div>
  );
}
