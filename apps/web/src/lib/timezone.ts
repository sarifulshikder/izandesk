/**
 * Business timezone for the web app.
 *
 * ISP billing days (expiry, due dates, invoice periods, "today") roll over in
 * Asia/Dhaka, not UTC and not the viewer's device timezone. The API already
 * pins its date logic to the configured business timezone; the UI must render
 * the same calendar day, otherwise a timestamp near midnight or a DATE value
 * parsed as UTC midnight can appear one day off.
 *
 * Rather than patching dozens of call sites, pin the default timezone used by
 * `Date#toLocaleDateString` / `toLocaleString` / `toLocaleTimeString`. Any
 * explicit `timeZone` option still wins. Import this module on both the server
 * (layout) and the client (provider) so server-rendered markup and the first
 * client render agree.
 */
export const APP_TIMEZONE = process.env.NEXT_PUBLIC_APP_TIMEZONE || 'Asia/Dhaka';

type DateLocale = (locales?: string | string[], options?: Intl.DateTimeFormatOptions) => string;

function withTimezone<F extends DateLocale>(original: F, kind: 'date' | 'datetime' | 'time'): F {
  return function patched(this: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
    const opts = { timeZone: APP_TIMEZONE, ...(options || {}) } as Intl.DateTimeFormatOptions;
    // Default display format: dd-mm-yyyy (and 24h time where applicable).
    if (kind === 'date' && !options) {
      const parts = new Intl.DateTimeFormat('en-GB', { ...opts, day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(this);
      const g = (t: string) => parts.find((p) => p.type === t)?.value || '';
      return `${g('day')}-${g('month')}-${g('year')}`;
    }
    if ((kind === 'datetime' || kind === 'time') && !options) {
      const fmt: Intl.DateTimeFormatOptions = kind === 'datetime'
        ? { ...opts, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
        : { ...opts, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false };
      const parts = new Intl.DateTimeFormat('en-GB', fmt).formatToParts(this);
      const g = (t: string) => parts.find((p) => p.type === t)?.value || '';
      if (kind === 'time') return `${g('hour')}:${g('minute')}:${g('second')}`;
      return `${g('day')}-${g('month')}-${g('year')}, ${g('hour')}:${g('minute')}:${g('second')}`;
    }
    return original.call(this, locales ?? 'en-GB', opts);
  } as F;
}

if (typeof Date !== 'undefined' && !(Date.prototype as any).__izanTimezonePatched) {
  Date.prototype.toLocaleDateString = withTimezone(Date.prototype.toLocaleDateString, 'date');
  Date.prototype.toLocaleString = withTimezone(Date.prototype.toLocaleString, 'datetime');
  Date.prototype.toLocaleTimeString = withTimezone(Date.prototype.toLocaleTimeString, 'time');
  Object.defineProperty(Date.prototype, '__izanTimezonePatched', { value: true, enumerable: false });
}

/** YYYY-MM-DD for "today" in the business timezone (not UTC). */
export function todayYmd(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

/** Format a date/datetime as dd-mm-yyyy (or dd-mm-yyyy, HH:MM:SS) in APP_TIMEZONE. */
export function displayDate(value: any, withTime = false): string {
  if (value === null || value === undefined || value === '') return '-';
  const s = String(value).trim();
  const hasExplicitTz = /([Zz]|[+-]\d{2}:?\d{2})$/.test(s);
  if (!hasExplicitTz) {
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
    if (m) {
      const date = `${m[3]}-${m[2]}-${m[1]}`;
      if (!withTime) return date;
      if (m[4] != null && m[5] != null) return `${date}, ${m[4]}:${m[5]}:${m[6] || '00'}`;
      return date;
    }
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return withTime ? d.toLocaleString() : d.toLocaleDateString();
}

export function displayDateTime(value: any): string {
  return displayDate(value, true);
}

/** Format an instant as YYYY-MM-DDTHH:mm in APP_TIMEZONE for <input type="datetime-local">. */
export function formatDateTimeLocalInput(value: any): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const p: Record<string, string> = {};
  for (const part of parts) if (part.type !== 'literal') p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}T${String(Number(p.hour) % 24).padStart(2, '0')}:${p.minute}`;
}
