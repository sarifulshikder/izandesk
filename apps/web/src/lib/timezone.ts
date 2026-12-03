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

function withTimezone<F extends DateLocale>(original: F): F {
  return function patched(this: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
    return original.call(this, locales, { timeZone: APP_TIMEZONE, ...(options || {}) });
  } as F;
}

if (typeof Date !== 'undefined' && !(Date.prototype as any).__izanTimezonePatched) {
  Date.prototype.toLocaleDateString = withTimezone(Date.prototype.toLocaleDateString);
  Date.prototype.toLocaleString = withTimezone(Date.prototype.toLocaleString);
  Date.prototype.toLocaleTimeString = withTimezone(Date.prototype.toLocaleTimeString);
  Object.defineProperty(Date.prototype, '__izanTimezonePatched', { value: true, enumerable: false });
}

/** YYYY-MM-DD for "today" in the business timezone (not UTC). */
export function todayYmd(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}
