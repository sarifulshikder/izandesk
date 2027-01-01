import { APP_TIMEZONE } from './timezone';

export interface RenewPreview {
  newExpiry: string;
  label: string;
}

export interface RenewPreviewOptions {
  extendDays?: string | number | null;
  createdExpired?: boolean;
  timezone?: string;
  now?: Date;
}

/** True when the subscriber was created payment-gated (package-assigned) and
 *  must be activated by paying the package price (server: activateCreatedExpired). */
export function isCreatedExpiredSubscriber(subscriber: any): boolean {
  return String(subscriber?.suspension_source || '').toUpperCase() === 'CREATION';
}

/**
 * Client-side preview of `computeNewExpiry` in apps/api/src/integrations/billing.ts.
 * Mirrors business-timezone calendar arithmetic, exact expiry wall-clock
 * preservation, GRACE_PROMISE anchoring, and the created-EXPIRED path (which
 * always uses the package term and ignores extend_days).
 */
export function computeRenewPreview(subscriber: any, options: RenewPreviewOptions = {}): RenewPreview {
  const pkg = subscriber?.package_info || null;
  const unit = String(pkg?.validity_unit || 'CALENDAR_MONTH').toUpperCase();
  const val = Math.max(1, Math.floor(Number(pkg?.validity_value || 1)) || 1);
  const tz = options.timezone || APP_TIMEZONE;
  const now = options.now ? new Date(options.now.getTime()) : new Date();

  const ymdInTimezone = (d: Date) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(d);
    const p: Record<string, string> = {};
    for (const part of parts) if (part.type !== 'literal') p[part.type] = part.value;
    return `${p.year}-${p.month}-${p.day}`;
  };
  const toCalendarDay = (value: any): Date | null => {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) {
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  };
  const addMonthsClamped = (d: Date, months: number) => {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const day = d.getUTCDate();
    const idx = m + months;
    const ty = y + Math.floor(idx / 12);
    const tm = ((idx % 12) + 12) % 12;
    const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
    return new Date(Date.UTC(ty, tm, Math.min(day, last)));
  };

  const today = toCalendarDay(ymdInTimezone(now))!;
  const curAtRaw = subscriber?.expiry_at ? new Date(subscriber.expiry_at) : null;
  const curAt = curAtRaw && !Number.isNaN(curAtRaw.getTime()) ? curAtRaw : null;
  const cur = toCalendarDay(subscriber?.expiry_date);
  const isStillValid = curAt ? curAt.getTime() > now.getTime() : !!(cur && cur.getTime() > today.getTime());

  const graceUntilRaw = subscriber?.grace_until ? new Date(subscriber.grace_until) : null;
  const graceUntil = graceUntilRaw && !Number.isNaN(graceUntilRaw.getTime()) ? graceUntilRaw : null;
  const suspensionSource = String(subscriber?.suspension_source || '').toUpperCase();
  const withinGracePromise = !isStillValid
    && suspensionSource === 'GRACE_PROMISE'
    && !!cur
    && !!graceUntil
    && now.getTime() <= graceUntil.getTime();

  let base: Date;
  if (isStillValid) {
    base = curAt ? toCalendarDay(ymdInTimezone(curAt))! : cur!;
  } else if (withinGracePromise) {
    base = cur!;
  } else {
    base = today;
  }
  const timeRef = (isStillValid || withinGracePromise) && curAt ? curAt : now;
  const timeLabel = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(timeRef);

  const createdExpired = options.createdExpired ?? isCreatedExpiredSubscriber(subscriber);
  let days = createdExpired ? 0 : Math.floor(Number(options.extendDays || 0));
  if (!Number.isFinite(days) || days <= 0) days = 0;

  let exp: Date;
  let label: string;
  if (days > 0) {
    exp = new Date(base);
    exp.setUTCDate(exp.getUTCDate() + days);
    label = `+${days} day(s)`;
  } else if (unit === 'DAYS') {
    exp = new Date(base);
    exp.setUTCDate(exp.getUTCDate() + val);
    label = `+${val} day(s)`;
  } else if (unit === 'MONTHS') {
    exp = addMonthsClamped(base, val);
    label = `+${val} month(s)`;
  } else {
    exp = addMonthsClamped(base, 1);
    label = '+1 calendar month';
  }
  const ddmmyyyy = `${String(exp.getUTCDate()).padStart(2, '0')}-${String(exp.getUTCMonth() + 1).padStart(2, '0')}-${exp.getUTCFullYear()}`;
  return { newExpiry: `${ddmmyyyy}, ${timeLabel}`, label };
}
