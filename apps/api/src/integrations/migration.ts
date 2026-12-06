import XLSX = require('xlsx');
import { pool } from '../db';
import { hashPassword } from '../utils/password';

/**
 * Subscriber data migration with dry-run preview and rollback.
 *
 * Source systems export wildly different column names; a preset maps them to
 * canonical fields (case/space/punctuation-insensitive). A preview is stored as
 * a batch + row snapshot so commit and rollback operate on exactly what the
 * operator reviewed, never on a re-parsed file.
 *
 * Commit preserves the source status/expiry (it is an admin migration tool, not
 * the payment-gated creation flow) and does NOT provision the network by
 * default: RADIUS/PPP secrets should be pushed after the imported records are
 * reviewed. Rollback deletes only subscribers created by the batch and only
 * when they have no dependent business records.
 */

export const CANONICAL_FIELDS = [
  'client_code', 'full_name', 'username', 'password', 'phone', 'email', 'nid_number',
  'address', 'district', 'thana', 'upazila', 'post_office', 'village', 'area_name', 'zone_name',
  'box_name', 'package_name', 'bandwidth_mbps', 'monthly_bill', 'status', 'connection_type',
  'subscriber_type', 'provisioning_mode', 'router_name', 'reseller_name', 'expiry_date',
  'installation_date', 'billing_cycle_day', 'ip_address', 'mac_address', 'notes',
] as const;

type Preset = { key: string; label: string; description: string; aliases: Record<string, string[]> };

const COMMON: Record<string, string[]> = {
  full_name: ['full_name', 'fullname', 'name', 'customer_name', 'subscriber_name', 'customer', 'subscriber', 'client_name'],
  username: ['username', 'user_name', 'login', 'pppoe_username', 'ppp_username', 'radius_username', 'user'],
  password: ['password', 'ppp_password', 'pppoe_password', 'secret', 'pass', 'auth_password'],
  phone: ['phone', 'mobile', 'contact', 'phone_number', 'mobile_no', 'mobile_number', 'contact_no', 'cell'],
  email: ['email', 'email_address', 'mail'],
  nid_number: ['nid', 'nid_number', 'nid_no', 'national_id', 'identity'],
  address: ['address', 'full_address', 'street_address', 'street', 'location', 'customer_address'],
  district: ['district', 'city', 'state'],
  thana: ['thana', 'upazila', 'sub_district'],
  area_name: ['area', 'area_name'],
  zone_name: ['zone', 'zone_name'],
  package_name: ['package', 'package_name', 'plan', 'plan_name', 'profile', 'profile_name', 'tariff', 'service_plan', 'service'],
  bandwidth_mbps: ['bandwidth', 'bandwidth_mbps', 'speed', 'download_speed', 'speed_mbps', 'download'],
  monthly_bill: ['monthly_bill', 'bill', 'price', 'monthly_fee', 'amount', 'package_price', 'fee'],
  status: ['status', 'user_status', 'state', 'account_status'],
  expiry_date: ['expiry_date', 'expiry', 'expiration', 'expiration_date', 'expire_date', 'validity', 'expires_at', 'expiry_date_time', 'expiration_datetime'],
  installation_date: ['installation_date', 'install_date', 'created_date', 'created_at', 'joining_date', 'activation_date', 'registration_date'],
  billing_cycle_day: ['billing_cycle_day', 'cycle_day', 'bill_day'],
  ip_address: ['ip_address', 'ip', 'static_ip', 'framed_ip', 'last_ip_address'],
  mac_address: ['mac_address', 'mac', 'caller_id'],
  client_code: ['client_code', 'customer_id', 'customer_code', 'subscriber_id', 'user_id', 'account_id'],
  connection_type: ['connection_type', 'connection', 'service_type'],
  subscriber_type: ['subscriber_type', 'customer_type', 'client_type'],
  provisioning_mode: ['provisioning_mode', 'provisioning'],
  router_name: ['router', 'router_name', 'nas', 'nas_name'],
  reseller_name: ['reseller', 'reseller_name', 'partner', 'partner_name', 'dealer'],
  notes: ['notes', 'note', 'comment', 'remarks', 'description'],
};

function preset(key: string, label: string, description: string, overrides: Record<string, string[]> = {}): Preset {
  return { key, label, description, aliases: { ...COMMON, ...overrides } };
}

export const SOURCE_PRESETS: Record<string, Preset> = {
  GENERIC: preset('GENERIC', 'Generic CSV / XLSX', 'Auto-detect from common column names. Best when your export already uses readable headers.'),
  SPLYNX: preset('SPLYNX', 'Splynx', 'Splynx customer/tariff export columns.', {
    full_name: ['name', 'customer_name', 'full_name'],
    username: ['login', 'username'],
    package_name: ['service', 'tariff', 'plan', 'service_name'],
    monthly_bill: ['price', 'monthly_fee', 'fee'],
    expiry_date: ['expiration_date', 'expiry_date', 'expiration'],
    client_code: ['customer_id', 'id'],
    installation_date: ['created_at', 'registration_date'],
    address: ['street', 'address'],
  }),
  UISP: preset('UISP', 'Ubiquiti UISP', 'UISP subscriber export columns.', {
    full_name: ['subscriber_name', 'name', 'full_name'],
    package_name: ['service_plan', 'plan', 'package'],
    monthly_bill: ['service_price', 'price', 'monthly_price'],
    expiry_date: ['expiration_date', 'expiry_date', 'due_date'],
    installation_date: ['created_date', 'registration_date'],
    client_code: ['subscriber_id', 'id', 'customer_id'],
    address: ['street', 'address', 'location'],
    phone: ['phone', 'phone_number'],
  }),
  SRZONE: preset('SRZONE', 'SRZone / CIS', 'SRZone Radius customer record columns (firstname/lastname, profile_name, auth_password).', {
    full_name: [],
    username: ['username'],
    password: ['auth_password', 'password'],
    email: ['email'],
    address: ['address'],
    district: ['city_name', 'city'],
    thana: ['thana_name', 'thana'],
    area_name: ['area_name', 'area'],
    package_name: ['profile_name', 'profile'],
    monthly_bill: ['package_amount', 'custom_price_amount', 'price'],
    expiry_date: ['expiration', 'expiry_date'],
    client_code: ['customerId', 'customer_id'],
    ip_address: ['static_ip', 'last_ip_address'],
    reseller_name: ['partner_name'],
    phone: ['phone', 'alt_phone'],
  }),
  SONAR: preset('SONAR', 'Sonar', 'Sonar account export columns.', {
    full_name: ['name', 'account_name'],
    username: ['login', 'username'],
    phone: ['phone', 'phone1'],
    package_name: ['package', 'plan', 'service'],
    monthly_bill: ['price', 'monthly_price', 'rate'],
    status: ['status', 'account_status'],
    expiry_date: ['expiration', 'expiration_date', 'due_date'],
    client_code: ['account_id', 'id', 'customer_id'],
    installation_date: ['created_at', 'activation_date'],
    address: ['street', 'address', 'service_address'],
  }),
};

/** Header key normalisation: "Expiry Date" / "expiry_date" / "expiry-date" all match. */
export function normKey(v: any): string {
  return String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function parseWorkbookRows(buffer: Buffer): { rows: any[]; headers: string[] } {
  // XLSX assumes a legacy codepage for CSV buffers, which mangles UTF-8
  // (e.g. Bangla area names). Decode text formats as UTF-8 first; real XLS/XLSX
  // files are zip/OLE binaries and keep the buffer path.
  const head = buffer.subarray(0, 4).toString('latin1');
  const isZip = head.startsWith('PK');
  const isOle = head.charCodeAt(0) === 0xd0 && head.charCodeAt(1) === 0xcf;
  const wb = (!isZip && !isOle)
    ? XLSX.read(buffer.toString('utf8'), { type: 'string', cellDates: true })
    : XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' }) as any[];
  const headers = rows.length ? Object.keys(rows[0]) : [];
  return { rows, headers };
}

/** Score each preset by how many of its alias groups match the headers. */
export function detectSource(headers: string[]): { source: string; score: number; matches: Record<string, number> } {
  const keys = headers.map(normKey);
  const matches: Record<string, number> = {};
  for (const p of Object.values(SOURCE_PRESETS)) {
    let score = 0;
    for (const aliases of Object.values(p.aliases)) {
      if (aliases.some((a) => keys.includes(normKey(a)))) score++;
    }
    matches[p.key] = score;
  }
  const best = Object.entries(matches).sort((a, b) => b[1] - a[1])[0];
  return { source: best?.[0] || 'GENERIC', score: best?.[1] || 0, matches };
}

/** Map one raw row to canonical fields; unknown columns are reported, not dropped silently. */
export function mapRow(raw: any, source: string): { mapped: Record<string, any>; usedColumns: string[]; unmappedColumns: string[] } {
  const p = SOURCE_PRESETS[source] || SOURCE_PRESETS.GENERIC;
  const byKey = new Map<string, any>();
  for (const [k, v] of Object.entries(raw || {})) byKey.set(normKey(k), v);
  const mapped: Record<string, any> = {};
  const used = new Set<string>();
  for (const field of CANONICAL_FIELDS) {
    const aliases = (p.aliases as any)[field] || [];
    for (const alias of aliases) {
      const k = normKey(alias);
      const v = byKey.get(k);
      if (v !== undefined && String(v).trim() !== '') {
        mapped[field] = typeof v === 'string' ? v.trim() : v;
        used.add(k);
        break;
      }
    }
  }
  // SRZone (and similar) export split names instead of a full name.
  if (!mapped.full_name && source === 'SRZONE') {
    const first = byKey.get(normKey('firstname')) ?? byKey.get(normKey('first_name'));
    const last = byKey.get(normKey('lastname')) ?? byKey.get(normKey('last_name'));
    const full = [first, last].filter(Boolean).join(' ').trim();
    if (full) { mapped.full_name = full; used.add(normKey('firstname')); used.add(normKey('lastname')); }
  }
  const unmapped = [...byKey.keys()].filter((k) => !used.has(k) && String(byKey.get(k) ?? '').trim() !== '');
  return { mapped, usedColumns: [...used], unmappedColumns: unmapped };
}

/** Lenient date parser for exports: Date, Excel serial, ISO, YYYY/MM/DD, DD/MM/YYYY, DD-MM-YYYY. */
export function parseDateLoose(v: any): string | null {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.toISOString().slice(0, 10) : null;
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = XLSX.SSF.parse_date_code(v);
    if (!d) return null;
    return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  const s = String(v).trim();
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) {
    const y = Number(iso[1]), m = Number(iso[2]), d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (dmy) {
    let d = Number(dmy[1]), m = Number(dmy[2]);
    const y = Number(dmy[3]);
    if (d > 12 && m <= 12) { /* already day-first */ }
    else if (m > 12 && d <= 12) { const t = d; d = m; m = t; }
    // Ambiguous values (both <= 12) stay day-first, the common BD export order.
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  const parsed = new Date(s);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : null;
}

const STATUS_MAP: Record<string, string> = {
  active: 'ACTIVE', enabled: 'ACTIVE', online: 'ACTIVE', connected: 'ACTIVE', running: 'ACTIVE', paid: 'ACTIVE', open: 'ACTIVE',
  expired: 'EXPIRED', due: 'EXPIRED', overdue: 'EXPIRED', grace: 'EXPIRED',
  suspended: 'SUSPENDED', disabled: 'SUSPENDED', blocked: 'SUSPENDED', inactive: 'SUSPENDED', stopped: 'SUSPENDED', hold: 'SUSPENDED', 'on hold': 'SUSPENDED',
  pending: 'PENDING', new: 'PENDING', lead: 'PENDING', draft: 'PENDING', free: 'PENDING',
  terminated: 'TERMINATED', cancelled: 'TERMINATED', canceled: 'TERMINATED', deleted: 'TERMINATED', closed: 'TERMINATED',
};
const SRZONE_NUMERIC: Record<string, string> = { '0': 'SUSPENDED', '1': 'ACTIVE', '2': 'EXPIRED', '3': 'SUSPENDED' };

export function mapStatus(v: any, source: string): { status: string; recognized: boolean } {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return { status: 'PENDING', recognized: false };
  if (source === 'SRZONE' && /^\d+$/.test(s)) return { status: SRZONE_NUMERIC[s] || 'PENDING', recognized: !!SRZONE_NUMERIC[s] };
  if (STATUS_MAP[s]) return { status: STATUS_MAP[s], recognized: true };
  if (/^\d+$/.test(s)) return { status: 'PENDING', recognized: false };
  return { status: 'PENDING', recognized: false };
}

function normalizePhone(v: any): string | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const cleaned = s.replace(/[\s\-()]/g, '');
  return /^\+?[0-9]{7,15}$/.test(cleaned) ? cleaned : null;
}
function validEmail(v: any): string | null {
  const s = String(v ?? '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

export type PreviewOptions = {
  source?: string;
  update_existing?: boolean;
  default_package?: string | null;
  default_area?: string | null;
  default_reseller?: string | null;
  strict_refs?: boolean;
};

export type PreparedRow = { row: number; action: 'CREATE' | 'UPDATE' | 'SKIP' | 'ERROR'; errors: string[]; warnings: string[]; mapped: Record<string, any>; existing_id?: string | null };

/** Resolve one mapped row against the live catalogue and existing subscribers. */
export async function prepareRow(mapped: Record<string, any>, rowNo: number, opts: PreviewOptions, ctx: any, seenUsernames: Set<string>): Promise<PreparedRow> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const out: Record<string, any> = { ...mapped };

  if (!out.full_name && out.username) out.full_name = out.username;
  if (!out.full_name) errors.push('full_name (or username) is required');
  if (out.username && !/^[A-Za-z0-9._@:-]{3,64}$/.test(String(out.username))) errors.push('invalid username format (3-64 chars: letters, digits, . _ @ : -)');

  const phone = normalizePhone(out.phone);
  if (out.phone && !phone) warnings.push(`invalid phone "${out.phone}" ignored`);
  out.phone = phone;
  const email = validEmail(out.email);
  if (out.email && !email) warnings.push(`invalid email "${out.email}" ignored`);
  out.email = email;

  // Package resolution (case-insensitive), with an optional fallback package.
  let pkgName = out.package_name ? String(out.package_name) : '';
  let pkg = pkgName ? ctx.packageMap.get(pkgName.toLowerCase()) : null;
  if (!pkg && opts.default_package) { pkg = ctx.packageMap.get(String(opts.default_package).toLowerCase()); if (pkg) { warnings.push(`package "${pkgName || '(empty)'}" not found; using default "${pkg.name}"`); pkgName = pkg.name; } }
  if (pkgName && !pkg) errors.push(`package "${pkgName}" not found in catalog (create it or set a default package)`);
  if (pkg) {
    out.package_name = pkg.name;
    if (!out.monthly_bill) out.monthly_bill = Number(pkg.price || 0);
    if (!out.bandwidth_mbps) out.bandwidth_mbps = pkg.download_mbps ?? null;
    if (!out.billing_cycle_day) out.billing_cycle_day = 1;
  } else {
    out.package_name = pkgName || null;
  }

  const ref = (name: any, map: Map<string, string>, label: string, fallback?: string | null) => {
    const raw = String(name || '').trim();
    if (!raw) return fallback ? map.get(fallback.toLowerCase()) || null : null;
    const id = map.get(raw.toLowerCase()) || null;
    if (!id) { (opts.strict_refs ? errors : warnings).push(`${label} "${raw}" not found${opts.strict_refs ? '' : '; left unassigned'}`); }
    return id;
  };
  out.area_id = ref(out.area_name, ctx.areaMap, 'area', opts.default_area);
  out.zone_id = ref(out.zone_name, ctx.zoneMap, 'zone');
  out.box_id = ref(out.box_name, ctx.boxMap, 'distribution box');
  out.reseller_id = ref(out.reseller_name, ctx.resellerMap, 'reseller', opts.default_reseller);
  out.router_id = ref(out.router_name, ctx.routerMap, 'router');

  const statusInfo = mapStatus(out.status, String(opts.source || 'GENERIC'));
  out.status = statusInfo.status;
  if (mapped.status !== undefined && !statusInfo.recognized) warnings.push(`status "${mapped.status}" not recognised; imported as PENDING`);
  out.expiry_date = parseDateLoose(out.expiry_date);
  if (mapped.expiry_date && !out.expiry_date) errors.push(`could not parse expiry date "${mapped.expiry_date}"`);
  out.installation_date = parseDateLoose(out.installation_date);
  out.due_date = null;
  out.next_bill_date = null;
  if (out.expiry_date && out.status === 'ACTIVE' && out.expiry_date < ctx.today) {
    out.status = 'EXPIRED';
    warnings.push(`expiry ${out.expiry_date} is in the past; status imported as EXPIRED`);
  }
  const cycle = Number(out.billing_cycle_day || 1);
  out.billing_cycle_day = Number.isFinite(cycle) && cycle >= 1 && cycle <= 31 ? cycle : 1;
  out.connection_type = String(out.connection_type || 'PPPOE').toUpperCase() === 'STATIC' ? 'STATIC' : 'PPPOE';
  out.subscriber_type = ['HOME', 'CORPORATE', 'RESELLER'].includes(String(out.subscriber_type || '').toUpperCase()) ? String(out.subscriber_type).toUpperCase() : 'HOME';
  out.provisioning_mode = 'RADIUS';
  out.router_id = null;

  if (out.username) {
    const key = String(out.username).toLowerCase();
    if (seenUsernames.has(key)) errors.push(`duplicate username "${out.username}" inside the file`);
    seenUsernames.add(key);
  }

  // Existing subscriber match: username first, then client code.
  let existing: any = null;
  if (out.username) existing = (await pool.query('SELECT id, client_code, username, status FROM subscribers WHERE lower(username)=lower($1) LIMIT 1', [out.username])).rows[0] || null;
  if (!existing && out.client_code) existing = (await pool.query('SELECT id, client_code, username, status FROM subscribers WHERE client_code=$1 LIMIT 1', [out.client_code])).rows[0] || null;
  if (!existing && out.phone) {
    const byPhone = (await pool.query(`SELECT id FROM subscribers WHERE regexp_replace(COALESCE(phone,''), '[\\s\\-()]', '', 'g')=$1 LIMIT 2`, [out.phone])).rows;
    if (byPhone.length) warnings.push(`phone matches ${byPhone.length} existing subscriber(s); not treated as duplicate automatically`);
  }

  let action: PreparedRow['action'] = 'CREATE';
  if (errors.length) action = 'ERROR';
  else if (existing) action = opts.update_existing ? 'UPDATE' : 'SKIP';

  return { row: rowNo, action, errors, warnings, mapped: out, existing_id: existing?.id || null };
}

const INSERT_SQL = `
  INSERT INTO subscribers (
    client_code, full_name, subscriber_type, connection_type, username, password, phone, email, nid_number,
    package_name, bandwidth_mbps, monthly_bill, status, area_id, zone_id, distribution_box_id, address,
    ip_address, mac_address, installation_date, district, thana, upazila, post_office, village, area_name,
    ward_no, road_no, house_no, notes, billing_cycle_day, expiry_date, due_date, next_bill_date,
    auto_suspend_enabled, auto_pay_enabled, provisioning_mode, router_id, reseller_id, portal_password
  ) VALUES (
    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,
    $27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40
  ) RETURNING *`;

async function nextClientCode(areaId?: string | null) {
  let prefix = 'IZN';
  if (areaId) {
    const a = await pool.query('SELECT name FROM areas WHERE id=$1', [areaId]);
    if (a.rows[0]?.name) prefix = 'IZN-' + String(a.rows[0].name).substring(0, 3).toUpperCase();
  }
  const r = await pool.query("SELECT nextval('subscriber_client_code_seq')::int AS n");
  return `${prefix}-${String(Number(r.rows[0]?.n || 1)).padStart(5, '0')}`;
}

/** Load catalogue/name maps once per preview or commit. */
export async function loadContext() {
  const [areas, zones, boxes, routers, resellers, packages, today] = await Promise.all([
    pool.query('SELECT id, name FROM areas'),
    pool.query('SELECT id, name FROM zones'),
    pool.query('SELECT id, name FROM distribution_boxes'),
    pool.query('SELECT id, name FROM network_routers'),
    pool.query('SELECT id, name FROM resellers'),
    pool.query('SELECT name, price, download_mbps FROM bandwidth_packages'),
    pool.query("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS today"),
  ]);
  const map = (rows: any[]) => new Map<string, string>(rows.map((r) => [String(r.name).toLowerCase(), r.id]));
  return {
    areaMap: map(areas.rows), zoneMap: map(zones.rows), boxMap: map(boxes.rows),
    routerMap: map(routers.rows), resellerMap: map(resellers.rows),
    packageMap: new Map<string, any>(packages.rows.map((p: any) => [String(p.name).toLowerCase(), p])),
    today: today.rows[0]?.today,
  };
}

/** Persist a dry-run preview as a batch + immutable row snapshot. */
export async function createPreviewBatch(opts: { rows: any[]; source: string; fileName?: string; options: PreviewOptions; actor?: string }) {
  const ctx = await loadContext();
  const seen = new Set<string>();
  const prepared: PreparedRow[] = [];
  for (let i = 0; i < opts.rows.length; i++) {
    const { mapped } = mapRow(opts.rows[i], opts.source);
    prepared.push(await prepareRow(mapped, i + 2, { ...opts.options, source: opts.source }, ctx, seen));
  }
  const summary = summarize(prepared);
  const batch = (await pool.query(
    `INSERT INTO migration_batches(source, file_name, options, summary, created_by) VALUES($1,$2,$3::jsonb,$4::jsonb,$5) RETURNING *`,
    [opts.source, opts.fileName || null, JSON.stringify(opts.options || {}), JSON.stringify(summary), opts.actor || null],
  )).rows[0];
  for (const p of prepared) {
    await pool.query(
      `INSERT INTO migration_rows(batch_id, row_no, raw, mapped, action, errors, warnings, username)
       VALUES($1,$2,$3::jsonb,$4::jsonb,$5,$6::jsonb,$7::jsonb,$8)`,
      [batch.id, p.row, JSON.stringify(opts.rows[p.row - 2] || {}), JSON.stringify(p.mapped), p.action,
       JSON.stringify(p.errors), JSON.stringify(p.warnings), p.mapped.username || null],
    );
  }
  return { batch, rows: prepared, summary };
}

export function summarize(rows: PreparedRow[]) {
  const s: any = { total: rows.length, CREATE: 0, UPDATE: 0, SKIP: 0, ERROR: 0, warnings: 0 };
  for (const r of rows) { s[r.action] = (s[r.action] || 0) + 1; if (r.warnings.length) s.warnings++; }
  return s;
}

/** Apply a previewed batch. Rows are processed in file order; failures are recorded per row. */
export async function commitBatch(batchId: string) {
  const batch = (await pool.query('SELECT * FROM migration_batches WHERE id=$1', [batchId])).rows[0];
  if (!batch) throw new Error('Migration batch not found');
  if (batch.status !== 'PREVIEWED') throw new Error(`Batch is ${batch.status}; only a PREVIEWED batch can be committed`);
  await pool.query(`UPDATE migration_batches SET status='COMMITTING' WHERE id=$1`, [batchId]);
  const rows = (await pool.query(`SELECT * FROM migration_rows WHERE batch_id=$1 AND action IN ('CREATE','UPDATE') ORDER BY row_no`, [batchId])).rows;
  let created = 0, updated = 0, failed = 0;
  for (const row of rows) {
    const m = row.mapped || {};
    try {
      const rawPass = m.password ? String(m.password) : null;
      const portalHash = rawPass ? await hashPassword(rawPass) : null;
      if (row.action === 'CREATE') {
        let clientCode = m.client_code || null;
        if (clientCode) {
          const dup = await pool.query('SELECT id FROM subscribers WHERE client_code=$1', [clientCode]);
          if (dup.rows[0]) clientCode = null; // keep the migration moving; generated code is assigned below
        }
        if (!clientCode) clientCode = await nextClientCode(m.area_id);
        const createdRow = (await pool.query(INSERT_SQL, [
          clientCode, m.full_name, m.subscriber_type || 'HOME', m.connection_type || 'PPPOE', m.username || null, rawPass, m.phone || null, m.email || null, m.nid_number || null,
          m.package_name || null, m.bandwidth_mbps || null, Number(m.monthly_bill || 0), m.status || 'PENDING', m.area_id || null, m.zone_id || null, m.box_id || null, m.address || null,
          m.ip_address || null, m.mac_address || null, m.installation_date || null, m.district || null, m.thana || null, m.upazila || null, m.post_office || null, m.village || null, m.area_name || null,
          null, null, null, m.notes || null, Number(m.billing_cycle_day || 1), m.expiry_date || null, null, null,
          true, false, 'RADIUS', null, m.reseller_id || null, portalHash,
        ])).rows[0];
        await pool.query(`UPDATE migration_rows SET subscriber_id=$2 WHERE id=$1`, [row.id, createdRow.id]);
        created++;
      } else {
        const existingId = (await pool.query('SELECT id FROM subscribers WHERE lower(username)=lower($1) LIMIT 1', [m.username])).rows[0]?.id
          || (await pool.query('SELECT id FROM subscribers WHERE client_code=$1 LIMIT 1', [m.client_code])).rows[0]?.id;
        if (!existingId) throw new Error('Existing subscriber no longer found');
        await pool.query(`UPDATE subscribers SET phone=COALESCE($2,phone), email=COALESCE($3,email), address=COALESCE($4,address),
            nid_number=COALESCE($5,nid_number), package_name=COALESCE($6,package_name), bandwidth_mbps=COALESCE($7,bandwidth_mbps),
            monthly_bill=$8, expiry_date=COALESCE($9,expiry_date), billing_cycle_day=$10, area_id=COALESCE($11,area_id),
            zone_id=COALESCE($12,zone_id), notes=COALESCE($13,notes), updated_at=now() WHERE id=$1`,
          [existingId, m.phone || null, m.email || null, m.address || null, m.nid_number || null, m.package_name || null, m.bandwidth_mbps || null,
           Number(m.monthly_bill || 0), m.expiry_date || null, Number(m.billing_cycle_day || 1), m.area_id || null, m.zone_id || null, m.notes || null]);
        await pool.query(`UPDATE migration_rows SET subscriber_id=$2 WHERE id=$1`, [row.id, existingId]);
        updated++;
      }
    } catch (e: any) {
      failed++;
      await pool.query(`UPDATE migration_rows SET errors = errors || $2::jsonb WHERE id=$1`, [row.id, JSON.stringify([String(e?.message || e)])]);
    }
  }
  const status = failed ? 'PARTIAL' : 'COMMITTED';
  const summary = { ...(batch.summary || {}), created, updated, failed };
  await pool.query(`UPDATE migration_batches SET status=$2, summary=$3::jsonb, committed_at=now() WHERE id=$1`, [batchId, status, JSON.stringify(summary)]);
  return { ok: true, status, created, updated, failed, summary };
}

/** Delete subscribers created by the batch when they have no dependent records. */
export async function rollbackBatch(batchId: string) {
  const batch = (await pool.query('SELECT * FROM migration_batches WHERE id=$1', [batchId])).rows[0];
  if (!batch) throw new Error('Migration batch not found');
  if (!['COMMITTED', 'PARTIAL', 'ROLLBACK_PARTIAL'].includes(batch.status)) throw new Error(`Batch is ${batch.status}; nothing to roll back`);
  const rows = (await pool.query(`SELECT * FROM migration_rows WHERE batch_id=$1 AND subscriber_id IS NOT NULL AND action='CREATE' ORDER BY row_no`, [batchId])).rows;
  let deleted = 0, skipped = 0;
  for (const row of rows) {
    const deps = (await pool.query(`SELECT
        (SELECT COUNT(*)::int FROM invoices WHERE subscriber_id=$1) AS invoices,
        (SELECT COUNT(*)::int FROM payments WHERE subscriber_id=$1) AS payments,
        (SELECT COUNT(*)::int FROM tickets WHERE subscriber_id=$1) AS tickets,
        (SELECT COUNT(*)::int FROM kyc_documents WHERE subscriber_id=$1) AS kyc,
        (SELECT COUNT(*)::int FROM subscriber_equipment WHERE subscriber_id=$1) AS equipment,
        (SELECT COUNT(*)::int FROM subscriber_sessions WHERE subscriber_id=$1) AS sessions`, [row.subscriber_id])).rows[0];
    const blockers = Object.entries(deps || {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => `${k}=${v}`);
    if (blockers.length) {
      skipped++;
      await pool.query(`UPDATE migration_rows SET rollback_status='SKIPPED', rollback_reason=$2 WHERE id=$1`, [row.id, `has dependent records: ${blockers.join(', ')}`]);
      continue;
    }
    await pool.query('DELETE FROM subscribers WHERE id=$1', [row.subscriber_id]);
    await pool.query(`UPDATE migration_rows SET rollback_status='DELETED', rollback_reason=NULL WHERE id=$1`, [row.id]);
    deleted++;
  }
  const status = skipped ? 'ROLLBACK_PARTIAL' : 'ROLLED_BACK';
  await pool.query(`UPDATE migration_batches SET status=$2, rolled_back_at=now() WHERE id=$1`, [batchId, status]);
  return { ok: true, status, deleted, skipped };
}
