import type { SiteEnvironmentArtifactData } from '@/types/envelope';

export const MILLIMETER_DIGITS = 1;
export const RATE_DIGITS = 2;

export function formatSigned(value: number, digits: number): string {
  const rounded = Number(value.toFixed(digits));
  if (rounded === 0) {
    return (0).toFixed(digits);
  }
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(digits)}`;
}

export function formatGeology(geology: SiteEnvironmentArtifactData['geology']): string {
  if (!geology) return '暂无地质数据';
  const parts: string[] = [];
  for (const part of [geology.name, geology.lithology, geology.age]) {
    const trimmed = part?.trim();
    if (!trimmed) continue;
    if (parts.some((existing) => existing === trimmed || existing.includes(trimmed))) continue;
    parts.push(trimmed);
  }
  return parts.join(' · ') || '暂无地层名称';
}

const SHANGHAI_DAY_FORMATTER = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const SHANGHAI_MONTH_DAY_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
});
const SHANGHAI_DATETIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai' });

export const formatShanghaiDay = (date: Date) => SHANGHAI_DAY_FORMATTER.format(date);
export const formatShanghaiMonthDay = (date: Date) => SHANGHAI_MONTH_DAY_FORMATTER.format(date);
export const formatShanghaiDateTime = (date: Date) => SHANGHAI_DATETIME_FORMATTER.format(date);
