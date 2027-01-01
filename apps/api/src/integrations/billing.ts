import crypto = require('crypto');
import { pool } from '../db';
import { dispatchMessage } from './messaging';
import { withSchedulerRun } from './scheduler-observability';
import { emitNocAlert } from './noc-alerts';
import { emitEventAlert, type EventAlertKey } from './event-alerts';
import { mikrotikSyncPppSecret, mikrotikRemovePppSecret, mikrotikPurgePppUser, mikrotikSetHotspotUserDisabled, mikrotikCleanupBogusHotspotPppSecret, mikrotikEnsureWalledGarden, mikrotikEnsureFupProfile, mikrotikEnsureParentalProfile, mikrotikDisconnectPppUser, mikrotikProvisionWalledGardenRedirect, mikrotikAddressListAdd, mikrotikAddressListRemove, mikrotikAddressListRemoveByComment, mikrotikActiveAddressForUser, PARENTAL_CONTROL_PROFILE } from './mikrotik';
import { syncSubscriberToRadiusDb, sendCoaPacket } from './radius';
import { runMessagingSchedulerSweep, trySendTemplateToSubscriber } from './messaging';
import { auditLog } from './audit';
import { getCached, getBusinessTimezone, getBusinessDateYmd, getBusinessToday, ymdInTimezone, partsInTimezone, zonedWallClockToDate, parseCalendarDate, calendarYmd, addCalendarDays, addValidity } from './settings';
import { enqueueJob, isQueuesActive, registerQueueHandler, scheduleRecurringJob } from '../infra/queues';
import { getJwtSecret } from '../security/token-secret';
import { getSubscriberMonthlyUsage, monthlyCapBytes, getSubscriberDailyUsage, getSubscriberWeeklyUsage, getSubscriberWindowUsage, getBulkMonthlyUsage, getBulkWindowUsage, DHAKA_DAY_START_SQL, DHAKA_WEEK_START_SQL, computeRolloverBytes, dhakaMonthKey, DHAKA_PREV_MONTH_START_SQL, DHAKA_MONTH_START_SQL } from './usage';
import { scopeWhere as scopeWhereOrFalse, subscriberIdScope as subscriberIdScopeOrFalse, type ClientScope } from '../routes/subscriber-scope';

type AnyObj = Record<string, any>;

/** Parental profile for a ROUTER-mode subscriber, or null when not applicable.
 *  Billing restrictions always win; an active FUP profile gets a combined name
 *  so filtering is not lost when a subscriber is speed-limited. */
export function parentalProfileFor(sub: any, fupMbps?: number | null): string | null {
  if (!sub?.parental_control_enabled) return null;
  if (['SUSPENDED', 'TERMINATED', 'EXPIRED', 'LEFT'].includes(String(sub.status || '').toUpperCase())) return null;
  if (sub.walled_garden) return null;
  if (['WALLED_GARDEN', 'ISOLATED', 'SUSPENDED'].includes(String(sub.suspension_stage || '').toUpperCase())) return null;
  return fupMbps ? `${PARENTAL_CONTROL_PROFILE}-fup-${Math.max(1, Math.round(Number(fupMbps) || 1))}m` : PARENTAL_CONTROL_PROFILE;
}

export const SUSPENSION_STAGES = {
  NONE: 'NONE',
  WARNING: 'WARNING',
  GRACE: 'GRACE',
  WALLED_GARDEN: 'WALLED_GARDEN',
  ISOLATED: 'ISOLATED',
  SUSPENDED: 'SUSPENDED',
} as const;

/** Last walled-garden enforcement per subscriber (session IP + time). The
 *  due-policy sweep runs every minute; re-applying the same address-list
 *  entry/profile every pass floods the router log and hammers the API.
 *  Re-apply immediately when the session IP changes, otherwise at most once
 *  per 10 minutes as a safety net. */
const lastWalledEnforcement = new Map<string, { ip: string | null; at: number }>();
const WALLED_REAPPLY_MS = 10 * 60 * 1000;

function toDate(d: any): Date | null {
  if (!d) return null;
  const dt = parseCalendarDate(d);
  return dt && !isNaN(dt.getTime()) ? dt : null;
}
function ymd(d: Date) { return calendarYmd(d); }

/** Best-effort named event alert for a subscriber. Never let notification
 *  failures interfere with money, entitlement, or enforcement operations. */
export async function emitSubscriberEvent(
  key: EventAlertKey,
  subscriberId: string,
  details: Record<string, any> = {},
): Promise<void> {
  try {
    const s = (await pool.query('SELECT client_code, full_name, username FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
    const label = s ? `${s.client_code || subscriberId} (${s.full_name || s.username || 'unnamed'})` : String(subscriberId);
    await emitEventAlert(key, label, { subscriber_id: subscriberId, ...details });
  } catch { /* alerts are advisory */ }
}
function startOfMonth(d: Date) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); }
function endOfMonth(d: Date) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)); }
function addDays(d: Date, n: number) { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; }
function daysInMonth(d: Date) { return endOfMonth(d).getUTCDate(); }
function diffDays(a: Date, b: Date) { return Math.floor((a.getTime() - b.getTime()) / 86400000); }

async function getDefaultPolicy() {
  const r = await pool.query(`SELECT * FROM billing_policies ORDER BY is_default DESC, created_at ASC LIMIT 1`);
  return r.rows[0] || { grace_days: 7, warning_days: 3, auto_suspend: true, isolate_on_suspend: true, enable_walled_garden: true, currency: 'BDT' };
}

export async function applyInvoiceAdjustmentAtomic(input: {
  invoiceId: string;
  amount: number;
  reason: string;
  mode: 'ADJUST' | 'WAIVE';
  actor?: string | null;
}) {
  const amount = Number(input.amount || 0);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('amount must be > 0');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const invR = await client.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [input.invoiceId]);
    const inv = invR.rows[0];
    if (!inv) throw new Error('Invoice not found');
    const due = Number(inv.due_amount || 0);
    if (amount - due > 0.01) throw new Error(`Amount exceeds due amount (${due})`);
    const newDue = Math.max(0, Number((due - amount).toFixed(2)));
    const newPaid = Number((Number(inv.paid_amount || 0) + amount).toFixed(2));
    const newStatus = newDue <= 0.009 ? 'PAID' : (newPaid > 0 ? 'PARTIAL' : inv.status);
    const updated = (await client.query(
      `UPDATE invoices SET due_amount=$2, paid_amount=$3, status=$4, paid_at=CASE WHEN $4='PAID' THEN COALESCE(paid_at, now()) ELSE paid_at END, updated_at=now() WHERE id=$1 RETURNING *`,
      [input.invoiceId, newDue, newPaid, newStatus]
    )).rows[0];
    await client.query(
      `INSERT INTO finance_transactions(txn_date, txn_type, method, amount, currency, reference_type, reference_id, subscriber_id, description, created_by)
       VALUES(CURRENT_DATE, 'ADJUSTMENT', $1, $2, 'BDT', 'INVOICE', $3, $4, $5, $6)`,
      [input.mode === 'WAIVE' ? 'WAIVER' : 'ADJUSTMENT', amount, String(inv.invoice_number || inv.id), inv.subscriber_id || null, `${input.mode === 'WAIVE' ? 'Waiver' : 'Adjustment'} for invoice ${inv.invoice_number || inv.id}: ${input.reason}`, input.actor || 'system']
    );
    await client.query('COMMIT');
    if (inv.subscriber_id) await recalcSubscriberDue(String(inv.subscriber_id)).catch(() => {});
    let reactivated: any = null;
    if (inv.subscriber_id && newStatus === 'PAID') {
      const dueRes = await pool.query('SELECT COALESCE(current_due,0)::numeric(12,2) AS due FROM subscribers WHERE id=$1', [inv.subscriber_id]);
      const remaining = Number(dueRes.rows[0]?.due || 0);
      if (remaining <= 0.01) {
        reactivated = await reactivateSubscriber(String(inv.subscriber_id), `${input.mode === 'WAIVE' ? 'Waiver' : 'Adjustment'} cleared dues (${inv.invoice_number || inv.id})`).catch((e: any) => ({ ok: false, error: e?.message || String(e) }));
      }
    }
    return { invoice: updated, previous_due: due, new_due: newDue, status: newStatus, reactivated };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  } finally {
    client.release();
  }
}

export async function recalcSubscriberDue(subscriberId: string) {
  const inv = await pool.query(`SELECT COALESCE(SUM(GREATEST(due_amount,0)),0)::numeric(12,2) as due FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')`, [subscriberId]);
  const due = Number(inv.rows[0]?.due || 0);
  await pool.query(`UPDATE subscribers SET current_due=$2, updated_at=now() WHERE id=$1`, [subscriberId, due]);
  return due;
}

/** Per-subscriber running ledger (charges − completed payments), oldest first.
 *  Balance is amount owed: positive = due, negative = advance credit held.
 *  Advance credit consumed at invoice generation is the same cash already
 *  present as a payment entry, so invoice discounts are NOT separate entries
 *  (that would double-count). Cancelled invoices are excluded. */
export async function getSubscriberLedger(subscriberId: string) {
  const [invR, payR, subR] = await Promise.all([
    pool.query(`SELECT id, invoice_number, issue_date, created_at, total_amount, amount, tax, status, bill_month
      FROM invoices WHERE subscriber_id=$1 AND status <> 'CANCELLED'
      ORDER BY COALESCE(issue_date, created_at::date), created_at`, [subscriberId]),
    pool.query(`SELECT id, payment_ref, amount, method, gateway, purpose, verified_at, created_at
      FROM payments WHERE subscriber_id=$1 AND status='COMPLETED'
      ORDER BY COALESCE(verified_at, created_at), created_at`, [subscriberId]),
    pool.query(`SELECT current_due, excess_amount FROM subscribers WHERE id=$1`, [subscriberId]),
  ]);
  const raw: any[] = [];
  for (const inv of invR.rows) raw.push({
    date: inv.issue_date || inv.created_at, type: 'INVOICE', ref: inv.invoice_number || inv.id,
    description: `Invoice ${inv.bill_month || ''} (${inv.status})`.trim(),
    debit: Number(inv.total_amount ?? inv.amount ?? 0), credit: 0,
  });
  for (const p of payR.rows) raw.push({
    date: p.verified_at || p.created_at, type: 'PAYMENT', ref: p.payment_ref || p.id,
    description: `${p.method || p.gateway || 'Payment'}${p.purpose && p.purpose !== 'INVOICE_PAYMENT' ? ` · ${p.purpose}` : ''}`,
    debit: 0, credit: Number(p.amount || 0),
  });
  raw.sort((a, b) => {
    const da = new Date(a.date).getTime() || 0, db = new Date(b.date).getTime() || 0;
    if (da !== db) return da - db;
    // Charges post before same-day payments so the running balance reads naturally.
    if (a.type !== b.type) return a.type === 'INVOICE' ? -1 : 1;
    return String(a.ref).localeCompare(String(b.ref));
  });
  let balance = 0;
  const entries = raw.map((e) => {
    balance = +(balance + e.debit - e.credit).toFixed(2);
    return { ...e, date: e.date ? new Date(e.date).toISOString() : null, balance };
  });
  return {
    entries,
    balance,
    current_due: Number(subR.rows[0]?.current_due || 0),
    excess_amount: Number(subR.rows[0]?.excess_amount || 0),
  };
}

function computeProratedAmount(monthly: number, from: Date, to: Date) {
  const dim = daysInMonth(from);
  const dayStart = from.getUTCDate();
  const dayEnd = to.getUTCDate();
  const totalDays = Math.max(1, dayEnd - dayStart + 1);
  const ratio = totalDays / dim;
  const amount = +(monthly * ratio).toFixed(2);
  return { amount, ratio: +ratio.toFixed(6), totalDays, dim };
}

async function nextInvoiceNumber(cycleDate: Date) {
  const ym = `${cycleDate.getUTCFullYear()}${String(cycleDate.getUTCMonth() + 1).padStart(2, '0')}`;
  // prefix + base sequence come from Settings & Security (general.*)
  const prefix = String(await getCached('general.invoice_prefix', 'INV')).replace(/[^A-Za-z0-9-]/g, '') || 'INV';
  const base = Math.max(1, Number(await getCached('general.invoice_next_number', 1)) || 1);
  let n = 0;
  // A real sequence is atomic: two concurrent batch workers can never receive
  // the same value. COUNT(*)+1 (the old scheme) handed both the same number and
  // relied on a UNIQUE retry, which lost invoices when the retry budget ran out.
  try {
    const seq = await pool.query(`SELECT nextval('invoice_number_seq')::bigint AS n`);
    n = Number(seq.rows?.[0]?.n || 0);
  } catch { /* migration not applied (tests / very old DB): fall back below */ }
  if (!(n > 0)) {
    const r = await pool.query(`SELECT COUNT(*)::int as c FROM invoices WHERE invoice_number LIKE $1`, [`${prefix}-${ym}-%`]);
    n = (r.rows[0]?.c || 0) + 1;
  }
  return `${prefix}-${ym}-${String(Math.max(base, n)).padStart(5, '0')}`;
}

export async function generateInvoiceForSubscriber(sub: AnyObj, opts: { cycleDate?: Date; force?: boolean } = {}) {
  // The agreed price wins: a subscriber with a price_override is billed that
  // amount, not the package/default monthly_bill (renewSubscriber already
  // used the override; invoicing did not, so override customers were billed
  // the wrong amount every month).
  const monthly = sub.price_override != null && Number.isFinite(Number(sub.price_override))
    ? Number(sub.price_override)
    : Number(sub.monthly_bill || 0);
  if (!(monthly > 0)) return { skipped: true, reason: 'no monthly bill', subscriber_id: sub.id };
  // Central eligibility gate: the single-invoice path previously invoiced
  // TERMINATED, created-EXPIRED and auto-discovered subscribers that the
  // batch run already excluded. These accounts are never monthly-billed.
  const subStatus = String(sub.status || '').toUpperCase();
  if (subStatus === 'TERMINATED' || subStatus === 'LEFT') return { skipped: true, reason: `${subStatus.toLowerCase()} subscriber`, subscriber_id: sub.id };
  if (String(sub.suspension_source || '').toUpperCase() === 'CREATION') {
    return { skipped: true, reason: 'created-EXPIRED subscriber is billed only by recharge', subscriber_id: sub.id };
  }
  if (sub.auto_discovered === true || sub.auto_discovered === 't') {
    return { skipped: true, reason: 'auto-discovered subscriber awaiting confirmation', subscriber_id: sub.id };
  }
  const settings = (await pool.query(
    `SELECT sbs.*, tp.rate AS tax_profile_rate, tp.name AS tax_profile_name
     FROM subscriber_billing_settings sbs LEFT JOIN tax_profiles tp ON tp.id=sbs.tax_profile_id
     WHERE sbs.subscriber_id=$1`, [sub.id])).rows[0] || null;
  // Monthly invoicing is POSTPAID-only: FREE accounts are never billed and
  // PREPAID accounts are renewal-driven (the batch run already skipped both;
  // the single-invoice path billed PREPAID customers anyway).
  const billingMode = String(settings?.billing_mode || 'POSTPAID').toUpperCase();
  if (billingMode === 'FREE') return { skipped: true, reason: 'free billing mode', subscriber_id: sub.id };
  if (billingMode === 'PREPAID') return { skipped: true, reason: 'prepaid billing mode is renewal-driven', subscriber_id: sub.id };
  if (billingMode !== 'POSTPAID') return { skipped: true, reason: `unsupported billing mode ${billingMode}`, subscriber_id: sub.id };
  const cycleDate = parseCalendarDate(opts.cycleDate) || await getBusinessToday();
  const periodStart = startOfMonth(cycleDate);
  const periodEnd = endOfMonth(cycleDate);
  const billMonth = `${periodStart.getUTCFullYear()}-${String(periodStart.getUTCMonth() + 1).padStart(2, '0')}`;
  const existing = await pool.query(`SELECT id, invoice_number, paid_amount, due_amount, discount, metadata FROM invoices WHERE subscriber_id=$1 AND bill_month=$2 AND status <> 'CANCELLED' LIMIT 1`, [sub.id, billMonth]);
  if (existing.rows[0]) {
    if (!opts.force) return { skipped: true, reason: 'already invoiced', subscriber_id: sub.id, invoice: existing.rows[0] };
    // Reissue is only safe while the row holds no money at all: no payments
    // applied AND no advance credit consumed into it. Deleting a
    // credit-applied invoice silently destroyed that subscriber credit (the
    // excess_amount deduction at generation was never reversed).
    const exMeta = existing.rows[0].metadata && typeof existing.rows[0].metadata === 'object' ? existing.rows[0].metadata : {};
    const creditApplied = Number(exMeta.advance_credit_applied || 0) + Number(existing.rows[0].discount || 0);
    const linkedPaid = (await pool.query(`SELECT COALESCE(SUM(amount),0)::numeric AS paid_sum FROM payments WHERE invoice_id=$1 AND status='COMPLETED'`, [existing.rows[0].id]).catch(() => ({ rows: [] as any[] }))).rows[0];
    if (Number(existing.rows[0].paid_amount || 0) > 0 || creditApplied > 0 || Number(linkedPaid?.paid_sum || 0) > 0) {
      return { skipped: true, reason: 'cannot reissue an invoice that already has payments or applied credit', subscriber_id: sub.id, invoice: existing.rows[0] };
    }
    await pool.query('DELETE FROM invoices WHERE id=$1', [existing.rows[0].id]);
  }

  let amount = monthly;
  let prorated = false;
  let prorate_ratio: number | null = null;
  let pStart = periodStart;
  let note = `Monthly subscription (${billMonth})`;
  const install = toDate(sub.installation_date);
  if (install && install > periodStart && install <= periodEnd) {
    const pr = computeProratedAmount(monthly, install, periodEnd);
    amount = pr.amount; prorated = true; prorate_ratio = pr.ratio; pStart = install;
    note = `Prorated subscription ${ymd(install)}-${ymd(periodEnd)} (${pr.totalDays}/${pr.dim} days)`;
  }
  const policy = await getDefaultPolicy();
  // Per-client due day wins over the default "due in 7 days"; a due day that
  // already passed this month rolls to the next month so it stays in the future.
  const dueDay = Number(settings?.invoice_due_day || 0);
  let due: Date;
  if (dueDay >= 1 && dueDay <= 31) {
    const y = cycleDate.getUTCFullYear(), m = cycleDate.getUTCMonth();
    const dim = daysInMonth(cycleDate);
    due = new Date(Date.UTC(y, m, Math.min(dueDay, dim)));
    if (due <= cycleDate) {
      const nm = new Date(Date.UTC(y, m + 1, 1));
      due = new Date(Date.UTC(nm.getUTCFullYear(), nm.getUTCMonth(), Math.min(dueDay, daysInMonth(nm))));
    }
  } else {
    // "Due in 7 days" is a calendar-date rule, not a fixed instant 168h away.
    due = addCalendarDays(cycleDate, 7);
  }
  const permanentDiscount = Math.min(amount, Math.max(0, Number(settings?.permanent_discount || 0)));
  if (permanentDiscount > 0) {
    amount = +(amount - permanentDiscount).toFixed(2);
    note += ` · permanent discount ${permanentDiscount}`;
  }
  const taxPct = Math.max(0, Math.min(100, Number(settings?.tax_profile_rate ?? sub.tax_percent ?? 0) || 0));
  const tax = +(amount * taxPct / 100).toFixed(2);
  const total = +(amount + tax).toFixed(2);
  // Apply any advance credit (overpayments from previous payments) to this
  // invoice so the balance is not stranded on the subscriber record.
  const creditRow = await pool.query('SELECT COALESCE(excess_amount,0)::numeric AS excess FROM subscribers WHERE id=$1', [sub.id]).catch(() => ({ rows: [] as any[] }));
  const credit = +Math.min(total, Math.max(0, Number(creditRow.rows[0]?.excess || 0))).toFixed(2);
  const dueAmount = +Math.max(0, total - credit).toFixed(2);
  if (credit > 0) {
    await pool.query('UPDATE subscribers SET excess_amount=COALESCE(excess_amount,0)-$2, updated_at=now() WHERE id=$1', [sub.id, credit]).catch(()=>{});
  }
  let ins: any = null;
  // nextInvoiceNumber() derives its sequence from a COUNT, so two concurrent
  // batches can compute the same number. invoice_number is UNIQUE — retry with
  // a fresh sequence instead of surfacing a 500 (and losing one invoice).
  for (let attempt = 0; attempt < 5; attempt++) {
    const invoice_number = await nextInvoiceNumber(cycleDate);
    try {
      ins = await pool.query(`INSERT INTO invoices (
          invoice_number, subscriber_id, client_code, subscriber_name, username, billing_cycle, bill_month,
          period_start, period_end, issue_date, due_date, amount, discount, tax, total_amount, paid_amount, due_amount,
          status, notes, prorated, prorate_ratio, metadata
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$21::date,$10,$11,$12,$13,$14,0,$15,$16,$17,$18,$19,$20::jsonb) RETURNING *`,
        [invoice_number, sub.id, sub.client_code, sub.full_name, sub.username || null, billMonth, billMonth,
         ymd(pStart), ymd(periodEnd), ymd(due), amount, credit, tax, total, dueAmount,
         dueAmount <= 0 ? 'PAID' : 'UNPAID', note, prorated, prorate_ratio,
         JSON.stringify({ package_name: sub.package_name, monthly_bill: monthly, permanent_discount: permanentDiscount, tax_percent: taxPct, tax, tax_profile_id: settings?.tax_profile_id || null, tax_profile_name: settings?.tax_profile_name || null, billing_mode: settings?.billing_mode || 'POSTPAID', policy: policy.name, advance_credit_applied: credit }),
         ymd(cycleDate)]
      );
      break;
    } catch (e: any) {
      if (e?.code !== '23505' || attempt === 4) throw e;
    }
  }
  const inv = ins.rows[0];
  await pool.query(`INSERT INTO invoice_items (invoice_id, description, item_type, quantity, unit_price, amount, metadata)
    VALUES ($1,$2,'SUBSCRIPTION',1,$3,$3,$4::jsonb)`,
    [inv.id, note, amount, JSON.stringify({ package_name: sub.package_name, prorated, prorate_ratio })]);
  // Invoicing records a bill; it does not grant or extend service validity.
  // The old update copied the invoice due date into expiry_date/due_date, so a
  // monthly bill silently moved the customer's paid-through date. Validity is
  // owned by the package/renewal date and the phpnuxbill-aligned expiry_date.
  await pool.query(`UPDATE subscribers SET last_billed_at=now(), next_bill_date=$2, updated_at=now() WHERE id=$1`,
    [sub.id, ymd(addDays(endOfMonth(cycleDate), 1))]);
  await recalcSubscriberDue(sub.id);
  return { ok: true, invoice: inv, prorated, amount };
}

export async function runBatchInvoicing(opts: { subscriber_ids?: string[]; cycleDate?: string } = {}) {
  const cycleDate = parseCalendarDate(opts.cycleDate) || await getBusinessToday();
  let q = `SELECT s.* FROM subscribers s WHERE COALESCE(s.price_override,s.monthly_bill,0) > 0
    AND COALESCE((SELECT sbs.billing_mode FROM subscriber_billing_settings sbs WHERE sbs.subscriber_id=s.id),'POSTPAID')='POSTPAID'
    AND s.status <> 'TERMINATED' AND s.status <> 'LEFT' AND s.deleted_at IS NULL AND NOT (s.status='EXPIRED' AND COALESCE(s.suspension_source,'')='CREATION') AND COALESCE(s.auto_discovered,false)=false`;
  const params: any[] = [];
  if (opts.subscriber_ids && opts.subscriber_ids.length) { params.push(opts.subscriber_ids); q += ` AND s.id = ANY($1::uuid[])`; }
  q += ` ORDER BY s.created_at ASC`;
  const subs = (await pool.query(q, params)).rows;
  const results: any[] = [];
  // Sequential on purpose (measured): parallel chunks collide on the
  // COUNT-derived invoice_number and thrash retries. The pattern-ops index
  // on invoice_number (migration 014) makes numbering cheap; revisit
  // concurrency only with sequence-based numbering.
  for (const s of subs) {
    try { results.push(await generateInvoiceForSubscriber(s, { cycleDate })); } catch (e: any) { results.push({ ok: false, subscriber_id: s.id, error: e.message }); }
  }
  const generated = results.filter(r => r.ok);
  const metrics = await getBillingMetrics();
  return { ok: true, cycle: `${cycleDate.getUTCFullYear()}-${String(cycleDate.getUTCMonth() + 1).padStart(2, '0')}`, total: subs.length, generated: generated.length, skipped: results.filter(r=>r.skipped).length, failed: results.filter(r=>r.ok===false).length, results, metrics };
}

async function resolveNasForSubscriber(sub: AnyObj) {
  if (sub.router_id) {
    const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [sub.router_id]);
    return r.rows[0] || null;
  }
  if (String(sub.provisioning_mode || '').toUpperCase() === 'RADIUS') {
    const r = await pool.query("SELECT * FROM network_routers WHERE integration_mode='RADIUS' AND is_enabled=true ORDER BY created_at LIMIT 1");
    return r.rows[0] || null;
  }
  return null;
}

export async function applyProvisioningState(subId: string, desired: { status?: string; stage?: string; walled_garden?: boolean; reason?: string; sendCoa?: boolean; coaAction?: 'DISCONNECT'|'COA'; coaRateLimit?: string; profileOverride?: string; addressList?: string; captive?: 'expired'|'walled' }) {
  const sub0 = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subId])).rows[0];
  if (!sub0) throw new Error('Subscriber not found');
  const isHotspot0 = String(sub0.connection_type || '').toUpperCase() === 'HOTSPOT';
  const updates: any = {};
  if (desired.status) updates.status = desired.status;
  if (desired.stage !== undefined) {
    if (isHotspot0 && String(desired.stage).toUpperCase() === SUSPENSION_STAGES.WALLED_GARDEN) {
      const targetSt = String(desired.status || sub0.status || '').toUpperCase();
      updates.suspension_stage = ['EXPIRED', 'SUSPENDED', 'TERMINATED', 'LEFT'].includes(targetSt) ? SUSPENSION_STAGES.ISOLATED : SUSPENSION_STAGES.NONE;
    } else {
      updates.suspension_stage = desired.stage;
    }
  }
  if (isHotspot0) {
    if (desired.walled_garden || sub0.walled_garden) updates.walled_garden = false;
  } else if (desired.walled_garden !== undefined) {
    updates.walled_garden = desired.walled_garden;
  }
  if (desired.reason !== undefined) updates.suspension_reason = desired.reason;
  const setParts: string[] = []; const params: any[] = [subId];
  for (const [k,v] of Object.entries(updates)) { params.push(v); setParts.push(`${k}=$${params.length}`); }
  if (setParts.length) await pool.query(`UPDATE subscribers SET ${setParts.join(',')}, updated_at=now() WHERE id=$1`, params);

  const cur = (await pool.query(`SELECT s.*, bp.profile_name as package_profile_name, nr.id as router_row_id, nr.name as router_name, nr.host as router_host, nr.integration_mode as router_integration_mode,
      nr.api_port, nr.rest_port, nr.username as router_username, nr.password as router_password, nr.use_ssl, nr.radius_secret, nr.nas_identifier, nr.coa_port, nr.is_enabled as router_enabled
    FROM subscribers s
    LEFT JOIN bandwidth_packages bp ON bp.name=s.package_name
    LEFT JOIN network_routers nr ON nr.id=s.router_id
    WHERE s.id=$1`, [subId])).rows[0];

  const router = cur.router_row_id ? {
    id: cur.router_row_id, name: cur.router_name, host: cur.router_host, integration_mode: cur.router_integration_mode,
    api_port: cur.api_port, rest_port: cur.rest_port, username: cur.router_username, password: cur.router_password, use_ssl: cur.use_ssl,
    radius_secret: cur.radius_secret, nas_identifier: cur.nas_identifier, coa_port: cur.coa_port, is_enabled: cur.router_enabled
  } : null;
  const mode = String(cur.provisioning_mode || 'RADIUS').toUpperCase();
  const results: AnyObj = { subscriber_id: subId, mode };

  const effective = { ...cur, profile_name: cur.package_profile_name || cur.package_name || 'default' };
  // HOTSPOT subscribers live in /ip/hotspot/user, never /ppp/secret. PPPoE
  // walled-garden profiles (izn-walled-garden / izn-expired) must never be
  // applied to them.
  const isHotspot = String(cur.connection_type || '').toUpperCase() === 'HOTSPOT';
  // An explicit walled_garden flag is authoritative: within-grace validity
  // expiry keeps status ACTIVE while restricting the session (walled garden +
  // captive redirect), so the old `status !== 'ACTIVE'` guard must only apply
  // when the flag is derived from the subscriber's current state.
  const walled = !isHotspot && (desired.walled_garden !== undefined
    ? !!desired.walled_garden
    : (!!effective.walled_garden && desired.status !== 'ACTIVE'));
  if (isHotspot) effective.walled_garden = false;
  // Captive-portal address list: validity expiry redirects to the /expired
  // notice page, money-dues walled garden to /walled-garden.
  const captiveList = !isHotspot ? (desired.addressList || (walled ? (desired.captive === 'expired' ? 'izn-expired' : 'izn-walled-garden') : undefined)) : undefined;
  const restrictedProfile = !isHotspot ? (desired.profileOverride || (walled ? 'izn-walled-garden' : null)) : null;
  if (restrictedProfile) effective.profile_name = restrictedProfile;
  if (desired.status === 'SUSPENDED' || desired.stage === SUSPENSION_STAGES.ISOLATED || desired.stage === SUSPENSION_STAGES.SUSPENDED) {
    if (!walled) effective.status = 'SUSPENDED';
  }

  // ROUTER mode: RADIUS replies never reach the device, so apply parental
  // control by moving the PPPoE secret to a dedicated filtered profile.
  const hardSuspended = effective.status === 'SUSPENDED' || effective.status === 'EXPIRED' || effective.status === 'TERMINATED';
  const parentalProfile = !isHotspot && !walled && !hardSuspended ? parentalProfileFor(effective) : null;
  if (parentalProfile && mode === 'ROUTER' && router && ['API', 'REST'].includes(String(router.integration_mode || '').toUpperCase())) {
    effective.profile_name = parentalProfile;
    await mikrotikEnsureParentalProfile(router, {}).catch(() => {});
  }

  // Direct router provisioning (Hotspot users vs PPPoE secrets/profiles)
  if (mode === 'ROUTER' && router && ['API','REST'].includes(String(router.integration_mode||'').toUpperCase())) {
    try {
      const effStatus = String(desired.status || effective.status || '').toUpperCase();
      if (isHotspot) {
        // Never call mikrotikSyncPppSecret or create izn-walled-garden PPP
        // secrets for HOTSPOT subscribers. Manage /ip/hotspot/user instead and
        // clean up any unmistakably bogus auto-walled PPP secret left behind.
        const effStage = String(updates.suspension_stage ?? desired.stage ?? effective.suspension_stage ?? '').toUpperCase();
        const shouldDisable = ['EXPIRED', 'TERMINATED', 'SUSPENDED', 'LEFT'].includes(effStatus)
          || [SUSPENSION_STAGES.ISOLATED, SUSPENSION_STAGES.SUSPENDED].includes(effStage as any);
        if (effective.username) {
          results.router = await mikrotikSetHotspotUserDisabled(router, String(effective.username), shouldDisable);
          if (shouldDisable && results.router?.ok) {
            await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'HOTSPOT_DISABLED',$2,$3,$4::jsonb,$5)`,
              [subId, effStage || 'ISOLATED', `Hotspot user disabled on router ${router.name || router.host} (${desired.reason || 'expired'})`,
               JSON.stringify({ router: router.name || router.host, username: effective.username, action: results.router.action, active_removed: results.router.active_removed ?? 0, mode: results.router.mode }), 'enforcement']).catch(() => {});
            await auditLog({ action: 'SUBSCRIBER_HOTSPOT_DISABLED', entity_type: 'subscriber', entity_id: subId, details: { username: effective.username, router: router.name || router.host, active_removed: results.router.active_removed ?? 0, reason: desired.reason || null } }).catch(() => {});
          }
          if (shouldDisable && cur.client_code) {
            results.stale_ppp_cleanup = await mikrotikCleanupBogusHotspotPppSecret(router, String(effective.username), String(cur.client_code)).catch((e: any) => ({ ok: false, error: e.message }));
          }
        } else {
          results.router = { ok: true, skipped: true, reason: 'hotspot subscriber has no username' };
        }
      } else {
      if (walled) {
        results.walled_garden_profile = await mikrotikEnsureWalledGarden(router, { profileName: restrictedProfile || 'izn-walled-garden', rateLimit: desired.coaRateLimit || '2M/2M' }).catch((e: any) => ({ ok: false, error: e.message }));
      }
      // Resolve the subscriber's current session IP so the captive address
      // lists (izn-expired / izn-walled-garden) can carry it for the NAT
      // redirect to the notice page.
      let sessionIp: string | null = null;
      try {
        const sess = (await pool.query(`SELECT ip_address FROM subscriber_sessions WHERE subscriber_id=$1 AND ip_address IS NOT NULL ORDER BY updated_at DESC LIMIT 1`, [subId])).rows[0];
        sessionIp = (sess?.ip_address as string) || (cur.ip_address as string) || null;
        if (!sessionIp && effective.username) {
          sessionIp = await mikrotikActiveAddressForUser(router, String(effective.username)).catch(() => null);
        }
      } catch {}
      // desired.status is authoritative: stage ISOLATED/SUSPENDED below can
      // rewrite effective.status to SUSPENDED, so check the requested status.
      const hardExpired = ['EXPIRED', 'TERMINATED'].includes(effStatus) && !walled;
      if (hardExpired && effective.username) {
        // Expiry/termination event: remove the subscriber from the MikroTik
        // entirely — kill /ppp/active sessions and delete the /ppp/secret.
        // Reactivation re-creates the secret via mikrotikSyncPppSecret.
        results.router = await mikrotikPurgePppUser(router, String(effective.username));
        if (results.router?.ok) {
          await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'PPP_PURGED',$2,$3,$4::jsonb,$5)`,
            [subId, String(desired.stage || effective.suspension_stage || 'ISOLATED'), `PPP credentials removed from router ${router.name || router.host} (${desired.reason || 'expired'})`,
             JSON.stringify({ router: router.name || router.host, username: effective.username, active_removed: results.router.active_removed, secret: results.router.secret, mode: results.router.mode }), 'enforcement']).catch(() => {});
          await auditLog({ action: 'SUBSCRIBER_PPP_PURGED', entity_type: 'subscriber', entity_id: subId, details: { username: effective.username, router: router.name || router.host, active_removed: results.router.active_removed, secret: results.router.secret, reason: desired.reason || null } }).catch(() => {});
        }
        // No session survives a purge — drop stale captive entries by current
        // IP AND by IzanDesk comment (entries added under an older dynamic
        // IP would otherwise linger and wall whoever gets that IP next).
        for (const l of ['izn-expired', 'izn-walled-garden']) {
          if (sessionIp) await mikrotikAddressListRemove(router, { list: l, address: sessionIp }).catch(() => {});
          const uname = String(cur.username || effective.username || subId);
          await mikrotikAddressListRemoveByComment(router, { list: l, commentPrefix: `IzanDesk:${l}:${uname}` }).catch(() => {});
        }
      } else {
        // Keep secret sync and captive provisioning independent: a profile
        // mismatch on the router must not skip the captive redirect setup.
        try {
          results.router = await mikrotikSyncPppSecret(router, effective);
        } catch (e: any) { results.router = { ok: false, error: e.message }; }
        if (walled && captiveList) {
          // Captive notice: make sure the router has the NAT redirect rules for
          // the captive list (dstnat tcp/80 → portal notice page), and put the
          // subscriber's session IP into the list when known. Idempotent.
          const base = (() => {
            const explicit = String(process.env.CAPTIVE_PORTAL_BASE_URL || process.env.PUBLIC_BASE_URL || process.env.WEB_ORIGIN || '').trim().replace(/\/+$/, '');
            if (explicit) return explicit;
            const wg = String(process.env.WALLED_GARDEN_PORTAL_URL || '').trim();
            if (wg) { try { return new URL(wg).origin; } catch { return wg.replace(/\/+$/, ''); } }
            return 'https://izandesk.duckdns.org';
          })();
          const page = desired.captive === 'expired' ? '/expired' : '/walled-garden';
          results.captive_redirect = await mikrotikProvisionWalledGardenRedirect(router, {
            addressList: captiveList,
            portalUrl: `${base}${page}`,
            tag: desired.captive === 'expired' ? 'IzanDesk-Expired' : 'IzanDesk-WalledGarden',
          }).catch((e: any) => ({ ok: false, error: e.message }));
          if (sessionIp) {
            results.captive = await mikrotikAddressListAdd(router, { list: captiveList, address: sessionIp, comment: `IzanDesk:${captiveList}:${cur.username || subId}` }).catch((e: any) => ({ ok: false, error: e.message }));
          }
        } else if (!walled && effStatus === 'ACTIVE') {
          // Reactivated/renewed: remove captive entries so traffic flows normally.
          // By current session IP when online, and always by IzanDesk comment
          // — entries added under a previous dynamic IP (or while the user
          // was offline at payment time) must not survive reactivation.
          results.captive_cleared = [];
          const uname = String(cur.username || effective.username || subId);
          for (const l of ['izn-expired', 'izn-walled-garden']) {
            if (sessionIp) {
              const r = await mikrotikAddressListRemove(router, { list: l, address: sessionIp }).catch((e: any) => ({ ok: false, error: e.message }));
              (results.captive_cleared as any[]).push({ list: l, ...r });
            }
            const rc = await mikrotikAddressListRemoveByComment(router, { list: l, commentPrefix: `IzanDesk:${l}:${uname}` }).catch((e: any) => ({ ok: false, error: e.message }));
            (results.captive_cleared as any[]).push({ list: l, by_comment: rc });
          }
        }
        // For ROUTER-mode PPPoE, secret/profile changes do not update an
        // already-active session's rate-limit/queue. Disconnect so reconnect
        // applies the restored (or restricted/walled) profile immediately.
        if (effective.username && (desired.sendCoa !== false)) {
          results.router_disconnect = await mikrotikDisconnectPppUser(router, String(effective.username)).catch((e: any) => ({ ok: false, error: e.message }));
        }
      }
      }
    } catch (e:any) { results.router = { ok:false, error: e.message }; }
  }

  // RADIUS AAA sync (radcheck/radreply/radusergroup) for RADIUS and hybrid consistency
  if (cur.username) {
    try {
      const syncRes = await syncSubscriberToRadiusDb(effective, { walledGarden: walled, restrictedRateLimit: desired.coaRateLimit || '2M/2M', addressList: captiveList || 'izn-walled-garden' });
      const ruStatus = (effective.status==='SUSPENDED'||effective.status==='EXPIRED'||effective.status==='TERMINATED') && !walled ? 'DISABLED' : (walled ? 'WALLED_GARDEN' : 'SYNCED');
      await pool.query(`INSERT INTO radius_users(subscriber_id,username,password,profile,framed_ip_address,status,last_synced_at,last_error)
        VALUES($1,$2,$3,$4,$5,$6,now(),NULL)
        ON CONFLICT (username) DO UPDATE SET subscriber_id=$1,password=COALESCE($3,radius_users.password),profile=$4,framed_ip_address=$5,status=$6,last_synced_at=now(),last_error=NULL,updated_at=now()`,
        [cur.id, cur.username, cur.password || null, effective.profile_name || effective.package_name || 'default', cur.ip_address || null, ruStatus]);
      results.radius_sync = { ok:true, ...syncRes };
    } catch (e:any) { results.radius_sync = { ok:false, error: e.message }; }
  }

  // CoA/PoD for immediate enforcement/reactivation
  const nas = await resolveNasForSubscriber(cur);
  if (desired.sendCoa !== false && cur.username && nas && nas.radius_secret && nas.host) {
    try {
      const suspendedHard = (desired.status === 'SUSPENDED' || desired.stage === SUSPENSION_STAGES.ISOLATED || desired.stage === SUSPENSION_STAGES.SUSPENDED) && !walled;
      const reactivating = String(desired.status || '').toUpperCase() === 'ACTIVE' && !walled;
      let action: 'DISCONNECT'|'COA' = desired.coaAction || (suspendedHard || reactivating ? 'DISCONNECT' : 'COA');
      const attrs: AnyObj = {};
      if (walled) {
        attrs['Mikrotik-Address-List'] = captiveList || 'izn-walled-garden';
        attrs['Mikrotik-Rate-Limit'] = desired.coaRateLimit || '2M/2M';
        if (restrictedProfile) attrs['Mikrotik-Group'] = restrictedProfile;
        action = 'COA';
      } else if (desired.coaRateLimit) {
        attrs['Mikrotik-Rate-Limit'] = desired.coaRateLimit;
      }
      const coa = await sendCoaPacket({ host: nas.host, port: Number(nas.coa_port || 3799), secret: String(nas.radius_secret), username: cur.username, action, attributes: attrs });
      // if CoA update failed on NAS that doesn't support dynamic attr change well, fallback to disconnect so reconnect applies new RADIUS/profile state
      let finalCoa = coa;
      if (!coa.ok && action === 'COA') {
        const dc = await sendCoaPacket({ host: nas.host, port: Number(nas.coa_port || 3799), secret: String(nas.radius_secret), username: cur.username, action: 'DISCONNECT' });
        finalCoa = { ...dc, fallback: 'disconnect', original: coa } as any;
      }
      if (finalCoa.ok && (action === 'DISCONNECT' || finalCoa.fallback === 'disconnect')) {
        await pool.query("UPDATE subscriber_sessions SET status='OFFLINE', rx_bps=0, tx_bps=0, updated_at=now() WHERE username=$1", [cur.username]);
      }
      results.coa = { ok: finalCoa.ok, action, code: finalCoa.code, error: finalCoa.error, fallback: finalCoa.fallback, nas: { host: nas.host, port: Number(nas.coa_port || 3799) } };
    } catch (e:any) { results.coa = { ok:false, error: e.message }; }
  } else {
    results.coa = { ok:false, skipped:true, reason: 'no NAS/secret/username or sendCoa disabled' };
  }

  return { ok: true, results, subscriber: (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subId])).rows[0] };
}

/** Durably queue a provisioning projection. When a pg client is supplied the
 *  row commits with the caller's entitlement transaction; otherwise it is a
 *  standalone best-effort insert. */
export async function enqueueEnforcement(subscriberId: string, payload: AnyObj, client?: any) {
  const q = client ? client.query.bind(client) : pool.query.bind(pool);
  // The newest intended state wins: supersede older PENDING/FAILED jobs for
  // this subscriber so a stale walled-garden payload can never be applied
  // after a newer ACTIVE payload (which would re-wall a paid customer).
  // In-flight PROCESSING rows are left alone; the worker refuses to apply a
  // claimed row that a newer job has overtaken (see processEnforcementOutbox).
  await q(`UPDATE enforcement_outbox SET status='SUPERSEDED', updated_at=now()
    WHERE subscriber_id=$1 AND status IN ('PENDING','FAILED')`, [subscriberId]).catch(() => {});
  return await q(`INSERT INTO enforcement_outbox(subscriber_id, action, payload, status, attempts, next_attempt_at, created_at, updated_at)
    VALUES($1,'APPLY_PROVISIONING_STATE',$2::jsonb,'PENDING',0,now(),now(),now()) RETURNING id`,
    [subscriberId, JSON.stringify(payload || {})]);
}

export async function evaluateDuePolicies() {
  const policy = await getDefaultPolicy();
  const now = new Date();
  const tz = await getBusinessTimezone();
  const today = ymdInTimezone(now, tz);
  const warnBefore = Number(policy.warning_days ?? 3);
  const graceDays = Number(policy.grace_days ?? 7);
  const subs = (await pool.query(`SELECT s.*, sbs.grace_days AS client_grace_days
    FROM subscribers s LEFT JOIN subscriber_billing_settings sbs ON sbs.subscriber_id=s.id
    WHERE s.auto_suspend_enabled=true AND COALESCE(s.auto_discovered,false)=false AND s.status <> 'TERMINATED' AND s.status <> 'LEFT' AND s.deleted_at IS NULL
      -- Created-expired rows are activated only by a recorded recharge; the
      -- due sweep must not wall them or clear their CREATION guard. Keep this
      -- guard for non-ACTIVE rows, but never skip ACTIVE rows that are past
      -- validity (imported/legacy rows can carry CREATION source).
      AND NOT (COALESCE(s.suspension_source,'') = 'CREATION' AND UPPER(COALESCE(s.status,'')) <> 'ACTIVE')
      -- Manual suspensions belong to a human decision. The sweep used to be
      -- able to clear them (stale stage, paid invoice), silently restoring a
      -- customer an operator had deliberately blocked.
      AND COALESCE(s.suspension_source,'') <> 'MANUAL'`)).rows;
  const actions: any[] = [];
  for (const s of subs) {
    const effectiveGraceDays = Math.max(0, Number(s.client_grace_days ?? graceDays));
    await recalcSubscriberDue(s.id);
    // Read the due date AFTER recalc from a fresh row (the old `earliest_due`
    // snapshot selected alongside `s` could be a day behind for just-paid /
    // just-generated invoices). Keep subscriber fields authoritative.
    const ref = (await pool.query(`SELECT s.id, s.username, s.status, s.suspension_stage, s.suspension_source, s.walled_garden, s.expiry_date, s.expiry_at, s.due_date, s.grace_until, s.suspension_reason, s.current_due,
      (SELECT MIN(i.due_date)::date FROM invoices i WHERE i.subscriber_id=s.id AND i.status IN ('UNPAID','PARTIAL','OVERDUE')) AS current_earliest_due
      FROM subscribers s WHERE s.id=$1`, [s.id])).rows[0] || s;
    const dueYmd = expiryBoundaryYmd(ref.current_earliest_due || ref.due_date || ref.expiry_date || s.due_date || s.expiry_date, tz);
    // Exact clock-time cutoff: when expiry_at is set, use the timestamp.
    const expiryAtRaw = (ref as any).expiry_at ?? (s as any).expiry_at;
    const expiryAt = expiryAtRaw ? new Date(expiryAtRaw) : null;
    const hasExactExpiryAt = !!(expiryAt && !Number.isNaN(expiryAt.getTime()));
    const effectiveDueYmd = dueYmd || (hasExactExpiryAt ? ymdInTimezone(expiryAt as Date, tz) : null);
    const due = effectiveDueYmd ? new Date(`${effectiveDueYmd}T00:00:00Z`) : null;
    const currentDue = Number(ref.current_due ?? s.current_due ?? 0);
    const invoiceDueYmd = currentDue > 0 ? expiryBoundaryYmd(ref.current_earliest_due || ref.due_date || s.due_date, tz) : null;
    const invoiceDaysOverdue = invoiceDueYmd ? diffDays(new Date(`${today}T00:00:00Z`), new Date(`${invoiceDueYmd}T00:00:00Z`)) : 0;
    const daysOverdue = effectiveDueYmd ? diffDays(new Date(`${today}T00:00:00Z`), due as Date) : 0; // positive if past due
    // The due date is still a service day for legacy date-only accounts;
    // when expiry_at is present, validity expires at the exact timestamp.
    const validityExpired = hasExactExpiryAt
      ? now.getTime() >= (expiryAt as Date).getTime()
      : (dueYmd ? today > dueYmd : false);
    const daysToDue = due ? diffDays(due, new Date(`${today}T00:00:00Z`)) : 0;
    const inWarningWindow = !!due && !validityExpired && daysToDue <= warnBefore && daysToDue >= 0;
    if (!due || (!(currentDue > 0) && !validityExpired && !inWarningWindow)) {
      // no dues and validity not expired: if previously warned/grace/walled but not manually suspended, clear stage
      if (!validityExpired && ['WARNING','GRACE','WALLED_GARDEN'].includes(String(ref.suspension_stage || 'NONE')) && !['SUSPENDED', 'EXPIRED'].includes(String(ref.status || ''))) {
        await pool.query(`UPDATE subscribers SET suspension_stage='NONE', grace_until=NULL, walled_garden=false, suspension_reason=NULL, suspension_source='NONE', updated_at=now() WHERE id=$1`, [s.id]);
        actions.push({ subscriber_id: s.id, action: 'CLEARED', stage: 'NONE' });
      }
      continue;
    }
    let targetStage = String(ref.suspension_stage || s.suspension_stage || 'NONE');
    let targetStatus = String(ref.status || s.status || 'ACTIVE');
    let walled = !!(ref.walled_garden ?? s.walled_garden);
    const rawGraceUntil = ref.grace_until || s.grace_until;
    const graceUntilTs = rawGraceUntil ? new Date(rawGraceUntil) : null;
    let graceUntil: Date | null = toDate(rawGraceUntil);
    let reason: string | null = (ref.suspension_reason ?? s.suspension_reason) || null;
    const isHotspot = String(s.connection_type || '').toUpperCase() === 'HOTSPOT';
    const canWall = !!policy.enable_walled_garden && !isHotspot;
    const suspSource = String((ref as any).suspension_source ?? (s as any).suspension_source ?? '').toUpperCase();
    const inGracePromise = suspSource === 'GRACE_PROMISE' && graceUntilTs && !Number.isNaN(graceUntilTs.getTime()) && now.getTime() <= graceUntilTs.getTime();

    if (!validityExpired && daysToDue <= warnBefore && daysToDue >= 0) {
      if (!['GRACE','ISOLATED','SUSPENDED','WALLED_GARDEN'].includes(targetStage)) {
        targetStage = SUSPENSION_STAGES.WARNING;
        reason = `Invoice/validity due in ${daysToDue} day(s)`;
      }
    } else if (!validityExpired && daysToDue > warnBefore && targetStage === SUSPENSION_STAGES.WARNING) {
      // A corrected/extended expiry can move a subscriber back outside the
      // warning window. Do not leave a stale POLICY WARNING (with its old
      // "due in 0 day(s)" reason) on an account whose next due is weeks away.
      targetStage = SUSPENSION_STAGES.NONE;
      reason = null;
      graceUntil = null;
    }

    const legacyOrInvoiceOverdue = hasExactExpiryAt
      ? (currentDue > 0 && invoiceDaysOverdue > 0)
      : (daysOverdue > 0);
    if (hasExactExpiryAt && validityExpired) {
      // Exact timestamp cutoff: enter immediate Walled Garden (or ISOLATED for hotspot / disabled walled garden),
      // unless an explicit manual GRACE_PROMISE is still active.
      if (inGracePromise) {
        if (!['ISOLATED', 'SUSPENDED', 'WALLED_GARDEN'].includes(targetStage)) {
          targetStage = canWall ? SUSPENSION_STAGES.WALLED_GARDEN : SUSPENSION_STAGES.GRACE;
          walled = canWall;
          targetStatus = 'EXPIRED';
        }
      } else if (policy.auto_suspend) {
        graceUntil = null;
        if (isHotspot) {
          targetStage = SUSPENSION_STAGES.ISOLATED;
          targetStatus = 'EXPIRED';
          walled = false;
          reason = 'Validity expired: expired';
        } else if (canWall) {
          targetStage = SUSPENSION_STAGES.WALLED_GARDEN;
          targetStatus = 'EXPIRED';
          walled = true;
          reason = currentDue > 0
            ? 'Validity expired & overdue: walled garden isolation active'
            : 'Validity expired: walled garden isolation active';
        } else if (policy.isolate_on_suspend) {
          targetStage = SUSPENSION_STAGES.ISOLATED;
          targetStatus = 'EXPIRED';
          walled = false;
          reason = 'Validity expired: isolated/expired';
        } else {
          targetStage = SUSPENSION_STAGES.SUSPENDED;
          targetStatus = 'EXPIRED';
          walled = false;
          reason = 'Validity expired: expired';
        }
      }
    } else if (legacyOrInvoiceOverdue) {
      // Legacy date-only or invoice-overdue path: grace -> walled garden/isolation -> expired
      if (!graceUntil) graceUntil = addDays(due as Date, effectiveGraceDays);
      const graceDeadlineYmd = ymd(graceUntil);
      const stillInGrace = graceDeadlineYmd ? today <= graceDeadlineYmd : (daysOverdue <= effectiveGraceDays);
      if (stillInGrace) {
        if (!['ISOLATED','SUSPENDED','WALLED_GARDEN'].includes(targetStage)) {
          targetStage = canWall ? SUSPENSION_STAGES.WALLED_GARDEN : SUSPENSION_STAGES.GRACE;
          walled = canWall;
          targetStatus = canWall ? 'EXPIRED' : targetStatus; // expired validity, but restricted walled-garden (not hard reject)
          reason = `${currentDue > 0 ? 'Overdue' : 'Validity expired'}: grace period until ${ymd(graceUntil)}${walled ? ' (walled garden)' : ''}`;
        }
      } else {
        // beyond grace
        if (policy.auto_suspend) {
          if (isHotspot || (!(currentDue > 0) && !canWall)) {
            // HOTSPOT subscribers and pure validity expiry without walled garden:
            // hard-expire (never put HOTSPOT users into PPPoE walled garden).
            targetStage = SUSPENSION_STAGES.ISOLATED;
            targetStatus = 'EXPIRED';
            walled = false;
            reason = 'Validity expired beyond grace: expired';
          } else if (canWall) {
            targetStage = SUSPENSION_STAGES.WALLED_GARDEN;
            targetStatus = 'EXPIRED'; // expired validity + restricted walled-garden; pay online restores ACTIVE
            walled = true;
            reason = `${currentDue > 0 ? 'Overdue' : 'Validity expired'} beyond grace: walled garden isolation active`;
          } else if (policy.isolate_on_suspend) {
            targetStage = SUSPENSION_STAGES.ISOLATED;
            targetStatus = 'EXPIRED';
            walled = false;
            reason = `${currentDue > 0 ? 'Overdue' : 'Validity expired'} beyond grace: isolated/expired`;
          } else {
            targetStage = SUSPENSION_STAGES.SUSPENDED;
            targetStatus = 'EXPIRED';
            walled = false;
            reason = `${currentDue > 0 ? 'Overdue' : 'Validity expired'} beyond grace: expired`;
          }
        }
      }
    }
    // Self-heal legacy HOTSPOT rows stuck in WALLED_GARDEN from older code so
    // the next sweep drops walled_garden=false, disables /ip/hotspot/user, and
    // stops re-creating bogus /ppp/secret entries.
    if (isHotspot && (walled || targetStage === SUSPENSION_STAGES.WALLED_GARDEN)) {
      walled = false;
      const expOrSusp = ['EXPIRED', 'SUSPENDED'].includes(targetStatus) || daysOverdue > 0;
      targetStage = expOrSusp ? SUSPENSION_STAGES.ISOLATED : SUSPENSION_STAGES.NONE;
      if (expOrSusp && targetStatus === 'ACTIVE') targetStatus = 'EXPIRED';
      if (expOrSusp && /walled garden/i.test(String(reason || ''))) {
        reason = 'Validity expired beyond grace: expired';
      }
      lastWalledEnforcement.delete(s.id);
    }

    const stageChanged = targetStage !== String(ref.suspension_stage || 'NONE');
    const statusChanged = targetStatus !== String(ref.status || s.status);
    const walledChanged = walled !== !!(ref.walled_garden ?? s.walled_garden);
    const oldReason = ref.suspension_reason ?? s.suspension_reason ?? null;
    // Walled subscribers still need re-projection when a reconnect gives them
    // a NEW session IP (so IP-keyed firewall/captive entries can't lapse), but
    // doing it on every 60s sweep floods the router log and hammers the API.
    // Detect an IP change and re-apply immediately; otherwise re-apply only as
    // a 10-minute safety net.
    let walledIp: string | null = null;
    if (walled) {
      try {
        const sess = (await pool.query(`SELECT ip_address FROM subscriber_sessions WHERE subscriber_id=$1 AND ip_address IS NOT NULL ORDER BY updated_at DESC LIMIT 1`, [s.id])).rows[0];
        walledIp = (sess?.ip_address as string) || (s.ip_address as string) || null;
      } catch { /* best effort — fall back to periodic re-apply */ }
    } else {
      lastWalledEnforcement.delete(s.id);
    }
    const lastEnforced = lastWalledEnforcement.get(s.id);
    const walledIpChanged = walled && !!walledIp && lastEnforced?.ip !== walledIp;
    const walledReapplyDue = walled && (!lastEnforced || Date.now() - lastEnforced.at >= WALLED_REAPPLY_MS);
    const needsWalledReapply = walled && (walledIpChanged || walledReapplyDue);
    if (stageChanged || statusChanged || walledChanged || needsWalledReapply) {
      await pool.query(`UPDATE subscribers SET suspension_stage=$2, status=$3, walled_garden=$4, grace_until=$5, suspension_reason=$6, suspension_source=$7, updated_at=now() WHERE id=$1`,
        [s.id, targetStage, targetStatus, walled, graceUntil ? graceUntil.toISOString() : null, reason, targetStage === 'NONE' ? 'NONE' : 'POLICY']);
      // Only record a state-transition row; periodic walled re-projection is
      // operational noise, not a stage change.
      if (stageChanged || statusChanged || walledChanged) {
        await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,$2,$3,$4,$5::jsonb,$6)`,
          [s.id, statusChanged ? 'STATUS_CHANGE' : 'STAGE_CHANGE', targetStage, reason, JSON.stringify({ daysOverdue, daysToDue, currentDue, due: due ? ymd(due) : null, walled, validityExpired }), 'policy_engine']);
      }
      // Creation-expired rows are already reported at creation time; only alert
      // when a previously live subscriber is actually expired by policy.
      if (statusChanged && targetStatus === 'EXPIRED' && String(s.suspension_source || '').toUpperCase() !== 'CREATION') {
        await emitSubscriberEvent('SUBSCRIBER_EXPIRED', s.id, { from_status: s.status, reason: reason || null, stage: targetStage, source: 'policy' });
      }
      if (walled) lastWalledEnforcement.set(s.id, { ip: walledIp, at: Date.now() });

      // apply network enforcement (including walled-garden restriction profile/address-list/CoA)
      {
        const profileOverride = walled ? (policy.walled_garden_profile || 'izn-walled-garden') : undefined;
        const coaAction: 'DISCONNECT'|'COA' = ((targetStatus === 'SUSPENDED' || targetStatus === 'EXPIRED') && !walled) ? 'DISCONNECT' : 'COA';
        // Validity-expired (no money due) subscribers land on the expiry
        // captive page (/expired, address-list izn-expired); money-overdue
        // subscribers stay on the walled-garden page.
        const captive: 'expired'|'walled'|undefined = walled ? (currentDue > 0 ? 'walled' : 'expired') : undefined;
        const enforcementPayload = { status: targetStatus, stage: targetStage, walled_garden: walled, reason: reason || undefined, sendCoa: true, coaAction, profileOverride, coaRateLimit: walled ? '2M/2M' : undefined, addressList: walled ? (captive === 'expired' ? 'izn-expired' : 'izn-walled-garden') : undefined, captive };
        try {
          const applied = await applyProvisioningState(s.id, enforcementPayload);
          // applyProvisioningState returns ok:true even when an individual
          // router/RADIUS/CoA step failed. Do not silently record a successful
          // enforcement when the subscriber state was changed but the network
          // was not.
          const failed = Object.entries(applied?.results || {})
            .filter(([, v]: any) => v && v.ok === false && !v.skipped)
            .map(([k]) => k);
          if (failed.length) {
            await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'ENFORCEMENT_ERROR',$2,$3,$4::jsonb,'policy_engine')`,
              [s.id, targetStage, `Enforcement failed: ${failed.join(', ')}`, JSON.stringify({ failed, results: applied.results })]);
          }
        } catch (e:any) {
          await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'ENFORCEMENT_ERROR',$2,$3,$4::jsonb,'policy_engine')`, [s.id, targetStage, e.message, JSON.stringify({})]);
        }
        // Even a successful direct call can be undone by a reconnect/new IP;
        // queue the intended state so the worker can re-project it. Best-effort:
        // a sweep must never fail just because the outbox is unavailable.
        try { await enqueueEnforcement(s.id, enforcementPayload); } catch (e:any) { /* optional */ }
      }

      // Pay reminder: notify once when a subscriber first enters walled garden (restricted; portal-only pay to restore).
      // Best-effort; goes to noc_alerts + configured Telegram channel; never fails the sweep. (`walledChanged && walled`.)
      if (walled && walledChanged && targetStage === SUSPENSION_STAGES.WALLED_GARDEN) {
        try {
          await emitNocAlert({
            severity: currentDue > 0 ? 'WARNING' : 'INFO',
            source: 'BILLING',
            title: `Pay reminder: ${s.username}`,
            message: `${s.full_name || s.username} (${s.username}) ${currentDue > 0 ? `has ৳${currentDue} due` : 'validity expired'}; restricted portal-only — pay online to restore.`,
            details: { subscriber_id: s.id, username: s.username, client_code: s.client_code, current_due: currentDue, expiry_date: ref.expiry_date || s.expiry_date || null, due_date: due ? ymd(due) : null, reason: reason || null, captive: currentDue > 0 ? 'walled' : 'expired' },
            dedupeMinutes: 60,
          });
        } catch { /* optional */ }
      }
      actions.push({ subscriber_id: s.id, username: s.username, targetStage, targetStatus, walled_garden: walled, daysOverdue, daysToDue, reason });
    } else if (reason !== oldReason && ['WARNING', 'GRACE', 'WALLED_GARDEN', 'ISOLATED', 'SUSPENDED'].includes(targetStage)) {
      await pool.query(`UPDATE subscribers SET suspension_reason=$2, suspension_source='POLICY', updated_at=now() WHERE id=$1`, [s.id, reason]);
    }
  }
  return { ok: true, evaluated: subs.length, actions, policy: { grace_days: graceDays, warning_days: warnBefore, auto_suspend: !!policy.auto_suspend, isolate_on_suspend: !!policy.isolate_on_suspend, enable_walled_garden: !!policy.enable_walled_garden } };
}

/** Credit a reseller wallet from a VERIFIED gateway payment (reseller self-service recharge).
 *  Binds to a PENDING payment created by POST /api/resellers/:id/wallet/recharge-gateway;
 *  idempotent; enforces credit_limit; never trusts caller-supplied amount. */
export async function creditResellerWalletFromGatewayPayment(opts: { paymentRef: string; trxId?: string | null; raw?: any; verifiedAmount?: number }): Promise<any> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const pr = (await client.query('SELECT * FROM payments WHERE payment_ref=$1 FOR UPDATE', [opts.paymentRef])).rows[0];
    if (!pr) { await client.query('ROLLBACK'); return { ok: false, reason: 'payment not found' }; }
    const meta = (pr.gateway_response || {}) as any;
    if (meta.purpose !== 'RESELLER_WALLET_RECHARGE') { await client.query('ROLLBACK'); return { ok: false, reason: 'not a reseller wallet payment' }; }
    // Idempotency must be keyed on the ledger, NOT the payment status: a provider
    // callback may already have marked the payment COMPLETED without crediting the
    // wallet (see recordPaymentAndReactivate delegation). If the wallet transaction
    // exists we are done; if it does not, we must still credit exactly once.
    const already = await client.query(`SELECT 1 FROM reseller_wallet_transactions
      WHERE type='RECHARGE' AND (reference_id::text=$1 OR metadata->>'payment_ref'=$2) LIMIT 1`,
      [String(pr.id), pr.payment_ref]).catch(() => ({ rows: [] as any[] }));
    if (already.rows[0]) { await client.query('ROLLBACK'); return { ok: true, duplicate: true }; }
    // FAILED/CANCELLED can never credit. COMPLETED is allowed through when the
    // ledger has no matching wallet transaction yet (the bug this repairs).
    if (['FAILED', 'CANCELLED', 'REFUNDED'].includes(String(pr.status || '').toUpperCase())) {
      await client.query('ROLLBACK'); return { ok: false, reason: `payment is ${pr.status}` };
    }
    const resellerId = meta.reseller_id;
    const rr = (await client.query('SELECT * FROM resellers WHERE id=$1 FOR UPDATE', [resellerId])).rows[0];
    if (!rr) { await client.query('ROLLBACK'); return { ok: false, reason: 'reseller not found' }; }
    const amount = Number(pr.amount || 0);
    if (!(amount > 0)) { await client.query('ROLLBACK'); return { ok: false, reason: 'invalid amount' }; }
    // The provider-verified amount must equal the checkout amount; otherwise a
    // partial transfer would credit the full stored balance.
    if (opts.verifiedAmount != null) {
      const verified = Number(opts.verifiedAmount);
      if (!Number.isFinite(verified) || Math.abs(verified - amount) > 0.01) {
        await client.query('ROLLBACK');
        return { ok: false, reason: `verified amount ${verified} does not match checkout amount ${amount}` };
      }
    }
    const newBal = +(Number(rr.wallet_balance || 0) + amount).toFixed(2);
    const limit = Number(rr.credit_limit || 0);
    if (limit > 0 && newBal > limit) { await client.query('ROLLBACK'); return { ok: false, reason: `credit limit exceeded (${limit})` }; }
    await client.query(`UPDATE payments SET status='COMPLETED', verified_at=now(), trx_id=COALESCE($2,trx_id), updated_at=now() WHERE id=$1`, [pr.id, opts.trxId || null]);
    await client.query(`UPDATE resellers SET wallet_balance=$2, updated_at=now() WHERE id=$1`, [rr.id, newBal]);
    await client.query(`INSERT INTO reseller_wallet_transactions(reseller_id,type,direction,amount,balance_after,reference_type,reference_id,description,metadata,created_by)
      VALUES($1,'RECHARGE','CREDIT',$2,$3,'PAYMENT',$4,$5,$6::jsonb,$7)`,
      [rr.id, amount, newBal, pr.id, 'Gateway wallet recharge', JSON.stringify({ payment_ref: pr.payment_ref, trx_id: opts.trxId || null }), 'gateway']);
    await client.query('COMMIT');
    return { ok: true, balance: newBal, amount };
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}

export async function grantGracePeriod(subscriberId: string, days: number, reason = 'Manual grace period') {
  const n = Math.floor(Number(days));
  if (!Number.isFinite(n) || n < 1 || n > 90) throw new Error('days must be between 1 and 90');
  const sub = (await pool.query('SELECT id, status, expiry_date, expiry_at FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  if (!sub) throw new Error('Subscriber not found');
  if (['TERMINATED', 'LEFT'].includes(String(sub.status).toUpperCase())) throw new Error('Cannot grant grace to a terminated subscriber');
  const tz = await getBusinessTimezone();
  const now = new Date();
  const today = await getBusinessToday();
  const graceDate = addCalendarDays(today, n);
  const graceUntil = calendarYmd(graceDate);
  const nowParts = partsInTimezone(now, tz);
  const graceUntilAt = zonedWallClockToDate(
    { year: graceDate.getUTCFullYear(), month: graceDate.getUTCMonth() + 1, day: graceDate.getUTCDate() },
    { hour: nowParts.hour, minute: nowParts.minute, second: nowParts.second, ms: 0 },
    tz,
  ).toISOString();
  const policy = await getDefaultPolicy();
  const walled = !!policy.enable_walled_garden;
  const stage = walled ? SUSPENSION_STAGES.WALLED_GARDEN : SUSPENSION_STAGES.GRACE;
  const provisioning = { status: 'EXPIRED', stage, walled_garden: walled, reason: `${reason} until ${graceUntil}`, sendCoa: true, coaAction: (walled ? 'COA' : 'DISCONNECT') as 'COA' | 'DISCONNECT' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE subscribers SET status='EXPIRED', suspension_stage=$2, walled_garden=$3, grace_until=$4::timestamptz, suspension_reason=$5, suspension_source='GRACE_PROMISE', updated_at=now() WHERE id=$1`,
      [subscriberId, stage, walled, graceUntilAt, `${reason} (${n} day(s), until ${graceUntil})`]);
    await enqueueEnforcement(subscriberId, provisioning, client);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  const applied = await applyProvisioningState(subscriberId, provisioning).catch((e: any) => ({ ok: false, error: e?.message || String(e) }));
  await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'GRANTED','${stage}',$2,$3::jsonb,'admin')`,
    [subscriberId, `${reason} until ${graceUntil}`, JSON.stringify({ days: n, grace_until: graceUntil, walled_garden: walled })]).catch(() => {});
  const fresh = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  return { ok: true, days: n, grace_until: graceUntil, stage, walled_garden: walled, applied, subscriber: fresh };
}

export async function reactivateSubscriber(subscriberId: string, reason = 'Payment confirmed', opts: { force?: boolean; allowCreatedExpired?: boolean } = {}) {
  const start = Date.now();
  const current = (await pool.query('SELECT status, suspension_source, suspension_reason FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  // Close the last created-EXPIRED bypass: only the strict admin recharge
  // (activateCreatedExpired) and the reseller wallet activation may activate these.
  // Customer payment webhooks / manual confirm / queued reactivations are refused;
  // the money is still recorded, but the subscriber stays EXPIRED until recharged.
  if (current && String(current.suspension_source || '').toUpperCase() === 'CREATION' && !opts.allowCreatedExpired) {
    return { ok: false, blocked: true, reason: 'created-EXPIRED subscribers can only be activated via admin recharge or reseller wallet activation' };
  }
  const manuallySuspended = current && (
    String(current.suspension_source || '').toUpperCase() === 'MANUAL' ||
    /^manual/i.test(String(current.suspension_reason || ''))
  );
  if (manuallySuspended && !opts.force) {
    return { ok: true, skipped: true, reason: 'Manual suspension is preserved; use the explicit reactivate action' };
  }
  // Activate + durably queue the network projection in ONE transaction: if
  // the direct provisioning call below fails (router/RADIUS outage) or the
  // worker dies, the outbox row commits with the ACTIVE state and the worker
  // retries until the network actually matches. Previously reactivation had
  // no durable retry, so a paid subscriber could stay blocked indefinitely.
  const provisioning = { status: 'ACTIVE', stage: SUSPENSION_STAGES.NONE as string, walled_garden: false, reason, sendCoa: true, coaAction: 'COA' as const };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE subscribers SET status='ACTIVE', suspension_stage='NONE', walled_garden=false, grace_until=NULL, suspension_reason=NULL, suspension_source='NONE', updated_at=now() WHERE id=$1`, [subscriberId]);
    await enqueueEnforcement(subscriberId, provisioning, client);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  const applied = await applyProvisioningState(subscriberId, provisioning);
  await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'REACTIVATED','NONE',$2,$3::jsonb,'payment')`, [subscriberId, reason, JSON.stringify({ duration_ms: Date.now()-start, target_ms: 2000 })]);
  await emitSubscriberEvent('SUBSCRIBER_REACTIVATED', subscriberId, { from_status: current?.status || null, reason });
  return { ok: true, duration_ms: Date.now()-start, target_ms: 2000, applied };
}

/**
 * A signed webhook may only complete a checkout row at the amount that row was
 * created for. Package purchases must match the server price exactly (1-cent
 * tolerance); other purposes may still be partial payments but never exceed
 * the stored amount. Rejecting a short payment here keeps the checkout row
 * PENDING so a later correct payment can still activate the subscriber.
 */
export function webhookAmountMatchesPayment(pending: any, amt: number) {
  if (!pending || !Number.isFinite(amt) || amt <= 0) return false;
  const expected = Number(pending.amount || 0);
  if (!Number.isFinite(expected) || expected <= 0) return false;
  if (amt > expected + 0.01) return false;
  const purpose = String(pending.purpose || pending.gateway_response?.purpose || 'INVOICE_PAYMENT').toUpperCase();
  if (purpose === 'PACKAGE_PURCHASE' && amt < expected - 0.01) return false;
  // Wallet recharges are exact: the stored row is the amount the reseller
  // agreed to pay. Accepting a smaller webhook amount while crediting the full
  // stored amount minted wallet balance.
  if (purpose === 'RESELLER_WALLET_RECHARGE' && Math.abs(amt - expected) > 0.01) return false;
  return true;
}

/** Idempotent finance posting for a completed payment. Split out so a provider
 *  retry of an already-applied payment can still repair a missing ledger row. */
async function ensureFinanceForCompletedPayment(opts: { payment: any; gateway: string; trx?: string | null; subscriberId?: string | null; amount: number; currency?: string }) {
  const { payment, gateway, trx, subscriberId, amount } = opts;
  const ref = payment.payment_ref;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exists = await client.query(`SELECT 1 FROM finance_transactions WHERE reference_id=$1 LIMIT 1`, [ref]);
    if (!exists.rows?.length) {
      const method = String(gateway || 'CASH').toUpperCase();
      const accCode = method.includes('BANK') ? '1010' : (method.match(/BKASH|NAGAD|ROCKET|MFS/) ? '1020' : '1000');
      const cashAccR = await client.query('SELECT id FROM finance_accounts WHERE code=$1 LIMIT 1', [accCode]);
      const revAccR = await client.query("SELECT id FROM finance_accounts WHERE code='4000' LIMIT 1");
      await client.query(`INSERT INTO finance_transactions(txn_date,txn_type,method,amount,currency,reference_type,reference_id,subscriber_id,description,created_by)
        VALUES(COALESCE($1::date,CURRENT_DATE),'COLLECTION',$2,$3,$4,'PAYMENT',$5,$6,$7,'system')`,
        [payment.verified_at || payment.created_at, gateway || 'CASH', amount, opts.currency || 'BDT', ref, subscriberId, `Payment ${ref} (${gateway || ''}${trx ? ` ${trx}` : ''})`]);
      const cashAcc = cashAccR.rows[0]?.id, revAcc = revAccR.rows[0]?.id;
      if (cashAcc && revAcc) {
        const je = await client.query(`INSERT INTO finance_journal_entries(entry_no,entry_date,description,source_type,source_id,posted,created_by) VALUES($1,COALESCE($2::date,CURRENT_DATE),$3,'PAYMENT',$4,true,'system') RETURNING id`,
          [`JE-PAY-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`, payment.verified_at || payment.created_at, `Payment ${ref}`, String(ref)]);
        const jid = je.rows[0]?.id;
        if (jid) await client.query(`INSERT INTO finance_journal_lines(entry_id,account_id,debit,credit,memo) VALUES($1,$2,$3,0,'cash/mfs'),($1,$4,0,$3,'revenue')`, [jid, cashAcc, amount, revAcc]);
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  await auditLog({ action: 'PAYMENT_COMPLETED', entity_type: 'payment', entity_id: payment.id || ref, details: { gateway, amount, trx_id: trx, subscriber_id: subscriberId, invoice_id: payment.invoice_id || null } }).catch(() => {});
}

async function recordPaymentAndReactivateUnlocked(input: { gateway: string; amount: number; invoice_id?: string; subscriber_id?: string; trx_id?: string; method?: string; payer_number?: string; raw?: any; payment_ref?: string; currency?: string; status?: string; dedupe_key?: string; renew?: boolean; purpose?: string; package_id?: string }) {
  const amount = Number(input.amount || 0);
  if (!(amount > 0)) throw new Error('Invalid payment amount');
  const status = String(input.status || 'COMPLETED').toUpperCase();
  const trx = input.trx_id ? String(input.trx_id).trim() : null;

  // Purpose is trusted ONLY from the stored payment row (set at checkout by
  // portal/captive) or from an internal caller. Plugin-normalized webhook
  // fields / client payloads must never choose the purpose.
  const purposeFromInput = input.purpose ? String(input.purpose).toUpperCase() : null;
  const packageIdFromInput = input.package_id ? String(input.package_id) : null;
  let purposeFromRow: string | null = null;
  let packageIdFromRow: string | null = null;
  if (input.payment_ref) {
    // Keep the legacy purpose subquery intact for compatibility with existing
    // verifiers; the outer select adds the checkout-owned purpose/package cols.
    const pr = (await pool.query(`WITH meta AS (
        SELECT gateway_response->>'purpose' AS purpose FROM payments WHERE payment_ref=$1
      )
      SELECT p.purpose, p.package_id, meta.purpose AS meta_purpose,
             p.gateway_response->>'package_id' AS meta_package_id
      FROM payments p, meta WHERE p.payment_ref=$1`, [input.payment_ref]).catch(() => ({ rows: [] as any[] }))).rows[0];
    purposeFromRow = pr?.purpose || pr?.meta_purpose || null;
    packageIdFromRow = pr?.package_id || pr?.meta_package_id || null;
    // Reseller wallet recharges must credit the reseller wallet, never subscriber billing.
    // Provider callbacks (bKash execute, manual confirm) reach this function with the
    // payment_ref of a RESELLER_WALLET_RECHARGE payment; delegating here keeps a single
    // ledger path and prevents "payment COMPLETED but wallet never credited".
    if (String(purposeFromRow || '').toUpperCase() === 'RESELLER_WALLET_RECHARGE') {
      const credited = await creditResellerWalletFromGatewayPayment({ paymentRef: input.payment_ref, trxId: trx, raw: input.raw });
      return { ok: !!credited.ok, duplicate: !!credited.duplicate, reseller_wallet: credited, payment_ref: input.payment_ref, subscriber_id: null, reactivation: null };
    }
  }
  // A non-default purpose stored on the checkout row outranks any caller value.
  // The schema default INVOICE_PAYMENT means "unspecified" for legacy callers,
  // but remains the persisted value when no explicit purpose was set.
  const storedPurposeExplicit = !!purposeFromRow && String(purposeFromRow).toUpperCase() !== 'INVOICE_PAYMENT';
  const purpose = String((storedPurposeExplicit ? purposeFromRow : purposeFromInput) || purposeFromRow || 'INVOICE_PAYMENT').toUpperCase();
  const packageId = packageIdFromRow || packageIdFromInput || null;
  const purposeUpdate = storedPurposeExplicit ? purposeFromRow : purposeFromInput;
  const packagePurchase = purpose === 'PACKAGE_PURCHASE';
  // Prepayment entitlement is purpose-driven. LEGACY ONLY: rows created before
  // checkout carried purpose got the INVOICE_PAYMENT default; PORTAL-* refs then
  // implied renewal. Keep that behaviour only with no explicit purpose/renew.
  const legacyPortalRef = !storedPurposeExplicit && !purposeFromInput && input.renew == null && String(input.payment_ref || '').startsWith('PORTAL-');
  const shouldRenew = packagePurchase || input.renew === true || legacyPortalRef;

  // idempotency: if this transaction/payment already completed, return existing result without double-applying
  if (trx) {
    const existingByTrx = await pool.query(`SELECT * FROM payments WHERE gateway=$1 AND trx_id=$2 AND status='COMPLETED' ORDER BY verified_at DESC NULLS LAST, created_at DESC LIMIT 1`, [input.gateway, trx]);
    if (existingByTrx.rows[0]?.applied_at) {
      const p = existingByTrx.rows[0];
      const inv = p.invoice_id ? (await pool.query('SELECT * FROM invoices WHERE id=$1', [p.invoice_id])).rows[0] : null;
      // Repair a ledger row that was lost after the money was applied.
      await ensureFinanceForCompletedPayment({ payment: p, gateway: input.gateway, trx, subscriberId: p.subscriber_id, amount: Number(p.amount || 0), currency: p.currency }).catch(() => {});
      return { ok: true, duplicate: true, payment: p, invoice: inv, subscriber_id: p.subscriber_id, reactivation: null };
    }
  }
  if (input.payment_ref) {
    const existingByRef = await pool.query('SELECT * FROM payments WHERE payment_ref=$1', [input.payment_ref]);
    if (existingByRef.rows[0] && String(existingByRef.rows[0].status).toUpperCase() === 'COMPLETED' && status === 'COMPLETED' && existingByRef.rows[0].applied_at) {
      const p = existingByRef.rows[0];
      const inv = p.invoice_id ? (await pool.query('SELECT * FROM invoices WHERE id=$1', [p.invoice_id])).rows[0] : null;
      await ensureFinanceForCompletedPayment({ payment: p, gateway: input.gateway, trx, subscriberId: p.subscriber_id, amount: Number(p.amount || 0), currency: p.currency }).catch(() => {});
      return { ok: true, duplicate: true, payment: p, invoice: inv, subscriber_id: p.subscriber_id, reactivation: null };
    }
  }
  if (input.dedupe_key) {
    const existingByKey = await pool.query(`SELECT * FROM payments WHERE idempotency_key=$1 ORDER BY created_at DESC LIMIT 1`, [input.dedupe_key]);
    if (existingByKey.rows[0] && String(existingByKey.rows[0].status).toUpperCase() === 'COMPLETED' && existingByKey.rows[0].applied_at) {
      const p = existingByKey.rows[0];
      const inv = p.invoice_id ? (await pool.query('SELECT * FROM invoices WHERE id=$1', [p.invoice_id])).rows[0] : null;
      await ensureFinanceForCompletedPayment({ payment: p, gateway: input.gateway, trx, subscriberId: p.subscriber_id, amount: Number(p.amount || 0), currency: p.currency }).catch(() => {});
      return { ok: true, duplicate: true, payment: p, invoice: inv, subscriber_id: p.subscriber_id, reactivation: null };
    }
  }

  let invoice = null as any;
  if (input.invoice_id) {
    const ir = await pool.query('SELECT * FROM invoices WHERE id=$1', [input.invoice_id]);
    invoice = ir.rows[0] || null;
  }
  let subscriberId = input.subscriber_id || invoice?.subscriber_id || null;
  if (!subscriberId && input.payment_ref) {
    const pr = await pool.query('SELECT * FROM payments WHERE payment_ref=$1', [input.payment_ref]);
    if (pr.rows[0]?.subscriber_id) subscriberId = pr.rows[0].subscriber_id;
    if (!invoice && pr.rows[0]?.invoice_id) {
      const ir = await pool.query('SELECT * FROM invoices WHERE id=$1', [pr.rows[0].invoice_id]);
      invoice = ir.rows[0] || null; subscriberId = subscriberId || invoice?.subscriber_id;
    }
  }
  if (!subscriberId && trx) {
    // try to match by payer/trx hints later via SMS ingestion context; for now leave null
  }

  const payment_ref = input.payment_ref || `PAY-${Date.now()}-${Math.random().toString(36).slice(2,8).toUpperCase()}`;
  let payRes: any;
  try {
    payRes = await pool.query(`INSERT INTO payments (payment_ref, invoice_id, subscriber_id, gateway, method, amount, currency, status, trx_id, payer_number, gateway_response, verified_at, idempotency_key, purpose, package_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb, CASE WHEN $8='COMPLETED' THEN now() ELSE NULL END, $12, COALESCE($13::text,'INVOICE_PAYMENT'), NULLIF($14::text,'')::uuid)
      ON CONFLICT (payment_ref) DO UPDATE SET
        status=CASE WHEN payments.status='COMPLETED' THEN payments.status ELSE EXCLUDED.status END,
        trx_id=COALESCE(EXCLUDED.trx_id,payments.trx_id),
        payer_number=COALESCE(EXCLUDED.payer_number,payments.payer_number),
        gateway_response=COALESCE(payments.gateway_response,'{}'::jsonb) || COALESCE(EXCLUDED.gateway_response,'{}'::jsonb),
        verified_at=COALESCE(payments.verified_at, EXCLUDED.verified_at),
        purpose=COALESCE($15::text,payments.purpose),
        package_id=COALESCE(NULLIF($14::text,'')::uuid,payments.package_id),
        updated_at=now()
      RETURNING *`,
      [payment_ref, invoice?.id || input.invoice_id || null, subscriberId, input.gateway, input.method || null, amount, input.currency || 'BDT', status, trx, input.payer_number || null, JSON.stringify(input.raw || {}), input.dedupe_key || null,
       purpose, packageId, purposeUpdate]
    );
  } catch (e: any) {
    // Two concurrent deliveries can pass the read checks above. The database
    // uniqueness constraint is the real boundary: treat a conflict as a
    // duplicate and never apply money/state side effects twice.
    if (e?.code === '23505') {
      const existing = trx
        ? await pool.query(`SELECT * FROM payments WHERE gateway=$1 AND trx_id=$2 ORDER BY created_at DESC LIMIT 1`, [input.gateway, trx])
        : input.dedupe_key
          ? await pool.query(`SELECT * FROM payments WHERE idempotency_key=$1 ORDER BY created_at DESC LIMIT 1`, [input.dedupe_key])
          : { rows: [] as any[] };
      if (existing.rows[0]) {
        const p = existing.rows[0];
        const inv = p.invoice_id ? (await pool.query('SELECT * FROM invoices WHERE id=$1', [p.invoice_id])).rows[0] : null;
        return { ok: true, duplicate: true, payment: p, invoice: inv, subscriber_id: p.subscriber_id, reactivation: null };
      }
    }
    throw e;
  }
  const payment = payRes.rows[0];

  let updatedInvoice = invoice;
  let overpayment = 0;
  if (status === 'COMPLETED') {
    // Payment row, invoice allocation, advance credit and applied_at commit as
    // one unit. Without this transaction a crash between "invoice paid" and
    // "applied_at" made a provider retry allocate/credit the money again.
    const moneyClient = await pool.connect();
    try {
      await moneyClient.query('BEGIN');
      const locked = (await moneyClient.query('SELECT applied_at FROM payments WHERE id=$1 FOR UPDATE', [payment.id])).rows[0];
      if (locked?.applied_at) {
        await moneyClient.query('ROLLBACK');
        const inv = payment.invoice_id ? (await pool.query('SELECT * FROM invoices WHERE id=$1', [payment.invoice_id])).rows[0] : null;
        return { ok: true, duplicate: true, payment, invoice: inv, subscriber_id: subscriberId, reactivation: null };
      }
      const q = (text: string, params?: any[]) => moneyClient.query(text, params);
      const applyToInvoice = async (inv: any, applyAmount: number) => {
        const total = Number(inv.total_amount || inv.amount || 0);
        const paidBefore = Number(inv.paid_amount || 0);
        // due_amount is authoritative: waivers/credits may make it differ from
        // total_amount - paid_amount. Never recreate a waived due balance.
        const dueBefore = Number.isFinite(Number(inv.due_amount))
          ? Math.max(0, Number(inv.due_amount))
          : Math.max(0, total - paidBefore);
        const take = Math.min(Math.max(0, applyAmount), dueBefore);
        const paid = +Math.min(total, paidBefore + take).toFixed(2);
        const dueAmt = +Math.max(0, dueBefore - take).toFixed(2);
        const invStatus = dueAmt <= 0 ? 'PAID' : (paid > 0 ? 'PARTIAL' : inv.status);
        return (await q(`UPDATE invoices SET paid_amount=$2, due_amount=$3, status=$4, paid_at=CASE WHEN $4='PAID' THEN COALESCE(paid_at, now()) ELSE paid_at END, updated_at=now() WHERE id=$1 RETURNING *`,
          [inv.id, paid, dueAmt, invStatus])).rows[0];
      };

      // PACKAGE_PURCHASE buys validity, not collections: never let it settle an
      // (unrelated, already-open) invoice now. But the tender must not vanish
      // either: carry it as advance credit (below) so the next monthly invoice
      // generated for the purchased validity period settles from it instead of
      // double-billing the customer. Invoice payments keep the existing
      // allocation behaviour.
      if (!packagePurchase && invoice?.id) {
        const txInvoice = (await q('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [invoice.id])).rows[0] || invoice;
        overpayment = +Math.max(0, amount - Math.max(0, Number(txInvoice.due_amount || 0))).toFixed(2);
        updatedInvoice = await applyToInvoice(txInvoice, amount);
      } else if (!packagePurchase && !invoice && subscriberId) {
        // Advance/unallocated payment: apply to open invoices (oldest first).
        // Locking the rows keeps two different payments from both spending the
        // same stale due_amount.
        let remaining = amount;
        const openInvs = (await q(`SELECT * FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE') AND GREATEST(due_amount,0) > 0 ORDER BY COALESCE(due_date, issue_date, created_at) ASC, created_at ASC FOR UPDATE`, [subscriberId])).rows;
        for (const inv of openInvs) {
          if (remaining <= 0) break;
          const dueAmt = Number(inv.due_amount || 0);
          const take = Math.min(remaining, dueAmt);
          const upd = await applyToInvoice(inv, take);
          if (!updatedInvoice) updatedInvoice = upd;
          remaining = +(remaining - take).toFixed(2);
        }
        overpayment = +Math.max(0, remaining).toFixed(2);
      } else if (packagePurchase && subscriberId) {
        // No invoice is settled by a package purchase (above), so the whole
        // tender is unallocated cash: record it as advance credit via the
        // marker-guarded block below. It is consumed only when the next
        // monthly invoice is generated, never against already-open dues.
        overpayment = +amount.toFixed(2);
      }
      // Money beyond what was invoiced is subscriber advance credit. The
      // per-payment marker makes this idempotent even if a legacy retry path
      // bypasses the applied_at guard.
      if (overpayment > 0 && subscriberId) {
        await q(`WITH prev AS MATERIALIZED (
            SELECT COALESCE(advance_credit_applied,0) AS old_credit FROM payments WHERE id=$1
          ), upd AS (
            UPDATE payments SET advance_credit_applied=$2::numeric, updated_at=now()
             WHERE id=$1 AND COALESCE(advance_credit_applied,0) < $2::numeric
            RETURNING 1
          )
          UPDATE subscribers SET excess_amount=COALESCE(excess_amount,0)+($2::numeric-(SELECT old_credit FROM prev)), updated_at=now()
           WHERE id=$3 AND EXISTS (SELECT 1 FROM upd)`, [payment.id, overpayment, subscriberId]);
      }
      await q(`UPDATE payments SET applied_at=now(), updated_at=now() WHERE id=$1 AND applied_at IS NULL`, [payment.id]);
      await moneyClient.query('COMMIT');
    } catch (e) {
      await moneyClient.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      moneyClient.release();
    }
  }

  let reactivation: any = null;
  if (subscriberId) {
    await recalcSubscriberDue(subscriberId).catch(()=>{});
    if (status === 'COMPLETED') {
      await pool.query(`INSERT INTO wallet_transactions(subscriber_id, type, amount, reference_id, reference_type, description, metadata)
        VALUES($1,'CREDIT',$2,$3,$4,$5,$6::jsonb)`,
        [subscriberId, amount, payment.payment_ref, 'PAYMENT', `${invoice ? 'Invoice payment' : 'Advance payment'} via ${input.gateway}`, JSON.stringify({ invoice_id: invoice?.id || updatedInvoice?.id || null, trx_id: trx, advance: !invoice })]).catch(()=>{});
    }
    const due = await recalcSubscriberDue(subscriberId);
    const sub = (await pool.query('SELECT status, suspension_stage, walled_garden, suspension_source, package_name FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
    // Payment gates. PACKAGE_PURCHASE is a validity renewal: it must cover the
    // purchased package price even when the subscriber is not created-EXPIRED.
    // Other purposes keep the strict created-EXPIRED rule below.
    let reactivateBlocked = false;
    if (packagePurchase) {
      // The bought package is authoritative; fall back to the subscriber's
      // current package when a legacy checkout row has no package_id.
      let price = packageId
        ? Number((await pool.query('SELECT price FROM bandwidth_packages WHERE id=$1 LIMIT 1', [packageId]).catch(() => ({ rows: [] as any[] }))).rows[0]?.price || 0)
        : 0;
      if (!(price > 0) && sub?.package_name) {
        price = Number((await pool.query('SELECT price FROM bandwidth_packages WHERE name=$1 LIMIT 1', [sub.package_name]).catch(() => ({ rows: [] as any[] }))).rows[0]?.price || 0);
      }
      if (price > 0 && amount + 0.001 < price) reactivateBlocked = true;
    }
    if (sub && String(sub.suspension_source || '').toUpperCase() === 'CREATION' && String(sub.status || '').toUpperCase() === 'EXPIRED') {
      const pkgPriceRow = sub.package_name ? (await pool.query('SELECT price FROM bandwidth_packages WHERE name=$1 LIMIT 1', [sub.package_name]).catch(() => ({ rows: [] as any[] }))).rows[0] : null;
      const pkgPrice = Number(pkgPriceRow?.price || 0);
      const required = pkgPrice > 0 ? pkgPrice : 0;
      reactivateBlocked = reactivateBlocked || (required > 0 && amount + 0.001 < required);
    }
    const restricted = !!sub && (sub.status === 'SUSPENDED' || sub.status === 'EXPIRED' || String(sub.suspension_stage || 'NONE') !== 'NONE' || sub.walled_garden);
    const existingRef = payment.payment_ref || payment_ref;
    if (packagePurchase && !reactivateBlocked && status === 'COMPLETED' && String(sub?.status || '').toUpperCase() !== 'TERMINATED') {
      // A package purchase always extends validity — even for ACTIVE accounts
      // and even when unrelated invoices are still due. The recorded gateway
      // row is reused; no second payment, allocation or ledger posting.
      reactivation = await renewSubscriber(subscriberId, {
        amount, purpose, package_id: packageId || undefined,
        method: input.method || input.gateway || 'CASH', note: `Package purchase ${existingRef}`,
        recordPayment: false, existingPaymentRef: existingRef, skipLedger: true, skipAllocate: true,
      });
    } else if (!reactivateBlocked && !packagePurchase && status === 'COMPLETED' && due <= 0 && restricted) {
      if (shouldRenew) {
        // ONE payment only: renew using the payment just completed above; do not insert RENEW-*, re-allocate it, or post ledger entries twice.
        reactivation = await renewSubscriber(subscriberId, { amount, purpose, package_id: packageId || undefined, method: input.method || input.gateway || 'CASH', note: `Captive payment ${existingRef}`, recordPayment: false, existingPaymentRef: existingRef, skipLedger: true, skipAllocate: true });
      } else {
        reactivation = await reactivateSubscriber(subscriberId, `Payment confirmed (${input.gateway}${trx ? ' '+trx : ''})`);
      }
    }
  }

  // Finance posting is part of "payment completed", not an optional side
  // effect. If any required write fails, throw so the webhook stays
  // unprocessed and the provider retry can repair the ledger.
  if (status === 'COMPLETED') {
    await ensureFinanceForCompletedPayment({ payment, gateway: input.gateway, trx, subscriberId, amount, currency: input.currency || 'BDT' });
  }

  // Best-effort receipt notification
  try {
    if (status === 'COMPLETED' && subscriberId) {
      const sub = (await pool.query('SELECT full_name, phone FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
      if (sub?.phone) {
        await trySendTemplateToSubscriber(subscriberId, 'payment_received_sms', { name: sub.full_name, amount, trx_id: trx, invoice_number: updatedInvoice?.invoice_number, paid: updatedInvoice?.paid_amount, due: updatedInvoice?.due_amount }, { channel_type: 'SMS' }).catch(()=>{});
      }
    }
  } catch {}
  return { ok: true, duplicate: false, payment, invoice: updatedInvoice, subscriber_id: subscriberId, reactivation };
}

/** Serialize deliveries of the same payment across workers and API instances.
 *  Two provider retries that arrive together would otherwise both read
 *  "not applied" and allocate the money twice. The DB advisory lock is
 *  best-effort: if no connection can be acquired the payment still proceeds
 *  (the unique constraints + applied_at checks remain the final guard). */
export async function recordPaymentAndReactivate(input: Parameters<typeof recordPaymentAndReactivateUnlocked>[0]) {
  const lockKey = input.trx_id ? `trx:${input.gateway}:${input.trx_id}` : (input.payment_ref || input.dedupe_key ? `ref:${input.payment_ref || input.dedupe_key}` : '');
  if (!lockKey) return recordPaymentAndReactivateUnlocked(input);
  let client: any = null;
  try {
    client = await pool.connect();
    await client.query('SELECT pg_advisory_lock(hashtext($1), hashtext($2))', ['izandesk-payment', lockKey]);
    return await recordPaymentAndReactivateUnlocked(input);
  } catch (e: any) {
    // A lock/connection failure must not block a legitimate payment; the
    // idempotency keys and applied_at still prevent double application.
    if (client) { try { await client.query('SELECT pg_advisory_unlock(hashtext($1), hashtext($2))', ['izandesk-payment', lockKey]); } catch {} }
    if (e?.code === 'ECONNREFUSED' || e?.code === '57P01' || !client) return recordPaymentAndReactivateUnlocked(input);
    throw e;
  } finally {
    if (client) { try { await client.query('SELECT pg_advisory_unlock(hashtext($1), hashtext($2))', ['izandesk-payment', lockKey]); } catch {} client.release(); }
  }
}

/** Unified validity rule (shared by admin recharge + reseller wallet renewal):
 *  - If renewing before exact expiry_at (or future expiry_date when expiry_at is unset),
 *    extend from that expiry and preserve its exact business-timezone wall-clock time.
 *  - Otherwise start from `now` at the current business-timezone wall-clock time.
 *  All arithmetic runs in the configured business timezone (never host OS TZ). */
export async function computeNewExpiry(sub: any, pkg: any, extendDaysIn?: number, nowIn?: Date): Promise<{ newExpiry: string; oldExpiry: string | null; oldExpiryAt: string | null; extendLabel: string; newExpiryAt: string }> {
  const unit = String(pkg?.validity_unit || 'CALENDAR_MONTH').toUpperCase();
  const val = Math.max(1, Number(pkg?.validity_value || 1));
  const now = nowIn ? new Date(nowIn.getTime()) : new Date();
  const tz = await getBusinessTimezone();
  const todayYmd = ymdInTimezone(now, tz);
  const today = parseCalendarDate(todayYmd) as Date;
  const cur = parseCalendarDate(sub?.expiry_date);
  const curAtRaw = sub?.expiry_at ? new Date(sub.expiry_at) : null;
  const curAt = (curAtRaw && !Number.isNaN(curAtRaw.getTime())) ? curAtRaw : null;

  const isStillValid = curAt
    ? curAt.getTime() > now.getTime()
    : !!(cur && calendarYmd(cur) > todayYmd);

  // Explicit manual promise grace (`GRACE_PROMISE`) preserves the original anchor so promised days are not lost.
  const graceUntilRaw = sub?.grace_until ? new Date(sub.grace_until) : null;
  const graceUntil = (graceUntilRaw && !Number.isNaN(graceUntilRaw.getTime())) ? graceUntilRaw : null;
  const suspSource = String(sub?.suspension_source || '').toUpperCase();
  const withinGracePromise = !isStillValid && suspSource === 'GRACE_PROMISE' && !!cur && !!graceUntil && now.getTime() <= graceUntil.getTime();

  let baseDate: Date;
  let timeParts: ReturnType<typeof partsInTimezone>;
  if (isStillValid) {
    baseDate = curAt ? (parseCalendarDate(ymdInTimezone(curAt, tz)) as Date) : (cur as Date);
    timeParts = curAt ? partsInTimezone(curAt, tz) : partsInTimezone(now, tz);
  } else if (withinGracePromise) {
    baseDate = cur as Date;
    timeParts = curAt ? partsInTimezone(curAt, tz) : partsInTimezone(now, tz);
  } else {
    baseDate = today;
    timeParts = partsInTimezone(now, tz);
  }

  const extendDays = Math.floor(Number(extendDaysIn || 0));
  let exp: Date;
  let extendLabel: string;
  if (extendDays > 0) { exp = addCalendarDays(baseDate, extendDays); extendLabel = `+${extendDays} day(s)`; }
  else if (unit === 'DAYS') { exp = addCalendarDays(baseDate, val); extendLabel = `+${val} day(s)`; }
  else if (unit === 'MONTHS') { exp = addValidity(baseDate, val, 'MONTHS'); extendLabel = `+${val} month(s)`; }
  else { exp = addValidity(baseDate, 1, 'CALENDAR_MONTH'); extendLabel = '+1 calendar month'; }

  const expAt = zonedWallClockToDate(
    { year: exp.getUTCFullYear(), month: exp.getUTCMonth() + 1, day: exp.getUTCDate() },
    { hour: timeParts.hour, minute: timeParts.minute, second: timeParts.second, ms: timeParts.ms },
    tz,
  );
  return {
    newExpiry: calendarYmd(exp),
    oldExpiry: cur ? calendarYmd(cur) : (curAt ? ymdInTimezone(curAt, tz) : null),
    oldExpiryAt: curAt ? curAt.toISOString() : null,
    extendLabel,
    newExpiryAt: expAt.toISOString(),
  };
}

/** Business-timezone expiry boundary. `expiry_date`/`due_date` are stored as
 *  calendar dates (YYYY-MM-DD), not UTC instants, so compare them as dates in
 *  the configured business timezone. The rule is INCLUSIVE: a subscriber is
 *  already restricted ON the expiry day (the policy engine uses
 *  `daysOverdue >= 0`). Exported so the customer portal / captive pages can
 *  use the same boundary instead of `new Date(expiry_date) < Date.now()`,
 *  which only restricts after 00:00 UTC and allowed access all expiry day. */
export function expiryBoundaryYmd(expiryDate: any, tz: string): string | null {
  const raw = String(expiryDate || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const d = toDate(expiryDate);
  return d ? ymdInTimezone(d, tz) : null;
}

/** Shared "is validity already expired" check. Uses exact `expiry_at` timestamp
 *  when present; falls back to inclusive business-timezone date when null. */
export async function isValidityExpired(expiryDateOrSub: any, now = new Date(), expiryAtIn?: any): Promise<boolean> {
  const expiryAtRaw = expiryAtIn ?? (expiryDateOrSub && typeof expiryDateOrSub === 'object' && !(expiryDateOrSub instanceof Date) ? expiryDateOrSub.expiry_at : null);
  if (expiryAtRaw) {
    const dt = new Date(expiryAtRaw);
    if (!Number.isNaN(dt.getTime())) return now.getTime() >= dt.getTime();
  }
  const expiryDate = (expiryDateOrSub && typeof expiryDateOrSub === 'object' && !(expiryDateOrSub instanceof Date))
    ? expiryDateOrSub.expiry_date
    : expiryDateOrSub;
  const tz = await getBusinessTimezone();
  const boundary = expiryBoundaryYmd(expiryDate, tz);
  if (!boundary) return false;
  return ymdInTimezone(now, tz) >= boundary;
}

/** Post subscriber wallet + finance ledger rows for a completed payment INSIDE
 *  the caller's money transaction, keyed by payment_ref. Errors propagate so
 *  the whole payment rolls back instead of committing money with missing
 *  ledger rows (the previous post-commit best-effort inserts swallowed
 *  failures silently). Finance posting is idempotent per payment_ref. */
async function postPaymentLedgerTx(client: any, opts: { subscriberId: string; amount: number; paymentRef: string; method: string; walletDescription: string }) {
  const { subscriberId, amount, paymentRef, method, walletDescription } = opts;
  await client.query(`INSERT INTO wallet_transactions(subscriber_id, type, amount, reference_id, reference_type, description, metadata)
    VALUES($1,'CREDIT',$2,$3,'PAYMENT',$4,$5::jsonb)`,
    [subscriberId, amount, paymentRef, walletDescription, JSON.stringify({ payment_ref: paymentRef })]);
  const exists = await client.query(`SELECT 1 FROM finance_transactions WHERE reference_id=$1 LIMIT 1`, [paymentRef]);
  if (exists.rows?.length) return;
  const methodUp = String(method || 'CASH').toUpperCase();
  const accCode = methodUp.includes('BANK') ? '1010' : (methodUp.match(/BKASH|NAGAD|ROCKET|MFS/) ? '1020' : '1000');
  const cashAccR = await client.query('SELECT id FROM finance_accounts WHERE code=$1 LIMIT 1', [accCode]);
  const revAccR = await client.query("SELECT id FROM finance_accounts WHERE code='4000' LIMIT 1");
  await client.query(`INSERT INTO finance_transactions(txn_date,txn_type,method,amount,currency,reference_type,reference_id,subscriber_id,description,created_by)
    VALUES(CURRENT_DATE,'COLLECTION',$1,$2,'BDT','PAYMENT',$3,$4::uuid,$5,'system')`,
    [method, amount, paymentRef, subscriberId, `Payment ${paymentRef}`]);
  const cashAcc = cashAccR.rows[0]?.id, revAcc = revAccR.rows[0]?.id;
  if (cashAcc && revAcc) {
    const je = await client.query(`INSERT INTO finance_journal_entries(entry_no,entry_date,description,source_type,source_id,posted,created_by) VALUES($1,CURRENT_DATE,$2,'PAYMENT',$3,true,'system') RETURNING id`,
      [`JE-PAY-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`, `Payment ${paymentRef}`, paymentRef]);
    const jid = je.rows[0]?.id;
    if (jid) await client.query(`INSERT INTO finance_journal_lines(entry_id,account_id,debit,credit,memo) VALUES($1,$2,$3,0,'cash/mfs'),($1,$4,0,$3,'revenue')`, [jid, cashAcc, amount, revAcc]);
  }
}

/**
 * One-click admin renewal ("recharge"): extend the subscriber's validity by the
 * package validity (or an explicit day count) and, when an amount is charged,
 * record a completed payment that clears dues and triggers instant reactivation
 * (PPP secret / RADIUS / CoA) through recordPaymentAndReactivate().
 *
 * The new expiry is based on max(current expiry, today) so an already-expired
 * subscriber renews from today, not from the lapsed date.
 */
/** Strict single-transaction activation for created-EXPIRED (suspension_source='CREATION') subscribers.
 *  Recorded payment == package price (fallback subscriber monthly_bill) + activation commit together;
 *  no invoice at activation; a fresh tender is carried as advance credit (marker-guarded, exactly
 *  once) so the first post-activation invoice settles from it; nothing applied on any failure.
 *  Provisioning after commit is best-effort. */
export async function activateCreatedExpired(subscriberId: string, opts: { method?: string; note?: string; purpose?: string; package_id?: string; existingPaymentRef?: string; amount?: number; skipPaymentInsert?: boolean; skipLedger?: boolean } = {}) {
  const pre = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  if (!pre) throw new Error('Subscriber not found');
  if (String(pre.status).toUpperCase() !== 'EXPIRED' || String(pre.suspension_source || '').toUpperCase() !== 'CREATION') {
    throw new Error('activateCreatedExpired applies only to created-EXPIRED (suspension_source=CREATION) subscribers');
  }
  let pkg: any = null;
  if (pre.package_name) pkg = (await pool.query('SELECT price, validity_value, validity_unit FROM bandwidth_packages WHERE name=$1 LIMIT 1', [pre.package_name])).rows[0] || null;
  // A package purchase may change the plan: use the bought package's price and
  // validity when a package_id was stored on the payment.
  if (opts.package_id) {
    const bought = (await pool.query('SELECT price, validity_value, validity_unit FROM bandwidth_packages WHERE id=$1 LIMIT 1', [opts.package_id]).catch(() => ({ rows: [] as any[] }))).rows[0];
    if (bought) pkg = bought;
  }
  const pkgPrice = Number(pkg?.price || 0);
  let amount = pkgPrice > 0 ? pkgPrice : Number(pre.monthly_bill || 0);
  if (!(amount > 0)) throw new Error('A recorded payment >= package price is required to reactivate a created-EXPIRED subscriber');
  const { newExpiry, oldExpiry, oldExpiryAt, extendLabel, newExpiryAt } = await computeNewExpiry(pre, pkg);
  // An existingPaymentRef always means "reuse the recorded payment" unless the
  // caller explicitly opts out; skipPaymentInsert is the compatibility flag.
  const skipPaymentInsert = !!opts.existingPaymentRef && opts.skipPaymentInsert !== false;
  const payment_ref = skipPaymentInsert ? String(opts.existingPaymentRef) : `ADM-RECHARGE-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const purpose = String(opts.purpose || (skipPaymentInsert ? 'PACKAGE_PURCHASE' : 'INVOICE_PAYMENT')).toUpperCase();
  const method = String(opts.method || 'CASH').slice(0, 40);
  const provisioning = { status: 'ACTIVE', stage: SUSPENSION_STAGES.NONE, walled_garden: false, reason: `Admin recharge ${payment_ref}`, sendCoa: true, coaAction: 'COA' as const };

  const client = await pool.connect();
  let payment: any = null;
  try {
    await client.query('BEGIN');
    const locked = (await client.query('SELECT * FROM subscribers WHERE id=$1 FOR UPDATE', [subscriberId])).rows[0];
    if (!locked) throw new Error('Subscriber not found');
    if (String(locked.status).toUpperCase() !== 'EXPIRED' || String(locked.suspension_source || '').toUpperCase() !== 'CREATION') {
      throw new Error('Subscriber is no longer created-EXPIRED');
    }
    if (skipPaymentInsert) {
      // Reuse the already-recorded gateway payment: verify it exists and is
      // COMPLETED, and require its recorded amount to cover the package price.
      // No synthetic ADM-RECHARGE row or second ledger posting is created.
      payment = (await client.query('SELECT * FROM payments WHERE payment_ref=$1 FOR UPDATE', [payment_ref])).rows[0];
      if (!payment || String(payment.status || '').toUpperCase() !== 'COMPLETED') throw new Error('Recorded payment not found or not COMPLETED');
      const recorded = Number(payment.amount || 0);
      if (recorded + 0.001 < amount) throw new Error('A recorded payment >= package price is required to reactivate a created-EXPIRED subscriber');
      amount = recorded;
    } else {
      payment = (await client.query(`INSERT INTO payments(payment_ref, invoice_id, subscriber_id, gateway, method, amount, currency, status, verified_at, gateway_response, purpose, package_id)
        VALUES($1,NULL,$2::uuid,$3,$3,$4::numeric,'BDT','COMPLETED',now(),$5::jsonb,$6,$7::uuid) RETURNING *`,
        [payment_ref, subscriberId, method, amount, JSON.stringify({ type: 'ADMIN_CREATED_EXPIRED_RECHARGE', note: opts.note || null, extend: extendLabel, old_expiry_date: oldExpiry, new_expiry_date: newExpiry, package_price: pkgPrice }), purpose, opts.package_id || null])).rows[0];
    }
    // The recorded cash payment is the tender for this activation. It must
    // never be subtracted from pre-existing advance credit (the old code did
    // that, double-charging subscribers who had prepaid: their excess
    // vanished AND they paid cash). Pre-existing excess is preserved.
    // A FRESH payment inserted here (skipPaymentInsert=false) went through no
    // allocation path, so carry the tender as advance credit: the first
    // monthly invoice generated after activation settles from it instead of
    // double-billing the activation month. The payment row is marked with
    // advance_credit_applied=amount (same idempotent marker as the payment
    // recorder) so the credit is applied exactly once. Reused gateway
    // payments (skipPaymentInsert=true) already received their excess credit
    // in recordPaymentAndReactivate's money transaction — never add it twice.
    await client.query(`UPDATE subscribers SET status='ACTIVE', suspension_stage='NONE', walled_garden=false, suspension_source='NONE', suspension_reason=NULL, grace_until=NULL,
       expiry_date=$2, old_expiry_date=$3, expiry_at=$6::timestamptz, due_date=$2, next_bill_date=$2,
       excess_amount=COALESCE(excess_amount,0)+CASE WHEN $4::boolean THEN $5::numeric ELSE 0 END,
       updated_at=now() WHERE id=$1`,
      [subscriberId, newExpiry, oldExpiry, !skipPaymentInsert, amount, newExpiryAt || null]);
    if (!skipPaymentInsert && payment) {
      await client.query('UPDATE payments SET advance_credit_applied=$2::numeric, updated_at=now() WHERE id=$1 AND COALESCE(advance_credit_applied,0)=0',
        [payment.id, amount]);
    }
    await enqueueEnforcement(subscriberId, provisioning, client);
    if (!opts.skipLedger) {
      await postPaymentLedgerTx(client, { subscriberId, amount, paymentRef: payment_ref, method, walletDescription: `Admin recharge via ${method}` });
    }
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }

  // post-commit best-effort (mirrors recordPaymentAndReactivate extras; NOT inside the money transaction)
  try { await recalcSubscriberDue(subscriberId); } catch {}
  let reactivation: any = null;
  try { reactivation = await applyProvisioningState(subscriberId, provisioning); } catch (e: any) { reactivation = { ok: false, error: e.message }; }
  // Wallet/finance ledger rows were posted inside the money transaction
  // above (postPaymentLedgerTx); when a gateway payment was reused,
  // recordPaymentAndReactivate already posted them (skipLedger).
  try { await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'REACTIVATED','NONE',$2,$3::jsonb,'admin')`,
    [subscriberId, `Admin recharge ${payment_ref}`, JSON.stringify({ amount, payment_ref, expiry: newExpiry })]); } catch {}
  if (!opts.skipLedger) {
    try { await auditLog({ action: 'PAYMENT_COMPLETED', entity_type: 'payment', entity_id: payment?.id || payment_ref, details: { gateway: method, amount, subscriber_id: subscriberId, admin_recharge: true, created_expired_activation: true } }); } catch {}
  }

  const fresh = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  void scheduleSubscriberExpiryJob(subscriberId, newExpiryAt).catch(() => {});
  await emitSubscriberEvent('SUBSCRIBER_REACTIVATED', subscriberId, { from_status: 'EXPIRED', reason: `Admin recharge ${payment_ref}`, payment_ref, amount });
  return { ok: true, payment, reactivation, due: 0, extend: extendLabel, old_expiry_date: oldExpiry, old_expiry_at: oldExpiryAt, expiry_date: newExpiry, expiry_at: newExpiryAt, amount, method, subscriber: fresh };
}

/** Allocate a payment to open invoices inside an existing transaction (oldest first).
 *  Returns the remaining unallocated amount and the resulting subscriber due. */
async function allocatePaymentToOpenInvoicesTx(client: any, subscriberId: string, amount: number) {
  const open = await client.query(`SELECT * FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE') AND GREATEST(due_amount,0) > 0 ORDER BY COALESCE(due_date, issue_date, created_at) ASC, created_at ASC`, [subscriberId]);
  let remaining = amount;
  for (const inv of open.rows) {
    if (remaining <= 0) break;
    const total = Number(inv.total_amount || inv.amount || 0);
    const paidBefore = Number(inv.paid_amount || 0);
    // due_amount is authoritative: a waived invoice must not be resurrected by
    // recomputing total - paid. Same rule as applyToInvoice().
    const dueBefore = Number.isFinite(Number(inv.due_amount))
      ? Math.max(0, Number(inv.due_amount))
      : Math.max(0, total - paidBefore);
    const take = +Math.min(remaining, dueBefore).toFixed(2);
    if (!(take > 0)) continue;
    const paid = +Math.min(total, paidBefore + take).toFixed(2);
    const dueAfter = +Math.max(0, dueBefore - take).toFixed(2);
    await client.query(`UPDATE invoices SET paid_amount=$2, due_amount=$3, status=$4, paid_at=CASE WHEN $4='PAID' THEN COALESCE(paid_at, now()) ELSE paid_at END, updated_at=now() WHERE id=$1`,
      [inv.id, paid, dueAfter, dueAfter <= 0 ? 'PAID' : 'PARTIAL']);
    remaining = +(remaining - take).toFixed(2);
  }
  const dueRes = await client.query(`SELECT COALESCE(SUM(GREATEST(due_amount,0)),0)::numeric(12,2) AS due FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')`, [subscriberId]);
  return { due: Number(dueRes.rows[0]?.due || 0), remaining: +Math.max(0, remaining).toFixed(2) };
}

export async function renewSubscriber(subscriberId: string, opts: { amount?: number; method?: string; extendDays?: number; note?: string; recordPayment?: boolean; existingPaymentRef?: string; skipLedger?: boolean; skipAllocate?: boolean; purpose?: string; package_id?: string } = {}) {
  const sub = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  if (!sub) throw new Error('Subscriber not found');
  if (['TERMINATED', 'LEFT'].includes(String(sub.status).toUpperCase())) throw new Error('Cannot renew a terminated subscriber');
  // Expiry is exactly what a renewal fixes: even a manual expiry must restore
  // access (and re-create the purged PPP secret) once renewed.
  const wasExpired = String(sub.status).toUpperCase() === 'EXPIRED';

  let pkg: any = null;
  if (sub.package_name) {
    pkg = (await pool.query('SELECT price, validity_value, validity_unit FROM bandwidth_packages WHERE name=$1 LIMIT 1', [sub.package_name])).rows[0] || null;
  }
  // Package purchases carry the bought package on the payment row. Use its
  // validity (and price for the strict gate) when available, falling back to
  // the subscriber's current package as before.
  if (opts.package_id) {
    const bought = (await pool.query('SELECT price, validity_value, validity_unit FROM bandwidth_packages WHERE id=$1 LIMIT 1', [opts.package_id]).catch(() => ({ rows: [] as any[] }))).rows[0];
    if (bought) pkg = bought;
  }
  const { newExpiry, oldExpiry, oldExpiryAt, extendLabel, newExpiryAt } = await computeNewExpiry(sub, pkg, opts.extendDays);
  const packagePurchase = String(opts.purpose || '').toUpperCase() === 'PACKAGE_PURCHASE';
  // A reused gateway payment already exists; activateCreatedExpired must verify
  // and reuse it instead of inserting a second synthetic COMPLETED payment.
  const createdExpiredOpts = {
    method: opts.method, note: opts.note, purpose: opts.purpose, package_id: opts.package_id,
    ...(opts.existingPaymentRef ? { existingPaymentRef: opts.existingPaymentRef, amount: opts.amount, skipPaymentInsert: true, skipLedger: opts.skipLedger !== false } : {}),
  };

  // Payment-gated activation for created-EXPIRED subscribers: recorded payment == package price
  // (fallback: subscriber monthly_bill when no package row exists). No amount=0 free activation.
  if (String(sub.suspension_source || '').toUpperCase() === 'CREATION') {
    return await activateCreatedExpired(subscriberId, createdExpiredOpts);
  }
  let amount: number;
  if (opts.amount == null) {
    amount = Number(sub.price_override ?? sub.monthly_bill ?? pkg?.price ?? 0);
  } else {
    amount = Number(opts.amount);
  }
  if (!Number.isFinite(amount) || amount < 0) throw new Error('amount must be a non-negative number');
  if (packagePurchase && !(amount > 0)) throw new Error('PACKAGE_PURCHASE renewal requires a recorded payment');
  if (packagePurchase && Number(pkg?.price || 0) > 0 && amount + 0.001 < Number(pkg.price)) {
    throw new Error('PACKAGE_PURCHASE amount must cover the purchased package price');
  }
  if (!(amount > 0) && wasExpired) throw new Error('A recorded payment >= package price is required to reactivate an EXPIRED subscriber');
  const charged = amount > 0;
  const method = String(opts.method || 'CASH').slice(0, 40);
  const payment_ref = opts.existingPaymentRef || `RENEW-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const recordPayment = opts.recordPayment !== false;

  // Single transaction: payment record + invoice allocation/due/excess + subscriber
  // state (expiry/status) commit together. Provisioning, wallet ledger, finance and
  // notifications are post-commit best-effort (they must not roll money back).
  const client = await pool.connect();
  let payment: any = null;
  let due = 0;
  let activated = false;
  let raceCreatedExpired = false;
  // Overpayment after clearing open invoices. It belongs to the subscriber as
  // advance credit; the old code zeroed excess_amount on activation, so the
  // remainder silently disappeared.
  let creditRemainder = 0;
  try {
    await client.query('BEGIN');
    const locked = (await client.query('SELECT * FROM subscribers WHERE id=$1 FOR UPDATE', [subscriberId])).rows[0];
    if (!locked) throw new Error('Subscriber not found');
    if (['TERMINATED', 'LEFT'].includes(String(locked.status).toUpperCase())) throw new Error('Cannot renew a terminated subscriber');
    if (String(locked.suspension_source || '').toUpperCase() === 'CREATION') {
      // Raced into created-EXPIRED after the pre-read: fall through to the strict path.
      await client.query('ROLLBACK');
      raceCreatedExpired = true;
    } else {
      if (charged) {
        if (recordPayment) {
          payment = (await client.query(`INSERT INTO payments(payment_ref, invoice_id, subscriber_id, gateway, method, amount, currency, status, verified_at, gateway_response, purpose, package_id)
            VALUES($1,NULL,$2::uuid,$3,$4,$5::numeric,'BDT','COMPLETED',now(),$6::jsonb,$7,$8::uuid) RETURNING *`,
            [payment_ref, subscriberId, method, method, amount, JSON.stringify({ type: 'MANUAL_RENEW', note: opts.note || null, extend: extendLabel, old_expiry_date: oldExpiry, new_expiry_date: newExpiry }), String(opts.purpose || 'INVOICE_PAYMENT').toUpperCase(), opts.package_id || null]))
            .rows[0];
        } else {
          payment = (await client.query(`SELECT * FROM payments WHERE payment_ref=$1`, [payment_ref])).rows[0] || null;
        }
        if (opts.skipAllocate) {
          const dueRes = await client.query(`SELECT COALESCE(SUM(GREATEST(due_amount,0)),0)::numeric(12,2) AS due FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')`, [subscriberId]);
          due = Number(dueRes.rows[0]?.due || 0);
        } else {
          const alloc = await allocatePaymentToOpenInvoicesTx(client, subscriberId, amount);
          due = alloc.due;
          creditRemainder = alloc.remaining;
        }
      } else {
        const dueRes = await client.query(`SELECT COALESCE(SUM(GREATEST(due_amount,0)),0)::numeric(12,2) AS due FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')`, [subscriberId]);
        due = Number(dueRes.rows[0]?.due || 0);
      }
      // A charge that clears the due (or a validity renewal of an EXPIRED subscriber)
      // restores ACTIVE; a manual suspension on a due-free subscriber is preserved.
      // PACKAGE_PURCHASE is prepaid entitlement: it may activate even when
      // unrelated invoice dues remain (collections behaviour is unchanged).
      // A paid validity purchase restores expired/blocked access, but it must
      // not silently undo an explicit staff/manual suspension of a SUSPENDED
      // account. A manually expired (or expired-status) subscriber is restored
      // by an explicit paid renewal/reactivation.
      const manuallySuspended = String(locked.status).toUpperCase() === 'SUSPENDED'
        && (String(locked.suspension_source || '').toUpperCase() === 'MANUAL' || /^manual/i.test(String(locked.suspension_reason || '')));
      activated = (due <= 0 || packagePurchase) && (charged || String(locked.status).toUpperCase() === 'EXPIRED') && !manuallySuspended;
      const provisioning = { status: 'ACTIVE', stage: SUSPENSION_STAGES.NONE, walled_garden: false, reason: `Admin renewal ${payment_ref}`, sendCoa: true, coaAction: 'COA' as const };
      await client.query(
        `UPDATE subscribers SET expiry_date=$2, old_expiry_date=$3, expiry_at=$8::timestamptz, current_due=$4::numeric,
           due_date=CASE WHEN $5::boolean AND NOT $6::boolean THEN $2::date ELSE due_date END,
           status=CASE WHEN $5::boolean THEN 'ACTIVE' ELSE status END,
           suspension_stage=CASE WHEN $5::boolean THEN 'NONE' ELSE suspension_stage END,
           walled_garden=CASE WHEN $5::boolean THEN false ELSE walled_garden END,
           suspension_source=CASE WHEN $5::boolean THEN 'NONE' ELSE suspension_source END,
           suspension_reason=CASE WHEN $5::boolean THEN NULL ELSE suspension_reason END,
           grace_until=CASE WHEN $5::boolean THEN NULL ELSE grace_until END,
           excess_amount=CASE WHEN $7::numeric > 0 THEN COALESCE(excess_amount,0)+$7::numeric ELSE COALESCE(excess_amount,0) END,
           updated_at=now() WHERE id=$1`,
        [subscriberId, newExpiry, oldExpiry, due, activated, packagePurchase, creditRemainder, newExpiryAt || null],
      );
      if (activated) await enqueueEnforcement(subscriberId, provisioning, client);
      if (charged && payment && !opts.skipLedger) {
        await postPaymentLedgerTx(client, { subscriberId, amount, paymentRef: payment_ref, method, walletDescription: `Renewal via ${method}` });
      }
      await client.query('COMMIT');
    }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  if (raceCreatedExpired) return await activateCreatedExpired(subscriberId, createdExpiredOpts);

  // Post-commit provisioning (external calls; never inside the money transaction).
  let reactivation: any = null;
  if (activated) {
    try { reactivation = await applyProvisioningState(subscriberId, { status: 'ACTIVE', stage: SUSPENSION_STAGES.NONE, walled_garden: false, reason: `Admin renewal ${payment_ref}`, sendCoa: true, coaAction: 'COA' }); }
    catch (e: any) { reactivation = { ok: false, error: e.message }; }
    try { await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'REACTIVATED','NONE',$2,$3::jsonb,'admin')`,
      [subscriberId, `Admin renewal ${payment_ref}`, JSON.stringify({ expire: extendLabel, old_expiry_date: oldExpiry, new_expiry_date: newExpiry, amount })]); } catch {}
  }

  // Wallet/finance ledger rows were posted inside the money transaction
  // above (postPaymentLedgerTx) so they commit or roll back with the payment.
  if (charged && payment && !opts.skipLedger) {
    try { await auditLog({ action: 'PAYMENT_COMPLETED', entity_type: 'payment', entity_id: payment.id || payment_ref, details: { gateway: method, amount, subscriber_id: subscriberId, admin_renewal: true } }); } catch {}
    try {
      const s = (await pool.query('SELECT full_name, phone FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
      if (s?.phone) await trySendTemplateToSubscriber(subscriberId, 'payment_received_sms', { name: s.full_name, amount, invoice_number: null, paid: amount, due }, { channel_type: 'SMS' }).catch(() => {});
    } catch {}
  }

  const fresh = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  void scheduleSubscriberExpiryJob(subscriberId, newExpiryAt).catch(() => {});
  await emitSubscriberEvent('SUBSCRIBER_RENEWED', subscriberId, {
    old_expiry_date: oldExpiry, new_expiry_date: newExpiry, old_expiry_at: oldExpiryAt, new_expiry_at: newExpiryAt, amount, method, payment_ref: payment?.payment_ref || null,
  });
  return { ok: true, payment, reactivation, due, excess_credit: creditRemainder, extend: extendLabel, old_expiry_date: oldExpiry, old_expiry_at: oldExpiryAt, expiry_date: newExpiry, expiry_at: newExpiryAt, amount, method, subscriber: fresh };
}

export async function getBillingMetrics(scope?: ClientScope) {
  const tz = await getBusinessTimezone();
  const today = ymdInTimezone(new Date(), tz);
  const [counts, invAgg, payAgg, invCounts, captive] = await Promise.all([
    (() => { const params: any[] = []; const scoped = scopeWhereOrFalse(scope, 'subscribers', params); return pool.query(`SELECT
      COUNT(*) FILTER (WHERE status='ACTIVE')::int as active,
      COUNT(*) FILTER (WHERE status='SUSPENDED' OR suspension_stage IN ('ISOLATED','SUSPENDED'))::int as suspended,
      COUNT(*) FILTER (WHERE status='EXPIRED')::int as expired
      FROM subscribers WHERE deleted_at IS NULL AND UPPER(COALESCE(connection_type,'')) <> 'HOTSPOT'${scoped ? ` AND ${scoped}` : ''}`, params); })(),
    (() => { const params: any[] = [new Date().toISOString(), tz]; const scoped = subscriberIdScopeOrFalse(scope, 'subscriber_id', params); return pool.query(`SELECT COALESCE(SUM(total_amount),0)::numeric(12,2) as monthly_generated, COALESCE(SUM(due_amount),0)::numeric(12,2) as total_due FROM invoices WHERE to_char(COALESCE(issue_date, ($1::timestamptz AT TIME ZONE $2)::date),'YYYY-MM') = to_char($1::timestamptz AT TIME ZONE $2,'YYYY-MM')${scoped ? ` AND ${scoped}` : ''}`, params); })(),
    (() => { const params: any[] = [today, tz]; const scoped = subscriberIdScopeOrFalse(scope, 'subscriber_id', params); return pool.query(`SELECT COALESCE(SUM(amount) FILTER (WHERE (COALESCE(verified_at, created_at) AT TIME ZONE $2)::date = $1::date),0)::numeric(12,2) as today, COALESCE(SUM(amount) FILTER (WHERE to_char(COALESCE(verified_at, created_at) AT TIME ZONE $2,'YYYY-MM') = to_char($1::timestamptz AT TIME ZONE $2,'YYYY-MM')),0)::numeric(12,2) as month FROM payments WHERE status='COMPLETED'${scoped ? ` AND ${scoped}` : ''}`, params); })(),
    (() => { const params: any[] = []; const scoped = subscriberIdScopeOrFalse(scope, 'subscriber_id', params); return pool.query(`SELECT COUNT(*) FILTER (WHERE status='OVERDUE')::int as overdue, COUNT(*) FILTER (WHERE status IN ('UNPAID','PARTIAL','OVERDUE'))::int as unpaid FROM invoices${scoped ? ` WHERE ${scoped}` : ''}`, params); })(),
    (() => { const params: any[] = []; const scoped = scopeWhereOrFalse(scope, 'subscribers', params); return pool.query(`SELECT
      COUNT(*) FILTER (WHERE suspension_stage='WALLED_GARDEN' AND walled_garden=true)::int as walled_garden,
      COUNT(*) FILTER (WHERE suspension_stage='WALLED_GARDEN' AND walled_garden=true AND current_due > 0)::int as walled_due,
      COUNT(*) FILTER (WHERE suspension_stage='WALLED_GARDEN' AND walled_garden=true AND current_due <= 0)::int as walled_validity
      FROM subscribers WHERE deleted_at IS NULL AND UPPER(COALESCE(connection_type,'')) <> 'HOTSPOT'${scoped ? ` AND ${scoped}` : ''}`, params); })(),
  ]);
  return {
    activeSubscribers: Number(counts.rows[0]?.active || 0),
    suspendedDue: Number(counts.rows[0]?.suspended || 0),
    expiredThisMonth: Number(counts.rows[0]?.expired || 0),
    monthlyBillGenerated: Number(invAgg.rows[0]?.monthly_generated || 0),
    totalDueOutstanding: Number((await (() => { const params: any[] = []; const scoped = subscriberIdScopeOrFalse(scope, 'subscriber_id', params); return pool.query(`SELECT COALESCE(SUM(due_amount),0)::numeric(12,2) as d FROM invoices WHERE status IN ('UNPAID','PARTIAL','OVERDUE')${scoped ? ` AND ${scoped}` : ''}`, params); })()).rows[0]?.d || 0),
    todayCollections: Number(payAgg.rows[0]?.today || 0),
    thisMonthCollections: Number(payAgg.rows[0]?.month || 0),
    overdueInvoices: Number(invCounts.rows[0]?.overdue || 0),
    unpaidInvoices: Number(invCounts.rows[0]?.unpaid || 0),
    captiveWalledGarden: Number(captive.rows[0]?.walled_garden || 0),
    captiveWalledDue: Number(captive.rows[0]?.walled_due || 0),
    captiveWalledValidity: Number(captive.rows[0]?.walled_validity || 0),
  };
}

/** Signed, expiring share token for public invoice PDF/HTML links. */
function shareSecret() {
  return process.env.INVOICE_SHARE_SECRET || getJwtSecret();
}
export function signInvoiceToken(invoiceId: string, ttlSeconds = 7 * 24 * 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${invoiceId}.${exp}`;
  const sig = crypto.createHmac('sha256', shareSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
export function verifyInvoiceToken(invoiceId: string, token?: string | null): boolean {
  if (!token) return false;
  const parts = String(token).split('.');
  if (parts.length !== 3) return false;
  const [id, exp, sig] = parts;
  if (id !== invoiceId || !/^\d+$/.test(exp)) return false;
  if (Number(exp) < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto.createHmac('sha256', shareSecret()).update(`${id}.${exp}`).digest('base64url');
  try { return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)); } catch { return false; }
}

export async function listInvoices(query: any, scopePredicate?: (alias: string, params: any[]) => string) {
  const where: string[] = []; const params: any[] = [];
  if (query.subscriber_id) { params.push(query.subscriber_id); where.push(`i.subscriber_id=$${params.length}`); }
  if (query.status) { params.push(query.status); where.push(`i.status=$${params.length}`); }
  if (query.bill_month) { params.push(query.bill_month); where.push(`i.bill_month=$${params.length}`); }
  const scoped = scopePredicate?.('i', params);
  if (scoped) where.push(scoped);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const r = await pool.query(`SELECT i.*, s.status as subscriber_status FROM invoices i LEFT JOIN subscribers s ON s.id=i.subscriber_id ${whereSql} ORDER BY i.created_at DESC LIMIT 200`, params);
  return r.rows;
}

export async function getInvoiceWithItems(id: string) {
  const ir = await pool.query(
    `SELECT i.*, s.email AS subscriber_email, s.phone AS subscriber_phone
     FROM invoices i
     LEFT JOIN subscribers s ON s.id = i.subscriber_id
     WHERE i.id = $1`,
    [id],
  );
  if (!ir.rows[0]) return null;
  const items = (await pool.query('SELECT * FROM invoice_items WHERE invoice_id=$1 ORDER BY id', [id])).rows;
  return { ...ir.rows[0], items };
}

export async function ensureOverdueInvoiceStatuses() {
  const today = await getBusinessDateYmd();
  await pool.query(`UPDATE invoices SET status='OVERDUE', updated_at=now() WHERE status IN ('UNPAID','PARTIAL') AND due_date < $1::date AND due_amount > 0`, [today]);
}

/** Holder-checked scheduler lock. The old lock used a per-process holder
 *  (`pid:<pid>`) and a fixed TTL with no renewal: a sweep that ran longer
 *  than its TTL (55s for the due/outbox sweeps) silently lost exclusivity,
 *  and a manual trigger in the same process shared the holder, so overlapping
 *  runs raced. Locks now carry a unique holder per acquisition, are renewed
 *  by heartbeat while held (withSchedulerLock), and are released on
 *  completion. `tryAcquireSchedulerLock` keeps its boolean contract. */
export function schedulerLockHolder(): string {
  return `pid:${process.pid}:${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
}

export async function acquireSchedulerLock(name: string, ttlMs = 55_000, holder = schedulerLockHolder()): Promise<string | null> {
  const until = new Date(Date.now() + ttlMs);
  const r = await pool.query(`
    INSERT INTO billing_scheduler_locks(name, locked_until, holder, updated_at)
    VALUES($1,$2,$3,now())
    ON CONFLICT (name) DO UPDATE
      SET locked_until=EXCLUDED.locked_until, holder=EXCLUDED.holder, updated_at=now()
      WHERE billing_scheduler_locks.locked_until <= now()
    RETURNING name
  `, [name, until.toISOString(), holder]).catch(()=>({ rows: [] as any[] }));
  return r.rows?.[0] ? holder : null;
}

export async function renewSchedulerLock(name: string, holder: string, ttlMs = 55_000): Promise<boolean> {
  const until = new Date(Date.now() + ttlMs);
  const r = await pool.query(`UPDATE billing_scheduler_locks SET locked_until=$2, updated_at=now() WHERE name=$1 AND holder=$3 RETURNING name`,
    [name, until.toISOString(), holder]).catch(()=>({ rows: [] as any[] }));
  return !!r.rows?.[0];
}

export async function releaseSchedulerLock(name: string, holder: string): Promise<void> {
  await pool.query(`DELETE FROM billing_scheduler_locks WHERE name=$1 AND holder=$2`, [name, holder]).catch(() => {});
}

export async function tryAcquireSchedulerLock(name: string, ttlMs = 55_000, holder?: string) {
  return !!(await acquireSchedulerLock(name, ttlMs, holder || schedulerLockHolder()));
}

/** Run `fn` exclusively under a holder-checked lock, renewing the lease by
 *  heartbeat for as long as the job runs, then releasing it. Returns
 *  `{ skipped: 'lock' }` when another holder owns the lock. */
export async function withSchedulerLock<T>(name: string, ttlMs: number, fn: () => Promise<T>): Promise<T | { skipped: 'lock' }> {
  const holder = await acquireSchedulerLock(name, ttlMs);
  if (!holder) return { skipped: 'lock' };
  const heartbeatMs = Math.max(5_000, Math.floor(ttlMs / 3));
  const timer = setInterval(() => { void renewSchedulerLock(name, holder, ttlMs); }, heartbeatMs);
  (timer as any)?.unref?.();
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    await releaseSchedulerLock(name, holder);
  }
}

/** Due-policy sweep under the shared lock (manual route + scheduler). */
export async function runMonthlyAutoInvoicing(opts: { dryRun?: boolean; actor?: string } = {}) {
  const { getAutomationRule, recordAutomationRunStart, completeAutomationRun } = await import('./automation-rules');
  const rule = await getAutomationRule('monthly_auto_invoicing');
  const dryRun = typeof opts.dryRun === 'boolean' ? opts.dryRun : !!rule?.dry_run;
  const enabled = rule?.enabled ?? false;
  const started = Date.now();
  const run = await recordAutomationRunStart('monthly_auto_invoicing', 'scheduler', { dryRun, enabled });
  const client = await pool.connect();
  try {
    const lock = await client.query("SELECT pg_try_advisory_lock(hashtext('monthly_auto_invoicing')) AS ok");
    if (!lock.rows[0]?.ok) {
      await completeAutomationRun(run.id, { status: 'SKIPPED', details: { reason: 'lock_not_acquired' }, duration_ms: Date.now() - started });
      return { ok: false, skipped: 'lock_not_acquired' };
    }
    try {
      if (!enabled && !opts.actor) {
        await completeAutomationRun(run.id, { status: 'SKIPPED', details: { reason: 'disabled' }, duration_ms: Date.now() - started });
        return { ok: true, skipped: 'disabled' };
      }
      const bizToday = await getBusinessDateYmd();
      const candidates = (await client.query(`
        SELECT s.id FROM subscribers s
        WHERE s.status IN ('ACTIVE','EXPIRED','SUSPENDED')
          AND COALESCE(s.auto_suspend_enabled, true) = true
          AND s.billing_cycle_day IS NOT NULL
          AND s.billing_cycle_day = LEAST(EXTRACT(DAY FROM $1::date)::int, EXTRACT(DAY FROM (date_trunc('month', $1::date) + INTERVAL '1 month - 1 day'))::int)
          AND NOT EXISTS (
            SELECT 1 FROM invoices i WHERE i.subscriber_id=s.id AND date_trunc('month', i.issue_date)=date_trunc('month', $1::date)
          )
        LIMIT 500
      `, [bizToday])).rows;
      let created = 0; let failed = 0; const errors: any[] = [];
      for (const row of candidates) {
        try {
          if (!dryRun) {
            const sub = (await client.query('SELECT * FROM subscribers WHERE id=$1', [row.id])).rows[0];
            if (sub) await generateInvoiceForSubscriber(sub, { force: false });
            created++;
          } else {
            created++;
          }
        } catch (e: any) {
          failed++; errors.push({ id: row.id, error: e?.message || String(e) });
        }
      }
      const summary = { bizToday, candidates: candidates.length, created, failed, dryRun, errors: errors.slice(0, 10) };
      await completeAutomationRun(run.id, { status: failed ? 'PARTIAL' : 'SUCCESS', affected_count: created, details: summary, duration_ms: Date.now() - started });
      return { ok: true, ...summary };
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext('monthly_auto_invoicing'))").catch(() => {});
    }
  } finally {
    client.release();
  }
}

export async function runSubscriberAutoRenewCredit(opts: { dryRun?: boolean; actor?: string } = {}) {
  const { getAutomationRule, recordAutomationRunStart, completeAutomationRun } = await import('./automation-rules');
  const rule = await getAutomationRule('subscriber_auto_renew_credit');
  const dryRun = typeof opts.dryRun === 'boolean' ? opts.dryRun : !!rule?.dry_run;
  const enabled = rule?.enabled ?? false;
  const started = Date.now();
  const run = await recordAutomationRunStart('subscriber_auto_renew_credit', 'scheduler', { dryRun, enabled });
  const client = await pool.connect();
  try {
    const lock = await client.query("SELECT pg_try_advisory_lock(hashtext('subscriber_auto_renew_credit')) AS ok");
    if (!lock.rows[0]?.ok) {
      await completeAutomationRun(run.id, { status: 'SKIPPED', details: { reason: 'lock_not_acquired' }, duration_ms: Date.now() - started });
      return { ok: false, skipped: 'lock_not_acquired' };
    }
    try {
      if (!enabled && !opts.actor) {
        await completeAutomationRun(run.id, { status: 'SKIPPED', details: { reason: 'disabled' }, duration_ms: Date.now() - started });
        return { ok: true, skipped: 'disabled' };
      }
      const rows = (await client.query(`
        SELECT id, full_name, phone, monthly_bill, excess_amount, expiry_date
        FROM subscribers
        WHERE auto_renew = true
          AND status IN ('ACTIVE','EXPIRED')
          AND expiry_date IS NOT NULL
          AND expiry_date <= (CURRENT_DATE + INTERVAL '1 day')
          AND COALESCE(excess_amount,0) >= COALESCE(monthly_bill,0)
          AND COALESCE(monthly_bill,0) > 0
        LIMIT 200
      `)).rows;
      let renewed = 0; let failed = 0; const errors: any[] = [];
      for (const s of rows) {
        try {
          if (!dryRun) {
            await renewSubscriber(String(s.id), { amount: Number(s.monthly_bill || 0), method: 'CREDIT', note: 'Auto-renew from advance credit', recordPayment: true });
            if (s.phone) {
              await dispatchMessage({ channel_type: 'SMS', to: s.phone, body: `Dear ${s.full_name || 'Customer'}, your service was auto-renewed using advance credit. Thank you.`, related_type: 'subscriber', related_id: String(s.id), requireEnabled: false }).catch(() => null);
            }
          }
          renewed++;
        } catch (e: any) { failed++; errors.push({ id: s.id, error: e?.message || String(e) }); }
      }
      const summary = { candidates: rows.length, renewed, failed, dryRun, errors: errors.slice(0, 10) };
      await completeAutomationRun(run.id, { status: failed ? 'PARTIAL' : 'SUCCESS', affected_count: renewed, details: summary, duration_ms: Date.now() - started });
      return { ok: true, ...summary };
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext('subscriber_auto_renew_credit'))").catch(() => {});
    }
  } finally {
    client.release();
  }
}

export async function runDuePolicySweepLocked() {
  const out = await withSchedulerLock('billing-due-policy-sweep', 2 * 60 * 1000, async () => {
    await ensureOverdueInvoiceStatuses();
    return await evaluateDuePolicies();
  });
  return out;
}

/** FUP sweep under the shared lock (manual route + scheduler). */
export async function runFupSweepLocked() {
  const out = await withSchedulerLock('fup-enforcement-sweep', 5 * 60 * 1000, async () => {
    const res = await runFupEnforcementSweep();
    if (res.applied || res.cleared) console.log(`[FUP] evaluated=${res.evaluated} applied=${res.applied} cleared=${res.cleared} skipped=${res.skipped}`);
    return res;
  });
  return out;
}

/** Enforcement-outbox worker under the shared lock (scheduler). */
export async function runEnforcementOutboxLocked() {
  return await withSchedulerLock('enforcement-outbox-worker', 2 * 60 * 1000, async () => await processEnforcementOutbox());
}

function fupRateString(mbps: number) {
  const m = Math.max(1, Math.round(Number(mbps) || 1));
  return `${m}M/${m}M`;
}

type FupDecision = {
  capGb: number | null;
  fupMbps: number | null;
  usedBytes: number;
  capBytes: number;
  /** Monthly cap plus any rolled-over allowance. */
  effectiveCapBytes: number;
  rolloverBytes: number;
  dailyCapGb: number | null;
  dailyCapBytes: number;
  dailyUsedBytes: number | null;
  overDaily: boolean;
  weeklyCapGb: number | null;
  weeklyCapBytes: number;
  weeklyUsedBytes: number | null;
  overWeekly: boolean;
  blockAfterGb: number | null;
  blockAfterBytes: number;
  overBlock: boolean;
  shouldBlock: boolean;
  over: boolean;
  billingRestricted: boolean;
  exempt: boolean;
  shouldFup: boolean;
};

/** Hard-restrict rate applied past the block tier (portal/payment only). */
export const FUP_BLOCK_RATE = '256K/256K';

/** Pure profile resolution shared by manual evaluation and the sweep: when a
 *  subscriber has parental control, the FUP-limited variant preserves filtering.
 *  Billing restrictions / exemption are decided in decideFupState(). */
export function resolveFupProfile(sub: any, fupMbps: number | null, shouldFup: boolean): string | null {
  const parental = parentalProfileFor(sub, shouldFup ? fupMbps : null);
  if (parental) return parental;
  if (!shouldFup || !(Number(fupMbps) > 0)) return null;
  return `izn-fup-${Math.max(1, Math.round(Number(fupMbps) || 1))}m`;
}

export function decideFupState(sub: any, usedBytes: number, opts: { forceAction?: 'APPLY'|'CLEAR'; dailyUsedBytes?: number | null; weeklyUsedBytes?: number | null } = {}): FupDecision {
  const capGb = sub?.data_cap_gb != null ? Number(sub.data_cap_gb) : null;
  const fupMbps = sub?.fup_speed_mbps != null ? Number(sub.fup_speed_mbps) : null;
  const capBytes = monthlyCapBytes(capGb);
  const rolloverBytes = sub?.fup_rollover_enabled ? Math.max(0, Number(sub?.fup_rollover_bytes || 0)) : 0;
  const effectiveCapBytes = capBytes > 0 ? capBytes + rolloverBytes : 0;
  const used = Math.max(0, Number(usedBytes || 0));
  const dailyCapGb = sub?.fup_daily_cap_gb != null ? Number(sub.fup_daily_cap_gb) : null;
  const weeklyCapGb = sub?.fup_weekly_cap_gb != null ? Number(sub.fup_weekly_cap_gb) : null;
  const blockAfterGb = sub?.fup_block_after_gb != null ? Number(sub.fup_block_after_gb) : null;
  const dailyCapBytes = monthlyCapBytes(dailyCapGb);
  const weeklyCapBytes = monthlyCapBytes(weeklyCapGb);
  const blockAfterBytes = monthlyCapBytes(blockAfterGb);
  const dailyUsedBytes = opts.dailyUsedBytes == null ? null : Math.max(0, Number(opts.dailyUsedBytes || 0));
  const weeklyUsedBytes = opts.weeklyUsedBytes == null ? null : Math.max(0, Number(opts.weeklyUsedBytes || 0));
  const hasThrottle = !!fupMbps && fupMbps > 0;
  const overMonthly = effectiveCapBytes > 0 && hasThrottle && used > effectiveCapBytes;
  const overDaily = dailyCapBytes > 0 && hasThrottle && dailyUsedBytes != null && dailyUsedBytes > dailyCapBytes;
  const overWeekly = weeklyCapBytes > 0 && hasThrottle && weeklyUsedBytes != null && weeklyUsedBytes > weeklyCapBytes;
  const overBlock = blockAfterBytes > 0 && used > blockAfterBytes;
  const over = overMonthly || overDaily || overWeekly;
  const billingRestricted = String(sub?.status || '').toUpperCase() !== 'ACTIVE'
    || ['WALLED_GARDEN', 'ISOLATED', 'SUSPENDED'].includes(String(sub?.suspension_stage || '').toUpperCase())
    || !!sub?.walled_garden;
  const exempt = !!sub?.fup_exempt;
  let shouldFup = over && !billingRestricted && !exempt;
  let shouldBlock = overBlock && !billingRestricted && !exempt;
  if (shouldBlock) shouldFup = true;
  if (opts.forceAction === 'CLEAR') { shouldFup = false; shouldBlock = false; }
  // An explicit admin APPLY is allowed to bypass the data cap, but never a
  // billing restriction.
  if (opts.forceAction === 'APPLY') shouldFup = !!fupMbps && !billingRestricted;
  return { capGb, fupMbps, usedBytes: used, capBytes, effectiveCapBytes, rolloverBytes, dailyCapGb, dailyCapBytes, dailyUsedBytes, overDaily, weeklyCapGb, weeklyCapBytes, weeklyUsedBytes, overWeekly, blockAfterGb, blockAfterBytes, overBlock, shouldBlock, over, billingRestricted, exempt, shouldFup };
}

const FUP_SUB_SELECT = `
  SELECT s.id, s.username, s.password, s.connection_type, s.status, s.suspension_stage, s.walled_garden, s.ip_address, s.ipv6_address, s.ipv6_prefix, s.package_name, s.router_id, s.provisioning_mode, s.fup_exceeded, s.fup_exempt, s.fup_rollover_bytes, s.fup_rollover_month, s.fup_blocked,
         bp.profile_name, bp.data_cap_gb, bp.fup_speed_mbps, bp.fup_daily_cap_gb, bp.fup_weekly_cap_gb, bp.fup_block_after_gb, bp.fup_rollover_enabled
  FROM subscribers s
  LEFT JOIN bandwidth_packages bp ON bp.name=s.package_name`;

/** One execution path for both the manual endpoint and the periodic sweep. */
async function executeFupDecision(sub: any, d: FupDecision, opts: { forceAction?: 'APPLY'|'CLEAR'; reason?: string | null; usageSource?: string } = {}) {
  const was = !!sub.fup_exceeded;
  const wasBlocked = !!sub.fup_blocked;
  if (d.shouldFup === was && d.shouldBlock === wasBlocked && !opts.forceAction) {
    return { ok: true, changed: false, fup_exceeded: was, over_cap: d.over, used_bytes: d.usedBytes };
  }
  await pool.query('UPDATE subscribers SET fup_exceeded=$2, fup_blocked=$3, fup_applied_at=CASE WHEN $2 THEN now() ELSE NULL END, updated_at=now() WHERE id=$1', [sub.id, d.shouldFup, d.shouldBlock]);
  const effective: any = { ...sub, profile_name: sub.profile_name || sub.package_name || 'default' };
  const rl = d.shouldBlock ? FUP_BLOCK_RATE : (d.shouldFup && d.fupMbps ? fupRateString(d.fupMbps) : null);
  let radiusSyncOk = true, coaOk: any = null, routerOk: any = null;
  try { await syncSubscriberToRadiusDb(effective, { fupRateLimit: rl, fupExceeded: d.shouldFup }); } catch { radiusSyncOk = false; }
  try {
    const nas = await resolveNasForSubscriber(sub);
    if (nas?.radius_secret && nas?.host && sub.username) {
      const coa = await sendCoaPacket({ host: nas.host, port: Number(nas.coa_port || 3799), secret: String(nas.radius_secret), username: sub.username, action: 'COA', attributes: rl ? { 'Mikrotik-Rate-Limit': rl } : {} });
      coaOk = coa?.ok ?? null;
      // A CoA timeout means the NAS did not answer at all; a second
      // DISCONNECT attempt would just burn another timeout window. The
      // RADIUS DB sync above already throttles the next session.
      if (!coa.ok && !String(coa.error || '').includes('timeout')) {
        const dc = await sendCoaPacket({ host: nas.host, port: Number(nas.coa_port || 3799), secret: String(nas.radius_secret), username: sub.username, action: 'DISCONNECT' }).catch(()=>null);
        coaOk = dc?.ok ?? coaOk;
      }
    }
  } catch { coaOk = false; }
  // Direct router PPPoE (ROUTER mode): switch secret profile to the FUP (or
  // FUP+parental) profile, and restore the package profile when clearing.
  try {
    if (String(sub.provisioning_mode||'').toUpperCase() === 'ROUTER' && String(sub.connection_type||'').toUpperCase() !== 'HOTSPOT' && sub.router_id && sub.username) {
      const rr = (await pool.query('SELECT * FROM network_routers WHERE id=$1', [sub.router_id])).rows[0];
      if (rr && ['API','REST'].includes(String(rr.integration_mode||'').toUpperCase()) && rr.is_enabled !== false) {
        const prof = resolveFupProfile(sub, d.fupMbps, d.shouldFup);
        if (prof) {
          if (parentalProfileFor(sub, d.shouldFup ? d.fupMbps : null)) {
            await mikrotikEnsureParentalProfile(rr, { profileName: prof, rateLimit: rl || undefined }).catch(()=>{});
          } else if (d.shouldFup && d.fupMbps) {
            await mikrotikEnsureFupProfile(rr, { speedMbps: Number(d.fupMbps), profileName: prof }).catch(()=>{});
          }
          routerOk = await mikrotikSyncPppSecret(rr, { ...effective, profile_name: prof, profile: prof }).catch((e:any)=>({ ok:false, error: e.message }));
        } else {
          routerOk = await mikrotikSyncPppSecret(rr, { ...effective, profile_name: sub.profile_name || sub.package_name || 'default' }).catch((e:any)=>({ ok:false, error: e.message }));
        }
        try { await mikrotikDisconnectPppUser(rr, sub.username); } catch {}
      }
    }
  } catch { if (routerOk == null) routerOk = { ok: false }; }
  // Desired-vs-applied: the DB flag is written BEFORE the network calls above.
  // If RADIUS/CoA/router application failed, revert the flags to their prior
  // values so the next sweep sees desired != stored and retries. Keeping the
  // new flag meant over-cap users escaped throttling forever (or cleared
  // users stayed throttled) because unchanged-flag sweeps never re-apply.
  // The authoritative channel depends on provisioning mode: RADIUS-mode
  // subscribers are throttled by the RADIUS DB reply on their next session,
  // so a failed live CoA push alone must not revert the flag (the apply
  // still took effect — see the CoA fallback comment above). ROUTER-mode
  // secrets are authoritative when the router sync actually ran. A CoA-only
  // failure is recorded in the log details for visibility but leaves the
  // applied flag in place.
  const routerApplicable = String(sub.provisioning_mode || '').toUpperCase() === 'ROUTER' && !!sub.router_id && routerOk !== null;
  const networkOk = routerApplicable ? !(routerOk && routerOk.ok === false) : radiusSyncOk;
  if (!networkOk) {
    await pool.query('UPDATE subscribers SET fup_exceeded=$2, fup_blocked=$3, fup_applied_at=CASE WHEN $2 THEN fup_applied_at ELSE NULL END, updated_at=now() WHERE id=$1', [sub.id, was, wasBlocked]).catch(() => {});
  }
  try {
    await pool.query(`INSERT INTO fup_enforcement_logs(subscriber_id, action, over_cap, used_bytes, cap_gb, fup_speed_mbps, details)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [sub.id, d.shouldFup ? 'APPLIED' : 'CLEARED', d.over, d.usedBytes, d.capGb, d.fupMbps,
       JSON.stringify({ previous: was, rate_limit: rl, billing_restricted: d.billingRestricted, exempt: d.exempt, radius_sync_ok: radiusSyncOk, coa_ok: coaOk, router_ok: routerOk?.ok ?? null, network_ok: networkOk, retry_pending: !networkOk, router_mode: String(sub.provisioning_mode||'').toUpperCase()==='ROUTER', period: 'current_month', source: opts.usageSource || null, forced: opts.forceAction || null, reason: opts.reason || null, should_block: d.shouldBlock, over_block: d.overBlock, over_daily: d.overDaily, over_weekly: d.overWeekly, daily_used_bytes: d.dailyUsedBytes, weekly_used_bytes: d.weeklyUsedBytes, rollover_bytes: d.rolloverBytes })]);
  } catch {}
  return { ok: true, changed: networkOk, retry_pending: !networkOk, fup_exceeded: networkOk ? d.shouldFup : was, should_block: networkOk ? d.shouldBlock : wasBlocked, over_cap: d.over, over_daily: d.overDaily, over_weekly: d.overWeekly, over_block: d.overBlock, used_bytes: d.usedBytes, cap_gb: d.capGb, fup_speed_mbps: d.fupMbps, enforcement: { radius_sync_ok: radiusSyncOk, coa_ok: coaOk, router_ok: routerOk?.ok ?? null, network_ok: networkOk } };
}

/** Fetch daily/weekly window usage only when the package defines those caps. */
async function fupWindowUsage(sub: any): Promise<{ dailyUsedBytes?: number | null; weeklyUsedBytes?: number | null }> {
  const out: { dailyUsedBytes?: number | null; weeklyUsedBytes?: number | null } = {};
  try {
    if (sub?.fup_daily_cap_gb != null) {
      const d = await getSubscriberDailyUsage(String(sub.id), sub.username);
      out.dailyUsedBytes = d.error ? null : d.used_bytes;
    }
    if (sub?.fup_weekly_cap_gb != null) {
      const w = await getSubscriberWeeklyUsage(String(sub.id), sub.username);
      out.weeklyUsedBytes = w.error ? null : w.used_bytes;
    }
  } catch {}
  return out;
}

/**
 * Monthly FUP rollover, idempotent per Dhaka month: unused allowance from
 * last month (capped at one month) becomes this month's extra allowance.
 */
export async function applyFupRollover() {
  const monthKey = await dhakaMonthKey();
  if (!monthKey) return { ok: false, updated: 0 };
  const rows = (await pool.query(`${FUP_SUB_SELECT}
    WHERE s.username IS NOT NULL AND s.username <> '' AND s.status <> 'TERMINATED'
      AND COALESCE(bp.fup_rollover_enabled,false)=true AND bp.data_cap_gb IS NOT NULL
      AND COALESCE(s.fup_rollover_month,'') <> $1`, [monthKey]).catch(() => ({ rows: [] as any[] }))).rows;
  let updated = 0;
  for (const sub of rows) {
    const prev = await getSubscriberWindowUsage(String(sub.id), sub.username, DHAKA_PREV_MONTH_START_SQL, DHAKA_MONTH_START_SQL);
    if (prev.error) continue;
    const roll = computeRolloverBytes(sub.data_cap_gb, prev.used_bytes);
    await pool.query('UPDATE subscribers SET fup_rollover_bytes=$2, fup_rollover_month=$3, updated_at=now() WHERE id=$1', [sub.id, roll, monthKey]).catch(() => {});
    updated++;
  }
  return { ok: true, month: monthKey, updated };
}

export async function evaluateFupForSubscriber(subscriberId: string, opts: { forceAction?: 'APPLY'|'CLEAR'; reason?: string | null } = {}) {
  const rows = (await pool.query(`${FUP_SUB_SELECT} WHERE s.id=$1`, [subscriberId])).rows;
  const sub = rows[0];
  if (!sub) throw new Error('Subscriber not found');
  const usage = await getSubscriberMonthlyUsage(String(sub.id), sub.username);
  // A transient accounting failure must never clear an active FUP throttle.
  // Explicit admin APPLY/CLEAR is still allowed to act without usage data.
  if (!opts.forceAction && usage.error) {
    return { ok: false, changed: false, skipped: 'usage_unavailable', error: usage.error, fup_exceeded: !!sub.fup_exceeded, over_cap: false, used_bytes: 0 };
  }
  const windows = await fupWindowUsage(sub);
  return await executeFupDecision(sub, decideFupState(sub, usage.used_bytes, { ...opts, ...windows }), { ...opts, usageSource: usage.source });
}

export async function runFupEnforcementSweep() {
  // Monthly rollover first (idempotent per Dhaka month), then enforcement.
  await applyFupRollover().catch(() => null);
  // Best-effort: apply/remove RADIUS rate-limit for subscribers over the Dhaka
  // monthly cap. Billing suspension/walled-garden states take precedence.
  const rows = (await pool.query(`${FUP_SUB_SELECT}
    WHERE s.username IS NOT NULL AND s.username <> '' AND s.status <> 'TERMINATED'`)).rows;
  let applied = 0, cleared = 0, skipped = 0, errors = 0;

  // Bulk usage prefetch: the per-subscriber path paid one monthly query
  // (plus daily/weekly) per subscriber, and its history fallback could
  // seq-scan subscriber_session_history per row. Two grouped queries total.
  // If bulk yields nothing at all (e.g. empty accounting tables), fall back
  // to the per-subscriber path below to preserve exact legacy semantics.
  let monthlyMap: Map<string, any> | null = null;
  try {
    const bulk = await getBulkMonthlyUsage(rows.map((r: any) => ({ id: String(r.id), username: String(r.username || '') })));
    // Engage bulk only when accounting data exists; on an empty/fresh
    // accounting DB the per-subscriber path is equally correct (and fast).
    const anySignal = [...bulk.values()].some((v: any) => Number(v.used_bytes || 0) > 0 || v.source === 'session_history');
    if (anySignal) monthlyMap = bulk;
  } catch { monthlyMap = null; }
  const usernames = rows.map((r: any) => String(r.username || ''));
  const dailyMap = rows.some((r: any) => r.fup_daily_cap_gb != null)
    ? await getBulkWindowUsage(usernames, DHAKA_DAY_START_SQL).catch(() => new Map())
    : new Map<string, any>();
  const weeklyMap = rows.some((r: any) => r.fup_weekly_cap_gb != null)
    ? await getBulkWindowUsage(usernames, DHAKA_WEEK_START_SQL).catch(() => new Map())
    : new Map<string, any>();

  const processOne = async (sub: any) => {
    try {
      let usage: any = monthlyMap?.get(String(sub.id));
      if (!usage) {
        usage = await getSubscriberMonthlyUsage(String(sub.id), sub.username);
      }
      if (usage.error) { skipped++; return; }
      const windows = monthlyMap
        ? {
            dailyUsedBytes: sub.fup_daily_cap_gb != null ? (dailyMap.get(String(sub.username))?.error ? null : (dailyMap.get(String(sub.username))?.used_bytes ?? 0)) : undefined,
            weeklyUsedBytes: sub.fup_weekly_cap_gb != null ? (weeklyMap.get(String(sub.username))?.error ? null : (weeklyMap.get(String(sub.username))?.used_bytes ?? 0)) : undefined,
          }
        : await fupWindowUsage(sub);
      const decision = decideFupState(sub, usage.used_bytes, windows);
      const result = await executeFupDecision(sub, decision, { usageSource: usage.source });
      if ((result as any).retry_pending) errors++;
      else if (!result.changed) skipped++;
      else if (result.fup_exceeded) applied++; else cleared++;
    } catch { errors++; }
  };

  // Bounded concurrency: enforcement includes per-subscriber DB writes and
  // (for RADIUS/router-mode fleets) network calls; fully sequential sweeps
  // do not scale past a few hundred subscribers.
  const CONCURRENCY = 8;
  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    await Promise.all(rows.slice(i, i + CONCURRENCY).map(processOne));
  }
  return { ok: true, evaluated: rows.length, applied, cleared, skipped, errors };
}

async function runFup() {
  try {
    await withSchedulerRun('fup-enforcement-sweep', async () => await runFupSweepLocked());
  } catch (e:any) { console.error('[FUP] sweep failed', e.message); }
}

/** Retry durable provisioning work after router/RADIUS/CoA outages. A worker
 *  crash mid-flight leaves a PROCESSING row; the recovery query puts stale
 *  claims back into the retry queue. Never throws to the scheduler. */
export async function processEnforcementOutbox() {
  const summary = { ok: true, claimed: 0, done: 0, retried: 0, failed: 0 };
  try {
    // A worker crash must consume an attempt too, otherwise a repeatedly
    // re-claimed PROCESSING row would bypass the 8-attempt terminal limit.
    // Stale claims are superseded (not retried) when a newer job for the same
    // subscriber has overtaken them; remaining stale claims become FAILED.
    // The 2-minute threshold was shorter than a slow router apply, so a live
    // worker's row could be reclaimed and applied twice; claims now heartbeat
    // (updated_at) while processing and the stale window is 10 minutes.
    await pool.query(`UPDATE enforcement_outbox o SET status='SUPERSEDED', updated_at=now()
      WHERE o.status='PROCESSING' AND o.updated_at < now() - interval '10 minutes'
        AND EXISTS (SELECT 1 FROM enforcement_outbox n WHERE n.subscriber_id=o.subscriber_id AND n.created_at > o.created_at AND n.status IN ('PENDING','PROCESSING','DONE'))`).catch(() => {});
    await pool.query(`UPDATE enforcement_outbox SET status='FAILED', attempts=LEAST(attempts+1,8),
      last_error=COALESCE(last_error,'worker restarted before completion'),
      next_attempt_at=now() + interval '30 seconds', updated_at=now()
      WHERE status='PROCESSING' AND updated_at < now() - interval '10 minutes' AND attempts < 8`).catch(() => {});
    let rows: any[] = [];
    try {
      const claimed = await pool.query(`WITH due AS (
          SELECT id FROM enforcement_outbox o
          WHERE o.status IN ('PENDING','FAILED') AND o.attempts < 8 AND o.next_attempt_at <= now()
            AND NOT EXISTS (SELECT 1 FROM enforcement_outbox n WHERE n.subscriber_id=o.subscriber_id AND n.created_at > o.created_at AND n.status IN ('PENDING','PROCESSING','DONE'))
          ORDER BY o.created_at ASC LIMIT 25 FOR UPDATE SKIP LOCKED
        )
        UPDATE enforcement_outbox o SET status='PROCESSING', updated_at=now()
        FROM due WHERE o.id=due.id
        RETURNING o.id, o.subscriber_id, o.payload, o.attempts`);
      rows = claimed.rows || [];
    } catch {
      // Older PostgreSQL/compatible pools without SKIP LOCKED: still make progress.
      const claimed = await pool.query(`UPDATE enforcement_outbox SET status='PROCESSING', updated_at=now()
        WHERE id IN (SELECT o2.id FROM enforcement_outbox o2
          WHERE o2.status IN ('PENDING','FAILED') AND o2.attempts < 8 AND o2.next_attempt_at <= now()
            AND NOT EXISTS (SELECT 1 FROM enforcement_outbox n WHERE n.subscriber_id=o2.subscriber_id AND n.created_at > o2.created_at AND n.status IN ('PENDING','PROCESSING','DONE'))
          ORDER BY o2.created_at ASC LIMIT 25)
        RETURNING id, subscriber_id, payload, attempts`);
      rows = claimed.rows || [];
    }
    summary.claimed = rows.length;
    for (const row of rows) {
      // Heartbeat the claim while applying so the stale-reclaim above cannot
      // steal a long-running (slow router/RADIUS) apply and duplicate it.
      const heartbeat = setInterval(() => {
        void pool.query(`UPDATE enforcement_outbox SET updated_at=now() WHERE id=$1 AND status='PROCESSING'`, [row.id]).catch(() => {});
      }, 30 * 1000);
      (heartbeat as any)?.unref?.();
      try {
        const applied = await applyProvisioningState(String(row.subscriber_id), (row.payload && typeof row.payload === 'object' ? row.payload : {}) as AnyObj);
        // applyProvisioningState reports ok:true even when a nested router/RADIUS
        // step failed; treat those as retryable instead of marking DONE.
        const failed = Object.entries(applied?.results || {})
          .filter(([, v]: any) => v && v.ok === false && !v.skipped)
          .map(([k]) => k);
        if (failed.length) throw new Error(`Enforcement failed: ${failed.join(', ')}`);
        await pool.query(`UPDATE enforcement_outbox SET status='DONE', last_error=NULL, updated_at=now() WHERE id=$1`, [row.id]);
        summary.done++;
      } catch (e: any) {
        const attempts = Number(row.attempts || 0) + 1;
        const terminal = attempts >= 8;
        const backoff = Math.min(30 * Math.pow(2, attempts - 1), 1800); // 30s .. 30m
        const error = `${terminal ? '[terminal] ' : ''}${String(e?.message || e).slice(0, 2000)}`;
        await pool.query(`UPDATE enforcement_outbox SET status='FAILED', attempts=$2, last_error=$3,
          next_attempt_at=now()+($4::int * interval '1 second'), updated_at=now() WHERE id=$1`,
          [row.id, attempts, error, backoff]).catch(() => {});
        if (terminal) summary.failed++; else summary.retried++;
      } finally {
        clearInterval(heartbeat);
      }
    }
    return summary;
  } catch (e: any) {
    return { ...summary, ok: false, error: String(e?.message || e) };
  }
}

/** Detect EXPIRED PPPoE users who are ONLINE but NOT restricted to walled-garden (real leak). */
export async function runExpiredOnlineLeakAudit() {
  return withSchedulerLock('expired-online-leak-audit', 10 * 60 * 1000, async () => {
    const rows = (await pool.query(`
      SELECT s.id, s.client_code, s.full_name, s.username, s.status, s.router_id, s.walled_garden, s.suspension_stage,
             ss.ip_address AS session_ip, ss.updated_at AS session_updated_at, nr.name AS router_name
      FROM subscribers s
      LEFT JOIN LATERAL (
        SELECT status, ip_address, updated_at FROM subscriber_sessions x WHERE x.subscriber_id=s.id ORDER BY x.updated_at DESC LIMIT 1
      ) ss ON true
      LEFT JOIN network_routers nr ON nr.id=s.router_id
      WHERE s.deleted_at IS NULL
        AND UPPER(COALESCE(s.connection_type,''))='PPPOE'
        AND s.status='EXPIRED'
        AND UPPER(COALESCE(ss.status,''))='ONLINE'
        AND COALESCE(s.walled_garden,false)=false
        AND COALESCE(s.suspension_stage,'') <> 'WALLED_GARDEN'
    `)).rows;
    let notified = 0;
    for (const r of rows) {
      const key = `expired-online-leak:${r.id}:${r.session_ip || ''}`;
      const exists = await pool.query(`SELECT id FROM system_notifications WHERE dedupe_key=$1 AND created_at > now() - interval '6 hours' LIMIT 1`, [key]).catch(() => ({ rows: [] as any[] }));
      if (exists.rows[0]) continue;
      await pool.query(`INSERT INTO system_notifications(type, severity, title, message, entity_type, entity_id, dedupe_key, payload)
        VALUES('EXPIRED_PPP_ONLINE_UNRESTRICTED','warning',$1,$2,'subscriber',$3,$4,$5::jsonb)`,
        [
          `Expired PPPoE online (unrestricted): ${r.full_name || r.username || r.client_code}`,
          `${r.full_name || r.username} (${r.client_code || r.id}) is EXPIRED but still ONLINE at ${r.session_ip || 'unknown IP'} on ${r.router_name || 'router'}. Expected walled-garden restriction was not detected.`,
          r.id,
          key,
          JSON.stringify({ subscriber_id: r.id, username: r.username, session_ip: r.session_ip, router_id: r.router_id, router_name: r.router_name, status: r.status, suspension_stage: r.suspension_stage }),
        ]).catch(() => {});
      notified++;
    }
    return { ok: true, leaks: rows.length, notified };
  });
}

/** Reseller auto-renew sweep: for resellers with auto_renew_enabled, renew
 *  subscribers whose validity expires within the configured window, paid
 *  from the reseller wallet at the wholesale (price-book or margin) rate.
 *  One transaction per subscriber; insufficient balance simply skips. */
export async function runResellerAutoRenewSweep() {
  const resellers = (await pool.query(
    `SELECT * FROM resellers WHERE auto_renew_enabled=true AND status='ACTIVE'`,
  ).catch(() => ({ rows: [] as any[] }))).rows;
  let renewed = 0, skipped = 0;
  for (const reseller of resellers) {
    const daysBefore = Math.max(0, Math.min(90, Number(reseller.auto_renew_days_before ?? 3) || 0));
    const allowed = Math.max(0, Number(reseller.allowed_renew_days || 0) || 0);
    const windowDays = allowed > 0 ? Math.min(daysBefore, allowed) : daysBefore;
    const subs = (await pool.query(
      `SELECT id FROM subscribers
       WHERE reseller_id=$1 AND deleted_at IS NULL AND status IN ('ACTIVE','EXPIRED')
         AND COALESCE(suspension_source,'') <> 'MANUAL'
         AND expiry_date IS NOT NULL AND expiry_date <= CURRENT_DATE + ($2::int * INTERVAL '1 day')
       ORDER BY expiry_date ASC LIMIT 200`,
      [reseller.id, windowDays],
    ).catch(() => ({ rows: [] as any[] }))).rows;
    for (const srow of subs) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const rr = (await client.query('SELECT * FROM resellers WHERE id=$1 FOR UPDATE', [reseller.id])).rows[0];
        const sr = (await client.query('SELECT * FROM subscribers WHERE id=$1 FOR UPDATE', [srow.id])).rows[0];
        if (!sr || !['ACTIVE', 'EXPIRED'].includes(String(sr.status || '').toUpperCase())) throw new Error('skip');
        const pkg = sr.package_name
          ? (await client.query('SELECT id, price, validity_value, validity_unit FROM bandwidth_packages WHERE name=$1 LIMIT 1', [sr.package_name])).rows[0] : null;
        const retail = Number(pkg?.price || 0) > 0 ? Number(pkg.price) : Number(sr.monthly_bill || 0);
        const custom = pkg?.id
          ? (await client.query('SELECT wholesale_price FROM reseller_package_prices WHERE reseller_id=$1 AND package_id=$2 AND is_active=true LIMIT 1', [rr.id, pkg.id])).rows[0] : null;
        let wholesale: number, marginPct: number;
        if (custom && Number(custom.wholesale_price) >= 0) {
          wholesale = +Number(custom.wholesale_price).toFixed(2);
          marginPct = retail > 0 ? +Math.min(100, Math.max(0, (1 - wholesale / retail) * 100)).toFixed(2) : 0;
        } else {
          marginPct = Math.min(100, Math.max(0, Number(rr.buying_margin_percent || 0)));
          wholesale = +(retail * (1 - marginPct / 100)).toFixed(2);
        }
        const charge = wholesale > 0 ? wholesale : retail;
        if (!(charge > 0)) throw new Error('no billable package');
        if (Number(rr.wallet_balance || 0) < charge) {
          const already = (await pool.query(`SELECT 1 FROM system_notifications WHERE type='RESELLER_LOW_BALANCE' AND related_entity_type='reseller' AND related_entity_id=$1 AND created_at::date=CURRENT_DATE LIMIT 1`, [rr.id]).catch(()=>({rows:[]} as any))).rows[0];
          if (!already) {
            await pool.query(`INSERT INTO reseller_notifications(reseller_id,kind,title,message,severity) VALUES($1,'WALLET_LOW','Low wallet balance',$2,'warning')`, [rr.id, `Auto-renew skipped for ${sr.full_name || sr.client_code || sr.username}: wallet ${Number(rr.wallet_balance||0).toFixed(2)} < required ${charge.toFixed(2)}.`]).catch(() => null);
            await pool.query(`INSERT INTO system_notifications(type, message, target_role, related_entity_type, related_entity_id) VALUES('RESELLER_LOW_BALANCE',$1,'SUPER_ADMIN','reseller',$2)`, [`Reseller ${rr.company_name || rr.id} low balance: cannot auto-renew ${sr.full_name || sr.client_code || sr.username} (need ${charge.toFixed(2)}).`, rr.id]).catch(() => null);
          }
          throw new Error('insufficient wallet balance');
        }
        // Allocate to open invoices (due_amount is authoritative).
        let remaining = charge;
        const open = (await client.query(`SELECT * FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE') AND GREATEST(due_amount,0)>0 ORDER BY COALESCE(due_date, issue_date, created_at) ASC FOR UPDATE`, [sr.id])).rows;
        for (const inv of open) {
          if (remaining <= 0) break;
          const total = Number(inv.total_amount || inv.amount || 0);
          const take = +Math.min(remaining, Math.max(0, Number(inv.due_amount || 0))).toFixed(2);
          if (!(take > 0)) continue;
          const paid = +Math.min(total, Number(inv.paid_amount || 0) + take).toFixed(2);
          const dueAfter = +Math.max(0, Number(inv.due_amount || 0) - take).toFixed(2);
          await client.query(`UPDATE invoices SET paid_amount=$2, due_amount=$3, status=$4, paid_at=CASE WHEN $4='PAID' THEN COALESCE(paid_at,now()) ELSE paid_at END, updated_at=now() WHERE id=$1`,
            [inv.id, paid, dueAfter, dueAfter <= 0 ? 'PAID' : 'PARTIAL']);
          remaining = +(remaining - take).toFixed(2);
        }
        const dueRes = (await client.query(`SELECT COALESCE(SUM(GREATEST(due_amount,0)),0)::numeric(12,2) AS due FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')`, [sr.id])).rows[0];
        const newDue = Number(dueRes?.due || 0);
        const { newExpiry, newExpiryAt } = await computeNewExpiry(sr, pkg);
        await client.query(`UPDATE subscribers SET current_due=$2::numeric, expiry_date=$3, expiry_at=$5::timestamptz,
          status=CASE WHEN $2::numeric<=0 THEN 'ACTIVE' ELSE status END,
          suspension_stage=CASE WHEN $2::numeric<=0 THEN 'NONE' ELSE suspension_stage END,
          suspension_source=CASE WHEN $2::numeric<=0 THEN 'NONE' ELSE suspension_source END,
          walled_garden=CASE WHEN $2::numeric<=0 THEN false ELSE walled_garden END,
          excess_amount=CASE WHEN $4::numeric>0 THEN COALESCE(excess_amount,0)+$4::numeric ELSE COALESCE(excess_amount,0) END,
          updated_at=now() WHERE id=$1`,
          [sr.id, newDue, newExpiry, remaining, newExpiryAt || null]);
        const pref = `RAUTO-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const payment = (await client.query(`INSERT INTO payments(payment_ref, invoice_id, subscriber_id, gateway, method, amount, currency, status, trx_id, payer_info, gateway_response, verified_at)
          VALUES($1,NULL,$2::uuid,'RESELLER_WALLET','WALLET_DEDUCTION',$3::numeric,'BDT','COMPLETED',$4,$5::jsonb,$6::jsonb,now()) RETURNING *`,
          [pref, sr.id, charge, pref, JSON.stringify({ reseller_id: rr.id, auto_renew: true }), JSON.stringify({ type: 'RESELLER_AUTO_RENEWAL', retail, marginPct, wholesale: charge })])).rows[0];
        const newBal = +(Number(rr.wallet_balance || 0) - charge).toFixed(2);
        await client.query('UPDATE resellers SET wallet_balance=$2::numeric, updated_at=now() WHERE id=$1', [rr.id, newBal]);
        const wtx = (await client.query(`INSERT INTO reseller_wallet_transactions(reseller_id,type,direction,amount,balance_after,reference_type,reference_id,subscriber_id,description,metadata,created_by)
          VALUES($1::uuid,'SUBSCRIBER_RENEWAL','DEBIT',$2::numeric,$3::numeric,'PAYMENT',$4,$5::uuid,$6,$7::jsonb,'auto-renew-sweep') RETURNING *`,
          [rr.id, charge, newBal, payment.id, sr.id, `Auto-renewed ${sr.full_name || sr.client_code || sr.username} (retail ${retail}, margin ${marginPct}%, charged ${charge})`, JSON.stringify({ retail, marginPct, wholesale: charge, auto_renew: true })])).rows[0];
        const ispShare = +(retail - charge).toFixed(2);
        await client.query(`INSERT INTO reseller_share_entries(reseller_id, subscriber_id, payment_ref, wallet_transaction_id, retail_amount, partner_share, isp_share, margin_percent, package_name, period_month, metadata)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,(date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka'))::date,$10::jsonb)`,
          [rr.id, sr.id, pref, wtx?.id || null, retail, charge, ispShare >= 0 ? ispShare : 0, marginPct, sr.package_name || null, JSON.stringify({ retail, marginPct, wholesale: charge, auto_renew: true })]).catch(() => null);
        await client.query(`INSERT INTO reseller_notifications(reseller_id,kind,title,message,severity) VALUES($1,'PAYMENT','Auto-renewal',$2,'success')`,
          [rr.id, `Auto-renewed ${sr.full_name || sr.client_code || sr.username} for ${charge} from wallet.`]).catch(() => null);
        await client.query('COMMIT');
        renewed++;
        if (newDue <= 0 && String(sr.status || '').toUpperCase() === 'EXPIRED') {
          await reactivateSubscriber(sr.id, `Reseller auto-renewal ${pref}`, { allowCreatedExpired: true }).catch(() => null);
        }
        void scheduleSubscriberExpiryJob(sr.id, newExpiryAt).catch(() => {});
        await emitSubscriberEvent('SUBSCRIBER_RENEWED', sr.id, { amount: charge, method: 'RESELLER_WALLET_AUTO', payment_ref: pref, by: 'auto-renew-sweep' }).catch(() => null);
      } catch (e: any) {
        await client.query('ROLLBACK').catch(() => null);
        if (e?.message !== 'skip') skipped++;
      } finally { client.release(); }
    }
  }
  return { ok: true, renewed, skipped };
}

/** Schedule a BullMQ delayed cutoff job at the exact `expiryAt` timestamp.
 *  Job ID includes the target epoch so renewals create a new job; when a stale
 *  job wakes up, `expireSubscriberAtCutoff` verifies `sub.expiry_at` under a row lock. */
export async function scheduleSubscriberExpiryJob(subscriberId: string, expiryAt: string | Date | null | undefined) {
  if (!subscriberId || !expiryAt || !isQueuesActive()) return { scheduled: false };
  const dt = new Date(expiryAt);
  const ms = dt.getTime();
  if (!Number.isFinite(ms)) return { scheduled: false };
  const delayMs = Math.max(0, ms - Date.now());
  return await enqueueJob(
    'billing',
    'expire-subscriber',
    { subscriberId: String(subscriberId), expectedExpiryAt: dt.toISOString(), reason: 'Validity expired' },
    undefined,
    { jobId: `expire-${subscriberId}-${ms}`, delayMs },
  );
}

/** Exact-time cutoff handler: verifies the subscriber is still due at `now()`,
 *  then puts non-hotspot subscribers into immediate Walled Garden (or ISOLATED
 *  when walled garden is disabled / HOTSPOT) in one transaction + outbox. */
export async function expireSubscriberAtCutoff(
  subscriberId: string,
  opts: { expectedExpiryAt?: string | null; reason?: string } = {},
) {
  const policy = await getDefaultPolicy();
  if (!policy.auto_suspend) return { skipped: true, reason: 'auto_suspend disabled' };
  const now = new Date();
  const client = await pool.connect();
  let sub: any = null;
  let enforcementPayload: AnyObj | null = null;
  let targetStatus = 'EXPIRED';
  let targetStage: string = SUSPENSION_STAGES.WALLED_GARDEN;
  let walled = false;
  let currentDue = 0;
  let reason = String(opts.reason || 'Validity expired');
  try {
    await client.query('BEGIN');
    sub = (await client.query('SELECT * FROM subscribers WHERE id=$1 FOR UPDATE', [subscriberId])).rows[0];
    if (!sub || sub.deleted_at) { await client.query('ROLLBACK'); return { skipped: true, reason: 'not found' }; }
    const curStatus = String(sub.status || '').toUpperCase();
    const curSource = String(sub.suspension_source || '').toUpperCase();
    if (['TERMINATED', 'LEFT'].includes(curStatus)) { await client.query('ROLLBACK'); return { skipped: true, reason: curStatus }; }
    if (sub.auto_discovered === true || sub.auto_discovered === 't') { await client.query('ROLLBACK'); return { skipped: true, reason: 'auto_discovered' }; }
    if (sub.auto_suspend_enabled === false) { await client.query('ROLLBACK'); return { skipped: true, reason: 'auto_suspend_enabled=false' }; }
    if (curSource === 'MANUAL' || (curSource === 'CREATION' && curStatus !== 'ACTIVE')) {
      await client.query('ROLLBACK'); return { skipped: true, reason: `source=${curSource}` };
    }
    const expiryAt = sub.expiry_at ? new Date(sub.expiry_at) : null;
    if (!expiryAt || Number.isNaN(expiryAt.getTime())) {
      await client.query('ROLLBACK'); return { skipped: true, reason: 'no expiry_at' };
    }
    if (expiryAt.getTime() > now.getTime() + 1000) {
      await client.query('ROLLBACK'); return { skipped: true, reason: 'not yet expired (renewed)' };
    }
    if (opts.expectedExpiryAt) {
      const expMs = new Date(opts.expectedExpiryAt).getTime();
      if (Number.isFinite(expMs) && Math.abs(expiryAt.getTime() - expMs) > 1000) {
        await client.query('ROLLBACK'); return { skipped: true, reason: 'stale expiry job' };
      }
    }
    const graceAt = sub.grace_until ? new Date(sub.grace_until) : null;
    if (curSource === 'GRACE_PROMISE' && graceAt && !Number.isNaN(graceAt.getTime()) && now.getTime() <= graceAt.getTime()) {
      await client.query('ROLLBACK'); return { skipped: true, reason: 'grace promise active' };
    }
    const dueRes = await client.query(`SELECT COALESCE(SUM(GREATEST(due_amount,0)),0)::numeric(12,2) AS due FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')`, [subscriberId]);
    currentDue = Number(dueRes.rows[0]?.due ?? sub.current_due ?? 0);

    const isHotspot = String(sub.connection_type || '').toUpperCase() === 'HOTSPOT';
    const canWall = !!policy.enable_walled_garden && !isHotspot;
    if (isHotspot) {
      targetStage = SUSPENSION_STAGES.ISOLATED;
      targetStatus = 'EXPIRED';
      walled = false;
      reason = 'Validity expired: expired';
    } else if (canWall) {
      targetStage = SUSPENSION_STAGES.WALLED_GARDEN;
      targetStatus = 'EXPIRED';
      walled = true;
      reason = currentDue > 0
        ? 'Validity expired & overdue: walled garden isolation active'
        : 'Validity expired: walled garden isolation active';
    } else if (policy.isolate_on_suspend) {
      targetStage = SUSPENSION_STAGES.ISOLATED;
      targetStatus = 'EXPIRED';
      walled = false;
      reason = 'Validity expired: isolated/expired';
    } else {
      targetStage = SUSPENSION_STAGES.SUSPENDED;
      targetStatus = 'EXPIRED';
      walled = false;
      reason = 'Validity expired: expired';
    }

    if (curStatus === targetStatus && String(sub.suspension_stage || '') === targetStage && !!sub.walled_garden === walled) {
      await client.query('ROLLBACK');
      return { ok: true, already: true, subscriber_id: subscriberId, stage: targetStage };
    }

    const captive: 'expired' | 'walled' | undefined = walled ? (currentDue > 0 ? 'walled' : 'expired') : undefined;
    const profileOverride = walled ? (policy.walled_garden_profile || 'izn-walled-garden') : undefined;
    const coaAction: 'DISCONNECT' | 'COA' = walled ? 'COA' : 'DISCONNECT';
    enforcementPayload = {
      status: targetStatus,
      stage: targetStage,
      walled_garden: walled,
      reason,
      sendCoa: true,
      coaAction,
      profileOverride,
      coaRateLimit: walled ? '2M/2M' : undefined,
      addressList: walled ? (captive === 'expired' ? 'izn-expired' : 'izn-walled-garden') : undefined,
      captive,
    };

    await client.query(
      `UPDATE subscribers SET status=$2, suspension_stage=$3, walled_garden=$4, grace_until=NULL,
         suspension_reason=$5, suspension_source='POLICY', current_due=$6, updated_at=now()
       WHERE id=$1`,
      [subscriberId, targetStatus, targetStage, walled, reason, currentDue],
    );
    await client.query(
      `INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by)
       VALUES($1, $2, $3, $4, $5::jsonb, 'exact_expiry_job')`,
      [subscriberId, curStatus !== targetStatus ? 'STATUS_CHANGE' : 'STAGE_CHANGE', targetStage, reason,
       JSON.stringify({ expiry_at: expiryAt.toISOString(), currentDue, walled, validityExpired: true })],
    );
    await enqueueEnforcement(subscriberId, enforcementPayload, client);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  let applied: any = null;
  if (enforcementPayload) {
    try {
      applied = await applyProvisioningState(subscriberId, enforcementPayload);
    } catch (e: any) {
      applied = { ok: false, error: e?.message || String(e) };
    }
    if (walled) lastWalledEnforcement.set(subscriberId, { ip: sub?.ip_address || null, at: Date.now() });
    if (String(sub?.status || '').toUpperCase() !== 'EXPIRED') {
      await emitSubscriberEvent('SUBSCRIBER_EXPIRED', subscriberId, { from_status: sub?.status, reason, stage: targetStage, source: 'exact_expiry_job' });
    }
    if (walled) {
      try {
        await emitNocAlert({
          severity: currentDue > 0 ? 'WARNING' : 'INFO',
          source: 'BILLING',
          title: `Pay reminder: ${sub.username}`,
          message: `${sub.full_name || sub.username} (${sub.username}) ${currentDue > 0 ? `has ৳${currentDue} due` : 'validity expired'}; restricted portal-only — pay online to restore.`,
          details: { subscriber_id: subscriberId, username: sub.username, client_code: sub.client_code, current_due: currentDue, expiry_date: sub.expiry_date || null, expiry_at: sub.expiry_at || null, reason, captive: currentDue > 0 ? 'walled' : 'expired' },
          dedupeMinutes: 60,
        });
      } catch {}
    }
  }
  return { ok: true, subscriber_id: subscriberId, status: targetStatus, stage: targetStage, walled_garden: walled, applied };
}

async function armUpcomingExpiryJobs() {
  if (!isQueuesActive()) return;
  try {
    const r = await pool.query(
      `SELECT id, expiry_at FROM subscribers
       WHERE deleted_at IS NULL AND status='ACTIVE' AND auto_suspend_enabled=true
         AND COALESCE(auto_discovered,false)=false AND COALESCE(suspension_source,'') <> 'MANUAL'
         AND expiry_at IS NOT NULL AND expiry_at <= now() + interval '48 hours'
       ORDER BY expiry_at ASC LIMIT 500`,
    );
    for (const row of r.rows) {
      await scheduleSubscriberExpiryJob(String(row.id), row.expiry_at).catch(() => {});
    }
  } catch {}
}

export function startBillingScheduler() {
  // BullMQ-backed recurring jobs when Redis is available, with DB-locked setInterval fallback.
  const run = async () => {
    try {
      await withSchedulerRun('billing-due-policy-sweep', async () => {
        const out = await runDuePolicySweepLocked();
        return out && (out as any).skipped === 'lock' ? out : { ok: true };
      });
    } catch (e:any) { console.error('[BillingScheduler] error', e.message); }
  };
  const runMsg = async () => {
    try {
      await withSchedulerRun('messaging-sweep', async () => {
        const out = await withSchedulerLock('messaging-sweep', 5 * 60 * 1000, async () => { await runMessagingSchedulerSweep(); return { ok: true }; });
        return out;
      });
    } catch (e:any) { console.error('[MessagingScheduler] error', e.message); }
  };

  const runOutbox = async () => {
    try {
      await withSchedulerRun('enforcement-outbox-worker', async () => await runEnforcementOutboxLocked());
    } catch (e:any) { console.error('[EnforcementOutbox] worker failed', e.message); }
  };

  const runAutoRenew = async () => {
    try {
      await withSchedulerRun('reseller-auto-renew-sweep', async () => await runResellerAutoRenewSweep());
    } catch (e:any) { console.error('[ResellerAutoRenew] worker failed', e.message); }
  };

  const runLeakAudit = async () => {
    try {
      await withSchedulerRun('expired-online-leak-audit', async () => await runExpiredOnlineLeakAudit());
    } catch (e:any) { console.error('[LeakAudit] worker failed', e.message); }
  };

  registerQueueHandler('billing', 'due-policy-sweep', run);
  registerQueueHandler('billing', 'enforcement-outbox', runOutbox);
  registerQueueHandler('billing', 'fup-enforcement-sweep', runFup);
  registerQueueHandler('billing', 'reseller-auto-renew-sweep', runAutoRenew);
  registerQueueHandler('billing', 'expired-online-leak-audit', runLeakAudit);
  registerQueueHandler('billing', 'reactivate-subscriber', async (job) => {
    const subId = String(job.data?.subscriberId || '');
    if (subId) return await reactivateSubscriber(subId, job.data?.reason || 'queued reactivation');
    return { skipped: true };
  });
  registerQueueHandler('billing', 'expire-subscriber', async (job) => {
    const subId = String(job.data?.subscriberId || '');
    if (!subId) return { skipped: true };
    return await expireSubscriberAtCutoff(subId, {
      expectedExpiryAt: job.data?.expectedExpiryAt || null,
      reason: job.data?.reason || 'Validity expired',
    });
  });
  registerQueueHandler('messaging', 'messaging-sweep', runMsg);

  if (isQueuesActive()) {
    void scheduleRecurringJob('billing', 'sched:enforcement-outbox', 'enforcement-outbox', 30 * 1000);
    void scheduleRecurringJob('billing', 'sched:due-policy-sweep', 'due-policy-sweep', 30 * 1000);
    void scheduleRecurringJob('billing', 'sched:fup-sweep', 'fup-enforcement-sweep', 30 * 60 * 1000);
    void scheduleRecurringJob('billing', 'sched:reseller-auto-renew', 'reseller-auto-renew-sweep', 60 * 60 * 1000);
    void scheduleRecurringJob('billing', 'sched:expired-online-leak-audit', 'expired-online-leak-audit', 10 * 60 * 1000);
    void scheduleRecurringJob('messaging', 'sched:messaging-sweep', 'messaging-sweep', 10 * 60 * 1000);
    void armUpcomingExpiryJobs();
    return;
  }

  setTimeout(runOutbox, 10000);
  setInterval(runOutbox, 30 * 1000); // retry failed provisioning quickly
  setTimeout(run, 5000);
  setInterval(run, 30 * 1000); // every 30s fallback for timely exact-time expiry/walled-garden evaluation
  setTimeout(runMsg, 15000);
  setInterval(runMsg, 10 * 60 * 1000); // messaging summaries/reminders every 10 minutes
  setTimeout(runFup, 45000);
  setInterval(runFup, 30 * 60 * 1000); // FUP enforcement sweep
  setTimeout(runAutoRenew, 90000);
  setInterval(runAutoRenew, 60 * 60 * 1000); // reseller auto-renewals hourly
  setTimeout(runLeakAudit, 120000);
  setInterval(runLeakAudit, 10 * 60 * 1000); // detect expired PPPoE users online without restriction
}

/** Normalize a phone number to its last 10 digits for payer matching. */
function normPhoneDigits(v: any): string {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : d;
}

/**
 * Safe secondary match signal: returns an open invoice to STAGE (not pay) when
 * the payer maps to a unique subscriber and there's exactly one open invoice
 * for the exact SMS amount. Never auto-pays; a human confirms via /match.
 */
async function stagePayerInvoiceMatch(gateway: string, ev: any): Promise<any | null> {
  const amount = ev.amount != null ? Number(ev.amount) : null;
  if (!(amount != null && Number.isFinite(amount) && amount > 0)) return null;
  const payer = normPhoneDigits(ev.payer_number || ev.sender);
  if (payer.length < 10) return null;
  // Unique subscriber whose phone matches the payer (last 10 digits).
  const subs = await pool.query(
    `SELECT id FROM subscribers
      WHERE regexp_replace(COALESCE(phone,''), '\\D', '', 'g') LIKE '%' || $1
      LIMIT 2`, [payer],
  );
  if (subs.rows.length !== 1) return null;
  const subscriberId = subs.rows[0].id;
  const inv = await pool.query(
    `SELECT i.* FROM invoices i
      WHERE i.subscriber_id=$1 AND i.status IN ('UNPAID','PARTIAL','OVERDUE') AND GREATEST(i.due_amount,0) > 0
        AND ABS(i.due_amount - $2::numeric) < 0.01
      ORDER BY COALESCE(i.due_date, i.issue_date, i.created_at) ASC, i.created_at ASC
      LIMIT 2`, [subscriberId, amount],
  );
  if (inv.rows.length !== 1) return null;
  return inv.rows[0];
}

export async function maybeAutoReconcileMfsEvent(result: any) {
  try {
    const { getAutomationRule, recordAutomationRunStart, completeAutomationRun } = await import('./automation-rules');
    const rule = await getAutomationRule('mfs_auto_reconcile');
    if (!rule?.enabled) return { ok: true, skipped: 'disabled' };
    const ev = result?.event;
    if (!ev?.id) return { ok: true, skipped: 'no_event' };
    if (result?.recorded?.payment) return { ok: true, skipped: 'already_recorded' };
    // Only auto-match when we have a unique staged invoice suggestion or unique subscriber+single open invoice by payer/amount.
    const amount = Number(ev.amount || 0);
    const payer = String(ev.payer_number || ev.sender || '').trim();
    if (!(amount > 0) || !payer) return { ok: true, skipped: 'insufficient_signal' };
    const candidates = (await pool.query(`
      SELECT s.id, s.full_name, s.phone
      FROM subscribers s
      WHERE regexp_replace(COALESCE(s.phone,''), '[^0-9]', '', 'g') = regexp_replace($1, '[^0-9]', '', 'g')
      LIMIT 3
    `, [payer])).rows;
    if (candidates.length !== 1) return { ok: true, skipped: 'ambiguous_or_no_subscriber', candidates: candidates.length };
    const sub = candidates[0];
    const invs = (await pool.query(`
      SELECT id, invoice_number, due_amount FROM invoices
      WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE') AND ABS(COALESCE(due_amount,0)-$2) < 0.01
      ORDER BY due_date ASC LIMIT 3
    `, [sub.id, amount])).rows;
    if (invs.length !== 1) return { ok: true, skipped: 'ambiguous_or_no_invoice', invoices: invs.length };
    const inv = invs[0];
    const started = Date.now();
    const run = await recordAutomationRunStart('mfs_auto_reconcile', 'event', { event_id: ev.id, subscriber_id: sub.id, invoice_id: inv.id });
    if (rule.dry_run) {
      await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: 0, details: { dryRun: true, suggested_subscriber_id: sub.id, suggested_invoice_id: inv.id }, duration_ms: Date.now() - started });
      return { ok: true, dryRun: true, suggested: { subscriber: sub, invoice: inv } };
    }
    const recorded = await recordPaymentAndReactivate({ gateway: String(ev.gateway || 'bkash').toLowerCase(), amount, subscriber_id: String(sub.id), invoice_id: String(inv.id), trx_id: ev.trx_id || undefined, method: 'MFS', payer_number: payer, raw: { auto_reconciled: true, event_id: ev.id } });
    await pool.query(`UPDATE payment_sms_events SET status='MATCHED', processed_at=now(), matched_payment_id=$2, matched_subscriber_id=$3 WHERE id=$1`, [ev.id, recorded?.payment?.id || null, sub.id]).catch(() => null);
    if (sub.phone) {
      await dispatchMessage({ channel_type: 'SMS', to: sub.phone, body: `Dear ${sub.full_name || 'Customer'}, we received your payment of BDT ${amount}. Thank you.`, related_type: 'subscriber', related_id: String(sub.id), requireEnabled: false }).catch(() => null);
    }
    await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: 1, details: { subscriber_id: sub.id, invoice_id: inv.id, payment_id: recorded?.payment?.id || null }, duration_ms: Date.now() - started });
    return { ok: true, recorded, matched: { subscriber: sub, invoice: inv } };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

export async function ingestMfsSmsEvent(input: { gateway?: string; sender?: string; message?: string; amount?: number; trx_id?: string; payer_number?: string; payload?: any }) {
  const gateway = String(input.gateway || 'bkash').toLowerCase();
  const message = String(input.message || input.payload?.text || input.payload?.body || '').trim();
  const trxId = input.trx_id ? String(input.trx_id).trim() : null;
  const amount = input.amount != null ? Number(input.amount) : null;
  const payer = input.payer_number || input.sender || null;

  // Reuse the row for a retried transaction ID. The unique index below makes
  // this safe even when two forwarders deliver the same SMS concurrently.
  let ev: any = null;
  if (trxId) {
    const prior = await pool.query(`SELECT * FROM payment_sms_events WHERE gateway=$1 AND trx_id=$2 ORDER BY created_at DESC LIMIT 1`, [gateway, trxId]);
    const old = prior.rows[0];
    if (old && ['MATCHED', 'MATCH_FOUND'].includes(String(old.status))) {
      return { ok: true, duplicate: true, event: old, match: null, recorded: null };
    }
    if (old) {
      ev = (await pool.query(`UPDATE payment_sms_events SET sender=$2, message=$3, amount=$4, payer_number=$5, payload=$6::jsonb, status='RECEIVED', processed_at=NULL WHERE id=$1 RETURNING *`,
        [old.id, input.sender || payer, message || null, Number.isFinite(amount as any) ? amount : null, payer, JSON.stringify(input.payload || {})])).rows[0];
    }
  }
  if (!ev) {
    ev = (await pool.query(`INSERT INTO payment_sms_events(gateway,sender,message,trx_id,amount,payer_number,status,payload)
      VALUES($1,$2,$3,$4,$5,$6,'RECEIVED',$7::jsonb) RETURNING *`,
      [gateway, input.sender || payer, message || null, trxId, Number.isFinite(amount as any) ? amount : null, payer, JSON.stringify(input.payload || {})])).rows[0];
  }

  let match: any = null;
  let recorded: any = null;
  let reason: string | undefined;

  // Dead-letter safety: a matching failure must never lose the SMS event or
  // surface a 500 to the forwarder. The event is kept for manual reconciliation.
  try {
    // Amount-only matching can pay any open invoice with the same amount, so it
    // is no longer used for automatic PAYMENT. An SMS must carry a transaction
    // ID that binds it to a checkout/payment already created by this system.
    if (!trxId) {
      reason = 'SMS event has no transaction id; it was stored for manual reconciliation only';
      // Safe secondary signal: stage (not pay) a suggested invoice when the
      // payer maps to a UNIQUE subscriber with exactly one open invoice for the
      // exact SMS amount. A human still confirms via /match.
      const staged = await stagePayerInvoiceMatch(gateway, ev);
      if (staged) { match = { type: 'invoice', invoice: staged }; reason = undefined; }
    } else {
      const byTrx = await pool.query(`SELECT * FROM payments WHERE gateway=$1 AND trx_id=$2 ORDER BY created_at DESC LIMIT 1`, [gateway, trxId]);
      const pending = byTrx.rows[0];
      if (pending && !['COMPLETED', 'CANCELLED', 'FAILED', 'REJECTED'].includes(String(pending.status).toUpperCase())) {
        match = { type: 'payment', payment: pending };
        const pendingAmount = Number(pending.amount || 0);
        const smsAmount = Number(ev.amount || pendingAmount);
        // Same binding rule as signed webhooks: never above the checkout
        // amount, and EXACT for PACKAGE_PURCHASE / wallet recharges. The old
        // check only rejected amounts ABOVE the pending amount, so a partial
        // SMS completed a package purchase at a discount and stranded the
        // unpaid remainder (validity was granted, balance never collected).
        if (!webhookAmountMatchesPayment(pending, smsAmount)) {
          match = null;
          reason = 'SMS amount does not match the pending payment';
        } else {
          recorded = await recordPaymentAndReactivate({
            gateway,
            amount: +smsAmount.toFixed(2),
            payment_ref: pending.payment_ref,
            invoice_id: pending.invoice_id,
            subscriber_id: pending.subscriber_id,
            trx_id: trxId,
            method: 'mfs_sms',
            payer_number: ev.payer_number || undefined,
            raw: { sms_event_id: ev.id, message },
            status: 'COMPLETED',
            // Trust the stored checkout row, not the SMS text.
            purpose: pending.purpose || pending.gateway_response?.purpose || undefined,
            package_id: pending.package_id || pending.gateway_response?.package_id || undefined,
          });
        }
      } else {
        reason = pending ? 'The transaction has already been settled' : 'No pending payment matched this transaction id';
        if (!pending) {
          const staged = await stagePayerInvoiceMatch(gateway, ev);
          if (staged) { match = { type: 'invoice', invoice: staged }; reason = undefined; }
        }
      }
    }
  } catch (matchErr: any) {
    match = null; recorded = null;
    reason = `Automatic matching failed (${String(matchErr?.message || matchErr)}); event kept for manual reconciliation`;
  }

  const status = recorded?.ok ? 'MATCHED' : (match ? 'MATCH_FOUND' : 'UNMATCHED');
  const upd = await pool.query(`UPDATE payment_sms_events SET status=$2, matched_payment_ref=$3, matched_invoice_id=$4, processed_at=CASE WHEN $3::text IS NOT NULL THEN now() ELSE processed_at END WHERE id=$1 RETURNING *`,
    [ev.id, status, recorded?.payment?.payment_ref || null, recorded?.invoice?.id || null]);
  return { ok: true, event: upd.rows[0], match, recorded, ...(reason ? { reason } : {}) };
}