import { APP_TIMEZONE } from '@/lib/timezone';
import type { PortalTab } from '@/lib/portal-navigation';

export type Translator = (key: string, vars?: Record<string, string | number>) => string;

export const fmtMoney = (v: any, symbol = '৳') => `${symbol}${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtBytes = (n: any) => {
  const x = Number(n || 0);
  if (x > 1e9) return `${(x / 1e9).toFixed(2)} GB`;
  if (x > 1e6) return `${(x / 1e6).toFixed(2)} MB`;
  if (x > 1e3) return `${(x / 1e3).toFixed(1)} KB`;
  return `${x} B`;
};
export const fmtBps = (v: any) => {
  const n = Number(v || 0);
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} Gbps`;
  if (n > 1e6) return `${(n / 1e6).toFixed(2)} Mbps`;
  if (n > 1e3) return `${(n / 1e3).toFixed(1)} Kbps`;
  return `${n.toFixed(0)} bps`;
};
export const fmtDate = (v: any, language: string) => {
  if (!v) return '—';
  try {
    return new Date(v).toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', { timeZone: APP_TIMEZONE, year: 'numeric', month: 'short', day: 'numeric' });
  } catch { return String(v); }
};
export const fmtDateTime = (v: any, language: string) => {
  if (!v) return '—';
  try {
    return new Date(v).toLocaleString(language === 'bn' ? 'bn-BD' : 'en-GB', { timeZone: APP_TIMEZONE, dateStyle: 'medium', timeStyle: 'short' });
  } catch { return String(v); }
};

const ENUM_KEYS: Record<string, string> = {
  LOW: 'portal.enum.low', MEDIUM: 'portal.enum.medium', HIGH: 'portal.enum.high', CRITICAL: 'portal.enum.critical',
  SUPPORT: 'portal.enum.support', BILLING: 'portal.enum.billing', NETWORK: 'portal.enum.network',
  INSTALLATION: 'portal.enum.installation', OTHER: 'portal.enum.other',
  PAID: 'portal.enum.paid', DUE: 'portal.enum.due', PENDING: 'portal.enum.pending',
  COMPLETED: 'portal.enum.completed', FAILED: 'portal.enum.failed', OPEN: 'portal.enum.open', CLOSED: 'portal.enum.closed',
  ACTIVE: 'portal.enum.active', EXPIRED: 'portal.enum.expired', SUSPENDED: 'portal.enum.suspended',
  APPROVED: 'portal.enum.approved', REJECTED: 'portal.enum.rejected',
};
export const enumLabel = (value: any, t: Translator) => {
  const key = ENUM_KEYS[String(value || '').toUpperCase().replace(/[^A-Z0-9_]+/g, '_')];
  return key ? t(key) : String(value || '-').replaceAll('_', ' ');
};

export const sessionStatusLabel = (value: any, t: Translator) => {
  const status = String(value || '').toUpperCase();
  if (!status || status === 'UNKNOWN') return t('portal.status.unknown');
  if (status === 'ONLINE') return t('portal.online');
  if (status === 'OFFLINE') return t('portal.offline');
  return status;
};

export const quotaPeriodLabel = (value: any, t: Translator) => {
  const raw = String(value || '');
  const period = raw.toUpperCase();
  if (period.includes('30')) return t('portal.usage.period.rolling30');
  if (period.includes('MONTH')) return t('portal.usage.period.month');
  if (period.includes('WEEK')) return t('portal.usage.period.week');
  if (period.includes('DAY')) return t('portal.usage.period.day');
  return raw.replaceAll('_', ' ').trim() || t('portal.usage.period.unknown');
};

export const validityLabel = (p: any, t: Translator) => {
  const unit = String(p?.validity_unit || 'CALENDAR_MONTH').toUpperCase();
  const value = Math.max(1, Number(p?.validity_value || 1));
  if (unit === 'DAYS') return t('portal.plan.days', { value });
  if (unit === 'MONTHS') return t('portal.plan.months', { value });
  return t('portal.plan.calendarMonth');
};

export const SECTION_COPY: Record<PortalTab, string> = {
  overview: 'portal.hero.subtitle',
  invoices: 'portal.section.invoices',
  payments: 'portal.section.payments',
  usage: 'portal.section.usage',
  tickets: 'portal.section.tickets',
  plans: 'portal.section.plans',
  documents: 'portal.section.documents',
  notifications: 'portal.section.notifications',
  speedtest: 'portal.section.speedtest',
  wifi: 'portal.section.wifi',
  ledger: 'portal.section.ledger',
  notices: 'portal.section.notices',
  movies: 'portal.section.movies',
  profile: 'portal.section.profile',
};
