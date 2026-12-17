import { createContext, useContext, type FC } from 'react';
import { ChartNoAxesCombinedIcon } from 'lucide-react';
import { chartClock, chartDay, chartMillis } from '../chart-time';
import type { ComputationArtifactData } from '@/types/envelope';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type Scalar = string | number | boolean | null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isScalar = (value: unknown): value is Scalar =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);

const isFlatRecord = (value: unknown): value is Record<string, Scalar> =>
  isRecord(value) && value.type === undefined && Object.values(value).every(isScalar);

const UNIT_SUFFIX = /^(.+?)_((?:mm|cm|m|km|%|天|小时|h|d)(?:每天|每小时|每日|\/天|\/小时|\/d|\/h)?)$/;

export const formatLabel = (key: string) => {
  if (key.trim().toLowerCase() === 'index') {
    return '对象';
  }
  const match = UNIT_SUFFIX.exec(key);
  if (match) {
    const unit = match[2]!.replace(/^(.+?)每(天|日|小时)$/, '$1/$2').replace('/日', '/天');
    return `${match[1]!.replace(/_+/g, ' ')}（${unit}）`;
  }
  return key.replace(/_+/g, ' ');
};

const formatCell = (value: unknown) => {
  if (value === null || value === undefined) {
    return '—';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value.toLocaleString('zh-CN', { maximumFractionDigits: 3 }) : '—';
  }
  if (typeof value === 'boolean') {
    return value ? '是' : '否';
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
};

export type PeriodAction = (start: number, end: number) => (() => void) | undefined;
const PeriodContext = createContext<PeriodAction | undefined>(undefined);

// 只压缩能完整表达的结构化列。额外字段或不确定的单位交给通用表格。
function observationPeriods(columns: string[], rows: unknown[][]) {
  const splitDates = columns.slice(0, 4).join() === '时段,天数,起,止';
  if (!splitDates && columns.slice(0, 2).join() !== '周窗口,天数') {
    return null;
  }
  const offset = splitDates ? 4 : 2;
  const metrics = columns.slice(offset);
  const axes = { N: '北向', E: '东向', U: '垂直', H: '水平' };
  const headers: string[] = [];
  let change = false;
  let rate = false;
  for (const metric of metrics) {
    const match = /^([NEUH])(变化\(mm\)|速率\(mm\/day\))$/.exec(metric);
    if (!match) return null;
    const isRate = match[2] === '速率(mm/day)';
    const axis = axes[match[1] as keyof typeof axes];
    change ||= !isRate;
    rate ||= isRate;
    headers.push(axis + (isRate ? '速率' : ''));
  }
  if (!headers.length || !rows.length) return null;
  const periods = [];
  for (const row of rows) {
    if (row.length !== columns.length || typeof row[0] !== 'string' || typeof row[1] !== 'number') return null;
    const dates = splitDates ? row.slice(2, 4) : row[0].split('~');
    if (dates.length !== 2 || !dates.every((day) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))) return null;
    const from = String(dates[0]);
    const to = String(dates[1]);
    const start = chartMillis(from);
    const last = chartMillis(to);
    if (!Number.isFinite(start) || !Number.isFinite(last) || last < start) return null;
    if (!chartClock(start).startsWith(from) || !chartClock(last).startsWith(to)) return null;
    const sameYear = from.slice(0, 4) === to.slice(0, 4);
    const datesLabel = sameYear ? from.slice(5) + ' – ' + to.slice(5) : from + ' – ' + to;
    const days = row[1] + ' 天';
    // 起止列是计算使用的日期，时段名里的括号可能是另一种区间边界。
    const title = splitDates ? row[0].replace(/[（(]\d{2}-\d{2}~\d{2}-\d{2}[）)]$/, '') : days;
    periods.push({ start, end: chartDay(last).end, datesLabel, title, days, values: row.slice(offset) });
  }
  const units = [];
  if (change) units.push('变化量 mm');
  if (rate) units.push('速率 mm/天');
  return { metrics: headers.map((label) => change ? label : label.replace('速率', '')), units, periods };
}

function PeriodTable({ data, caption }: { data: NonNullable<ReturnType<typeof observationPeriods>>; caption?: string }) {
  const actionFor = useContext(PeriodContext);
  const first = chartClock(data.periods[0]!.start).slice(0, 4);
  const singleYear = data.periods.every(({ start, end }) => chartClock(start).startsWith(first) && chartClock(end - 1).startsWith(first));
  return (
    <div className="@container space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-medium">{caption ? formatLabel(caption) : '分期对比'}</span>
        <span className="text-xs text-muted-foreground">{data.units.join(' · ')}</span>
      </div>
      <div className="max-h-96 overflow-auto">
        <Table className="text-xs @[26rem]:text-sm [&_th]:px-1 [&_td]:px-1">
          <TableHeader className="sticky top-0 bg-background">
            <TableRow>
              <TableHead scope="col">{singleYear ? first + ' 年' : '时段'}</TableHead>
              {data.metrics.map((label, index) => (
                <TableHead scope="col" className="text-right" key={index}>{label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.periods.map(({ start, end, title, days, datesLabel, values }, index) => {
              const open = actionFor?.(start, end);
              const label = singleYear ? datesLabel : chartClock(start).slice(0, 10) + ' – ' + chartClock(end - 1).slice(0, 10);
              const content = (
                <>
                  <span className="flex items-center gap-1">{title}{open && <ChartNoAxesCombinedIcon className="size-3.5" aria-hidden />}</span>
                  <span className="block text-xs text-muted-foreground">{label}</span>
                </>
              );
              return (
                <TableRow key={index}>
                  <TableCell className="whitespace-nowrap" title={days}>
                    {open ? (
                      <button type="button" className="text-left hover:underline" onClick={open} aria-label={'查看曲线 ' + label + ' ' + days}>
                        {content}
                      </button>
                    ) : content}
                  </TableCell>
                  {values.map((value, cell) => <TableCell key={cell} className="text-right">{formatCell(value)}</TableCell>)}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;
const RANGE_IN_TEXT = /(\d{4}-\d{2}-\d{2})\s*(?:~|～|至|到|--|—|–)\s*(\d{4}-\d{2}-\d{2})/;
const START_COL = /^(?:起|开始|起始|起始日期|开始日期|开始时间|start|begin)/i;
const END_COL = /^(?:止|结束|截止|结束日期|截止日期|结束时间|end)/i;

function rowDateRange(columns: string[], row: unknown[]): { start: number; end: number; label: string } | null {
  let from: string | undefined;
  let to: string | undefined;
  const startIdx = columns.findIndex((col) => START_COL.test(col.trim()));
  const endIdx = columns.findIndex((col) => END_COL.test(col.trim()));
  if (startIdx >= 0 && endIdx >= 0 && startIdx !== endIdx) {
    const rawFrom = row[startIdx];
    const rawTo = row[endIdx];
    if (typeof rawFrom === 'string' && typeof rawTo === 'string' && ISO_DAY.test(rawFrom) && ISO_DAY.test(rawTo)) {
      from = rawFrom.slice(0, 10);
      to = rawTo.slice(0, 10);
    }
  }
  if (!from || !to) {
    const first = row[0];
    if (typeof first === 'string') {
      const matched = RANGE_IN_TEXT.exec(first);
      if (matched) {
        from = matched[1];
        to = matched[2];
      }
    }
  }
  if (!from || !to) return null;
  const start = chartMillis(from);
  const last = chartMillis(to);
  if (!Number.isFinite(start) || !Number.isFinite(last) || last < start) return null;
  return { start, end: chartDay(last).end, label: `${from} – ${to}` };
}

const ResultTable: FC<{ columns: string[]; rows: unknown[][]; total?: number; caption?: string }> = ({ columns, rows, total, caption }) => {
  const actionFor = useContext(PeriodContext);
  const periods = observationPeriods(columns, rows);
  if (periods && !(total && total > rows.length)) {
    return <PeriodTable data={periods} caption={caption} />;
  }
  return (
    <div className="space-y-1.5">
      {caption && <p className="text-xs text-muted-foreground">{formatLabel(caption)}</p>}
      <div className="max-h-96 overflow-auto rounded-md border">
        <Table containerClassName="overflow-visible" className="text-xs sm:text-sm [&_td]:px-1.5 [&_th]:px-1.5 sm:[&_td]:px-2.5 sm:[&_th]:px-2.5 [&_td:not(:first-child)]:text-right [&_th:not(:first-child)]:text-right">
          <TableHeader className="sticky top-0 z-10 bg-muted">
            <TableRow>{columns.map((column, index) => <TableHead key={index} scope="col">{formatLabel(column)}</TableHead>)}</TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => {
              const range = actionFor ? rowDateRange(columns, row) : null;
              const open = range ? actionFor?.(range.start, range.end) : undefined;
              return (
              <TableRow key={index}>
                {row.map((cell, cellIndex) => (
                  <TableCell key={cellIndex} className={cellIndex === 0 ? 'whitespace-nowrap text-muted-foreground' : 'whitespace-nowrap tabular-nums'}>
                    {cellIndex === 0 && open && range ? (
                      <button
                        type="button"
                        onClick={open}
                        aria-label={`查看曲线 ${range.label}`}
                        className="inline-flex items-center gap-1 text-left text-foreground hover:underline"
                      >
                        <span>{typeof cell === 'string' ? formatLabel(cell) : formatCell(cell)}</span>
                        <ChartNoAxesCombinedIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      </button>
                    ) : (
                      cellIndex === 0 && typeof cell === 'string' ? formatLabel(cell) : formatCell(cell)
                    )}
                  </TableCell>
                ))}
              </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {total !== undefined && Number.isFinite(total) && total > rows.length && (
          <p className="px-3 py-1.5 text-xs text-muted-foreground">共 {total} 行，仅显示前 {rows.length} 行</p>
        )}
      </div>
    </div>
  );
};

const Metrics: FC<{ entries: [string, Scalar][] }> = ({ entries }) => (
  <dl className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-x-6 gap-y-3">
    {entries.map(([key, value]) => (
      <div key={key} className="min-w-0">
        <dt className="text-xs text-muted-foreground wrap-break-word">{formatLabel(key)}</dt>
        <dd className="text-base font-medium tabular-nums wrap-break-word">{formatCell(value)}</dd>
      </div>
    ))}
  </dl>
);

const ResultValue: FC<{ value: unknown; caption?: string }> = ({ value, caption }) => {
  if (isRecord(value) && value.type === 'table' && Array.isArray(value.columns) && Array.isArray(value.rows)) {
    return <ResultTable caption={caption} columns={value.columns.map(String)} rows={value.rows as unknown[][]} total={Number(value.row_count)} />;
  }
  if (isRecord(value) && value.type === 'series' && Array.isArray(value.index) && Array.isArray(value.values)) {
    const values = value.values;
    return (
      <ResultTable
        caption={caption}
        columns={['', value.name ? String(value.name) : '值']}
        rows={value.index.map((key, index) => [key, values[index]])}
        total={Number(value.row_count)}
      />
    );
  }
  if (isFlatRecord(value)) {
    return <ResultTable caption={caption} columns={['项目', '值']} rows={Object.entries(value)} />;
  }
  if (Array.isArray(value)) {
    return <ResultTable caption={caption} columns={['值']} rows={value.map((item) => [item])} />;
  }
  if (isRecord(value)) {
    return <DictionaryResult value={value} />;
  }
  return (
    <div>
      {caption && <p className="text-xs text-muted-foreground">{formatLabel(caption)}</p>}
      <p className="text-base font-medium tabular-nums">{formatCell(value)}</p>
    </div>
  );
};

const DictionaryResult: FC<{ value: Record<string, unknown> }> = ({ value }) => {
  const entries = Object.entries(value);
  const scalars = entries.filter((entry): entry is [string, Scalar] => isScalar(entry[1]));
  const flatGroups = entries.filter((entry): entry is [string, Record<string, Scalar>] => isFlatRecord(entry[1]));
  const fieldsOf = (group: Record<string, Scalar>) => Object.keys(group).sort().join('\u0000');
  const groupsByFields = new Map<string, [string, Record<string, Scalar>][]>();
  for (const entry of flatGroups) {
    groupsByFields.set(fieldsOf(entry[1]), [...(groupsByFields.get(fieldsOf(entry[1])) ?? []), entry]);
  }
  const comparison = [...groupsByFields.values()]
    .filter((groups) => groups.length >= 2)
    .sort((a, b) => b.length - a.length)[0] ?? [];
  const columns = comparison.length > 0 ? Object.keys(comparison[0]![1]) : [];
  const others = entries.filter(([key, item]) => !isScalar(item) && !comparison.some(([groupKey]) => groupKey === key));

  return (
    <div className="space-y-4">
      {scalars.length > 0 && <Metrics entries={scalars} />}
      {comparison.length > 0 && (
        <ResultTable columns={['', ...columns]} rows={comparison.map(([key, group]) => [key, ...columns.map((column) => group[column])])} />
      )}
      {others.map(([key, item]) => <ResultValue key={key} value={item} caption={key} />)}
    </div>
  );
};

export const ComputationResultView: FC<{ data: ComputationArtifactData; actionFor?: PeriodAction }> = ({ data, actionFor }) => (
  <div className="space-y-3 text-sm">
    <PeriodContext.Provider value={actionFor}>
      <ResultValue value={data.result} />
    </PeriodContext.Provider>
    {data.truncated && <p className="text-xs text-muted-foreground">结果较长，已按上限截取部分内容。</p>}
    {data.inputs.length > 0 && (
      <p className="text-xs text-muted-foreground">数据：{data.inputs.map((input) => input.description).join('；')}</p>
    )}
  </div>
);
