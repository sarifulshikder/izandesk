import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler } from './helpers';
import { runBatchInvoicing, generateInvoiceForSubscriber, listInvoices, getInvoiceWithItems, evaluateDuePolicies, getBillingMetrics, recordPaymentAndReactivate, webhookAmountMatchesPayment, applyProvisioningState, recalcSubscriberDue, reactivateSubscriber, grantGracePeriod, ensureOverdueInvoiceStatuses, ingestMfsSmsEvent, runFupEnforcementSweep, evaluateFupForSubscriber, signInvoiceToken, verifyInvoiceToken, creditResellerWalletFromGatewayPayment, emitSubscriberEvent, runDuePolicySweepLocked, runFupSweepLocked, applyInvoiceAdjustmentAtomic, maybeAutoReconcileMfsEvent, scheduleSubscriberExpiryJob } from '../integrations/billing';
import { getKernel } from '../kernel/kernel-instance';
import { mikrotikProvisionWalledGardenRedirect } from '../integrations/mikrotik';
import crypto = require('crypto');
import { dispatchMessage, trySendTemplateToSubscriber } from '../integrations/messaging';
import { renderInvoiceHtml, renderSimpleInvoicePdf } from '../integrations/pdf';
import { auditLog, reqActor } from '../integrations/audit';
import { getBusinessDateYmd, getBusinessTimezone, parseBusinessDateTime, ymdInTimezone } from '../integrations/settings';
import { decryptCredentialsObject, decryptSecretValue, encryptCredentialsObject, encryptSecretValue } from '../security/secret-store';
import { sendEmail } from '../integrations/mailer';
import { sandboxCheckoutUrl } from '../integrations/sandbox-checkout';
import { completeHotspotPurchase } from '../integrations/hotspot-purchase';
import { clientScope, subscriberIdScope, assertSubscriberOwnership } from './subscriber-scope';

const router: Router = Router();

const BILLING_READ_ROLES = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'];
const BILLING_WRITE_ROLES = ['SUPER_ADMIN', 'BILLING_OPERATOR'];

// Billing is tenant-wide: resellers must use the partner-scoped APIs under
// /api/resellers instead. Unauthenticated requests belong to public routes
// (webhooks, callbacks, signed invoice links) and are validated in-route.
router.use((req: any, res: any, next: any) => {
  const role = String(req.user?.role || '');
  if (!role) return next();
  if (!BILLING_READ_ROLES.includes(role)) {
    return res.status(403).json({ message: 'Billing access is restricted to staff accounts' });
  }
  return next();
});

function requireBillingRole(req: any, res: any) {
  const role = (req as any).user?.role;
  if (!role) { res.status(401).json({ message: 'Unauthorized' }); return false; }
  if (!BILLING_WRITE_ROLES.includes(role)) { res.status(403).json({ message: 'Insufficient permissions for billing operations' }); return false; }
  return true;
}

function safeFileSlug(v: any, fallback: string) {
  const cleaned = String(v || fallback)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function trustedPublicBaseUrl(req: any, preferred?: string | null) {
  const candidates = [
    preferred,
    process.env.PUBLIC_BASE_URL,
    process.env.CAPTIVE_PORTAL_BASE_URL,
    process.env.PORTAL_URL,
    process.env.WALLED_GARDEN_PORTAL_URL,
  ];
  for (const c of candidates) {
    const raw = String(c || '').trim();
    if (!raw) continue;
    try {
      const u = new URL(raw);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return u.origin.replace(/\/+$/, '');
      }
    } catch { /* try next candidate */ }
  }
  const proto = req.protocol === 'https' ? 'https' : 'http';
  const host = String(req.get?.('host') || '').trim();
  if (/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host)) {
    return `${proto}://${host}`;
  }
  return 'http://localhost:3000';
}

router.get('/metrics', asyncHandler(async (req, res) => {
  const scope = await clientScope(req);
  const metrics = await getBillingMetrics(scope);
  res.json({ ok: true, metrics });
}));

router.get('/trend', asyncHandler(async (req, res) => {
  const scope = await clientScope(req);
  const bizToday = await getBusinessDateYmd();
  const months = (await pool.query(`SELECT to_char(m, 'YYYY-MM') AS month, m FROM generate_series(date_trunc('month', $1::date) - INTERVAL '5 months', date_trunc('month', $1::date), INTERVAL '1 month') AS m ORDER BY m`, [bizToday])).rows;
  const genParams: any[] = [bizToday];
  const genScoped = subscriberIdScope(scope, 'subscriber_id', genParams);
  const generated = (await pool.query(`SELECT to_char(COALESCE(issue_date, $1::date), 'YYYY-MM') AS month, COALESCE(SUM(total_amount),0)::numeric(14,2) AS generated FROM invoices WHERE COALESCE(issue_date, $1::date) >= date_trunc('month', $1::date) - INTERVAL '5 months'${genScoped ? ` AND ${genScoped}` : ''} GROUP BY 1`, genParams)).rows;
  const payParams: any[] = [bizToday];
  const payScoped = subscriberIdScope(scope, 'subscriber_id', payParams);
  const collected = (await pool.query(`SELECT to_char(COALESCE(verified_at, created_at), 'YYYY-MM') AS month, COALESCE(SUM(amount),0)::numeric(14,2) AS collected FROM payments WHERE status='COMPLETED' AND COALESCE(verified_at, created_at) >= date_trunc('month', $1::date) - INTERVAL '5 months'${payScoped ? ` AND ${payScoped}` : ''} GROUP BY 1`, payParams)).rows;
  const genMap: Record<string, number> = {};
  for (const r of generated) genMap[r.month] = Number(r.generated || 0);
  const colMap: Record<string, number> = {};
  for (const r of collected) colMap[r.month] = Number(r.collected || 0);
  res.json({
    ok: true,
    trend: months.map((m: any) => ({
      month: m.month,
      label: new Date(`${m.month}-02T00:00:00Z`).toLocaleDateString('en', { month: 'short', timeZone: 'UTC' }),
      generated: genMap[m.month] || 0,
      collected: colMap[m.month] || 0,
    })),
  });
}));

router.get('/invoices', asyncHandler(async (req, res) => {
  const scope = await clientScope(req);
  const data = await listInvoices(req.query || {}, (alias, params) => subscriberIdScope(scope, `${alias}.subscriber_id`, params));
  res.json({ ok: true, data });
}));

router.get('/invoices/:id', asyncHandler(async (req, res) => {
  const inv = await getInvoiceWithItems(req.params.id);
  if (!inv) return res.status(404).json({ message: 'Invoice not found' });
  if (!(await assertSubscriberOwnership(req, res, String(inv.subscriber_id || '')))) return;
  res.json({ ok: true, invoice: inv });
}));

async function atomicInvoiceAdjustment(req: any, res: any, mode: 'ADJUST' | 'WAIVE') {
  if (!requireBillingRole(req, res)) return;
  const id = String(req.params.id || '');
  const amount = Number(req.body?.amount || 0);
  const reason = String(req.body?.reason || req.body?.note || '').trim() || (mode === 'WAIVE' ? 'Invoice waived' : 'Invoice adjusted');
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: 'amount must be > 0' });
  const inv = await getInvoiceWithItems(id);
  if (!inv) return res.status(404).json({ message: 'Invoice not found' });
  if (!(await assertSubscriberOwnership(req, res, String(inv.subscriber_id || '')))) return;
  const result = await applyInvoiceAdjustmentAtomic({ invoiceId: id, amount, reason, mode, actor: req.user?.email || req.user?.id || 'system' });
  await auditLog({ ...reqActor(req), action: mode === 'WAIVE' ? 'INVOICE_WAIVE' : 'INVOICE_ADJUST', entity_type: 'invoice', entity_id: id, details: { amount, reason, previous_due: result.previous_due, new_due: result.new_due, status: result.status } });
  res.json({ ok: true, invoice: result.invoice, adjustment: { mode, amount, reason, previous_due: result.previous_due, new_due: result.new_due }, reactivated: result.reactivated });
}

router.post('/invoices/:id/adjust', asyncHandler(async (req: any, res) => {
  await atomicInvoiceAdjustment(req, res, 'ADJUST');
}));

router.post('/invoices/:id/waive', asyncHandler(async (req: any, res) => {
  await atomicInvoiceAdjustment(req, res, 'WAIVE');
}));

router.post('/invoices/generate', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  let parsedCycleDate: Date | undefined;
  if (b.cycle_date !== undefined && b.cycle_date !== null && String(b.cycle_date).trim() !== '') {
    parsedCycleDate = new Date(b.cycle_date);
    if (Number.isNaN(parsedCycleDate.getTime())) {
      return res.status(400).json({ message: 'cycle_date is invalid' });
    }
  }
  const base = trustedPublicBaseUrl(req);
  const scope = await clientScope(req);
  if (b.subscriber_id) {
    if (!(await assertSubscriberOwnership(req, res, String(b.subscriber_id)))) return;
    const s = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [b.subscriber_id])).rows[0];
    if (!s) return res.status(404).json({ message: 'Subscriber not found' });
    const result = await generateInvoiceForSubscriber(s, { cycleDate: parsedCycleDate, force: !!b.force });
    if (result?.ok && result.invoice?.id) {
      const pdfUrl = `${base}/api/billing/invoices/${result.invoice.id}/pdf?token=${encodeURIComponent(signInvoiceToken(result.invoice.id))}`;
      try { await trySendTemplateToSubscriber(s.id, 'invoice_delivery_whatsapp', { invoice_number: result.invoice.invoice_number, amount: result.invoice.total_amount, due: result.invoice.due_amount, pdf_url: pdfUrl }, { channel_type: 'WHATSAPP' }); } catch {}
      try { await trySendTemplateToSubscriber(s.id, 'invoice_due_reminder_sms', { invoice_number: result.invoice.invoice_number, amount: result.invoice.total_amount, due: result.invoice.due_amount, due_date: result.invoice.due_date }, { channel_type: 'SMS' }); } catch {}
      (result as any).pdf_url = pdfUrl;
    }
    return res.json({ ok: true, ...result });
  }
  // Scoped staff must never trigger org-wide invoicing: resolve the allowed
  // subscriber list and pass it explicitly (empty scope bills nobody).
  if (scope.restricted) {
    if (scope.empty || !scope.scopeId) return res.status(403).json({ message: 'No client scope is linked to this login' });
    const params: any[] = [];
    const pred = subscriberIdScope(scope, 's.id', params);
    const ids = (await pool.query(`SELECT s.id FROM subscribers s WHERE ${pred}`, params)).rows.map((r: any) => String(r.id));
    const requested: string[] = Array.isArray(b.subscriber_ids) ? b.subscriber_ids.map(String) : ids;
    const allowed = requested.filter((id) => ids.includes(id));
    if (!allowed.length) return res.json({ ok: true, generated: 0, skipped: 0, total: 0, scoped: true });
    return res.json(await runBatchInvoicing({ subscriber_ids: allowed, cycleDate: parsedCycleDate ? b.cycle_date : undefined }));
  }
  const result = await runBatchInvoicing({ subscriber_ids: b.subscriber_ids, cycleDate: parsedCycleDate ? b.cycle_date : undefined });
  res.json(result);
}));

router.post('/invoices/:id/cancel', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = (await client.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
    if (!existing) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Invoice not found' }); }
    if (!(await assertSubscriberOwnership(req, res, String(existing.subscriber_id || '')))) { await client.query('ROLLBACK'); return; }
    // Cancelling an invoice that holds money strands it: payments stay posted
    // in the finance ledger while the debt disappears, and advance credit
    // consumed at generation is never returned to the subscriber. Refuse
    // cancellation whenever money has touched the row (payments applied,
    // linked completed payments, or advance credit consumed into it).
    const meta = existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {};
    const creditApplied = Number(meta.advance_credit_applied || 0) + Number(existing.discount || 0);
    const linked = (await client.query(`SELECT COALESCE(SUM(amount),0)::numeric AS paid_sum, COUNT(*)::int AS c FROM payments WHERE invoice_id=$1 AND status='COMPLETED'`, [req.params.id])).rows[0];
    if (Number(existing.paid_amount || 0) > 0 || creditApplied > 0 || Number(linked?.paid_sum || 0) > 0 || Number(linked?.c || 0) > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Invoice has payments or applied advance credit and cannot be cancelled. Reverse the payments first.' });
    }
    const inv = (await client.query("UPDATE invoices SET status='CANCELLED', updated_at=now() WHERE id=$1 RETURNING *", [req.params.id])).rows[0];
    if (inv.subscriber_id) {
      const dueRes = await client.query(`SELECT COALESCE(SUM(GREATEST(due_amount,0)),0)::numeric(12,2) AS due FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')`, [inv.subscriber_id]);
      await client.query('UPDATE subscribers SET current_due=$2, updated_at=now() WHERE id=$1', [inv.subscriber_id, Number(dueRes.rows[0]?.due || 0)]);
    }
    await client.query('COMMIT');
    res.json({ ok: true, invoice: inv });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

router.get('/policies', asyncHandler(async (_req, res) => {
  const r = await pool.query('SELECT * FROM billing_policies ORDER BY is_default DESC, created_at ASC');
  res.json({ ok: true, data: r.rows });
}));

router.post('/policies', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ message: 'name is required' });
  const graceDays = Number(b.grace_days ?? 7);
  const warningDays = Number(b.warning_days ?? 3);
  const lateFeeAmount = Number(b.late_fee_amount || 0);
  const lateFeePercent = Number(b.late_fee_percent || 0);
  if (!Number.isFinite(graceDays) || graceDays < 0 || !Number.isFinite(warningDays) || warningDays < 0) {
    return res.status(400).json({ message: 'grace_days and warning_days must be non-negative numbers' });
  }
  if (!Number.isFinite(lateFeeAmount) || lateFeeAmount < 0 || !Number.isFinite(lateFeePercent) || lateFeePercent < 0 || lateFeePercent > 100) {
    return res.status(400).json({ message: 'late_fee_amount must be >= 0 and late_fee_percent must be between 0 and 100' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (b.is_default) await client.query('UPDATE billing_policies SET is_default=false');
    const r = await client.query(`INSERT INTO billing_policies(name, grace_days, warning_days, auto_suspend, isolate_on_suspend, enable_walled_garden, walled_garden_profile, late_fee_enabled, late_fee_amount, late_fee_percent, currency, is_default, config)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) RETURNING *`,
      [name, graceDays, warningDays, b.auto_suspend !== false, b.isolate_on_suspend !== false, b.enable_walled_garden !== false, b.walled_garden_profile || null, !!b.late_fee_enabled, lateFeeAmount, lateFeePercent, b.currency || 'BDT', !!b.is_default, JSON.stringify(b.config||{})]);
    await client.query('COMMIT');
    res.status(201).json({ ok: true, policy: r.rows[0] });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

/* ------------------------------------------------------------------ */
/* Tax profiles (reusable VAT/SD rates, assigned per subscriber)       */
/* ------------------------------------------------------------------ */

router.get('/tax-profiles', asyncHandler(async (_req, res) => {
  const r = await pool.query(`SELECT tp.*,
      (SELECT COUNT(*)::int FROM subscriber_billing_settings sbs WHERE sbs.tax_profile_id=tp.id) AS subscriber_count
    FROM tax_profiles tp ORDER BY tp.is_default DESC, tp.name ASC`);
  res.json({ ok: true, data: r.rows });
}));

router.post('/tax-profiles', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const rate = Number(b.rate);
  if (!name) return res.status(400).json({ message: 'name is required' });
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return res.status(400).json({ message: 'rate must be between 0 and 100' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT id FROM tax_profiles WHERE name=$1 LIMIT 1', [name]);
    if (existing.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: `Tax profile "${name}" already exists. Edit it instead.` });
    }
    if (b.is_default) await client.query('UPDATE tax_profiles SET is_default=false');
    const r = await client.query(`INSERT INTO tax_profiles(name, rate, description, is_default, is_active)
      VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [name, +rate.toFixed(2), b.description || null, !!b.is_default, b.is_active !== false]);
    await client.query('COMMIT');
    res.status(201).json({ ok: true, profile: r.rows[0] });
  } catch (e: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (e?.code === '23505') return res.status(409).json({ message: `Tax profile "${name}" already exists. Edit it instead.` });
    throw e;
  } finally {
    client.release();
  }
}));

router.put('/tax-profiles/:id', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  if (b.rate !== undefined) {
    const rate = Number(b.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) return res.status(400).json({ message: 'rate must be between 0 and 100' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = (await client.query('SELECT id FROM tax_profiles WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Tax profile not found' });
    }
    if (b.is_default) await client.query('UPDATE tax_profiles SET is_default=false WHERE id <> $1', [req.params.id]);
    const r = await client.query(`UPDATE tax_profiles SET
        name=COALESCE($2,name), rate=COALESCE($3,rate), description=$4,
        is_default=COALESCE($5,is_default), is_active=COALESCE($6,is_active), updated_at=now()
      WHERE id=$1 RETURNING *`,
      [req.params.id, b.name ? String(b.name).trim() : null,
       b.rate === undefined ? null : +Number(b.rate).toFixed(2),
       b.description === undefined ? null : (b.description || null),
       b.is_default === undefined ? null : !!b.is_default,
       b.is_active === undefined ? null : !!b.is_active]);
    await client.query('COMMIT');
    res.json({ ok: true, profile: r.rows[0] });
  } catch (e: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (e?.code === '23505') return res.status(409).json({ message: 'A tax profile with that name already exists.' });
    throw e;
  } finally {
    client.release();
  }
}));

router.delete('/tax-profiles/:id', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const r = await pool.query('DELETE FROM tax_profiles WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Tax profile not found' });
  res.json({ ok: true });
}));

router.post('/suspension/evaluate', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  // Manual triggers take the same holder-checked, heartbeat-renewed lock as
  // the scheduler sweep; without it a manual click could run the whole due
  // policy concurrently with the periodic sweep.
  const result: any = await runDuePolicySweepLocked();
  if (result?.skipped === 'lock') return res.status(409).json({ message: 'A due-policy sweep is already running; try again shortly', ...result });
  res.json(result);
}));

router.post('/fup/evaluate', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const result: any = await runFupSweepLocked();
  if (result?.skipped === 'lock') return res.status(409).json({ message: 'A FUP sweep is already running; try again shortly', ...result });
  res.json(result);
}));



router.post('/fup/subscribers/:id/evaluate', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  const result = await evaluateFupForSubscriber(req.params.id, { reason: req.body?.reason || null });
  res.json(result);
}));

router.post('/fup/subscribers/:id/clear', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  const result = await evaluateFupForSubscriber(req.params.id, { forceAction: 'CLEAR', reason: req.body?.reason || null });
  res.json(result);
}));

router.post('/fup/subscribers/:id/apply', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  const result = await evaluateFupForSubscriber(req.params.id, { forceAction: 'APPLY', reason: req.body?.reason || null });
  res.json(result);
}));

router.post('/fup/subscribers/:id/exempt', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  const exempt = req.body?.exempt !== false; // default true
  const reason = req.body?.reason || null;
  const sub = (await pool.query('UPDATE subscribers SET fup_exempt=$2, updated_at=now() WHERE id=$1 RETURNING id,fup_exempt', [req.params.id, exempt])).rows[0];
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });
  const result = await evaluateFupForSubscriber(req.params.id, { reason: reason || (exempt ? 'Marked FUP exempt by admin' : 'FUP exemption removed by admin') });
  res.json({ ok: true, subscriber: sub, evaluation: result });
}));

router.get('/fup/logs', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const subId = req.query.subscriber_id ? String(req.query.subscriber_id) : null;
  const scope = await clientScope(req);
  const params: any[] = [];
  const clauses: string[] = [];
  if (subId) { params.push(subId); clauses.push(`l.subscriber_id=$${params.length}`); }
  const scoped = subscriberIdScope(scope, 'l.subscriber_id', params);
  if (scoped) clauses.push(scoped);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const r = await pool.query(`SELECT l.*, s.client_code, s.full_name, s.username, s.package_name
    FROM fup_enforcement_logs l LEFT JOIN subscribers s ON s.id=l.subscriber_id
    ${where} ORDER BY l.created_at DESC LIMIT 200`, params);
  res.json({ ok: true, data: r.rows });
}));

router.post('/subscribers/:id/suspend', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  const sub = (await pool.query('SELECT id, status, connection_type, suspension_source, deleted_at FROM subscribers WHERE id=$1', [req.params.id])).rows[0];
  if (!sub || sub.deleted_at) return res.status(404).json({ message: 'Subscriber not found' });
  const curStatus = String(sub.status || '').toUpperCase();
  if (['TERMINATED', 'LEFT'].includes(curStatus)) return res.status(400).json({ message: `Cannot suspend a ${curStatus} subscriber` });
  const isCreation = String(sub.suspension_source || '').toUpperCase() === 'CREATION';
  const isHotspot = String(sub.connection_type || '').toUpperCase() === 'HOTSPOT';
  const b = req.body || {};
  const walled = !isHotspot && !!b.walled_garden;
  const stage = walled ? 'WALLED_GARDEN' : 'ISOLATED';
  // Never flip a creation-gated subscriber to ACTIVE via walled-garden suspend.
  const status = walled ? (isCreation ? curStatus : 'ACTIVE') : 'SUSPENDED';
  const nextSource = isCreation ? 'CREATION' : 'MANUAL';
  await pool.query(`UPDATE subscribers SET status=$2, suspension_stage=$3, walled_garden=$4, suspension_reason=$5, suspension_source=$6, updated_at=now() WHERE id=$1`, [req.params.id, status, stage, walled, b.reason || 'Manual suspension', nextSource]);
  const applied = await applyProvisioningState(req.params.id, { status, stage, walled_garden: walled, reason: b.reason || 'Manual suspension', sendCoa: true, coaAction: walled ? 'COA' : 'DISCONNECT', profileOverride: walled ? 'izn-walled-garden' : undefined, coaRateLimit: walled ? '2M/2M' : undefined, addressList: walled ? 'izn-walled-garden' : undefined });
  await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'MANUAL_SUSPEND',$2,$3,$4::jsonb,$5)`, [req.params.id, stage, b.reason || 'Manual suspension', JSON.stringify({ walled_garden: walled }), (req as any).user?.email || 'user']);
  await emitSubscriberEvent('SUBSCRIBER_SUSPENDED', req.params.id, { reason: b.reason || 'Manual suspension', stage, source: 'manual_suspension' }).catch(() => null);
  res.json({ ok: true, applied });
}));

// Expiry event: mark EXPIRED and enforce on the network.
// Default (portal mode): keep PPPoE connectable but restricted to the expired
// captive portal (/expired) so the customer sees the expiry notice and can pay
// online. Reversible by payment/renewal.
// hard=true (terminate/purge): remove from MikroTik PPP secret/active (no connect).
router.post('/subscribers/:id/expire', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  const sub = (await pool.query('SELECT id, status, connection_type, suspension_source, deleted_at FROM subscribers WHERE id=$1', [req.params.id])).rows[0];
  if (!sub || sub.deleted_at) return res.status(404).json({ message: 'Subscriber not found' });
  const curStatus = String(sub.status || '').toUpperCase();
  if (['TERMINATED', 'LEFT'].includes(curStatus)) return res.status(400).json({ message: `Cannot expire a ${curStatus} subscriber` });
  // Preserve CREATION gate so created-expired subscribers cannot later be reactivated without recharging.
  const nextSource = String(sub.suspension_source || '').toUpperCase() === 'CREATION' ? 'CREATION' : 'POLICY';
  const isHotspot = String(sub.connection_type || '').toUpperCase() === 'HOTSPOT';
  const b = req.body || {};
  const reason = b.reason || 'Manual expiry';
  const hard = isHotspot || b.hard === true || String(b.mode || '').toLowerCase() === 'purge';

  if (hard) {
    await pool.query(`UPDATE subscribers SET status='EXPIRED', suspension_stage='ISOLATED', walled_garden=false, suspension_reason=$2, suspension_source=$3, updated_at=now() WHERE id=$1`, [req.params.id, reason, nextSource]);
    const applied = await applyProvisioningState(req.params.id, { status: 'EXPIRED', stage: 'ISOLATED', walled_garden: false, reason, sendCoa: true, coaAction: 'DISCONNECT' });
    await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'MANUAL_EXPIRE','ISOLATED',$2,$3::jsonb,$4)`,
      [req.params.id, reason, JSON.stringify({ hard: true, applied: applied?.results || null }), (req as any).user?.email || 'user']);
    await emitSubscriberEvent('SUBSCRIBER_EXPIRED', req.params.id, { reason, source: 'manual_expire_hard' }).catch(() => null);
    return res.json({ ok: true, mode: 'purge', applied });
  }

  // Portal mode (default): walled-garden expired captive — connectable, redirected to /expired.
  await pool.query(`UPDATE subscribers SET status='EXPIRED', suspension_stage='WALLED_GARDEN', walled_garden=true, suspension_reason=$2, suspension_source=$3, updated_at=now() WHERE id=$1`, [req.params.id, reason, nextSource]);
  const applied = await applyProvisioningState(req.params.id, {
    status: 'EXPIRED', stage: 'WALLED_GARDEN', walled_garden: true, reason,
    sendCoa: true, coaAction: 'COA', profileOverride: 'izn-walled-garden', coaRateLimit: '2M/2M',
    addressList: 'izn-expired', captive: 'expired',
  });
  await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES($1,'MANUAL_EXPIRE','WALLED_GARDEN',$2,$3::jsonb,$4)`,
    [req.params.id, reason, JSON.stringify({ hard: false, captive: 'expired', applied: applied?.results || null }), (req as any).user?.email || 'user']);
  await emitSubscriberEvent('SUBSCRIBER_EXPIRED', req.params.id, { reason, source: 'manual_expire_portal' }).catch(() => null);
  res.json({ ok: true, mode: 'portal', applied });
}));

router.post('/payments/sms/ingest', asyncHandler(async (req, res) => {
  // main.ts verifies the JWT (or the configured shared forwarder token)
  // before this public path reaches the router. A raw Authorization header is
  // never trusted here — the old `Bearer <anything>` check allowed anonymous
  // callers to record arbitrary MFS payments.
  if (!(req as any).user && !(req as any).smsIngestAuthorized) {
    return res.status(401).json({ ok: false, message: 'Unauthorized SMS ingest (configure MFS_SMS_INGEST_TOKEN or authenticate)' });
  }

  const b = req.body || {};
  const gateway = String(b.gateway || 'bkash').toLowerCase();
  const payload = b.payload || b;
  // parse via plugin hook if available
  let parsed: any = { amount: b.amount, trxId: b.trx_id || b.trxId, payer_number: b.sender || b.payer_number || b.msisdn, text: b.message || b.text };
  try {
    const kernel = getKernel();
    const pluginMeta = kernel?.listPlugins().find(p => p.type === 'PAYMENT_GATEWAY' && (p.id === gateway || p.id === `payment-${gateway}` || p.name.toLowerCase().includes(gateway)));
    const plugin = pluginMeta ? kernel?.getPlugin(pluginMeta.id)?.instance : null;
    if (plugin && typeof plugin.onMfsSms === 'function') {
      const r = await plugin.onMfsSms({ ...payload, gateway, sender: b.sender, message: b.message || b.text });
      parsed = { ...parsed, ...r, amount: r?.amount ?? parsed.amount, trxId: r?.trxId ?? parsed.trxId, payer_number: r?.payer?.msisdn ?? parsed.payer_number, text: r?.text ?? parsed.text };
    }
  } catch {}
  const result = await ingestMfsSmsEvent({ gateway, sender: b.sender || parsed.payer_number, message: parsed.text || b.message || b.text, amount: parsed.amount != null ? Number(parsed.amount) : undefined, trx_id: parsed.trxId || b.trx_id, payer_number: parsed.payer_number || b.sender, payload: { raw: b, parsed } });
  const auto = await maybeAutoReconcileMfsEvent(result);
  res.json({ ...result, auto_reconcile: auto });
}));

router.get('/payments/sms', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const scope = await clientScope(req);
  if (scope.restricted && (scope.empty || !scope.scopeId)) {
    return res.json({ ok: true, data: [], summary: [] });
  }
  const baseWhere: string[] = [];
  const baseParams: any[] = [];
  const gateway = String(req.query.gateway || '').trim().toLowerCase();
  if (gateway) { baseParams.push(gateway); baseWhere.push(`e.gateway=$${baseParams.length}`); }
  const q = String(req.query.q || '').trim();
  if (q) {
    baseParams.push(`%${q}%`);
    baseWhere.push(`(e.trx_id ILIKE $${baseParams.length} OR e.payer_number ILIKE $${baseParams.length} OR e.sender ILIKE $${baseParams.length} OR e.message ILIKE $${baseParams.length})`);
  }
  const scopePred = subscriberIdScope(scope, 'i.subscriber_id', baseParams);
  if (scopePred) baseWhere.push(scopePred);
  const baseSql = baseWhere.length ? `WHERE ${baseWhere.join(' AND ')}` : '';
  const where = [...baseWhere];
  const params = [...baseParams];
  const status = String(req.query.status || '').trim().toUpperCase();
  if (status && status !== 'ALL') { params.push(status); where.push(`e.status=$${params.length}`); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(500, parseInt(String(req.query.limit || '200'), 10) || 200));
  const [events, counts] = await Promise.all([
    pool.query(`SELECT e.* FROM payment_sms_events e LEFT JOIN invoices i ON i.id=e.matched_invoice_id ${whereSql} ORDER BY e.created_at DESC LIMIT ${limit}`, params),
    pool.query(`SELECT e.status, COUNT(*)::int AS count, COALESCE(SUM(e.amount),0)::numeric(14,2) AS amount FROM payment_sms_events e LEFT JOIN invoices i ON i.id=e.matched_invoice_id ${baseSql} GROUP BY e.status`, baseParams),
  ]);
  res.json({ ok: true, data: events.rows, summary: counts.rows });
}));

/** Candidate invoices for manual MFS reconciliation. */
router.get('/payments/sms/candidates', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const q = String(req.query.q || '').trim();
  const amount = Number(req.query.amount || 0);
  const params: any[] = [];
  const where: string[] = [`i.status IN ('UNPAID','PARTIAL','OVERDUE')`, `GREATEST(i.due_amount,0) > 0`];
  if (q) {
    params.push(`%${q}%`);
    where.push(`(s.full_name ILIKE $${params.length} OR s.client_code ILIKE $${params.length} OR s.username ILIKE $${params.length} OR s.phone ILIKE $${params.length} OR i.invoice_number ILIKE $${params.length})`);
  }
  if (amount > 0) {
    params.push(amount);
    // Prefer exact-amount invoices but still allow partial payments against
    // larger dues; amount is only used for ordering, never for exclusion.
    where.push(`i.due_amount > 0`);
  }
  const scope = await clientScope(req);
  const scopePred = subscriberIdScope(scope, 's.id', params);
  if (scopePred) where.push(scopePred);
  const r = await pool.query(
    `SELECT i.id, i.invoice_number AS invoice_no, i.subscriber_id, i.total_amount, i.paid_amount, i.due_amount,
            i.due_date, i.status, s.full_name, s.client_code, s.username, s.phone
       FROM invoices i JOIN subscribers s ON s.id=i.subscriber_id
      WHERE ${where.join(' AND ')}
      ORDER BY ${amount > 0 ? `CASE WHEN ABS(i.due_amount - $${params.length}::numeric) < 0.01 THEN 0 ELSE 1 END, ` : ''}COALESCE(i.due_date, i.issue_date, i.created_at) ASC, i.created_at ASC
      LIMIT 30`,
    params,
  );
  res.json({ ok: true, data: r.rows });
}));

/** Manually reconcile one SMS event against an open invoice. */
router.post('/payments/sms/:id/match', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const evRes = await pool.query('SELECT * FROM payment_sms_events WHERE id=$1', [req.params.id]);
  const ev = evRes.rows[0];
  if (!ev) return res.status(404).json({ message: 'SMS event not found' });
  if (String(ev.status) === 'MATCHED') return res.status(409).json({ message: 'SMS event is already matched' });
  if (String(ev.status) === 'IGNORED') return res.status(409).json({ message: 'Ignored SMS event must be reopened before matching' });
  const smsAmount = Number(ev.amount || 0);
  if (!(smsAmount > 0)) return res.status(400).json({ message: 'SMS event has no usable amount; edit the event first' });

  let invoice: any = null;
  if (b.invoice_id) {
    invoice = (await pool.query(`SELECT * FROM invoices WHERE id=$1`, [b.invoice_id])).rows[0];
    if (!invoice) return res.status(404).json({ message: 'Invoice not found' });
  } else if (b.subscriber_id) {
    invoice = (await pool.query(
      `SELECT * FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE') AND GREATEST(due_amount,0) > 0
       ORDER BY COALESCE(due_date, issue_date, created_at) ASC, created_at ASC LIMIT 1`,
      [b.subscriber_id],
    )).rows[0];
    if (!invoice) return res.status(400).json({ message: 'Subscriber has no open invoice' });
  } else {
    return res.status(400).json({ message: 'invoice_id or subscriber_id is required' });
  }
  if (!(await assertSubscriberOwnership(req, res, String(invoice.subscriber_id || '')))) return;
  if (!['UNPAID', 'PARTIAL', 'OVERDUE'].includes(String(invoice.status))) {
    return res.status(400).json({ message: 'Invoice is not open for payment' });
  }
  const due = Math.max(0, Number(invoice.due_amount || 0));
  if (!(due > 0)) return res.status(400).json({ message: 'Invoice has no outstanding amount' });
  const applied = +Math.min(smsAmount, due).toFixed(2);
  // Record the FULL SMS amount: recordPaymentAndReactivate allocates up to
  // the due and posts any remainder to the subscriber's advance credit
  // (excess_amount). Recording only min(sms,due) silently kept the
  // overpayment remainder out of the customer's account.
  const result = await recordPaymentAndReactivate({
    gateway: String(ev.gateway || 'bkash'),
    amount: smsAmount,
    invoice_id: invoice.id,
    subscriber_id: invoice.subscriber_id,
    trx_id: ev.trx_id || undefined,
    payment_ref: ev.trx_id ? undefined : `MFS-SMS-${ev.id}`,
    method: 'mfs_manual',
    payer_number: ev.payer_number || ev.sender || undefined,
    raw: { sms_event_id: ev.id, manual_match: true, sms_amount: smsAmount },
    status: 'COMPLETED',
  });
  const payment = result?.payment || null;
  const note = String(b.note || '').trim() || `Matched manually${smsAmount > applied ? ` (SMS ${smsAmount}, applied ${applied} to invoice, ${+(smsAmount - applied).toFixed(2)} credited as advance)` : ''}`;
  const upd = await pool.query(
    `UPDATE payment_sms_events
        SET status='MATCHED', matched_payment_id=$2, matched_invoice_id=$3, matched_payment_ref=$4,
            matched_by=$5, matched_at=now(), match_note=$6, processed_at=COALESCE(processed_at, now())
      WHERE id=$1 RETURNING *`,
    [ev.id, payment?.id || null, invoice.id, payment?.payment_ref || ev.trx_id || null, (req as any).user?.email || 'system', note],
  );
  await auditLog({ ...reqActor(req), action: 'MFS_SMS_MATCH', entity_type: 'payment_sms_event', entity_id: ev.id, details: { invoice_id: invoice.id, sms_amount: smsAmount, applied, payment_ref: payment?.payment_ref || null } });
  res.json({ ok: true, data: upd.rows[0], payment, applied });
}));

/** Ignore an SMS event (spam, personal transfer, duplicate, …). */
router.post('/payments/sms/:id/ignore', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const scope = await clientScope(req);
  const ev = (await pool.query('SELECT matched_invoice_id FROM payment_sms_events WHERE id=$1', [req.params.id])).rows[0];
  if (!ev) return res.status(404).json({ message: 'SMS event not found' });
  if (ev.matched_invoice_id) {
    const sub = (await pool.query('SELECT subscriber_id FROM invoices WHERE id=$1', [ev.matched_invoice_id])).rows[0];
    if (sub && !(await assertSubscriberOwnership(req, res, String(sub.subscriber_id || '')))) return;
  } else if (scope.restricted) {
    return res.status(403).json({ message: 'Scoped staff cannot modify unmatched global MFS SMS events' });
  }
  const note = String(req.body?.note || '').trim() || 'Ignored during reconciliation';
  const r = await pool.query(
    `UPDATE payment_sms_events SET status='IGNORED', matched_by=$2, matched_at=now(), match_note=$3, processed_at=COALESCE(processed_at, now()) WHERE id=$1 RETURNING *`,
    [req.params.id, (req as any).user?.email || 'system', note],
  );
  if (!r.rows[0]) return res.status(404).json({ message: 'SMS event not found' });
  await auditLog({ ...reqActor(req), action: 'MFS_SMS_IGNORE', entity_type: 'payment_sms_event', entity_id: req.params.id, details: { note } });
  res.json({ ok: true, data: r.rows[0] });
}));

/** Reopen an ignored/unmatched event, then retry automatic matching. */
router.post('/payments/sms/:id/rematch', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const scope = await clientScope(req);
  const ev = (await pool.query('SELECT * FROM payment_sms_events WHERE id=$1', [req.params.id])).rows[0];
  if (!ev) return res.status(404).json({ message: 'SMS event not found' });
  if (String(ev.status) === 'MATCHED') return res.status(409).json({ message: 'SMS event is already matched' });
  if (ev.matched_invoice_id) {
    const sub = (await pool.query('SELECT subscriber_id FROM invoices WHERE id=$1', [ev.matched_invoice_id])).rows[0];
    if (sub && !(await assertSubscriberOwnership(req, res, String(sub.subscriber_id || '')))) return;
  } else if (scope.restricted) {
    return res.status(403).json({ message: 'Scoped staff cannot rematch unmatched global MFS SMS events' });
  }
  const result = await ingestMfsSmsEvent({
    gateway: ev.gateway,
    sender: ev.sender,
    message: ev.message,
    amount: ev.amount != null ? Number(ev.amount) : undefined,
    trx_id: ev.trx_id,
    payer_number: ev.payer_number,
    payload: ev.payload || {},
  });
  const auto = await maybeAutoReconcileMfsEvent(result);
  const upd = await pool.query(`UPDATE payment_sms_events SET matched_by=$2, match_note=COALESCE(match_note,'Re-opened for automatic matching'), matched_at=CASE WHEN status='MATCHED' THEN now() ELSE matched_at END WHERE id=$1 RETURNING *`, [ev.id, (req as any).user?.email || 'system']);
  await auditLog({ ...reqActor(req), action: 'MFS_SMS_REMATCH', entity_type: 'payment_sms_event', entity_id: ev.id, details: { result: result?.event?.status || null, auto_reconcile: auto || null } });
  const rematchReason = (result as any)?.reason || null;
  res.json({ ok: true, data: upd.rows[0] || result.event, match: result.match || null, reason: rematchReason, auto_reconcile: auto });
}));

/** Record a received payment (used by the AI Copilot). Identifiers are resolved
 *  here with the same exactly-one semantics as the AI client side. */
router.post('/payments/record', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const amount = Number(b.amount || 0);
  if (!(amount > 0) || amount > 100000) return res.status(400).json({ message: 'amount must be a positive number ≤ 100000' });
  const identifier = String(b.identifier || '').trim();
  if (!identifier) return res.status(400).json({ message: 'subscriber identifier is required' });
  const scope = await clientScope(req);
  const matchParams: any[] = [`%${identifier}%`];
  const matchScope = subscriberIdScope(scope, 'subscribers.id', matchParams);
  const matches = (await pool.query(
    `SELECT id, full_name, client_code FROM subscribers WHERE (client_code ILIKE $1 OR username ILIKE $1 OR full_name ILIKE $1 OR phone ILIKE $1)${matchScope ? ` AND ${matchScope}` : ''} LIMIT 5`,
    matchParams
  )).rows;
  if (!matches.length) return res.status(404).json({ message: 'No subscriber matched that identifier' });
  if (matches.length > 1) return res.status(400).json({ message: `${matches.length} subscribers matched — be more specific` });
  // created-EXPIRED activation requires recorded payment == package price in ONE transaction: use POST /api/subscribers/:id/renew
  const tgt = (await pool.query('SELECT status, suspension_source FROM subscribers WHERE id=$1', [matches[0].id])).rows[0];
  if (tgt && String(tgt.status || '').toUpperCase() === 'EXPIRED' && String(tgt.suspension_source || '').toUpperCase() === 'CREATION') {
    return res.status(400).json({ message: 'Created-expired subscriber must be recharged: use POST /api/subscribers/:id/renew (recorded payment >= package price, single transaction)' });
  }
  const rec = await recordPaymentAndReactivate({
    gateway: String(b.gateway || 'AI_COPILOT').slice(0, 40),
    amount,
    subscriber_id: matches[0].id,
    trx_id: String(b.trx_id || '').trim() || undefined,
    method: 'AI_COPILOT',
    raw: b.note ? { note: b.note } : undefined,
    status: 'COMPLETED',
  });
  const dueR = await pool.query(`SELECT COALESCE(SUM(GREATEST(due_amount,0)),0)::numeric as due FROM invoices WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')`, [matches[0].id]);
  res.json({ ok: true, duplicate: !!rec.duplicate, data: { payment: rec.payment, due_left: Number(dueR.rows[0]?.due || 0) } });
}));

router.post('/subscribers/:id/reactivate', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  // created-EXPIRED subscribers require recorded payment == package price via POST /api/subscribers/:id/renew
  const s = (await pool.query("SELECT status, suspension_source FROM subscribers WHERE id=$1", [req.params.id])).rows[0];
  if (s && String(s.status).toUpperCase() === 'EXPIRED' && String(s.suspension_source || '').toUpperCase() === 'CREATION') {
    return res.status(400).json({ message: 'Created-expired subscriber must be recharged: use POST /api/subscribers/:id/renew (recorded payment >= package price)' });
  }
  const result = await reactivateSubscriber(req.params.id, req.body?.reason || 'Manual reactivation', { force: true });
  res.json(result);
}));

router.post('/subscribers/:id/grant-grace', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  const days = Number((req.body || {}).days);
  if (!Number.isFinite(days)) return res.status(400).json({ message: 'days is required (1-90)' });
  const result = await grantGracePeriod(req.params.id, days, String((req.body || {}).reason || 'Manual promise grace').slice(0, 200));
  await auditLog({ ...reqActor(req), action: 'SUBSCRIBER_GRACE_GRANTED', entity_type: 'subscriber', entity_id: req.params.id, details: { days: result.days, grace_until: result.grace_until } }).catch(() => {});
  res.json(result);
}));

router.post('/subscribers/:id/set-expiry', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  if (!(await assertSubscriberOwnership(req, res, req.params.id))) return;
  const b = (req.body || {}) as any;
  const raw = String(b.expiry_at || b.expiryAt || '').trim();
  if (!raw) return res.status(400).json({ message: 'expiry_at is required (ISO datetime or YYYY-MM-DDTHH:mm)' });
  const tz = await getBusinessTimezone();
  const dt = parseBusinessDateTime(raw, tz) || new Date(raw);
  if (!dt || Number.isNaN(dt.getTime())) return res.status(400).json({ message: 'expiry_at is invalid' });
  const reason = String(b.reason || 'Manual validity adjustment').slice(0, 200);
  const sub = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [req.params.id])).rows[0];
  if (!sub || sub.deleted_at) return res.status(404).json({ message: 'Subscriber not found' });
  const curStatus = String(sub.status || '').toUpperCase();
  const curSource = String(sub.suspension_source || '').toUpperCase();
  if (['TERMINATED', 'LEFT'].includes(curStatus)) return res.status(400).json({ message: `Cannot adjust expiry for a ${curStatus} subscriber` });

  const now = new Date();
  const expiryAt = dt.toISOString();
  const expiryDateLocal = ymdInTimezone(dt, tz);
  const isFuture = dt.getTime() > now.getTime();
  if (isFuture && curSource === 'CREATION') {
    return res.status(400).json({ message: 'Created-expired subscriber must be activated by recharging via POST /api/subscribers/:id/renew' });
  }
  if (isFuture && curSource === 'MANUAL' && curStatus === 'SUSPENDED') {
    return res.status(400).json({ message: 'Manually suspended subscriber cannot be reactivated by setting expiry; reactivate explicitly first' });
  }
  const pastSource = curSource === 'CREATION' ? 'CREATION' : 'MANUAL';
  const isHotspot = String(sub.connection_type || '').toUpperCase() === 'HOTSPOT';
  const pastStage = isHotspot ? 'ISOLATED' : 'WALLED_GARDEN';
  const pastWalled = !isHotspot;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE subscribers SET old_expiry_date=expiry_date, expiry_date=$2::date, expiry_at=$3::timestamptz,
         status=CASE WHEN $4::boolean THEN 'ACTIVE' ELSE 'EXPIRED' END,
         suspension_stage=CASE WHEN $4::boolean THEN 'NONE' ELSE $7 END,
         walled_garden=CASE WHEN $4::boolean THEN false ELSE $8::boolean END,
         suspension_source=CASE WHEN $4::boolean THEN 'NONE' ELSE $6 END,
         suspension_reason=CASE WHEN $4::boolean THEN NULL ELSE $5 END,
         grace_until=NULL, updated_at=now()
       WHERE id=$1`,
      [req.params.id, expiryDateLocal, expiryAt, isFuture, `${reason} (manual expiry set)`, pastSource, pastStage, pastWalled]
    );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  if (isFuture) void scheduleSubscriberExpiryJob(req.params.id, expiryAt).catch(() => {});
  const applied = await applyProvisioningState(req.params.id, isFuture
    ? { status: 'ACTIVE', stage: 'NONE', walled_garden: false, reason, sendCoa: true, coaAction: 'COA' }
    : { status: 'EXPIRED', stage: pastStage, walled_garden: pastWalled, ...(pastWalled ? { captive: 'expired' as const } : {}), reason: `${reason} (manual expiry set)`, sendCoa: true, coaAction: pastWalled ? 'COA' : 'DISCONNECT' }
  ).catch((e: any) => ({ ok: false, error: e?.message || String(e) }));
  await auditLog({ ...reqActor(req), action: 'SUBSCRIBER_EXPIRY_SET', entity_type: 'subscriber', entity_id: req.params.id, details: { expiry_at: expiryAt, expiry_date: expiryDateLocal, is_future: isFuture, reason } }).catch(() => {});
  const fresh = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [req.params.id])).rows[0];
  res.json({ ok: true, expiry_at: expiryAt, expiry_date: expiryDateLocal, is_future: isFuture, applied, subscriber: fresh });
}));

router.get('/gateways', asyncHandler(async (_req, res) => {
  const cfg = (await pool.query('SELECT gateway, enabled, mode, config, updated_at, (credentials IS NOT NULL AND credentials <> \'{}\'::jsonb) as has_credentials FROM payment_gateway_configs ORDER BY gateway')).rows;
  const kernel = getKernel();
  const plugins = kernel ? kernel.listPlugins().filter(p => p.type === 'PAYMENT_GATEWAY') : [];
  res.json({ ok: true, data: cfg, plugins });
}));

router.post('/gateways/:gateway', asyncHandler(async (req, res) => {
  if (String((req as any).user?.role || '') !== 'SUPER_ADMIN') {
    return res.status(403).json({ message: 'Only SUPER_ADMIN can modify payment gateway configuration' });
  }
  const b = req.body || {};
  const encCreds = b.credentials ? encryptCredentialsObject(b.credentials) : null;
  const encSecret = encryptSecretValue(b.webhook_secret);
  // COALESCE in VALUES too: Postgres checks NOT NULL on the proposed row
  // before ON CONFLICT handling, so omitted mode/enabled/config would 500
  // even when updating an existing gateway row.
  const r = await pool.query(`INSERT INTO payment_gateway_configs(gateway, enabled, mode, config, credentials, webhook_secret, updated_at)
    VALUES($1,COALESCE($2,false),COALESCE($3,'SANDBOX'),COALESCE($4::jsonb,'{}'::jsonb),$5::jsonb,$6,now())
    ON CONFLICT (gateway) DO UPDATE SET enabled=COALESCE($2,payment_gateway_configs.enabled), mode=COALESCE($3,payment_gateway_configs.mode), config=COALESCE($4::jsonb,payment_gateway_configs.config), credentials=COALESCE($5::jsonb,payment_gateway_configs.credentials), webhook_secret=COALESCE($6,payment_gateway_configs.webhook_secret), updated_at=now() RETURNING gateway,enabled,mode,config,updated_at`,
    [req.params.gateway, b.enabled, b.mode, b.config ? JSON.stringify(b.config) : null, encCreds ? JSON.stringify(encCreds) : null, encSecret]);
  await auditLog({ ...reqActor(req), action: 'PAYMENT_GATEWAY_CONFIG', entity_type: 'payment_gateway', entity_id: String(req.params.gateway), details: { enabled: r.rows[0]?.enabled, mode: r.rows[0]?.mode, credentials_changed: !!b.credentials, webhook_secret_changed: !!b.webhook_secret } });
  res.json({ ok: true, gateway: r.rows[0] });
}));

export async function getGatewayConfig(gateway: string) {
  const r = await pool.query('SELECT * FROM payment_gateway_configs WHERE gateway=$1', [gateway]);
  const row = r.rows[0];
  if (!row) return null;
  return {
    ...row,
    credentials: decryptCredentialsObject(row.credentials || {}),
    webhook_secret: decryptSecretValue(row.webhook_secret),
  };
}

function pickVal(obj: any, ...keys: string[]) {
  for (const k of keys) { const v = obj?.[k]; if (v !== undefined && v !== null && String(v).trim() !== '') return v; }
  return undefined;
}

async function bkashCreds(mode?: string) {
  const m = String(mode || 'SANDBOX').toUpperCase();
  const cfg = await getGatewayConfig('bkash');
  const effMode = String(cfg?.mode || m || 'SANDBOX').toUpperCase();
  const creds = { ...(cfg?.credentials || {}), ...(cfg?.config || {}) };
  const envPrefix = effMode === 'LIVE' ? 'BKASH_LIVE_' : 'BKASH_SANDBOX_';
  const appKey = pickVal(creds, 'app_key','appKey','bkash_app_key','bkashAppKey') || process.env[envPrefix+'APP_KEY'] || process.env.BKASH_APP_KEY;
  const appSecret = pickVal(creds, 'app_secret','appSecret','bkash_app_secret','bkashAppSecret') || process.env[envPrefix+'APP_SECRET'] || process.env.BKASH_APP_SECRET;
  const username = pickVal(creds, 'username','user','bkash_username','bkashUsername') || process.env[envPrefix+'USERNAME'] || process.env.BKASH_USERNAME;
  const password = pickVal(creds, 'password','pass','bkash_password','bkashPassword') || process.env[envPrefix+'PASSWORD'] || process.env.BKASH_PASSWORD;
  const baseOverride = pickVal(creds, 'base_url','baseUrl','bkash_base_url','bkashBaseUrl') || process.env[envPrefix+'BASE_URL'] || process.env.BKASH_BASE_URL;
  const base = String(baseOverride || (effMode === 'LIVE'
    ? 'https://tokenized.pay.bka.sh/v1.2.0-beta/tokenized/checkout'
    : 'https://tokenized.sandbox.bka.sh/v1.2.0-beta/tokenized/checkout')).replace(/\/$/, '');
  return { ok: !!(appKey && appSecret && username && password), mode: effMode, appKey, appSecret, username, password, base, cfg };
}

async function bkashJson(url: string, opts: any = {}) {
  const res = await fetch(url, { ...opts, signal: opts.signal || AbortSignal.timeout(20_000), headers: { 'Content-Type': 'application/json', ...(opts.headers||{}) } });
  const text = await res.text();
  let data: any; try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(data?.statusMessage || data?.message || data?.errorMessage || `bKash HTTP ${res.status}`);
  return data;
}

async function executeBkashPayment(paymentID: string, paymentRow?: any) {
  const c = await bkashCreds(paymentRow?.gateway_response?.mode);
  if (!c.ok) throw new Error('bKash credentials not configured (app_key/app_secret/username/password)');
  const grant = await bkashJson(`${c.base}/token/grant`, { method: 'POST', headers: { username: c.username, password: c.password }, body: JSON.stringify({ app_key: c.appKey, app_secret: c.appSecret }) });
  const idToken = grant?.id_token || grant?.idToken;
  if (!idToken) throw new Error(grant?.statusMessage || 'Failed to obtain bKash grant token');
  const exec = await bkashJson(`${c.base}/execute`, { method: 'POST', headers: { authorization: idToken, 'x-app-key': c.appKey }, body: JSON.stringify({ paymentID }) });
  return { exec, grant: { statusCode: grant?.statusCode, statusMessage: grant?.statusMessage } };
}


// Append query params to a URL that may ALREADY carry a query string (the
// captive-portal return_to is `/hotspot-login?mac=..&purchase=..`). Naive
// `${dest}?k=v` would produce a second `?` and corrupt the tail params.
function appendQuery(url: string, params: Record<string, string | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  const extra = qs.toString();
  if (!extra) return url;
  return url + (url.includes('?') ? '&' : '?') + extra;
}

// bKash callback (public redirect from bKash after checkout)
router.get('/payments/bkash/callback', asyncHandler(async (req, res) => {
  const paymentID = String(req.query.paymentID || req.query.paymentId || req.query.payment_id || '').trim();
  const status = String(req.query.status || '').toLowerCase();
  // PORTAL_URL may already include `/portal`; derive the origin so redirects
  // never become `/portal/portal`.
  const portalBase = process.env.PUBLIC_BASE_URL || process.env.PORTAL_URL || 'https://izandesk.duckdns.org';
  let portalOrigin = portalBase.replace(/\/$/, '');
  try { portalOrigin = new URL(portalBase).origin; } catch { /* keep configured base */ }
  const originBase = portalOrigin.replace(/\/portal$/, '');
  const backFor = (pr?: any) => {
    const rt = String(pr?.gateway_response?.return_to || '');
    // Hotspot walk-in purchases return to the captive-portal page (the browser
    // may be back on the Wi-Fi or on mobile data; only known portal hosts are
    // trusted as targets). The return URL is public HTTPS now, but keep the
    // private portal origin accepted too for in-progress purchases.
    if (String(pr?.purpose || pr?.gateway_response?.purpose || '').toUpperCase() === 'HOTSPOT_VOUCHER' && /^https?:\/\//i.test(rt)) {
      try {
        const u = new URL(rt);
        if (/^(wifi\.izan\.zone|izandesk\.duckdns\.org|10\.77\.0\.1)(:\d+)?$/i.test(u.host)) return rt;
      } catch { /* fall through */ }
    }
    if (rt === '/expired' || rt.endsWith('/expired')) return `${originBase}/expired`;
    if (rt === '/walled-garden' || rt.endsWith('/walled-garden')) return `${originBase}/walled-garden`;
    return `${originBase}/portal`;
  };
  const back = `${originBase}/portal`;

  if (!paymentID) return res.redirect(appendQuery(back, { bkash: 'error', message: 'Missing paymentID' }));

  // Look the payment up FIRST so even a failure/cancel redirect lands the customer
  // back on their stored hotspot return page (not the generic portal).
  let pr: any = null;
  try {
    const prr = await pool.query(`SELECT * FROM payments WHERE gateway='bkash' AND (gateway_response->>'paymentID'=$1 OR gateway_response->'raw'->'create'->>'paymentID'=$1) ORDER BY created_at DESC LIMIT 1`, [paymentID]);
    pr = prr.rows[0] || null;
  } catch { /* treat as not-found; fall back to the generic portal below */ }
  const dest = pr ? backFor(pr) : back;

  if (status && status !== 'success') {
    // Query parameters are an unauthenticated hint, not proof. Never mutate a
    // payment from them; the provider execute/webhook remains authoritative.
    const tag = (status === 'cancel' || status === 'cancelled') ? 'cancelled' : status;
    return res.redirect(appendQuery(dest, {
      bkash: tag,
      payment_ref: pr?.payment_ref || '',
      paymentID,
      message: tag === 'cancelled' ? 'Payment was cancelled' : 'Payment was not completed',
    }));
  }

  try {
    if (!pr) return res.redirect(appendQuery(back, { bkash: 'error', paymentID, message: 'Payment record not found' }));
    if (String(pr.status || '').toUpperCase() === 'COMPLETED') {
      // Repair path: a legacy callback could mark a reseller wallet recharge
      // COMPLETED before crediting the wallet. Crediting is ledger-idempotent.
      if (String(pr.gateway_response?.purpose || '').toUpperCase() === 'RESELLER_WALLET_RECHARGE') {
        try { await creditResellerWalletFromGatewayPayment({ paymentRef: pr.payment_ref }); } catch {}
      }
      return res.redirect(appendQuery(dest, { bkash: 'success', payment_ref: pr.payment_ref, message: 'Payment already completed' }));
    }

    const { exec } = await executeBkashPayment(paymentID, pr);
    const trxId = exec.trxID || exec.trxId || exec.transactionId || null;
    const execStatus = String(exec.transactionStatus || exec.status || '').toUpperCase();
    const ok = ['COMPLETED','SUCCESS'].includes(execStatus) || exec.statusCode === '0000';
    if (!ok) {
      await pool.query(`UPDATE payments SET gateway_response = COALESCE(gateway_response,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE id=$1`,
        [pr.id, JSON.stringify({ paymentID, bkash_execute: exec, callback: { paymentID, status, at: new Date().toISOString() } })]);
      return res.redirect(appendQuery(dest, { bkash: 'failed', payment_ref: pr.payment_ref, message: exec.statusMessage || exec.message || 'bKash execute not completed' }));
    }

    const amount = Number(exec.amount);
    if (!webhookAmountMatchesPayment(pr, amount)) {
      await pool.query(`UPDATE payments SET gateway_response = COALESCE(gateway_response,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE id=$1`,
        [pr.id, JSON.stringify({ paymentID, amount_mismatch: { provider_amount: exec.amount ?? null, checkout_amount: pr.amount, at: new Date().toISOString() } })]);
      return res.redirect(appendQuery(dest, { bkash: 'error', payment_ref: pr.payment_ref, message: 'Paid amount does not match this checkout' }));
    }

    // Hotspot walk-in purchase (bought from the captive-portal page): there is
    // no subscriber/invoice to reactivate. Mint the voucher + provision the
    // MAC-bound router user, then bounce the browser back to the portal page
    // which calls /connect to log the phone in server-side.
    const purpose = String(pr.purpose || pr.gateway_response?.purpose || '').toUpperCase();
    if (purpose === 'HOTSPOT_VOUCHER') {
      const done = await completeHotspotPurchase(pr, exec, exec.customerMsisdn || exec.payerAccount || null);
      if (!done.voucher_code) {
        return res.redirect(appendQuery(dest, { bkash: 'error', payment_ref: pr.payment_ref, message: done.error || 'Payment received but the voucher could not be issued — contact support with this reference' }));
      }
      return res.redirect(appendQuery(dest, { bkash: 'success', payment_ref: pr.payment_ref, trx: trxId || '' }));
    }

    const result = await recordPaymentAndReactivate({
      gateway: 'bkash',
      amount,
      invoice_id: pr.invoice_id || undefined,
      subscriber_id: pr.subscriber_id,
      trx_id: trxId || undefined,
      method: pr.method || 'portal',
      payer_number: exec.customerMsisdn || exec.payerAccount || undefined,
      raw: { bkash_execute: exec, callback_query: req.query },
      payment_ref: pr.payment_ref,
      currency: exec.currency || pr.currency || 'BDT',
      status: 'COMPLETED',
      // Purpose/package_id come from the checkout row, never the provider payload.
      purpose: pr.purpose || pr.gateway_response?.purpose || undefined,
      package_id: pr.package_id || pr.gateway_response?.package_id || undefined
    });

    await pool.query(`UPDATE payments SET gateway_response = COALESCE(gateway_response,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE id=$1`,
      [pr.id, JSON.stringify({ paymentID, bkash_execute: exec, callback: { paymentID, status, at: new Date().toISOString() } })]);

    const walletFailed = result.reseller_wallet && result.ok === false;
    const msg = walletFailed
      ? `Payment received but wallet credit was not applied: ${result.reseller_wallet.reason || 'manual review required'}`
      : result.duplicate ? 'Payment already recorded' : 'Payment completed successfully';
    return res.redirect(appendQuery(dest, { bkash: walletFailed ? 'error' : 'success', payment_ref: pr.payment_ref, trx: trxId || '', message: msg }));
  } catch (e: any) {
    return res.redirect(appendQuery(dest, { bkash: 'error', paymentID, message: e.message || 'bKash execute failed' }));
  }
}));

// Manual/admin bKash execute (for pending checkout payments)
router.post('/payments/bkash/execute', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const paymentRef = String(b.payment_ref || b.paymentRef || '').trim();
  const paymentIDInput = String(b.paymentID || b.paymentId || b.payment_id || '').trim();
  let pr: any = null;
  if (paymentRef) pr = (await pool.query('SELECT * FROM payments WHERE payment_ref=$1', [paymentRef])).rows[0];
  if (!pr && paymentIDInput) pr = (await pool.query(`SELECT * FROM payments WHERE gateway='bkash' AND (gateway_response->>'paymentID'=$1 OR gateway_response->'raw'->'create'->>'paymentID'=$1) ORDER BY created_at DESC LIMIT 1`, [paymentIDInput])).rows[0];
  if (!pr) return res.status(404).json({ ok: false, message: 'Payment not found' });
  if (String(pr.gateway).toLowerCase() !== 'bkash') return res.status(400).json({ ok: false, message: 'Payment is not a bKash payment' });
  if (String(pr.status || '').toUpperCase() === 'COMPLETED') return res.json({ ok: true, duplicate: true, payment: pr, message: 'Payment already completed' });
  const paymentID = paymentIDInput || pr.gateway_response?.paymentID || pr.gateway_response?.raw?.create?.paymentID;
  if (!paymentID) return res.status(400).json({ ok: false, message: 'No bKash paymentID found for this payment' });

  try {
    const { exec } = await executeBkashPayment(paymentID, pr);
    const trxId = exec.trxID || exec.trxId || exec.transactionId || null;
    const execStatus = String(exec.transactionStatus || exec.status || '').toUpperCase();
    const ok = ['COMPLETED','SUCCESS'].includes(execStatus) || exec.statusCode === '0000';
    if (!ok) {
      await pool.query(`UPDATE payments SET gateway_response = COALESCE(gateway_response,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE id=$1`, [pr.id, JSON.stringify({ paymentID, bkash_execute: exec })]);
      return res.status(400).json({ ok: false, executed: false, paymentID, exec, message: exec.statusMessage || exec.message || 'bKash execute not completed' });
    }
    const amount = Number(exec.amount);
    if (!webhookAmountMatchesPayment(pr, amount)) {
      return res.status(400).json({ ok: false, executed: false, paymentID, message: 'Paid amount does not match this checkout' });
    }
    const result = await recordPaymentAndReactivate({
      gateway: 'bkash', amount, invoice_id: pr.invoice_id || undefined, subscriber_id: pr.subscriber_id,
      trx_id: trxId || undefined, method: pr.method || 'portal', payer_number: exec.customerMsisdn || exec.payerAccount || undefined,
      raw: { bkash_execute: exec, manual: true }, payment_ref: pr.payment_ref, currency: exec.currency || pr.currency || 'BDT', status: 'COMPLETED',
      purpose: pr.purpose || pr.gateway_response?.purpose || undefined,
      package_id: pr.package_id || pr.gateway_response?.package_id || undefined
    });
    await pool.query(`UPDATE payments SET gateway_response = COALESCE(gateway_response,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE id=$1`, [pr.id, JSON.stringify({ paymentID, bkash_execute: exec })]);
    return res.json({ ok: true, executed: true, paymentID, trxId, exec, result });
  } catch (e: any) {
    return res.status(400).json({ ok: false, message: e.message || 'bKash execute failed' });
  }
}));

router.get('/payments/recent', asyncHandler(async (req, res) => {
  const limit = Math.max(1, Math.min(20, parseInt(String(req.query.limit || '6'), 10) || 6));
  const scope = await clientScope(req);
  const params: any[] = [limit];
  const scoped = subscriberIdScope(scope, 'COALESCE(p.subscriber_id, i.subscriber_id)', params);
  const r = await pool.query(`
    SELECT p.id, p.payment_ref, p.amount, p.currency, p.gateway, p.method,
      p.verified_at, p.created_at, s.id AS subscriber_id, s.full_name,
      s.client_code, i.invoice_number
    FROM payments p
    LEFT JOIN invoices i ON i.id=p.invoice_id
    LEFT JOIN subscribers s ON s.id=COALESCE(p.subscriber_id, i.subscriber_id)
    WHERE p.status='COMPLETED'${scoped ? ` AND ${scoped}` : ''}
    ORDER BY COALESCE(p.verified_at, p.created_at) DESC
    LIMIT $1`, params);
  res.json({ ok: true, data: r.rows });
}));

router.get('/payments', asyncHandler(async (req, res) => {
  const scope = await clientScope(req);
  const where: string[] = []; const params: any[] = [];
  if (req.query.subscriber_id) { params.push(req.query.subscriber_id); where.push(`p.subscriber_id=$${params.length}`); }
  if (req.query.status) { params.push(req.query.status); where.push(`p.status=$${params.length}`); }
  const scoped = subscriberIdScope(scope, 'p.subscriber_id', params);
  if (scoped) where.push(scoped);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const r = await pool.query(`SELECT p.*, s.full_name, s.client_code, i.invoice_number FROM payments p LEFT JOIN subscribers s ON s.id=p.subscriber_id LEFT JOIN invoices i ON i.id=p.invoice_id ${w} ORDER BY p.created_at DESC LIMIT 200`, params);
  res.json({ ok: true, data: r.rows });
}));

router.post('/payments/checkout', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const gateway = String(b.gateway || '').toLowerCase();
  if (!gateway) return res.status(400).json({ message: 'gateway is required' });
  const invoice = b.invoice_id ? (await pool.query('SELECT * FROM invoices WHERE id=$1', [b.invoice_id])).rows[0] : null;
  if (b.invoice_id && !invoice) return res.status(404).json({ message: 'Invoice not found' });
  const checkoutSubId = String(invoice?.subscriber_id || b.subscriber_id || '');
  if (!(await assertSubscriberOwnership(req, res, checkoutSubId))) return;
  const subscriber = invoice?.subscriber_id ? (await pool.query('SELECT * FROM subscribers WHERE id=$1', [invoice.subscriber_id])).rows[0] : (b.subscriber_id ? (await pool.query('SELECT * FROM subscribers WHERE id=$1', [b.subscriber_id])).rows[0] : null);
  // Invoice checkouts are always for the outstanding amount — an explicit
  // amount must never let a small payment settle a large invoice.
  const amount = invoice ? Number(invoice.due_amount || invoice.total_amount || 0) : Number(b.amount || 0);
  if (!(amount > 0)) return res.status(400).json({ message: 'amount must be > 0' });
  const cfg = await getGatewayConfig(gateway);
  // A disabled channel must never produce a "successful" (simulated) checkout.
  if (cfg && cfg.enabled === false) {
    return res.status(403).json({ message: `Payment gateway '${gateway}' is disabled. Enable it in Settings > Payment Gateways.` });
  }
  const kernel = getKernel();
  const pluginMeta = kernel?.listPlugins().find(p => p.type === 'PAYMENT_GATEWAY' && (p.id === gateway || p.id === `payment-${gateway}` || p.name.toLowerCase().includes(gateway)));
  const plugin = pluginMeta ? kernel?.getPlugin(pluginMeta.id)?.instance : null;
  const payment_ref = b.payment_ref || `PAY-${Date.now()}-${Math.random().toString(36).slice(2,8).toUpperCase()}`;

  // Insert the PENDING payment row BEFORE creating the provider session. The
  // old order created the gateway session first: a DB failure then left a
  // live provider checkout (customer could pay) with no bindable payment row.
  const inserted = await pool.query(`INSERT INTO payments(payment_ref, invoice_id, subscriber_id, gateway, method, amount, currency, status, checkout_url, client_secret, gateway_response, purpose, package_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,'PENDING',NULL,NULL,$8::jsonb,COALESCE($9::text,'INVOICE_PAYMENT'),NULLIF($10::text,'')::uuid) RETURNING *`,
    [payment_ref, invoice?.id || null, subscriber?.id || null, gateway, b.method || null, amount, b.currency || 'BDT',
     JSON.stringify({ gateway, purpose: b.purpose || 'INVOICE_PAYMENT', package_id: b.package_id || null }),
     b.purpose || null, b.package_id || null]);

  let checkout: any = { ok: false, gateway, message: 'Payment plugin not available' };
  if (plugin && typeof plugin.createCheckoutSession === 'function') {
    try {
      checkout = await plugin.createCheckoutSession({
        invoiceId: invoice?.id, paymentRef: payment_ref, amount, currency: b.currency || invoice?.currency || 'BDT',
        subscriber, invoice, returnUrl: b.return_url, cancelUrl: b.cancel_url, webhookUrl: b.webhook_url,
        metadata: b.metadata || {}, mode: (cfg?.mode || 'SANDBOX'),
        config: cfg?.config || {}, credentials: cfg?.credentials || {}, webhookSecret: cfg?.webhook_secret || null
      });
    } catch (e:any) { checkout = { ok: false, gateway, message: e.message }; }
  } else {
    // fallback simulated checkout URL for sandbox verification flows
    checkout = { ok: true, gateway, paymentUrl: sandboxCheckoutUrl(payment_ref, amount, gateway, b.return_url), simulated: true };
  }

  const checkoutUrl = checkout.paymentUrl || checkout.approvalUrl || null;
  // Attach the provider session to the pre-created row. If this update fails
  // the PENDING row still binds by payment_ref when the provider calls back.
  const p = await pool.query(`UPDATE payments SET checkout_url=$2, client_secret=$3,
      gateway_response=COALESCE(gateway_response,'{}'::jsonb) || $4::jsonb, updated_at=now()
    WHERE payment_ref=$1 RETURNING *`,
    [payment_ref, checkoutUrl, checkout.clientSecret || null, JSON.stringify(checkout)]).catch(() => ({ rows: [inserted.rows[0]] }));
  if (!p.rows[0]) p.rows = [inserted.rows[0]];

  res.json({ ok: true, payment: p.rows[0], checkout });
}));

router.post('/payments/:paymentRef/confirm', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const pr = (await pool.query('SELECT * FROM payments WHERE payment_ref=$1', [req.params.paymentRef])).rows[0];
  if (!pr) return res.status(404).json({ message: 'Payment not found' });
  const curStatus = String(pr.status || '').toUpperCase();
  if (curStatus !== 'PENDING') {
    return res.status(409).json({ message: `Payment cannot be manually confirmed in status ${curStatus}` });
  }
  const gw = String(pr.gateway || '').toLowerCase();
  const cfg = await getGatewayConfig(gw);
  const isManualGateway = ['manual', 'cash', 'bank', 'offline'].includes(gw);
  const isSimulated = pr.gateway_response?.simulated === true;
  if (String(cfg?.mode || 'SANDBOX').toUpperCase() === 'LIVE' && !isManualGateway && !isSimulated) {
    return res.status(403).json({ message: 'Live gateway payments cannot be manually confirmed; await the verified provider webhook or execute endpoint.' });
  }
  let confirmSubId = String(pr.subscriber_id || '');
  if (!confirmSubId && pr.invoice_id) {
    confirmSubId = String((await pool.query('SELECT subscriber_id FROM invoices WHERE id=$1', [pr.invoice_id])).rows[0]?.subscriber_id || '');
  }
  if (!(await assertSubscriberOwnership(req, res, confirmSubId))) return;
  // The amount comes from the stored pending payment, never from the request.
  // A client-supplied amount here used to be a money-minting primitive.
  const amount = Number(pr.amount || 0);
  if (!(amount > 0)) return res.status(400).json({ message: 'Payment has no valid amount' });
  const result = await recordPaymentAndReactivate({ gateway: pr.gateway, amount, invoice_id: pr.invoice_id, subscriber_id: pr.subscriber_id, trx_id: b.trx_id || `SIM-${Date.now()}`, method: b.method || pr.method || 'manual', payer_number: b.payer_number, raw: b, payment_ref: pr.payment_ref, currency: pr.currency, status: 'COMPLETED', purpose: pr.purpose || pr.gateway_response?.purpose || undefined, package_id: pr.package_id || pr.gateway_response?.package_id || undefined });
  await auditLog({ ...reqActor(req), action: 'PAYMENT_MANUAL_CONFIRM', entity_type: 'payment', entity_id: String(pr.id), details: { payment_ref: pr.payment_ref, amount, gateway: pr.gateway } });
  res.json(result);
}));

function timingSafeEq(a: string, b: string) {
  const ba = Buffer.from(a || '');
  const bb = Buffer.from(b || '');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function verifyWebhookSignature(gateway: string, req: any, cfg: any) {
  const secret = cfg?.webhook_secret || cfg?.credentials?.webhook_secret || cfg?.config?.webhook_secret;
  // Fail closed: an unsigned webhook cannot be trusted, and accepting it let
  // anyone mint payments by POSTing an arbitrary amount.
  if (!secret) return { ok: false, error: 'webhook secret not configured' };
  const rawBuf = (req as any).rawBody as Buffer | undefined;
  const raw = rawBuf ? rawBuf.toString('utf8') : JSON.stringify(req.body || {});
  const sigHeader = String(req.headers['x-signature'] || req.headers['x-webhook-signature'] || req.headers['stripe-signature'] || req.headers['x-hook-signature'] || '');
  if (!sigHeader) {
    // allow token-based verification via query/body for some providers/setups
    const token = String(req.query?.token || req.body?.token || req.body?.signature || '');
    if (token && timingSafeEq(token, String(secret))) return { ok: true, mode: 'token' };
    return { ok: false, error: 'missing webhook signature/token' };
  }
  const h = crypto.createHmac('sha256', String(secret)).update(raw).digest('hex');
  const candidate = sigHeader.replace(/^sha256=/i, '').trim();
  if (timingSafeEq(candidate, h)) return { ok: true, mode: 'hmac-sha256' };
  // Stripe-style t=,v1= signatures must carry a fresh timestamp: without a
  // tolerance a captured webhook could be replayed forever. Multiple v1 values
  // are supported for key rotation; any valid signature is enough.
  const v1s: string[] = [];
  const v1Re = /(?:^|,\s*)v1=([a-f0-9]+)/gi;
  let v1m: RegExpExecArray | null;
  while ((v1m = v1Re.exec(sigHeader))) v1s.push(v1m[1]);
  if (v1s.length) {
    const t = (sigHeader.match(/(?:^|,\s*)t=([0-9]+)/i) || [])[1] || '';
    if (!t) return { ok: false, error: 'missing webhook timestamp' };
    const ts = Number(t);
    if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
      return { ok: false, error: 'stale webhook timestamp' };
    }
    const h2 = crypto.createHmac('sha256', String(secret)).update(`${t}.${raw}`).digest('hex');
    if (v1s.some(v => timingSafeEq(v.toLowerCase(), h2))) return { ok: true, mode: 'stripe-v1' };
  }
  return { ok: false, error: 'invalid webhook signature' };
}

router.post('/webhooks/:gateway', asyncHandler(async (req, res) => {
  const gateway = String(req.params.gateway || '').toLowerCase();
  const cfg = await getGatewayConfig(gateway);
  const kernel = getKernel();
  const pluginMeta = kernel?.listPlugins().find(p => p.type === 'PAYMENT_GATEWAY' && (p.id === gateway || p.id === `payment-${gateway}` || p.name.toLowerCase().includes(gateway)));
  const plugin = pluginMeta ? kernel?.getPlugin(pluginMeta.id)?.instance : null;
  const payload = req.body || {};

  const sig = verifyWebhookSignature(gateway, req, cfg);
  if (!sig.ok) {
    // Reject unauthenticated webhook traffic without inserting unbounded rows into payment_webhook_events.
    console.warn(`[webhook] rejected invalid signature gateway=${gateway} reason=${sig.error || 'unknown'}`);
    return res.status(401).json({ ok: false, verified: false, message: sig.error || 'Invalid webhook signature' });
  }

  let pluginVerification: any = null;
  if (plugin && typeof plugin.verifyWebhook === 'function') {
    try { pluginVerification = await plugin.verifyWebhook(payload, req.headers as any, cfg); } catch (e:any) { pluginVerification = { ok: false, verified: false, status: 'FAILED', message: e.message, raw: payload }; }
  }
  let verification: any = pluginVerification;
  if (verification) {
    // Bundled plugin "verifiers" normalize fields; they are not the trust
    // boundary. Normalize the verdict and then always bind below.
    const successStatus = ['COMPLETED', 'PAID', 'SUCCESS'].includes(String(verification.status || '').toUpperCase());
    const verified = verification.verified === true || (verification.ok === true && verification.verified !== false && successStatus);
    verification = { ...verification, ok: verified, verified };
  } else {
    verification = { ok: false, verified: false, status: String(payload.status || 'COMPLETED').toUpperCase(), raw: payload };
  }

  // A valid HMAC/provider parse is not enough: bind every accepted event to a
  // payment created by this system and cap the amount at checkout. COMPLETED
  // rows are also accepted so a retry after a partial failure (money recorded,
  // event not marked processed) can finish; all side effects are idempotent.
  let pendingPayment: any = null;
  if (verification.verified) {
    const pref = String(verification.paymentRef || verification.payment_ref || payload.paymentRef || payload.payment_ref || '').trim();
    // ABANDONED rows are stale checkout links, not denied payments. A late
    // signed webhook must still be able to complete them.
    const pending = pref ? (await pool.query('SELECT * FROM payments WHERE payment_ref=$1 AND status IN (\'PENDING\',\'VERIFYING\',\'COMPLETED\',\'ABANDONED\')', [pref])).rows[0] : null;
    pendingPayment = pending;
    const amt = Number(verification.amount ?? payload.amount ?? 0);
    if (!webhookAmountMatchesPayment(pending, amt)) {
      verification = { ...verification, ok: false, verified: false, status: 'FAILED', message: 'Webhook does not match a pending payment', raw: payload };
    } else {
      verification = {
        ...verification,
        ok: true,
        verified: true,
        amount: +Math.min(amt, Number(pending.amount || 0)).toFixed(2),
        trxId: verification.trxId || verification.trx_id || payload.trxId || payload.trx_id || null,
        paymentRef: pending.payment_ref,
        invoiceId: pending.invoice_id,
        subscriber_id: pending.subscriber_id,
      };
    }
  }

  // Purpose/package_id are read ONLY from the bound checkout row below. A
  // differing value in the provider payload/plugin output is deliberately
  // ignored so clients cannot turn an invoice payment into a package purchase.
  const trustedPurpose = pendingPayment ? String(pendingPayment.purpose || pendingPayment.gateway_response?.purpose || 'INVOICE_PAYMENT').toUpperCase() : 'INVOICE_PAYMENT';
  const trustedPackageId = pendingPayment ? (pendingPayment.package_id || pendingPayment.gateway_response?.package_id || null) : null;

  const eventId = verification.eventId || payload.event_id || payload.id || verification.trxId || payload.trxId || payload.trx_id || null;
  const paymentRef = verification.paymentRef || payload.paymentRef || payload.payment_ref || null;
  // Prefer an explicit provider transaction ID over a plugin-generated random
  // fallback so replays of the same event produce the same dedupe key.
  const trxId = payload.trxId || payload.trxID || payload.transactionId || payload.transaction_id || payload.trx_id || verification.trxId || null;
  const dedupeKey = [gateway, eventId || '', trxId || '', paymentRef || ''].join('|');
  const hasDedupeKey = dedupeKey.replace(/\|/g, '').length > gateway.length;
  let eventRow: any = null;
  if (hasDedupeKey) {
    const dup = await pool.query('SELECT * FROM payment_webhook_events WHERE dedupe_key=$1 LIMIT 1', [dedupeKey]);
    if (dup.rows[0]?.processed) {
      return res.json({ ok: true, verified: !!verification.verified, processed: true, duplicate: true, event: dup.rows[0] });
    }
    // An unprocessed event is a retried/failed delivery: reuse it and try again.
    if (dup.rows[0]) eventRow = dup.rows[0];
  }

  if (!eventRow) {
    try {
      const ins = await pool.query(`INSERT INTO payment_webhook_events(gateway,event_id,dedupe_key,payload,processed,processed_at,result) VALUES($1,$2,$3,$4::jsonb,false,NULL,$5::jsonb) RETURNING *`,
        [gateway, eventId, (hasDedupeKey ? dedupeKey : null), JSON.stringify(payload), JSON.stringify(verification)]);
      eventRow = ins.rows[0];
    } catch (e:any) {
      // Unique constraint race -> re-read by dedupe key, and also by event ID
      // because a plugin may generate a different trxId on each parse. Only a
      // processed row is a terminal duplicate; an unprocessed row is retried.
      const byKey = hasDedupeKey ? (await pool.query('SELECT * FROM payment_webhook_events WHERE dedupe_key=$1 LIMIT 1', [dedupeKey])).rows[0] : null;
      const byEvent = eventId ? (await pool.query('SELECT * FROM payment_webhook_events WHERE gateway=$1 AND event_id=$2 LIMIT 1', [gateway, eventId])).rows[0] : null;
      const existing = byKey || byEvent;
      if (!existing || existing.processed) return res.json({ ok: true, verified: !!verification.verified, processed: !!existing?.processed, duplicate: true });
      eventRow = existing;
    }
  }

  if (verification.verified && (String(verification.status).toUpperCase() === 'COMPLETED' || String(verification.status).toUpperCase() === 'PAID' || String(verification.status).toUpperCase() === 'SUCCESS')) {
    const amount = Number(verification.amount || payload.amount || 0);
    let result: any = null;
    try {
      // Reseller self-service wallet recharge: credit reseller, NOT subscriber billing.
      if (trustedPurpose === 'RESELLER_WALLET_RECHARGE') {
        result = amount > 0
          ? await creditResellerWalletFromGatewayPayment({ paymentRef: pendingPayment.payment_ref, trxId: trxId || undefined, raw: payload, verifiedAmount: amount })
          : { ok: false, message: 'No amount in webhook' };
      } else {
        const invoiceId = verification.invoiceId || payload.invoiceId || payload.invoice_id;
        result = amount > 0 ? await recordPaymentAndReactivate({
          gateway, amount, invoice_id: invoiceId, subscriber_id: verification.subscriber_id || payload.subscriber_id,
          trx_id: trxId || undefined, method: payload.method || 'webhook',
          payer_number: payload.payer || payload.msisdn || verification.payer?.msisdn,
          raw: payload, payment_ref: paymentRef || undefined, currency: verification.currency || payload.currency || 'BDT',
          status: 'COMPLETED', dedupe_key: dedupeKey || undefined,
          purpose: trustedPurpose, package_id: trustedPackageId || undefined,
        }) : { ok: false, message: 'No amount in webhook' };
      }
      if (!result?.ok) throw new Error(result?.message || result?.reason || 'Payment processing failed');
      await pool.query('UPDATE payment_webhook_events SET processed=true, processed_at=now(), result=$2::jsonb WHERE id=$1', [eventRow?.id, JSON.stringify({ verification, result })]);
      return res.json({ ok: true, verified: true, processed: true, result });
    } catch (e: any) {
      // Keep processed=false and persist the error, then return 500 so the
      // provider retries. asyncHandler forwards the thrown status to Express.
      await pool.query('UPDATE payment_webhook_events SET processed=false, processed_at=NULL, result=$2::jsonb WHERE id=$1',
        [eventRow?.id, JSON.stringify({ verification, result, error: String(e?.message || e) })]).catch(() => {});
      throw Object.assign(new Error('Webhook processing failed'), { status: 500 });
    }
  }
  res.json({ ok: true, verified: !!verification.verified, processed: false, verification });
}));

router.get('/suspension/logs', asyncHandler(async (req, res) => {
  const scope = await clientScope(req);
  const params: any[] = [];
  const scoped = subscriberIdScope(scope, 'l.subscriber_id', params);
  const whereSql = scoped ? `WHERE ${scoped}` : '';
  const r = await pool.query(`SELECT l.*, s.full_name, s.client_code, s.username FROM billing_suspension_logs l LEFT JOIN subscribers s ON s.id=l.subscriber_id ${whereSql} ORDER BY l.created_at DESC LIMIT 200`, params);
  res.json({ ok: true, data: r.rows });
}));

router.post('/walled-garden/provision-router', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const routerId = b.router_id || b.routerId;
  if (!routerId) return res.status(400).json({ message: 'router_id is required' });
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [routerId]);
  const router = r.rows[0];
  if (!router) return res.status(404).json({ message: 'Router not found' });
  if (!['API','REST'].includes(String(router.integration_mode || '').toUpperCase())) {
    return res.status(400).json({ ok: false, message: 'Selected router/NAS is not directly manageable via API/REST. Configure walled-garden address-list and redirect/firewall/NAT/DNS rules on the NAS for address-list "izn-walled-garden" to your portal URL.', router: { id: router.id, name: router.name, host: router.host, integration_mode: router.integration_mode } });
  }
  const policy = (await pool.query('SELECT * FROM billing_policies ORDER BY is_default DESC, created_at ASC LIMIT 1')).rows[0] || {};
  const portalUrl = b.portal_url || policy?.config?.portal_url || process.env.WALLED_GARDEN_PORTAL_URL || `${trustedPublicBaseUrl(req)}/walled-garden`;
  const result = await mikrotikProvisionWalledGardenRedirect(router, {
    addressList: b.address_list || policy?.config?.walled_garden_address_list || 'izn-walled-garden',
    portalUrl,
    portalHost: b.portal_host,
    portalPort: b.portal_port ? Number(b.portal_port) : undefined,
  });
  await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES(NULL,'WALLED_GARDEN_ROUTER_PROVISION',NULL,$1,$2::jsonb,$3)`,
    ['Provisioned walled-garden redirect/profile rules on router', JSON.stringify({ router_id: router.id, router: router.name, result }), (req as any).user?.email || 'user']);
  res.json({ ok: true, router: { id: router.id, name: router.name, host: router.host, integration_mode: router.integration_mode }, portalUrl, result });
}));

// One-time per-router setup for the captive EXPIRY notice: NAT-redirects
// HTTP (tcp/80) of every IP in address-list "izn-expired" to the public
// /expired page ("your subscription has expired — please recharge").
// Expired subscribers' session IPs are added to the list automatically by
// applyProvisioningState whenever their state changes.
router.post('/captive/provision-router', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const b = req.body || {};
  const routerId = b.router_id || b.routerId;
  if (!routerId) return res.status(400).json({ message: 'router_id is required' });
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [routerId]);
  const router = r.rows[0];
  if (!router) return res.status(404).json({ message: 'Router not found' });
  if (!['API','REST'].includes(String(router.integration_mode || '').toUpperCase())) {
    return res.status(400).json({ ok: false, message: 'Selected router/NAS is not directly manageable via API/REST. Configure address-list "izn-expired" and NAT dstnat tcp/80 → your portal /expired URL on the NAS manually.', router: { id: router.id, name: router.name, host: router.host, integration_mode: router.integration_mode } });
  }
  const policy = (await pool.query('SELECT * FROM billing_policies ORDER BY is_default DESC, created_at ASC LIMIT 1')).rows[0] || {};
  const base = trustedPublicBaseUrl(req, b.portal_base_url || policy?.config?.portal_base_url);
  const portalUrl = b.portal_url || `${base}/expired`;
  const addressList = b.address_list || 'izn-expired';
  const result = await mikrotikProvisionWalledGardenRedirect(router, {
    addressList,
    portalUrl,
    portalHost: b.portal_host,
    portalPort: b.portal_port ? Number(b.portal_port) : undefined,
    tag: 'IzanDesk-Expired',
  });
  await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES(NULL,'CAPTIVE_ROUTER_PROVISION',NULL,$1,$2::jsonb,$3)`,
    ['Provisioned captive expiry redirect rules on router', JSON.stringify({ router_id: router.id, router: router.name, address_list: addressList, result }), (req as any).user?.email || 'user']);
  res.json({ ok: true, router: { id: router.id, name: router.name, host: router.host, integration_mode: router.integration_mode }, addressList, portalUrl, result });
}));


router.get('/provision-logs', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const scope = await clientScope(req);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '20'), 10) || 20));
  const params: any[] = [limit];
  const scoped = subscriberIdScope(scope, 'l.subscriber_id', params);
  const whereSql = scoped ? `WHERE ${scoped}` : '';
  const r = await pool.query(`SELECT l.*, s.full_name, s.client_code FROM billing_suspension_logs l LEFT JOIN subscribers s ON s.id=l.subscriber_id ${whereSql} ORDER BY l.created_at DESC LIMIT $1`, params);
  res.json({ ok: true, data: r.rows });
}));

router.post('/walled-garden/provision-all', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const routers = (await pool.query("SELECT * FROM network_routers WHERE integration_mode IN ('API','REST') AND is_enabled=true ORDER BY name ASC")).rows;
  const base = trustedPublicBaseUrl(req, (req.body || {}).portal_base_url);
  const out: any[] = [];
  for (const router of routers) {
    const expired = await mikrotikProvisionWalledGardenRedirect(router, { addressList: 'izn-expired', portalUrl: `${base}/expired`, tag: 'IzanDesk-Expired' }).catch((e: any) => ({ ok: false, error: e.message }));
    const walled = await mikrotikProvisionWalledGardenRedirect(router, { addressList: 'izn-walled-garden', portalUrl: `${base}/walled-garden`, tag: 'IzanDesk-WalledGarden' }).catch((e: any) => ({ ok: false, error: e.message }));
    out.push({ router_id: router.id, name: router.name, host: router.host, expired, walled });
  }
  await pool.query(`INSERT INTO billing_suspension_logs(subscriber_id, action, stage, reason, details, triggered_by) VALUES(NULL,'WALLED_GARDEN_PROVISION_ALL',NULL,$1,$2::jsonb,$3)`,
    ['Provisioned walled-garden+expired redirect rules on all API/REST routers', JSON.stringify({ count: out.length, results: out }), (req as any).user?.email || 'user']).catch(() => {});
  res.json({ ok: true, count: out.length, results: out });
}));

router.get('/invoices/:id/html', asyncHandler(async (req, res) => {
  if (!verifyInvoiceToken(req.params.id, String(req.query.token || ''))) return res.status(401).send('Invalid or expired invoice link');
  const inv = await getInvoiceWithItems(req.params.id);
  if (!inv) return res.status(404).send('Invoice not found');
  const base = trustedPublicBaseUrl(req);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  res.send(renderInvoiceHtml(inv, { baseUrl: base, paymentUrl: `${base}/billing?invoice=${encodeURIComponent(inv.id)}` }));
}));

router.get('/invoices/:id/pdf', asyncHandler(async (req, res) => {
  if (!verifyInvoiceToken(req.params.id, String(req.query.token || ''))) return res.status(401).json({ message: 'Invalid or expired invoice link' });
  const inv = await getInvoiceWithItems(req.params.id);
  if (!inv) return res.status(404).json({ message: 'Invoice not found' });
  const pdf = renderSimpleInvoicePdf(inv);
  const slug = safeFileSlug(inv.invoice_number || inv.id, 'invoice');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="invoice-${slug}.pdf"`);
  res.send(pdf);
}));

router.get('/invoices/:id/share', asyncHandler(async (req, res) => {
  const role = String((req as any).user?.role || '');
  if (!BILLING_READ_ROLES.includes(role) && !verifyInvoiceToken(req.params.id, String(req.query.token || ''))) {
    return res.status(401).json({ message: 'Invalid or expired invoice link' });
  }
  const inv = await getInvoiceWithItems(req.params.id);
  if (!inv) return res.status(404).json({ message: 'Invoice not found' });
  if ((req as any).user?.role && !(await assertSubscriberOwnership(req, res, String(inv.subscriber_id || '')))) return;
  const base = trustedPublicBaseUrl(req);
  const pdfUrl = `${base}/api/billing/invoices/${inv.id}/pdf?token=${encodeURIComponent(signInvoiceToken(inv.id))}`;
  const htmlUrl = `${base}/api/billing/invoices/${inv.id}/html?token=${encodeURIComponent(signInvoiceToken(inv.id))}`;
  const payUrl = `${base}/billing?invoice=${encodeURIComponent(inv.id)}`;
  res.json({ ok: true, invoice_id: inv.id, invoice_number: inv.invoice_number, pdf_url: pdfUrl, html_url: htmlUrl, payment_url: payUrl });
}));

router.post('/invoices/:id/send-email', asyncHandler(async (req, res) => {
  if (!requireBillingRole(req, res)) return;
  const inv = await getInvoiceWithItems(req.params.id);
  if (!inv) return res.status(404).json({ message: 'Invoice not found' });
  if (!(await assertSubscriberOwnership(req, res, String(inv.subscriber_id || '')))) return;
  const to = String((req.body as any)?.to || inv.subscriber_email || inv.email || '').trim();
  if (!to) return res.status(400).json({ message: 'Recipient email address is required (subscriber has no email on file)' });
  const base = trustedPublicBaseUrl(req);
  const slug = safeFileSlug(inv.invoice_number || inv.id, 'invoice');
  const html = renderInvoiceHtml(inv, { baseUrl: base, paymentUrl: `${base}/billing?invoice=${encodeURIComponent(inv.id)}` });
  const pdf = renderSimpleInvoicePdf(inv);
  const result = await sendEmail({
    to,
    subject: `Invoice ${inv.invoice_number || inv.id}`,
    text: `Invoice ${inv.invoice_number || inv.id} for ${inv.subscriber_name || 'Subscriber'}. Total: ${inv.total_amount ?? inv.amount}, Due: ${inv.due_amount}.`,
    html,
    attachments: [{ filename: `invoice-${slug}.pdf`, content: pdf, contentType: 'application/pdf' }],
  });
  await auditLog({ ...reqActor(req), action: 'invoice.send_email', entity_type: 'invoice', entity_id: String(inv.id), details: { to, status: result.status, mode: result.mode } });
  res.status(result.ok ? 200 : 502).json(result);
}));

export default router;