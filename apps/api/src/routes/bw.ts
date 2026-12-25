import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler } from './helpers';
import { auditLog, reqActor } from '../integrations/audit';
import { getBusinessDateYmd } from '../integrations/settings';
import { isScopedStaffUser } from './subscriber-scope';

/**
 * Dedicated bandwidth (BW) clients and upstream/IIG-NTTN billing.
 *
 * Bangladesh ISPs commonly separate home broadband from corporate/dedicated
 * bandwidth clients and need true gross margin: customer BW revenue minus
 * upstream transit cost. This router owns that vertical and posts realised
 * cash into `finance_transactions` so the ledger and P&L stay consistent.
 */
const router: Router = Router();

const WRITE_ROLES = ['SUPER_ADMIN', 'BILLING_OPERATOR'];
const READ_ROLES = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER', 'TECHNICIAN'];

function canRead(req: any) { return READ_ROLES.includes(String(req.user?.role || '')); }
function canWrite(req: any) { return WRITE_ROLES.includes(String(req.user?.role || '')); }
function guardRead(req: any, res: any) {
  if (isScopedStaffUser(req)) { res.status(403).json({ message: 'Scoped staff accounts cannot access organisation-wide bandwidth billing' }); return false; }
  if (canRead(req)) return true;
  res.status(403).json({ message: 'Forbidden' });
  return false;
}
function guardWrite(req: any, res: any) {
  if (canWrite(req)) return true;
  res.status(403).json({ message: 'Dedicated bandwidth billing requires SUPER_ADMIN or BILLING_OPERATOR' });
  return false;
}

function round2(v: any) { return +Number(v || 0).toFixed(2); }
function ymd(d: Date) { return d.toISOString().slice(0, 10); }
/** pg returns DATE columns as Date objects; accept both those and ISO strings. */
function normalizeYmd(v: any): string | null {
  if (!v) return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? ymd(v) : null;
  const s = String(v).trim();
  const m = s.match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
}
function parseYmd(v: any): Date | null {
  const s = normalizeYmd(v);
  if (!s) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isFinite(d.getTime()) ? d : null;
}
function makeNo(prefix: string) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

/** Inclusive calendar-month range; exported for unit tests. */
export function monthRange(period?: string, fallback?: string) {
  const raw = /^\d{4}-\d{2}$/.test(String(period || '')) ? String(period) : String(fallback || new Date().toISOString().slice(0, 7));
  const [y, m] = raw.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 0));
  return { period: raw, start: ymd(start), end: ymd(end), days: end.getUTCDate() };
}

/** Prorate one BW line for the overlap between its validity and the bill period. */
export function bwLineAmount(opts: {
  mbps: number; pricePerMbps: number; discount?: number;
  effectiveFrom?: string | null; effectiveTo?: string | null;
  periodStart: string; periodEnd: string;
}) {
  const start = parseYmd(opts.periodStart);
  const end = parseYmd(opts.periodEnd);
  if (!start || !end) return { amount: 0, days: 0, periodDays: 0 };
  const periodDays = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  const from = parseYmd(opts.effectiveFrom) || start;
  const to = parseYmd(opts.effectiveTo) || end;
  const overlapStart = from > start ? from : start;
  const overlapEnd = to < end ? to : end;
  if (overlapEnd < overlapStart) return { amount: 0, days: 0, periodDays };
  const days = Math.round((overlapEnd.getTime() - overlapStart.getTime()) / 86400000) + 1;
  const monthly = Math.max(0, Number(opts.mbps || 0) * Number(opts.pricePerMbps || 0) - Number(opts.discount || 0));
  const amount = round2(monthly * days / periodDays);
  return { amount, days, periodDays };
}

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

router.get('/summary', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const [clients, bw, upstream, invoices] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status='ACTIVE')::int AS active FROM bw_clients`),
    pool.query(`SELECT COALESCE(SUM(mbps * price_per_mbps - discount),0)::numeric(14,2) AS monthly_value FROM bw_client_items WHERE is_active=true`),
    pool.query(`SELECT COALESCE(SUM(amount),0)::numeric(14,2) AS monthly_cost FROM upstream_bills WHERE period_start >= date_trunc('month', CURRENT_DATE)::date`).catch(() => ({ rows: [{ monthly_cost: 0 }] } as any)),
    pool.query(`SELECT COALESCE(SUM(due_amount),0)::numeric(14,2) AS due, COALESCE(SUM(paid_amount),0)::numeric(14,2) AS collected FROM bw_invoices`),
  ]);
  const monthlyValue = Number(bw.rows[0]?.monthly_value || 0);
  const monthlyCost = Number(upstream.rows[0]?.monthly_cost || 0);
  res.json({
    ok: true,
    summary: {
      clients: Number(clients.rows[0]?.total || 0),
      active_clients: Number(clients.rows[0]?.active || 0),
      monthly_revenue: monthlyValue,
      monthly_upstream_cost: monthlyCost,
      gross_margin: round2(monthlyValue - monthlyCost),
      outstanding: Number(invoices.rows[0]?.due || 0),
      collected: Number(invoices.rows[0]?.collected || 0),
    },
  });
}));

/* ------------------------------------------------------------------ */
/* BW sources                                                          */
/* ------------------------------------------------------------------ */

router.get('/sources', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const r = await pool.query(`SELECT * FROM bw_sources ORDER BY is_active DESC, kind ASC, name ASC`);
  res.json({ ok: true, data: r.rows });
}));

router.post('/sources', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ message: 'name is required' });
  const price = Number(b.price_per_mbps || 0);
  if (!(price >= 0)) return res.status(400).json({ message: 'price_per_mbps must be >= 0' });
  const r = await pool.query(
    `INSERT INTO bw_sources(name, kind, price_per_mbps, currency, is_active, notes)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
    [name, String(b.kind || 'INTERNET').toUpperCase(), price, b.currency || 'BDT', b.is_active !== false, b.notes || null],
  );
  await auditLog({ ...reqActor(req), action: 'bw.source.create', entity_type: 'bw_source', entity_id: r.rows[0].id, details: { name, price_per_mbps: price } });
  res.status(201).json({ ok: true, data: r.rows[0] });
}));

router.put('/sources/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const r = await pool.query(
    `UPDATE bw_sources SET name=COALESCE($2,name), kind=COALESCE($3,kind), price_per_mbps=COALESCE($4,price_per_mbps),
       currency=COALESCE($5,currency), is_active=COALESCE($6,is_active), notes=$7, updated_at=now()
     WHERE id=$1 RETURNING *`,
    [req.params.id, b.name ? String(b.name).trim() : null, b.kind ? String(b.kind).toUpperCase() : null,
      b.price_per_mbps != null ? Number(b.price_per_mbps) : null, b.currency || null,
      b.is_active != null ? !!b.is_active : null, b.notes !== undefined ? b.notes : null],
  );
  if (!r.rows[0]) return res.status(404).json({ message: 'BW source not found' });
  await auditLog({ ...reqActor(req), action: 'bw.source.update', entity_type: 'bw_source', entity_id: req.params.id, details: b });
  res.json({ ok: true, data: r.rows[0] });
}));

router.delete('/sources/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const r = await pool.query('DELETE FROM bw_sources WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'BW source not found' });
  await auditLog({ ...reqActor(req), action: 'bw.source.delete', entity_type: 'bw_source', entity_id: req.params.id });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ */
/* BW clients                                                          */
/* ------------------------------------------------------------------ */

router.get('/clients', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const q = String(req.query.q || '').trim().toLowerCase();
  const status = String(req.query.status || '').trim().toUpperCase();
  const where: string[] = [];
  const params: any[] = [];
  if (q) {
    params.push(`%${q}%`);
    where.push(`(lower(c.company_name) LIKE $${params.length} OR lower(c.client_code) LIKE $${params.length} OR lower(COALESCE(c.phone,'')) LIKE $${params.length} OR lower(COALESCE(c.contact_name,'')) LIKE $${params.length})`);
  }
  if (status) { params.push(status); where.push(`c.status=$${params.length}`); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const r = await pool.query(`
    SELECT c.*,
      COALESCE((SELECT SUM(i.mbps * i.price_per_mbps - i.discount) FROM bw_client_items i WHERE i.bw_client_id=c.id AND i.is_active=true),0)::numeric(14,2) AS monthly_value,
      COALESCE((SELECT SUM(inv.due_amount) FROM bw_invoices inv WHERE inv.bw_client_id=c.id AND inv.status IN ('UNPAID','PARTIAL','OVERDUE')),0)::numeric(14,2) AS open_due,
      (SELECT COUNT(*)::int FROM bw_client_items i WHERE i.bw_client_id=c.id AND i.is_active=true) AS line_count
    FROM bw_clients c
    ${whereSql}
    ORDER BY c.created_at DESC`, params);
  res.json({ ok: true, data: r.rows });
}));

router.post('/clients', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  if (!String(b.company_name || '').trim()) return res.status(400).json({ message: 'company_name is required' });
  const code = String(b.client_code || `BWC-${Date.now().toString(36).toUpperCase()}`).trim().toUpperCase();
  const tax = Math.max(0, Math.min(100, Number(b.tax_percent || 0)));
  const r = await pool.query(
    `INSERT INTO bw_clients(client_code, company_name, contact_name, phone, email, address, status, billing_day, tax_percent, notes)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [code, String(b.company_name).trim(), b.contact_name || null, b.phone || null, b.email || null, b.address || null,
      String(b.status || 'ACTIVE').toUpperCase(), Math.max(1, Math.min(28, Number(b.billing_day || 1))), tax, b.notes || null],
  ).catch((e: any) => {
    if (e?.code === '23505') return { rows: [], conflict: true } as any;
    throw e;
  });
  if (!r.rows[0]) return res.status(409).json({ message: 'A BW client with this code already exists' });
  await auditLog({ ...reqActor(req), action: 'bw.client.create', entity_type: 'bw_client', entity_id: r.rows[0].id, details: { code, company_name: b.company_name } });
  res.status(201).json({ ok: true, data: r.rows[0] });
}));

router.get('/clients/:id', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const c = await pool.query('SELECT * FROM bw_clients WHERE id=$1', [req.params.id]);
  if (!c.rows[0]) return res.status(404).json({ message: 'BW client not found' });
  const [items, invoices, payments] = await Promise.all([
    pool.query(`SELECT i.*, s.name AS source_name, s.kind AS source_kind FROM bw_client_items i LEFT JOIN bw_sources s ON s.id=i.source_id WHERE i.bw_client_id=$1 ORDER BY i.is_active DESC, i.created_at DESC`, [req.params.id]),
    pool.query(`SELECT * FROM bw_invoices WHERE bw_client_id=$1 ORDER BY period_start DESC, created_at DESC LIMIT 100`, [req.params.id]),
    pool.query(`SELECT * FROM bw_payments WHERE bw_client_id=$1 ORDER BY paid_at DESC LIMIT 100`, [req.params.id]),
  ]);
  res.json({ ok: true, data: { ...c.rows[0], items: items.rows, invoices: invoices.rows, payments: payments.rows } });
}));

router.put('/clients/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const r = await pool.query(
    `UPDATE bw_clients SET company_name=COALESCE($2,company_name), contact_name=$3, phone=$4, email=$5,
       address=$6, status=COALESCE($7,status), billing_day=COALESCE($8,billing_day),
       tax_percent=COALESCE($9,tax_percent), notes=$10, updated_at=now()
     WHERE id=$1 RETURNING *`,
    [req.params.id, b.company_name ? String(b.company_name).trim() : null, b.contact_name ?? null, b.phone ?? null,
      b.email ?? null, b.address ?? null, b.status ? String(b.status).toUpperCase() : null,
      b.billing_day != null ? Math.max(1, Math.min(28, Number(b.billing_day))) : null,
      b.tax_percent != null ? Math.max(0, Math.min(100, Number(b.tax_percent))) : null,
      b.notes !== undefined ? b.notes : null],
  );
  if (!r.rows[0]) return res.status(404).json({ message: 'BW client not found' });
  await auditLog({ ...reqActor(req), action: 'bw.client.update', entity_type: 'bw_client', entity_id: req.params.id, details: b });
  res.json({ ok: true, data: r.rows[0] });
}));

router.delete('/clients/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const used = await pool.query('SELECT COUNT(*)::int AS c FROM bw_invoices WHERE bw_client_id=$1', [req.params.id]);
  if (Number(used.rows[0]?.c || 0) > 0) return res.status(409).json({ message: 'BW client has invoices and cannot be deleted' });
  const r = await pool.query('DELETE FROM bw_clients WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'BW client not found' });
  await auditLog({ ...reqActor(req), action: 'bw.client.delete', entity_type: 'bw_client', entity_id: req.params.id });
  res.json({ ok: true });
}));

/* BW line items */

router.get('/clients/:id/items', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const r = await pool.query(`SELECT i.*, s.name AS source_name, s.kind AS source_kind FROM bw_client_items i LEFT JOIN bw_sources s ON s.id=i.source_id WHERE i.bw_client_id=$1 ORDER BY i.created_at DESC`, [req.params.id]);
  res.json({ ok: true, data: r.rows });
}));

router.post('/clients/:id/items', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const mbps = Number(b.mbps || 0);
  const price = Number(b.price_per_mbps || 0);
  if (!(mbps > 0)) return res.status(400).json({ message: 'mbps must be > 0' });
  if (!(price >= 0)) return res.status(400).json({ message: 'price_per_mbps must be >= 0' });
  const client = await pool.query('SELECT id FROM bw_clients WHERE id=$1', [req.params.id]);
  if (!client.rows[0]) return res.status(404).json({ message: 'BW client not found' });
  const r = await pool.query(
    `INSERT INTO bw_client_items(bw_client_id, source_id, label, mbps, price_per_mbps, discount, effective_from, effective_to, is_active)
     VALUES($1,$2,$3,$4,$5,$6,COALESCE($7::date,CURRENT_DATE),$8::date,$9) RETURNING *`,
    [req.params.id, b.source_id || null, b.label || null, mbps, price, Number(b.discount || 0),
      b.effective_from || null, b.effective_to || null, b.is_active !== false],
  );
  await auditLog({ ...reqActor(req), action: 'bw.item.create', entity_type: 'bw_client_item', entity_id: r.rows[0].id, details: { client_id: req.params.id, mbps, price } });
  res.status(201).json({ ok: true, data: r.rows[0] });
}));

router.put('/items/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const r = await pool.query(
    `UPDATE bw_client_items SET source_id=$2, label=$3, mbps=COALESCE($4,mbps), price_per_mbps=COALESCE($5,price_per_mbps),
       discount=COALESCE($6,discount), effective_from=COALESCE($7::date,effective_from), effective_to=$8::date,
       is_active=COALESCE($9,is_active), updated_at=now()
     WHERE id=$1 RETURNING *`,
    [req.params.id, b.source_id || null, b.label ?? null,
      b.mbps != null ? Number(b.mbps) : null, b.price_per_mbps != null ? Number(b.price_per_mbps) : null,
      b.discount != null ? Number(b.discount) : null, b.effective_from || null, b.effective_to || null,
      b.is_active != null ? !!b.is_active : null],
  );
  if (!r.rows[0]) return res.status(404).json({ message: 'BW line not found' });
  await auditLog({ ...reqActor(req), action: 'bw.item.update', entity_type: 'bw_client_item', entity_id: req.params.id, details: b });
  res.json({ ok: true, data: r.rows[0] });
}));

router.delete('/items/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const r = await pool.query('DELETE FROM bw_client_items WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'BW line not found' });
  await auditLog({ ...reqActor(req), action: 'bw.item.delete', entity_type: 'bw_client_item', entity_id: req.params.id });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ */
/* BW invoices                                                         */
/* ------------------------------------------------------------------ */

router.get('/invoices', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const where: string[] = [];
  const params: any[] = [];
  if (req.query.client_id) { params.push(req.query.client_id); where.push(`inv.bw_client_id=$${params.length}`); }
  if (req.query.status) { params.push(String(req.query.status).toUpperCase()); where.push(`inv.status=$${params.length}`); }
  if (req.query.period) { params.push(`${String(req.query.period)}-01`); where.push(`inv.period_start=$${params.length}::date`); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const r = await pool.query(`
    SELECT inv.*, c.company_name, c.client_code, c.phone
    FROM bw_invoices inv JOIN bw_clients c ON c.id=inv.bw_client_id
    ${whereSql} ORDER BY inv.period_start DESC, inv.created_at DESC LIMIT 300`, params);
  res.json({ ok: true, data: r.rows });
}));

router.get('/invoices/:id', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const inv = await pool.query(`SELECT inv.*, c.company_name, c.client_code, c.contact_name, c.phone, c.email, c.address, c.tax_percent FROM bw_invoices inv JOIN bw_clients c ON c.id=inv.bw_client_id WHERE inv.id=$1`, [req.params.id]);
  if (!inv.rows[0]) return res.status(404).json({ message: 'BW invoice not found' });
  const [items, payments] = await Promise.all([
    pool.query(`SELECT ii.*, s.name AS source_name, s.kind AS source_kind FROM bw_invoice_items ii LEFT JOIN bw_sources s ON s.id=ii.source_id WHERE ii.invoice_id=$1 ORDER BY ii.id`, [req.params.id]),
    pool.query(`SELECT * FROM bw_payments WHERE invoice_id=$1 ORDER BY paid_at DESC`, [req.params.id]),
  ]);
  res.json({ ok: true, data: { ...inv.rows[0], items: items.rows, payments: payments.rows } });
}));

router.post('/clients/:id/invoices/generate', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const clientRes = await pool.query('SELECT * FROM bw_clients WHERE id=$1', [req.params.id]);
  const client = clientRes.rows[0];
  if (!client) return res.status(404).json({ message: 'BW client not found' });
  if (String(client.status).toUpperCase() !== 'ACTIVE') return res.status(400).json({ message: 'BW client is not active' });

  const today = await getBusinessDateYmd();
  const range = monthRange(req.body?.period, today.slice(0, 7));
  const issue = req.body?.issue_date || today;
  const due = req.body?.due_date || ymd(new Date(new Date(`${range.start}T00:00:00Z`).getTime() + 7 * 86400000));

  const dup = await pool.query(`SELECT id FROM bw_invoices WHERE bw_client_id=$1 AND period_start=$2::date AND status <> 'CANCELLED' LIMIT 1`, [req.params.id, range.start]);
  if (dup.rows[0]) return res.status(409).json({ message: `An invoice already exists for ${range.period}` });

  const itemRes = await pool.query(`
    SELECT i.*, s.name AS source_name, s.kind AS source_kind
    FROM bw_client_items i LEFT JOIN bw_sources s ON s.id=i.source_id
    WHERE i.bw_client_id=$1 AND i.is_active=true
      AND i.effective_from <= $2::date
      AND (i.effective_to IS NULL OR i.effective_to >= $3::date)
    ORDER BY s.name NULLS LAST, i.created_at`, [req.params.id, range.end, range.start]);
  if (!itemRes.rows.length) return res.status(400).json({ message: 'No active BW lines overlap this period' });

  const lines = itemRes.rows.map((i: any) => {
    const calc = bwLineAmount({
      mbps: Number(i.mbps), pricePerMbps: Number(i.price_per_mbps), discount: Number(i.discount || 0),
      effectiveFrom: i.effective_from, effectiveTo: i.effective_to,
      periodStart: range.start, periodEnd: range.end,
    });
    const source = i.source_name || i.source_kind || 'BW';
    const suffix = calc.days < calc.periodDays ? ` (${calc.days}/${calc.periodDays} days)` : '';
    return {
      source_id: i.source_id || null,
      description: `${i.label || source} — ${Number(i.mbps)} Mbps @ ${Number(i.price_per_mbps).toFixed(2)}/Mbps${suffix}`,
      mbps: Number(i.mbps), price_per_mbps: Number(i.price_per_mbps), amount: calc.amount,
    };
  }).filter((l: any) => l.amount > 0);

  const subtotal = round2(lines.reduce((s: number, l: any) => s + Number(l.amount), 0));
  if (!(subtotal > 0)) return res.status(400).json({ message: 'Calculated invoice total is zero' });
  const taxPct = Math.max(0, Math.min(100, Number(client.tax_percent || 0)));
  const tax = round2(subtotal * taxPct / 100);
  const total = round2(subtotal + tax);
  const invoiceNo = makeNo(`BWI-${range.period.replace('-', '')}`);

  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // Serialize generators for the same client+period, then re-check inside
    // the transaction: the pre-transaction dup check raced, so two concurrent
    // requests could double-bill the period. The partial unique index
    // (uq_bw_invoices_client_period) is the final guard.
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`bw-invoice:${req.params.id}:${range.start}`]);
    const dupInTx = await db.query(`SELECT id FROM bw_invoices WHERE bw_client_id=$1 AND period_start=$2::date AND status <> 'CANCELLED' LIMIT 1`, [req.params.id, range.start]);
    if (dupInTx.rows[0]) {
      await db.query('ROLLBACK');
      return res.status(409).json({ message: `An invoice already exists for ${range.period}` });
    }
    const inv = await db.query(
      `INSERT INTO bw_invoices(invoice_no, bw_client_id, period_start, period_end, issue_date, due_date, subtotal, discount, tax, total, paid_amount, due_amount, status, notes)
       VALUES($1,$2,$3::date,$4::date,$5::date,$6::date,$7,0,$8,$9,0,$9,'UNPAID',$10) RETURNING *`,
      [invoiceNo, req.params.id, range.start, range.end, issue, due, subtotal, tax, total, req.body?.notes || null],
    );
    for (const l of lines) {
      await db.query(
        `INSERT INTO bw_invoice_items(invoice_id, source_id, description, mbps, price_per_mbps, amount)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [inv.rows[0].id, l.source_id, l.description, l.mbps, l.price_per_mbps, l.amount],
      );
    }
    await db.query('COMMIT');
    await auditLog({ ...reqActor(req), action: 'bw.invoice.generate', entity_type: 'bw_invoice', entity_id: inv.rows[0].id, details: { client_id: req.params.id, period: range.period, total } });
    res.status(201).json({ ok: true, data: { ...inv.rows[0], items: lines } });
  } catch (e: any) {
    await db.query('ROLLBACK').catch(() => {});
    if (e?.code === '23505') return res.status(409).json({ message: `An invoice already exists for ${range.period}` });
    throw e;
  } finally {
    db.release();
  }
}));

router.post('/invoices/:id/cancel', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const cur = await pool.query('SELECT * FROM bw_invoices WHERE id=$1', [req.params.id]);
  if (!cur.rows[0]) return res.status(404).json({ message: 'BW invoice not found' });
  if (String(cur.rows[0].status) === 'PAID' || Number(cur.rows[0].paid_amount || 0) > 0) return res.status(400).json({ message: 'Invoice with payments cannot be cancelled' });
  const r = await pool.query(`UPDATE bw_invoices SET status='CANCELLED', updated_at=now() WHERE id=$1 RETURNING *`, [req.params.id]);
  await auditLog({ ...reqActor(req), action: 'bw.invoice.cancel', entity_type: 'bw_invoice', entity_id: req.params.id, details: { reason: req.body?.reason || null } });
  res.json({ ok: true, data: r.rows[0] });
}));

router.post('/invoices/:id/payments', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const amount = Number(req.body?.amount || 0);
  if (!(amount > 0)) return res.status(400).json({ message: 'amount must be > 0' });
  // Every BW payment needs a caller reference (bank/trx/cheque no.) or an
  // idempotency key: without one a retried submission double-posts cash.
  const reference = String(req.body?.reference || req.body?.idempotency_key || '').trim();
  if (!reference) return res.status(400).json({ message: 'reference (or idempotency_key) is required for BW payments' });
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const inv = (await db.query('SELECT * FROM bw_invoices WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
    if (!inv) { await db.query('ROLLBACK'); return res.status(404).json({ message: 'BW invoice not found' }); }
    if (String(inv.status) === 'CANCELLED') { await db.query('ROLLBACK'); return res.status(400).json({ message: 'Cancelled invoice cannot receive payment' }); }
    // Idempotent retry: same invoice + reference already posted -> replay.
    const dupPay = await db.query(`SELECT * FROM bw_payments WHERE invoice_id=$1 AND reference=$2 ORDER BY created_at DESC LIMIT 1`, [inv.id, reference]);
    if (dupPay.rows[0]) {
      await db.query('ROLLBACK');
      return res.json({ ok: true, duplicate: true, payment: dupPay.rows[0], invoice: inv });
    }
    const due = Math.max(0, Number(inv.due_amount || 0));
    if (!(due > 0)) { await db.query('ROLLBACK'); return res.status(400).json({ message: 'Invoice has no outstanding amount' }); }
    // Overpayment is rejected, never silently truncated: the excess used to
    // vanish (only `due` was recorded, the rest of the customer's money lost).
    if (amount > due + 0.01) { await db.query('ROLLBACK'); return res.status(400).json({ message: `Payment amount ${amount} exceeds invoice due ${due}` }); }
    const applied = round2(amount);
    const paid = round2(Number(inv.paid_amount || 0) + applied);
    const newDue = round2(due - applied);
    const status = newDue <= 0 ? 'PAID' : 'PARTIAL';
    const upd = await db.query(`UPDATE bw_invoices SET paid_amount=$2, due_amount=$3, status=$4, updated_at=now() WHERE id=$1 RETURNING *`, [inv.id, paid, newDue, status]);
    const pay = await db.query(
      `INSERT INTO bw_payments(bw_client_id, invoice_id, amount, method, reference, paid_at, notes, created_by)
       VALUES($1,$2,$3,$4,$5,COALESCE($6::timestamptz,now()),$7,$8) RETURNING *`,
      [inv.bw_client_id, inv.id, applied, String(req.body?.method || 'CASH').toUpperCase(), reference,
        req.body?.paid_at || null, req.body?.notes || null, (req as any).user?.email || 'system'],
    );
    await db.query(
      `INSERT INTO finance_transactions(txn_date, txn_type, method, amount, currency, reference_type, reference_id, description, created_by)
       VALUES(COALESCE($1::date,CURRENT_DATE),'INCOME',$2,$3,'BDT','BW_INVOICE',$4,$5,$6)`,
      [req.body?.paid_at ? String(req.body.paid_at).slice(0, 10) : null, String(req.body?.method || 'CASH').toUpperCase(),
        applied, pay.rows[0].id, `Dedicated BW payment ${inv.invoice_no}`, (req as any).user?.email || 'system'],
    );
    await db.query('COMMIT');
    await auditLog({ ...reqActor(req), action: 'bw.invoice.payment', entity_type: 'bw_invoice', entity_id: inv.id, details: { amount: applied, method: req.body?.method || 'CASH' } });
    res.json({ ok: true, payment: pay.rows[0], invoice: upd.rows[0] });
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}));

/* ------------------------------------------------------------------ */
/* Upstream providers and bills                                        */
/* ------------------------------------------------------------------ */

router.get('/upstream/providers', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const r = await pool.query(`
    SELECT p.*,
      COALESCE((SELECT SUM(b.due_amount) FROM upstream_bills b WHERE b.provider_id=p.id AND b.status IN ('UNPAID','PARTIAL','OVERDUE')),0)::numeric(14,2) AS open_due,
      (SELECT COUNT(*)::int FROM upstream_bills b WHERE b.provider_id=p.id) AS bill_count
    FROM upstream_providers p ORDER BY p.status ASC, p.name ASC`);
  res.json({ ok: true, data: r.rows });
}));

router.post('/upstream/providers', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ message: 'name is required' });
  const r = await pool.query(
    `INSERT INTO upstream_providers(name, kind, contact_name, phone, email, billing_day, currency, status, notes)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [String(b.name).trim(), String(b.kind || 'IIG').toUpperCase(), b.contact_name || null, b.phone || null, b.email || null,
      Math.max(1, Math.min(28, Number(b.billing_day || 1))), b.currency || 'BDT', String(b.status || 'ACTIVE').toUpperCase(), b.notes || null],
  ).catch((e: any) => {
    if (e?.code === '23505') return { rows: [], conflict: true } as any;
    throw e;
  });
  if (!r.rows[0]) return res.status(409).json({ message: 'An upstream provider with this name already exists' });
  await auditLog({ ...reqActor(req), action: 'upstream.provider.create', entity_type: 'upstream_provider', entity_id: r.rows[0].id, details: { name: b.name } });
  res.status(201).json({ ok: true, data: r.rows[0] });
}));

router.put('/upstream/providers/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const r = await pool.query(
    `UPDATE upstream_providers SET name=COALESCE($2,name), kind=COALESCE($3,kind), contact_name=$4, phone=$5, email=$6,
       billing_day=COALESCE($7,billing_day), currency=COALESCE($8,currency), status=COALESCE($9,status), notes=$10, updated_at=now()
     WHERE id=$1 RETURNING *`,
    [req.params.id, b.name ? String(b.name).trim() : null, b.kind ? String(b.kind).toUpperCase() : null,
      b.contact_name ?? null, b.phone ?? null, b.email ?? null,
      b.billing_day != null ? Math.max(1, Math.min(28, Number(b.billing_day))) : null,
      b.currency || null, b.status ? String(b.status).toUpperCase() : null, b.notes !== undefined ? b.notes : null],
  );
  if (!r.rows[0]) return res.status(404).json({ message: 'Upstream provider not found' });
  await auditLog({ ...reqActor(req), action: 'upstream.provider.update', entity_type: 'upstream_provider', entity_id: req.params.id, details: b });
  res.json({ ok: true, data: r.rows[0] });
}));

router.get('/upstream/bills', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const where: string[] = [];
  const params: any[] = [];
  if (req.query.provider_id) { params.push(req.query.provider_id); where.push(`b.provider_id=$${params.length}`); }
  if (req.query.status) { params.push(String(req.query.status).toUpperCase()); where.push(`b.status=$${params.length}`); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const r = await pool.query(`
    SELECT b.*, p.name AS provider_name, p.kind AS provider_kind
    FROM upstream_bills b JOIN upstream_providers p ON p.id=b.provider_id
    ${whereSql} ORDER BY b.period_start DESC, b.created_at DESC LIMIT 300`, params);
  res.json({ ok: true, data: r.rows });
}));

router.post('/upstream/bills', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  if (!b.provider_id) return res.status(400).json({ message: 'provider_id is required' });
  const today = await getBusinessDateYmd();
  const range = monthRange(b.period, today.slice(0, 7));
  const mbps = Number(b.mbps || 0);
  const price = Number(b.price_per_mbps || 0);
  const amount = b.amount != null ? round2(b.amount) : round2(mbps * price);
  if (!(amount > 0)) return res.status(400).json({ message: 'amount (or mbps × price_per_mbps) must be > 0' });
  const billNo = String(b.bill_no || makeNo(`UPB-${range.period.replace('-', '')}`)).trim();
  const r = await pool.query(
    `INSERT INTO upstream_bills(bill_no, provider_id, period_start, period_end, mbps, price_per_mbps, amount, paid_amount, due_amount, status, due_date, notes)
     VALUES($1,$2,$3::date,$4::date,$5,$6,$7,0,$7,'UNPAID',$8::date,$9) RETURNING *`,
    [billNo, b.provider_id, range.start, range.end, mbps, price, amount, b.due_date || null, b.notes || null],
  );
  await auditLog({ ...reqActor(req), action: 'upstream.bill.create', entity_type: 'upstream_bill', entity_id: r.rows[0].id, details: { provider_id: b.provider_id, amount, period: range.period } });
  res.status(201).json({ ok: true, data: r.rows[0] });
}));

router.post('/upstream/bills/:id/payments', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const amount = Number(req.body?.amount || 0);
  if (!(amount > 0)) return res.status(400).json({ message: 'amount must be > 0' });
  const reference=String(req.body?.reference||req.body?.idempotency_key||'').trim();
  if(!reference) return res.status(400).json({message:'reference (or idempotency_key) is required for upstream bill payments'});
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const bill = (await db.query('SELECT * FROM upstream_bills WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
    if (!bill) { await db.query('ROLLBACK'); return res.status(404).json({ message: 'Upstream bill not found' }); }
    const duplicate=(await db.query('SELECT * FROM upstream_payments WHERE bill_id=$1 AND reference=$2 ORDER BY created_at DESC LIMIT 1',[bill.id,reference])).rows[0];
    if(duplicate){ await db.query('ROLLBACK'); return res.json({ok:true,duplicate:true,payment:duplicate,bill}); }
    const due = Math.max(0, Number(bill.due_amount || 0));
    if (!(due > 0)) { await db.query('ROLLBACK'); return res.status(400).json({ message: 'Bill has no outstanding amount' }); }
    const applied = round2(amount);
    if (applied > due) { await db.query('ROLLBACK'); return res.status(400).json({ message: `Payment amount ${applied} exceeds bill due ${due}` }); }
    const paid = round2(Number(bill.paid_amount || 0) + applied);
    const newDue = round2(due - applied);
    const upd = await db.query(`UPDATE upstream_bills SET paid_amount=$2, due_amount=$3, status=$4, updated_at=now() WHERE id=$1 RETURNING *`, [bill.id, paid, newDue, newDue <= 0 ? 'PAID' : 'PARTIAL']);
    const pay = await db.query(
      `INSERT INTO upstream_payments(provider_id, bill_id, amount, method, reference, paid_at, notes, created_by)
       VALUES($1,$2,$3,$4,$5,COALESCE($6::timestamptz,now()),$7,$8) RETURNING *`,
      [bill.provider_id, bill.id, applied, String(req.body?.method || 'BANK').toUpperCase(), reference,
        req.body?.paid_at || null, req.body?.notes || null, (req as any).user?.email || 'system'],
    );
    await db.query(
      `INSERT INTO finance_transactions(txn_date, txn_type, method, amount, currency, reference_type, reference_id, description, created_by)
       VALUES(COALESCE($1::date,CURRENT_DATE),'EXPENSE',$2,$3,'BDT','UPSTREAM_BILL',$4,$5,$6)`,
      [req.body?.paid_at ? String(req.body.paid_at).slice(0, 10) : null, String(req.body?.method || 'BANK').toUpperCase(),
        applied, bill.id, `Upstream bill payment ${bill.bill_no}`, (req as any).user?.email || 'system'],
    );
    await db.query('COMMIT');
    await auditLog({ ...reqActor(req), action: 'upstream.bill.payment', entity_type: 'upstream_bill', entity_id: bill.id, details: { amount: applied, method: req.body?.method || 'BANK' } });
    res.json({ ok: true, payment: pay.rows[0], bill: upd.rows[0] });
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}));

router.get('/upstream/summary', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const r = await pool.query(`
    SELECT
      COALESCE(SUM(amount) FILTER (WHERE period_start >= date_trunc('month', CURRENT_DATE)::date),0)::numeric(14,2) AS month_cost,
      COALESCE(SUM(due_amount) FILTER (WHERE status IN ('UNPAID','PARTIAL','OVERDUE')),0)::numeric(14,2) AS outstanding,
      COALESCE(SUM(paid_amount),0)::numeric(14,2) AS paid
    FROM upstream_bills`);
  res.json({ ok: true, summary: {
    month_cost: Number(r.rows[0]?.month_cost || 0),
    outstanding: Number(r.rows[0]?.outstanding || 0),
    paid: Number(r.rows[0]?.paid || 0),
  } });
}));

export default router;
