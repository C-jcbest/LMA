
export type ToolArtifactKind =
  | 'acquisition_failure'
  | 'conclusions'
  | 'navr_review'
  | 'inspection_brief'
  | 'sensor_reading'
  | 'computation'
  | 'station_list'
  | 'gnss_series'
  | 'weather'
  | 'site_environment';

export type ToolArtifactStatus = 'success' | 'partial' | 'error';

export interface EvidenceSource {
  provider?: string | null;
  name?: string | null;
  role?: string | null;
  coordinate_system?: string | null;
  observed_at?: string | null;
  url?: string | null;
  license?: string | null;
}

export interface ToolArtifactError {
  code: string;
  category: string;
  message: string;
  retryable: boolean;
}

export interface StationGroupArtifact {
  group_name: string;
  station_count: number;
  description?: string | null;
}

export interface StationArtifact {
  station_uuid?: string | null;
  station_name: string;
  group_name?: string | null;
  station_type?: string | null;
  station_status?: string | null;
  location?: string | null;
  description?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  altitude?: number | null;
  coordinate_system: 'WGS84';
}

export interface StationListArtifactData {
  total: number;
  groups: StationGroupArtifact[];
  stations: StationArtifact[];
}

export interface GnssPointArtifact {
  time: string;
  n?: string | number | null;
  e?: string | number | null;
  u?: string | number | null;
}

export interface AxisSummaryArtifact {
  count: number;
  first?: number | null;
  last?: number | null;
  change?: number | null;
  min?: number | null;
  max?: number | null;
}

export interface GapArtifact {
  from: string;
  to: string;
  missing_hours: number | null;
  first_missing_time?: string;
  last_missing_time?: string;
  missing_count?: number;
}

export type AxisFeature = Record<string, unknown>;

export interface GnssArtifactData {
  station_uuid: string;
  station_name: string;
  begin_time: string;
  end_time: string;
  timezone: string;
  acquired_at?: string | null;
  total_points: number;
  returned_points: number;
  downsampled: boolean;
  points: GnssPointArtifact[];
  summary: {
    n: AxisSummaryArtifact;
    e: AxisSummaryArtifact;
    u: AxisSummaryArtifact;
    gaps: GapArtifact[];
  };
  sampling?: {
    mode: 'sample_times' | 'hourly';
    sample_times?: string[] | null;
    points_limit: number;
  } | null;
  quality?: Record<string, unknown>;
  reference?: Record<string, unknown>;
  features?: Record<string, AxisFeature>;
  comparisons?: Record<string, unknown>;
  location?: {
    group_name?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    group_stations?: Array<{
      station_uuid: string;
      station_name: string;
      station_type?: string | null;
      latitude?: number | null;
      longitude?: number | null;
    }>;
  } | null;
}

export interface WeatherDailyArtifact {
  time: string[];
  precipitation_sum?: Array<number | null> | null;
  precipitation_hours?: Array<number | null> | null;
  precipitation_probability_max?: Array<number | null> | null;
  temperature_2m_max?: Array<number | null> | null;
  temperature_2m_min?: Array<number | null> | null;
  snowfall_sum?: Array<number | null> | null;
  wind_speed_10m_max?: Array<number | null> | null;
  wind_gusts_10m_max?: Array<number | null> | null;
}

export interface RainEvent {
  start: string;
  end: string;
  total_mm: number;
  peak_mm: number;
  antecedent_7d_mm: number | null;
  axis: 'n' | 'e' | 'u' | null;
  axis_name: string | null;
  rate_before_mm_day: number | null;
  rate_after_mm_day: number | null;
}

export interface WeatherArtifactData {
  ok: boolean;
  location: {
    station_uuid?: string | null;
    station_name?: string | null;
    latitude: number;
    longitude: number;
    timezone?: string | null;
  };
  query: {
    timezone: string;
    history_start_date: string;
    history_end_date: string;
    forecast_days: number;
    hourly?: boolean;
  };
  units?: {
    temperature: 'celsius';
    wind_speed: 'km/h';
    precipitation: 'mm';
  } | null;
  current?: {
    time?: string | null;
    temperature_2m?: number | null;
    apparent_temperature?: number | null;
    relative_humidity_2m?: number | null;
    condition?: string | null;
    precipitation?: number | null;
    wind_speed_10m?: number | null;
    wind_gusts_10m?: number | null;
  } | null;
  rain_summary?: {
    recent_24h_precipitation?: number | null;
    recent_24h_window?: {
      start_time: string;
      end_time: string;
      available_hours: number;
      expected_hours: number;
      complete: boolean;
      precipitation?: number | null;
    };
    history_total_precipitation?: number | null;
    history_max_daily_precipitation?: { date: string; value: number } | null;
    forecast_total_precipitation?: number | null;
    forecast_max_daily_precipitation?: { date: string; value: number } | null;
    forecast_max_precipitation_probability?: number | null;
  } | null;
  wind_summary?: {
    current_wind_speed?: number | null;
    current_wind_gust?: number | null;
    history_max_wind_speed?: number | null;
    history_max_wind_gust?: number | null;
    forecast_max_wind_speed?: number | null;
    forecast_max_wind_gust?: number | null;
  } | null;
  history?: { daily: WeatherDailyArtifact; hourly?: { time: string[]; precipitation: Array<number | null> } | null } | null;
  today_hourly?: { time: string[]; precipitation: Array<number | null> } | null;
  forecast?: { daily: WeatherDailyArtifact } | null;
  source?: { provider: string } | null;
  rain_events?: RainEvent[] | null;
  rain_threshold_mm?: number | null;
}

export interface SiteEnvironmentArtifactData {
  version: 1;
  observed_at: string;
  coordinate_system: 'WGS84';
  center_station: StationArtifact;
  group_stations: StationArtifact[];
  terrain?: {
    dem_elevation_m?: number | null;
    slope_degrees?: number | null;
    aspect_degrees?: number | null;
    aspect?: string | null;
    relief_500m_m?: number | null;
    resolution_m?: number | null;
  } | null;
  geology?: {
    name?: string | null;
    lithology?: string | null;
    age?: string | null;
    description?: string | null;
    source_id?: string | number | null;
    source_reference?: string | null;
  } | null;
}

export type InvestigationStatus = '未见明显变化' | '持续关注' | '需人工复核' | '数据不足' | '暂无法分析';

export interface ConclusionStationArtifact {
  station_uuid: string;
  station_name: string;
  status: InvestigationStatus;
  reason: string;
  begin_time: string;
  end_time: string;
  evidence: string[];
}

export interface ConclusionsArtifactData {
  stations: ConclusionStationArtifact[];
}

export interface ComputationArtifactData {
  description: string;
  code: string;
  inputs: Array<{ evidence_id: string; description: string }>;
  result: unknown;
  truncated: boolean;
}

export interface ArtifactDataByKind {
  acquisition_failure: { station_uuid?: string; station_name: string; requested_station: string; begin_time?: string; end_time?: string; message: string };
  conclusions: ConclusionsArtifactData;
  navr_review: NavrData;
  inspection_brief: InspectionReport;
  sensor_reading: { station_name: string; observed_at: string; metric: string; value: number; unit: string };
  computation: ComputationArtifactData;
  station_list: StationListArtifactData;
  gnss_series: GnssArtifactData;
  weather: WeatherArtifactData;
  site_environment: SiteEnvironmentArtifactData;
}

export type ToolArtifactEnvelopeFor<K extends ToolArtifactKind> = {
  evidence_id?: string;
  version: 1;
  kind: K;
  status: ToolArtifactStatus;
  data: ArtifactDataByKind[K];
  observedAt?: string;
  sources?: EvidenceSource[];
  limitations?: string[];
  error?: ToolArtifactError;
};

export type ToolArtifactEnvelope = {
  [K in ToolArtifactKind]: ToolArtifactEnvelopeFor<K>;
}[ToolArtifactKind];

export interface NavrData {
  station_name: string;
  station_uuid: string;
  begin_time: string;
  end_time: string;
  state: 'numeric' | 'partial' | 'insufficient' | 'reviewed';
  origin?: string;
  span?: number;
  supported_days?: number;
  spike_days?: number;
  anchors: string[];
  intervals: string[];
  candidates: { period: string; reason?: string; decision?: 'keep' | 'reject' }[];
  limitations: string[];
  images: string[];
}

export interface InspectionReport {
  inspection_id: string;
  finished_at?: string;
  label: string;
  cutoff: string;
  total: number;
  attention: number;
  rows: {
    station_name: string;
    group_name: string;
    screening: string;
    change?: {axis: string; millimeters: number} | null;
    triggers: {text: string}[];
    quality: {kind?: string; text: string}[];
    context_notes?: string[];
    vision?: {status: string; shape?: string; summary?: string; image?: string};
    navr?: NavrData;
  }[];
}
