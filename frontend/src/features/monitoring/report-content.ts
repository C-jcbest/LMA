import type { investigationReport } from './investigation';
import { toFiniteGnssNumber } from './tools/gnssUtils';
import { formatSigned, MILLIMETER_DIGITS } from './format';

type Investigation = ReturnType<typeof investigationReport>;

export function reportTime(value: string) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 16);
}

// 只有同站、同窗且未抽稀的两份完整依据才能合成摘要。其他调查保留原文和各自的限制。
function dailyReview(report: Investigation) {
  if (report.stations.length || report.hasMissingEvidence || report.cited.length !== 2) return;
  const review = report.cited.find(({ step }) => step.envelope?.kind === 'navr_review');
  const daily = report.cited.find(({ step }) => step.envelope?.kind === 'gnss_series');
  const navr = review?.step.envelope;
  const gnss = daily?.step.envelope;
  if (!review || !daily || navr?.kind !== 'navr_review' || gnss?.kind !== 'gnss_series') return;
  const result = navr.data;
  const series = gnss.data;
  // 长期复核按平台北京时间 15:00 的日值取数。其他采样或带有对比分析的序列不能代替它。
  if (series.sampling?.mode !== 'sample_times' || series.sampling.sample_times?.length !== 1
    || series.sampling.sample_times[0] !== '15:00' || Object.keys(series.comparisons ?? {}).length) return;
  if (result.state !== 'insufficient' || result.images.length !== 1 || result.intervals.length
    || !result.station_uuid || series.station_uuid !== result.station_uuid
    || series.begin_time !== result.begin_time || series.end_time !== result.end_time
    || series.downsampled || series.points.length < 2 || series.total_points !== series.points.length
    || navr.error || gnss.error || navr.sources?.length || gnss.sources?.length) return;

  const { points, quality } = series;
  const first = points[0]!;
  const last = points.at(-1)!;
  const days = (Date.parse(last.time.slice(0, 10)) - Date.parse(first.time.slice(0, 10))) / 86400000 + 1;
  if (first.time.slice(0, 10) !== result.origin || days !== result.span
    || typeof quality?.expected !== 'number' || typeof quality.missing !== 'number'
    || quality.off_calendar !== 0 || quality.expected !== points.length + quality.missing) return;
  const axes = ['n', 'e', 'u'] as const;
  if (points.some((point) => axes.some((axis) => toFiniteGnssNumber(point[axis]) === null))) return;
  const changes = axes.map((axis) => {
    const millimeters = (Number(last[axis]) - Number(first[axis])) * 1000;
    return formatSigned(millimeters, MILLIMETER_DIGITS) + ' mm';
  });

  const coverage = '应采 ' + quality.expected + ' 天，有效 ' + points.length + ' 天，不可用 ' + quality.missing + ' 天。';
  const excluded = quality.coordinate_excluded;
  const details = [coverage];
  if (typeof excluded === 'number' && excluded > 0) {
    details.push('其中坐标不相容 ' + excluded + ' 天，其余缺测 ' + (quality.missing - excluded) + ' 天。');
  }
  const gaps = series.summary.gaps;
  if (gaps.length && gaps.length <= 6 && gaps.length === quality.gap_count) {
    const ranges = gaps.map((gap) => {
      const start = gap.first_missing_time?.slice(0, 10);
      const end = gap.last_missing_time?.slice(0, 10);
      if (!start || !end || !gap.missing_count) return;
      if (start === end) return start;
      return start + ' 至 ' + end + '（' + gap.missing_count + ' 天）';
    });
    if (ranges.every(Boolean)) details.push('不可用时段为 ' + ranges.join('、') + '。');
  }
  const limits = new Set([...result.limitations, ...(navr.limitations ?? []), ...(gnss.limitations ?? [])]);
  if (typeof quality.coordinate_note === 'string') limits.add(quality.coordinate_note);
  const sampling = '每日 ' + series.sampling.sample_times[0] + ' 采样';
  const title = result.station_name + ' · 长期形变复核摘要';
  const period = series.begin_time.slice(0, 10) + ' 至 ' + series.end_time.slice(0, 10);
  const body = [
    '## 暂不能判断长期活动区间 [' + review.number + ']',
    ...limits,
    '## 首末有效观测净变化 [' + daily.number + ']',
    '| 北向 | 东向 | 垂向 |\n|---|---|---|\n| ' + changes.join(' | ') + ' |',
    '## 数据覆盖',
    details.join(''),
  ].join('\n\n');
  const sources = report.cited.map(({ number, step }) => {
    const observed = step.envelope?.observedAt;
    const source = number === review.number ? '长期形变复核' : '日位移观测';
    return '[' + number + '] ' + source + (observed ? '　获取于 ' + reportTime(observed) : '');
  });
  return { title, question: period + '　' + sampling + '（北京时间）', body, sources };
}

export function exportReport(report: Investigation, question?: string) {
  const summary = dailyReview(report);
  if (summary) {
    const markdown = ['# ' + summary.title, summary.question, summary.body, '## 依据', ...summary.sources].join('\n\n');
    return { ...report, ...summary, markdown, summarized: true };
  }
  const title = '监测调查报告';
  const sections = ['# ' + title, question, report.markdown];
  if (report.stations.length && report.body) {
    sections.push('## 登记结论', ...report.stations.map((station) =>
      station.station_name + ' · ' + station.status + '（' + station.begin_time + ' 至 ' + station.end_time + '）\n\n' + station.reason));
  }
  return { ...report, title, question, markdown: sections.filter(Boolean).join('\n\n'), summarized: false, sources: [] };
}
