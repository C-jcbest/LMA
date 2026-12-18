import { chartClock, chartMillis } from './chart-time';
import type { PartState, ToolCallMessagePartStatus } from '@assistant-ui/react';
import type {
  ConclusionsArtifactData,
  InvestigationStatus,
  StationArtifact,
  ToolArtifactEnvelope,
  ToolArtifactEnvelopeFor,
  ToolArtifactKind,
} from '@/types/envelope';
import { decodeToolArtifact, isToolFeedback } from './artifacts';
import { validCoordinates } from './coordinates';
import { citedEvidenceIds, observationMarkdown } from './evidence-cards';

interface ToolPresentation {
  kind?: ToolArtifactKind;
  running: string;
  complete: string;
  failed: string;
  cancelled: string;
  emptyNotice: string;
}

export const CONCLUSIONS_TOOL_NAME = 'record_conclusions';

const TOOL_PRESENTATIONS: Record<string, ToolPresentation> = {
  run_inspection: {
    kind: 'inspection_brief', running: '正在巡检…', complete: '已完成巡检', failed: '巡检失败',
    cancelled: '已停止巡检', emptyNotice: '范围内没有移动站。',
  },
  review_deformation_intervals: {
    kind: 'navr_review', running: '正在复核长期形变…', complete: '已复核长期形变', failed: '长期形变复核失败',
    cancelled: '已取消复核', emptyNotice: '有效观测不足。',
  },
  sensor: {
    kind: 'sensor_reading', running: '正在读取传感器…', complete: '已获取传感器观测', failed: '传感器读取失败',
    cancelled: '已停止查询', emptyNotice: '没有可用观测。',
  },
  find_stations: {
    kind: 'station_list',
    running: '正在查询监测点…',
    complete: '已查询监测点',
    failed: '测点查询失败',
    cancelled: '已取消查询监测点',
    emptyNotice: '未查询到符合条件的监测点。',
  },
  get_displacement: {
    kind: 'gnss_series',
    running: '正在获取位移数据…',
    complete: '已获取位移数据',
    failed: '位移查询失败',
    cancelled: '已取消获取位移数据',
    emptyNotice: '该时间范围内暂无位移数据。',
  },
  get_station_history: {
    running: '正在读取以往调查结论…',
    complete: '已读取以往调查结论',
    failed: '历史结论读取失败',
    cancelled: '已取消读取以往结论',
    emptyNotice: '',
  },
  compute: {
    kind: 'computation',
    running: '正在计算…',
    complete: '已完成计算',
    failed: '计算失败',
    cancelled: '已取消计算',
    emptyNotice: '',
  },
  [CONCLUSIONS_TOOL_NAME]: {
    kind: 'conclusions',
    running: '正在登记测点结论…',
    complete: '已登记测点结论',
    failed: '结论登记失败',
    cancelled: '已取消登记结论',
    emptyNotice: '',
  },
  query_weather: {
    kind: 'weather',
    running: '正在查询天气…',
    complete: '已获取天气',
    failed: '天气查询失败',
    cancelled: '已取消查询天气',
    emptyNotice: '未查询到符合条件的天气数据。',
  },
  inspect_site_environment: {
    kind: 'site_environment',
    running: '正在获取场地环境信息…',
    complete: '已获取场地环境信息',
    failed: '场地查询失败',
    cancelled: '已取消调查场地环境',
    emptyNotice: '未取得可展示的场地环境信息。',
  },
};

const UNKNOWN_TOOL_PRESENTATION: ToolPresentation = {
  running: '正在获取辅助信息…',
  complete: '已完成辅助查询',
  failed: '辅助查询失败',
  cancelled: '已取消辅助查询',
  emptyNotice: '',
};

const presentationOf = (toolName: string) =>
  TOOL_PRESENTATIONS[toolName.startsWith("sensor_") ? "sensor" : toolName] ?? UNKNOWN_TOOL_PRESENTATION;

type Located<K extends ToolArtifactKind> = ToolArtifactEnvelopeFor<K> & { toolCallId: string };

export interface StationEvidence {
  id: string;
  uuid?: string;
  name: string;
  stationType?: string | null;
  status?: string | null;
  group?: string | null;
  coordinates?: { latitude: number; longitude: number };
  series: Located<'gnss_series'>[];
  weather: Located<'weather'>[];
  site: Located<'site_environment'>[];
}

type ToolCallLike = {
  type: 'tool-call';
  toolName: string;
  toolCallId: string;
  artifact?: unknown;
};

const isToolCall = <T extends { type: string }>(part: T): part is T & ToolCallLike =>
  part.type === 'tool-call';

const decodeToolPart = (part: ToolCallLike): ToolArtifactEnvelope | undefined => {
  if (typeof part.artifact === 'object' && part.artifact !== null && 'kind' in part.artifact
      && part.artifact.kind === 'acquisition_failure') {
    return decodeToolArtifact('acquisition_failure', part.artifact);
  }
  const kind = presentationOf(part.toolName).kind;
  return kind ? decodeToolArtifact(kind, part.artifact) : undefined;
};

const hasChartableData = (envelope: ToolArtifactEnvelope) => {
  if (envelope.kind === 'acquisition_failure') {
    return false;
  }
  if (envelope.kind === 'gnss_series') {
    return envelope.data.points.length > 0;
  }
  return true;
};

const stationNameOf = (envelope: ToolArtifactEnvelope): string | null => {
  switch (envelope.kind) {
    case 'acquisition_failure':
    case 'gnss_series':
      return envelope.data.station_name;
    case 'weather':
      return envelope.data.location.station_name ?? null;
    case 'site_environment':
      return envelope.data.center_station.station_name;
    default:
      return null;
  }
};

const stationUuidOf = (envelope: ToolArtifactEnvelope): string | null => {
  switch (envelope.kind) {
    case 'acquisition_failure':
    case 'gnss_series':
      return envelope.data.station_uuid || null;
    case 'weather':
      return envelope.data.location.station_uuid || null;
    case 'site_environment':
      return envelope.data.center_station.station_uuid || null;
    default:
      return null;
  }
};

const coordinatesOf = (
  location: { latitude?: number | null; longitude?: number | null } | null | undefined,
) => {
  if (!validCoordinates(location)) {
    return undefined;
  }
  return { latitude: location.latitude, longitude: location.longitude };
};

const stationsCache = new WeakMap<readonly { type: string }[], StationEvidence[]>();
const stepsCache = new WeakMap<readonly PartState[], WeakMap<readonly StationEvidence[], InvestigationStep[]>>();

export function collectStations(parts: readonly { type: string }[]): StationEvidence[] {
  const cached = stationsCache.get(parts);
  if (cached) {
    return cached;
  }
  const stations = new Map<string, StationEvidence>();
  const knownStations: StationArtifact[] = [];

  for (const part of parts) {
    if (!isToolCall(part)) continue;
    const envelope = decodeToolPart(part);
    if (!envelope) continue;

    if (envelope.kind === 'station_list') {
      knownStations.push(...envelope.data.stations);
      continue;
    }
    if (envelope.kind === 'site_environment') {
      knownStations.push(envelope.data.center_station, ...envelope.data.group_stations);
    }

    const name = stationNameOf(envelope);
    if (!name || !hasChartableData(envelope)) continue;

    const uuid = stationUuidOf(envelope);
    const id = uuid ?? 'evidence:' + part.toolCallId;
    let station = stations.get(id);
    if (!station) {
      station = { id, uuid: uuid ?? undefined, name, series: [], weather: [], site: [] };
      stations.set(id, station);
    }
    const toolCallId = part.toolCallId;
    switch (envelope.kind) {
      case 'gnss_series':
        station.series.push({ ...envelope, toolCallId });
        station.group = envelope.data.location?.group_name ?? station.group;
        station.coordinates = coordinatesOf(envelope.data.location) ?? station.coordinates;
        break;
      case 'weather':
        station.weather.push({ ...envelope, toolCallId });
        break;
      case 'site_environment':
        station.site.push({ ...envelope, toolCallId });
        break;
    }
  }

  for (const known of knownStations) {
    const station = known.station_uuid ? stations.get(known.station_uuid) : undefined;
    if (station) {
      station.status = known.station_status ?? station.status;
      station.stationType = known.station_type ?? station.stationType;
      station.group = known.group_name ?? station.group;
      station.coordinates = station.coordinates ?? coordinatesOf(known);
    }
  }
  const result = [...stations.values()];
  stationsCache.set(parts, result);
  return result;
}

export type StepState = 'running' | 'complete' | 'failed' | 'cancelled';

export interface InvestigationStep {
  toolCallId: string;
  evidenceId?: string;
  state: StepState;
  label: string;
  detail?: string;
  summary?: string;
  notice?: string;
  stationName?: string;
  stationId?: string;
  inlineEnvelope?: ToolArtifactEnvelope;
  envelope?: ToolArtifactEnvelope;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const safeLabel = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || UUID_PATTERN.test(trimmed)) return undefined;
  return trimmed;
};

const runningStepDetail = (toolName: string, args: unknown): string | undefined => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  if (toolName === 'get_displacement') {
    const station = safeLabel(record.station_name_or_uuid);
    const parts: string[] = [];
    if (station) parts.push(station);
    const days = typeof record.sample_days === 'number' && Number.isFinite(record.sample_days) ? record.sample_days : undefined;
    const sampling = record.sampling === 'daily' ? '日' : '小时';
    if (days !== undefined) {
      parts.push(`近 ${days} 天${sampling}`);
    } else if (typeof record.begin_time === 'string' && typeof record.end_time === 'string') {
      parts.push(formatDateRange(record.begin_time, record.end_time));
    }
    if (Array.isArray(record.compare_stations) && record.compare_stations.length > 0) {
      parts.push(`对比 ${record.compare_stations.length} 站`);
    }
    return parts.length > 0 ? parts.join(' · ') : undefined;
  }
  if (toolName === 'query_weather') {
    const station = safeLabel(record.station_name_or_uuid);
    const range = typeof record.start_date === 'string' && typeof record.end_date === 'string'
      ? formatDateRange(record.start_date, record.end_date)
      : undefined;
    return [station, range].filter(Boolean).join(' · ') || undefined;
  }
  if (toolName === 'inspect_site_environment' || toolName === 'review_deformation_intervals') {
    return safeLabel(record.station_name_or_uuid);
  }
  if (toolName === 'compute') {
    return safeLabel(record.description);
  }
  if (toolName === 'find_stations') {
    return safeLabel(record.group_name) ?? safeLabel(record.station_name);
  }
  return undefined;
};

const stepSummary = (envelope: ToolArtifactEnvelope): string | undefined => {
  if (envelope.kind !== 'gnss_series' || envelope.data.points.length === 0) return undefined;
  const labels = { n: '北向', e: '东向', u: '垂直' } as const;
  let best: { axis: string; value: number } | undefined;
  for (const [axis, label] of Object.entries(labels)) {
    const value = envelope.data.features?.[axis]?.net_change_mm;
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (!best || Math.abs(value) > Math.abs(best.value)) {
        best = { axis: label, value };
      }
    }
  }
  if (!best) {
    return `${envelope.data.points.length} 个观测时刻`;
  }
  const sign = best.value > 0 ? '+' : '';
  return `${best.axis} ${sign}${best.value.toFixed(1)} mm`;
};

const shortDate = (value: string) => value.slice(5, 10);

export const formatDateRange = (begin: string, end: string) =>
  `${shortDate(begin)} 至 ${shortDate(end)}`;

const stepDetail = (envelope: ToolArtifactEnvelope): string | undefined => {
  switch (envelope.kind) {
    case 'acquisition_failure':
      return envelope.data.station_name;
    case 'gnss_series':
      return `${envelope.data.station_name} · ${formatDateRange(envelope.data.begin_time, envelope.data.end_time)}`;
    case 'weather':
      return envelope.data.location.station_name ?? undefined;
    case 'site_environment':
      return envelope.data.center_station.station_name;
    case 'station_list':
      return `${envelope.data.total} 个测点`;
    case 'computation':
      return envelope.data.description;
    default:
      return undefined;
  }
};

type ToolPart = Extract<PartState, { type: 'tool-call' }>;

const stepStateOf = (part: ToolPart, envelope: ToolArtifactEnvelope | undefined): StepState => {
  const status = part.status as ToolCallMessagePartStatus;
  if (status.type === 'incomplete' && status.reason === 'cancelled') return 'cancelled';
  if (part.isError === true || envelope?.status === 'error' || status.type === 'incomplete') {
    return 'failed';
  }
  return status.type === 'complete' ? 'complete' : 'running';
};

const INLINE_KINDS = new Set(['station_list', 'weather', 'computation', 'inspection_brief', 'sensor_reading', 'navr_review']);

export function findCitedTool(parts: readonly { type: string }[], id: string) {
  for (const part of parts) {
    if (!isToolCall(part)) continue;
    const envelope = decodeToolPart(part);
    if (!envelope || envelope.evidence_id !== id || envelope.status === 'error' || !hasChartableData(envelope)) {
      continue;
    }
    const stationId = stationNameOf(envelope) ? stationUuidOf(envelope) ?? 'evidence:' + part.toolCallId : undefined;
    if (stationId || INLINE_KINDS.has(envelope.kind)) {
      return { stationId, toolCallId: part.toolCallId, detail: stepDetail(envelope) };
    }
  }
}

export function findInlineEvidence(parts: readonly { type: string }[], toolCallId: string) {
  const part = parts.filter(isToolCall).find((item) => item.toolCallId === toolCallId);
  const envelope = part ? decodeToolPart(part) : undefined;
  if (!envelope || envelope.status === 'error' || !INLINE_KINDS.has(envelope.kind)) {
    return undefined;
  }
  return { title: stepDetail(envelope) ?? '依据', envelope };
}

const HIDDEN_WHEN_SETTLED = new Set([CONCLUSIONS_TOOL_NAME]);

export function buildSteps(
  parts: readonly PartState[],
  stations: readonly StationEvidence[],
): InvestigationStep[] {
  let byStations = stepsCache.get(parts);
  const cached = byStations?.get(stations);
  if (cached) {
    return cached;
  }
  const stationIds = new Set(stations.map((station) => station.id));
  const steps: InvestigationStep[] = [];
  const successfulRequests = new Set<string>();

  for (const part of [...parts].reverse()) {
    if (part.type !== 'tool-call') continue;
    if (isToolFeedback(part.artifact)) continue;
    const presentation = presentationOf(part.toolName);
    const envelope = decodeToolPart(part);
    const state = stepStateOf(part, envelope);
    const requestKey = JSON.stringify([part.toolName, part.args]);
    if (state === 'failed' && successfulRequests.has(requestKey)) {
      continue;
    }
    if (state === 'complete') {
      successfulRequests.add(requestKey);
    }

    if (HIDDEN_WHEN_SETTLED.has(part.toolName) && state !== 'running') continue;

    if (state === 'complete' && part.artifact === null) continue;

    const name = envelope ? stationNameOf(envelope) : null;
    const identifier = envelope ? stationUuidOf(envelope) ?? 'evidence:' + part.toolCallId : undefined;
    const stationId = identifier && stationIds.has(identifier) ? identifier : undefined;
    const stationName = stationId ? name ?? undefined : undefined;
    const isEmpty = state === 'complete' && (!envelope || !hasChartableData(envelope));
    const label = {
      running: presentation.running,
      complete: presentation.complete,
      failed: presentation.failed,
      cancelled: presentation.cancelled,
    }[state];

    steps.push({
      toolCallId: part.toolCallId,
      evidenceId: envelope?.evidence_id,
      envelope,
      state,
      label,
      detail: envelope ? stepDetail(envelope) : (state === 'running' ? runningStepDetail(part.toolName, part.args) : undefined),
      summary: state === 'complete' && envelope ? stepSummary(envelope) : undefined,
      notice: isEmpty ? presentation.emptyNotice || undefined : undefined,
      stationName,
      stationId,
      inlineEnvelope: envelope && !stationName && !isEmpty && INLINE_KINDS.has(envelope.kind) ? envelope : undefined,
    });
  }
  const ordered = steps.reverse();
  if (!byStations) {
    byStations = new WeakMap();
    stepsCache.set(parts, byStations);
  }
  byStations.set(stations, ordered);
  return ordered;
}

const latestArtifact = <K extends ToolArtifactKind>(
  parts: readonly { type: string }[],
  toolName: string,
  kind: K,
): ToolArtifactEnvelopeFor<K>['data'] | undefined => {
  for (const part of [...parts].reverse()) {
    if (!isToolCall(part) || part.toolName !== toolName) continue;
    const envelope = decodeToolArtifact(kind, part.artifact);
    if (envelope?.kind === kind && envelope.status !== 'error') {
      return envelope.data as ToolArtifactEnvelopeFor<K>['data'];
    }
  }
  return undefined;
};

export const findConclusions = (parts: readonly { type: string }[]): ConclusionsArtifactData | undefined =>
  latestArtifact(parts, CONCLUSIONS_TOOL_NAME, 'conclusions');

export const STATUS_PRIORITY: Record<InvestigationStatus, number> = {
  需人工复核: 0,
  持续关注: 1,
  数据不足: 2,
  暂无法分析: 3,
  未见明显变化: 4,
};

export const investigationStatusLabel = (status: string): string =>
  status === '数据不足' || status === '暂无法分析' ? '数据待核查' : status;

export const orderedConclusions = (conclusions: ConclusionsArtifactData) =>
  [...conclusions.stations].sort((a, b) => STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status]);

const hasRetainedEvidence = (step: InvestigationStep | undefined) =>
  Boolean(step?.envelope && (step.state === 'complete' || step.state === 'failed'));

function evidenceTime(time: string) {
  const millis = chartMillis(time);
  return Number.isFinite(millis) ? chartClock(millis) : time;
}

function evidenceDescription(step: InvestigationStep, numbers: ReadonlyMap<string, number>): string {
  const envelope = step?.envelope;
  if (!envelope || !hasRetainedEvidence(step)) {
    return '原始依据未随本次结果提供';
  }
  const details: string[] = [];
  if (envelope.error) {
    details.push(`查询未完成：${envelope.error.message}`);
  }
  switch (envelope.kind) {
    case 'navr_review':
      details.push(envelope.data.station_name, envelope.data.begin_time + ' 至 ' + envelope.data.end_time,
        '长期形变复核', ...envelope.data.intervals);
      break;
    case 'inspection_brief':
      details.push(envelope.data.label, envelope.data.cutoff, '建议调查 ' + envelope.data.attention + ' 个');
      break;
    case 'sensor_reading':
      details.push(envelope.data.station_name, envelope.data.metric, envelope.data.value + ' ' + envelope.data.unit);
      break;
    case 'acquisition_failure':
      details.push(envelope.data.station_name, envelope.data.message);
      if (envelope.data.begin_time && envelope.data.end_time) {
        details.push(`${envelope.data.begin_time} 至 ${envelope.data.end_time}`);
      }
      break;
    case 'gnss_series':
      details.push(envelope.data.station_name, `${envelope.data.begin_time} 至 ${envelope.data.end_time}`);
      details.push(envelope.data.sampling?.mode === 'sample_times'
        ? `每日 ${(envelope.data.sampling.sample_times ?? []).join('、')} 采样`
        : '小时采样');
      if (typeof envelope.data.quality?.coordinate_note === 'string') {
        details.push(envelope.data.quality.coordinate_note);
      }
      break;
    case 'weather':
      details.push(envelope.data.location.station_name ?? '天气资料');
      details.push(`历史天气：${envelope.data.query.history_start_date} 至 ${envelope.data.query.history_end_date}`);
      if (envelope.data.current?.time) {
        details.push(`当前观测：${envelope.data.current.time}`);
      }
      if (envelope.data.forecast) {
        details.push(`含未来 ${envelope.data.query.forecast_days} 天预报，非历史实测`);
      }
      break;
    case 'site_environment':
      details.push(envelope.data.center_station.station_name, `场地快照：${evidenceTime(envelope.data.observed_at)}`);
      break;
    case 'computation':
      details.push(`计算：${envelope.data.description}`);
      for (const input of envelope.data.inputs) {
        const source = numbers.get(input.evidence_id);
        details.push(source ? '使用 [' + source + ']' : '输入：' + input.description);
      }
      break;
    default:
      details.push(step?.detail ?? step?.label ?? '已保存的查询结果');
  }
  for (const source of envelope.sources ?? []) {
    const observed = source.observed_at ? evidenceTime(source.observed_at) : null;
    const description = [...new Set([source.name, source.provider, observed])].filter(Boolean).join(' · ');
    if (description) {
      details.push(description);
    }
    if (source.url && /^https?:\/\//.test(source.url)) {
      details.push(source.url);
    }
  }
  if (envelope.observedAt && envelope.kind !== 'site_environment') {
    details.push('获取于 ' + evidenceTime(envelope.observedAt));
  }
  details.push(...(envelope.limitations ?? []));
  return [...new Set(details)].join('；');
}

export function conclusionsToMarkdown(conclusions: ConclusionsArtifactData): string {
  return orderedConclusions(conclusions)
    .map((station) => `## ${station.station_name} · ${investigationStatusLabel(station.status)}\n\n${station.reason}（${station.begin_time} 至 ${station.end_time}）`)
    .join('\n\n');
}

const SUBSTANTIVE_MARKDOWN = /(?:^#{1,6}\s|\]\(#evidence-|^\s*\|)/m;

export function splitAnswerParts(
  parts: readonly { type: string; text?: string; toolName?: string }[],
  isRunning = false,
): { foldedIndexes: Set<number>; narrationNotes: string[]; firstAnswerTextIndex: number } {
  let lastInvestigationToolIndex = -1;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part.type === 'tool-call' && part.toolName !== CONCLUSIONS_TOOL_NAME) {
      lastInvestigationToolIndex = index;
    }
  }

  const foldedIndexes = new Set<number>();
  const narrationNotes: string[] = [];

  if (lastInvestigationToolIndex !== -1) {
    const hasPostToolText = parts.some(
      (part, index) => index > lastInvestigationToolIndex && part.type === 'text' && Boolean(part.text?.trim()),
    );
    const shouldFoldPreToolText = hasPostToolText || isRunning;
    if (shouldFoldPreToolText) {
      for (let index = 0; index < lastInvestigationToolIndex; index += 1) {
        const part = parts[index]!;
        if (part.type === 'text') {
          const cleaned = observationMarkdown(part.text ?? '').trim();
          if (cleaned && SUBSTANTIVE_MARKDOWN.test(cleaned)) {
            continue;
          }
          foldedIndexes.add(index);
          if (cleaned) {
            narrationNotes.push(cleaned);
          }
        }
      }
    }
  }

  let firstAnswerTextIndex = -1;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part.type === 'text' && !foldedIndexes.has(index) && part.text?.trim()) {
      firstAnswerTextIndex = index;
      break;
    }
  }

  return { foldedIndexes, narrationNotes, firstAnswerTextIndex };
}

export function investigationReport(parts: readonly PartState[], history: readonly { type: string }[][] = []) {
  const conclusions = findConclusions(parts);
  const { foldedIndexes } = splitAnswerParts(parts);
  const text = observationMarkdown(
    parts.flatMap((part, index) => (part.type === 'text' && !foldedIndexes.has(index) ? [part.text] : [])).join('\n\n'),
  ).trim();
  const ids = new Set(citedEvidenceIds(text));
  const available = new Map<string, InvestigationStep | null>();
  const sources = new Map<string, ToolCallLike>();
  // 仅沿当前可见分支回查。历史消息的工具没有实时运行状态。
  for (const turn of [...history, parts]) {
    for (const part of turn) {
      if (!isToolCall(part)) continue;
      const envelope = decodeToolPart(part);
      const id = envelope?.evidence_id;
      if (!envelope || !id || !ids.has(id)) continue;
      const step: InvestigationStep = {
        toolCallId: part.toolCallId, evidenceId: id, envelope,
        state: envelope.status === 'error' ? 'failed' : 'complete',
        stationId: stationUuidOf(envelope) ?? undefined,
        label: presentationOf(part.toolName).complete, detail: stepDetail(envelope),
      };
      available.set(id, available.has(id) ? null : step);
      sources.set(id, part);
    }
  }
  const cited: {number: number; step: InvestigationStep}[] = [];
  const numbers = new Map<string, number>();
  for (const id of ids) {
    const step = available.get(id);
    if (!step) continue;
    const number = cited.length + 1;
    numbers.set(id, number);
    cited.push({ number, step });
  }
  const body = text.replace(/\[([^\]]+)\]\(#evidence-([A-Za-z0-9]+)\)/g, (_match, _label, id: string) => {
    const number = numbers.get(id);
    return number ? '[' + number + ']' : '（原始依据未随本次结果提供）';
  });
  const stations = conclusions ? orderedConclusions(conclusions) : [];
  const sections: string[] = [];
  if (stations.length && body) {
    sections.push('测点状态：' + stations.map((s) => s.station_name + '：' + investigationStatusLabel(s.status)).join('；'));
  }
  if (body) {
    sections.push(body);
  } else if (conclusions) {
    sections.push(conclusionsToMarkdown(conclusions));
  }
  const sourceGroups = new Map<string, number[]>();
  for (const { number, step } of cited) {
    const description = evidenceDescription(step, numbers);
    const group = sourceGroups.get(description) ?? [];
    group.push(number);
    sourceGroups.set(description, group);
  }
  const sourcesText = Array.from(sourceGroups, ([description, refs]) => '[' + refs.join('、') + '] ' + description);
  if (sourcesText.length) {
    sections.push('## 依据与限制\n\n' + sourcesText.map((text) => '- ' + text).join('\n'));
  }
  const evidenceStations = collectStations([...numbers.keys()].map((id) => sources.get(id)!));
  return { body, cited, stations, evidenceStations, sources: sourcesText, hasMissingEvidence: ids.size !== cited.length, markdown: sections.join('\n\n') };
}

export interface FollowUpSuggestion {
  label: string;
  question: string;
}

export function deriveFollowUpSuggestions(parts: readonly PartState[]): FollowUpSuggestion[] {
  const stations = collectStations(parts);
  if (stations.length === 0) return [];
  const primary = stations[0]!;
  const hasWeather = stations.some((station) => station.weather.length > 0);
  const hasSite = stations.some((station) => station.site.length > 0);
  const hasPeerComparison = stations.length > 1 || primary.series.some((item) => Boolean(item.data.comparisons?.common_period));
  const hasLongReview = parts.some((part) => part.type === 'tool-call' && part.toolName === 'review_deformation_intervals');
  const suggestions: FollowUpSuggestion[] = [];

  if (primary.series.length > 0 && !hasWeather && !hasSite) {
    suggestions.push({
      label: `核查 ${primary.name} 降雨与地形坡向`,
      question: `结合同期降雨和场地地形坡向，分析 ${primary.name} 位移变化的可能成因。`,
    });
  } else {
    if (!hasWeather && primary.series.length > 0) {
      suggestions.push({
        label: `查 ${primary.name} 同期降雨`,
        question: `查询 ${primary.name} 同期历史降雨及强降雨前后速率变化。`,
      });
    }
    if (!hasSite && primary.coordinates) {
      suggestions.push({
        label: `看 ${primary.name} 地形坡向与地质`,
        question: `核查 ${primary.name} 的地形坡向与地质背景，对比水平位移方向是否顺坡。`,
      });
    }
  }
  const hasKnownEmptyGroup = primary.series.length > 0
    && primary.series.every((item) => Array.isArray(item.data.location?.group_stations) && item.data.location.group_stations.length === 0);
  if (primary.series.length > 0 && !hasPeerComparison && !hasKnownEmptyGroup) {
    suggestions.push({
      label: `对比同组测点是否同步`,
      question: `对比 ${primary.name} 与同组移动站近期的共同有效时段变化，排查是否存在共同影响。`,
    });
  }
  if (primary.series.length > 0 && !hasLongReview && suggestions.length < 3) {
    suggestions.push({
      label: `回溯近两年活动区间`,
      question: `回溯 ${primary.name} 近两年的形变活动区间，说明可评估范围和限制。`,
    });
  }
  return suggestions.slice(0, 3);
}

export function answerToMarkdown(parts: readonly PartState[]): string {
  return investigationReport(parts).markdown;
}
