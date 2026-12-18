import type { ToolArtifactEnvelope, ToolArtifactKind } from '@/types/envelope';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isToolFeedback = (value: unknown): boolean =>
  isRecord(value) && value.version === 1 && value.kind === 'tool_feedback' && value.category === 'input_validation';

const KNOWN_ARTIFACT_KINDS = new Set<ToolArtifactKind>([
  'acquisition_failure',
  'conclusions',
  'computation',
  'station_list',
  'navr_review',
  'sensor_reading',
  'inspection_brief',
  'gnss_series',
  'weather',
  'site_environment',
]);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isEvidenceSource = (value: unknown) => {
  if (!isRecord(value)) return false;
  return [
    'provider',
    'name',
    'role',
    'coordinate_system',
    'observed_at',
    'url',
    'license',
  ].every((key) => value[key] == null || typeof value[key] === 'string');
};

const isStation = (value: unknown) =>
  isRecord(value) &&
  typeof value.station_name === 'string' &&
  value.coordinate_system === 'WGS84';

const isArtifactData = (kind: ToolArtifactKind, value: unknown) => {
  if (!isRecord(value)) return false;
  switch (kind) {
    case 'sensor_reading':
      return typeof value.station_name === 'string' && typeof value.metric === 'string' &&
        typeof value.unit === 'string' && typeof value.observed_at === 'string' && Number.isFinite(value.value);
    case 'inspection_brief':
      return typeof value.label === 'string' && typeof value.cutoff === 'string' &&
        Number.isInteger(value.total) && Number.isInteger(value.attention) &&
        typeof value.inspection_id === 'string' && Array.isArray(value.rows) &&
        value.rows.every((row) => isRecord(row) && typeof row.station_name === 'string' && typeof row.screening === 'string');
    case 'navr_review':
      return typeof value.station_name === 'string' && typeof value.station_uuid === 'string' &&
        typeof value.begin_time === 'string' && typeof value.end_time === 'string' &&
        ['insufficient', 'reviewed', 'numeric', 'partial'].includes(String(value.state)) &&
        isStringArray(value.anchors) && isStringArray(value.intervals) && isStringArray(value.limitations) &&
        isStringArray(value.images) && value.images.every((image) => image.startsWith('data:image/png;base64,')) &&
        Array.isArray(value.candidates) && value.candidates.every((item) => isRecord(item) &&
          typeof item.period === 'string' && (item.reason == null || typeof item.reason === 'string'));
    case 'acquisition_failure':
      return typeof value.station_name === 'string' && typeof value.message === 'string'
        && typeof value.requested_station === 'string';
    case 'conclusions':
      return (
        Array.isArray(value.stations) &&
        value.stations.every((station) => isRecord(station)
          && typeof station.station_uuid === 'string' && typeof station.station_name === 'string'
          && typeof station.status === 'string' && typeof station.reason === 'string'
          && typeof station.begin_time === 'string' && typeof station.end_time === 'string'
          && isStringArray(station.evidence))
      );
    case 'computation':
      return (
        typeof value.description === 'string' && typeof value.code === 'string'
        && typeof value.truncated === 'boolean' && 'result' in value
        && Array.isArray(value.inputs)
        && value.inputs.every((input) => isRecord(input) && typeof input.evidence_id === 'string'
          && typeof input.description === 'string')
      );
    case 'station_list':
      return (
        typeof value.total === 'number' &&
        Array.isArray(value.groups) &&
        value.groups.every((group) => isRecord(group) && typeof group.group_name === 'string'
          && typeof group.station_count === 'number') &&
        Array.isArray(value.stations) &&
        value.stations.every(isStation)
      );
    case 'gnss_series':
      return (
        typeof value.station_name === 'string' &&
        typeof value.begin_time === 'string' &&
        typeof value.end_time === 'string' &&
        typeof value.timezone === 'string' &&
        typeof value.total_points === 'number' &&
        typeof value.returned_points === 'number' &&
        typeof value.downsampled === 'boolean' &&
        Array.isArray(value.points) &&
        value.points.every(
          (point) => isRecord(point) && typeof point.time === 'string',
        ) &&
        isRecord(value.summary) &&
        Array.isArray(value.summary.gaps) &&
        value.summary.gaps.every((gap) => isRecord(gap) && typeof gap.from === 'string' && typeof gap.to === 'string')
      );
    case 'weather':
      return (
        typeof value.ok === 'boolean' &&
        isRecord(value.location) &&
        typeof value.location.latitude === 'number' &&
        typeof value.location.longitude === 'number' &&
        isRecord(value.query)
      );
    case 'site_environment':
      return (
        value.version === 1 &&
        typeof value.observed_at === 'string' &&
        value.coordinate_system === 'WGS84' &&
        isStation(value.center_station) &&
        Array.isArray(value.group_stations) &&
        value.group_stations.every(isStation)
      );
  }
};

const decodedArtifactCache = new WeakMap<object, Map<ToolArtifactKind, ToolArtifactEnvelope | undefined>>();

export function decodeToolArtifact(
  expectedKind: ToolArtifactKind,
  rawArtifact: unknown,
): ToolArtifactEnvelope | undefined {
  if (!isRecord(rawArtifact) || rawArtifact.version !== 1) return undefined;

  let byKind = decodedArtifactCache.get(rawArtifact);
  if (byKind?.has(expectedKind)) {
    return byKind.get(expectedKind);
  }
  const decoded = decodeToolArtifactUncached(expectedKind, rawArtifact);
  if (!byKind) {
    byKind = new Map();
    decodedArtifactCache.set(rawArtifact, byKind);
  }
  byKind.set(expectedKind, decoded);
  return decoded;
}

function decodeToolArtifactUncached(
  expectedKind: ToolArtifactKind,
  rawArtifact: Record<string, unknown>,
): ToolArtifactEnvelope | undefined {

  const kind = rawArtifact.kind;
  if (
    typeof kind !== 'string' ||
    !KNOWN_ARTIFACT_KINDS.has(kind as ToolArtifactKind) ||
    kind !== expectedKind
  ) {
    return undefined;
  }

  const status = rawArtifact.status;
  if (status !== 'success' && status !== 'partial' && status !== 'error') {
    return undefined;
  }

  if (!isArtifactData(expectedKind, rawArtifact.data)) return undefined;
  if (rawArtifact.observedAt !== undefined && typeof rawArtifact.observedAt !== 'string') {
    return undefined;
  }
  if (
    rawArtifact.limitations !== undefined &&
    !isStringArray(rawArtifact.limitations)
  ) {
    return undefined;
  }
  if (
    rawArtifact.sources !== undefined &&
    (!Array.isArray(rawArtifact.sources) ||
      !rawArtifact.sources.every(isEvidenceSource))
  ) {
    return undefined;
  }
  if (
    rawArtifact.error !== undefined &&
    (!isRecord(rawArtifact.error) ||
      typeof rawArtifact.error.code !== 'string' ||
      typeof rawArtifact.error.category !== 'string' ||
      typeof rawArtifact.error.message !== 'string' ||
      typeof rawArtifact.error.retryable !== 'boolean')
  ) {
    return undefined;
  }
  if (
    (status === 'error' && rawArtifact.error === undefined) ||
    (status !== 'error' && rawArtifact.error !== undefined)
  ) {
    return undefined;
  }

  return {
    version: 1,
    kind: expectedKind,
    status,
    data: rawArtifact.data,
    ...(typeof rawArtifact.evidence_id === 'string' ? { evidence_id: rawArtifact.evidence_id } : {}),
    ...(typeof rawArtifact.observedAt === 'string'
      ? { observedAt: rawArtifact.observedAt }
      : {}),
    ...(Array.isArray(rawArtifact.sources) ? { sources: rawArtifact.sources } : {}),
    ...(isStringArray(rawArtifact.limitations)
      ? { limitations: rawArtifact.limitations }
      : {}),
    ...(isRecord(rawArtifact.error) ? { error: rawArtifact.error } : {}),
  } as ToolArtifactEnvelope;
}
