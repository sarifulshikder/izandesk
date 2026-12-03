import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler, hasGisWrite, ValidationError, ConflictError } from './helpers';
import { createRateLimiter } from '../security/rate-limit';

const router: Router = Router();
// Reverse geocoding fans out to a public Nominatim instance; keep bursts bounded
// even on a cache miss so one operator cannot exhaust the provider quota.
const reverseLimiter = createRateLimiter('geo-reverse', 30, 60_000);

function requireGeoWrite(req: any, res: any, next: any) {
  if (!hasGisWrite(req)) return res.status(403).json({ message: 'Forbidden' });
  next();
}
function conflict(e: any, msg: string): never {
  if (String(e?.code) === '23505') throw new ConflictError(msg);
  if (String(e?.code) === '23503') throw new ValidationError('Referenced parent location does not exist');
  throw e;
}
function cleanName(v: any) { const s = String(v ?? '').trim(); if (!s) throw new ValidationError('name is required'); return s; }

async function findDistrictId(query: any) {
  if (query.district_id) return String(query.district_id);
  if (query.district) {
    const r = await pool.query('SELECT id FROM geo_districts WHERE LOWER(name)=LOWER($1) LIMIT 1', [String(query.district).trim()]);
    return r.rows[0]?.id || null;
  }
  return null;
}
async function findUpazilaId(query: any, districtId: string | null) {
  if (query.upazila_id) return String(query.upazila_id);
  if (query.upazila && districtId) {
    const r = await pool.query('SELECT id FROM geo_upazilas WHERE district_id=$1 AND LOWER(name)=LOWER($2) LIMIT 1', [districtId, String(query.upazila).trim()]);
    return r.rows[0]?.id || null;
  }
  return null;
}
async function findThanaId(query: any, upazilaId: string | null) {
  if (query.thana_id) return String(query.thana_id);
  if (query.thana && upazilaId) {
    const r = await pool.query('SELECT id FROM geo_thanas WHERE upazila_id=$1 AND LOWER(name)=LOWER($2) LIMIT 1', [upazilaId, String(query.thana).trim()]);
    return r.rows[0]?.id || null;
  }
  return null;
}
async function findWardId(query: any, thanaId: string | null) {
  if (query.ward_id) return String(query.ward_id);
  if (query.ward && thanaId) {
    const r = await pool.query('SELECT id FROM geo_wards WHERE thana_id=$1 AND LOWER(name)=LOWER($2) LIMIT 1', [thanaId, String(query.ward).trim()]);
    return r.rows[0]?.id || null;
  }
  return null;
}

// ----- Read (cascade) -----
router.get('/districts', asyncHandler(async (_req, res) => {
  const r = await pool.query('SELECT id, name, sort_order FROM geo_districts ORDER BY sort_order, name');
  res.json({ data: r.rows });
}));
router.get('/upazilas', asyncHandler(async (req, res) => {
  const districtId = await findDistrictId(req.query);
  const r = districtId
    ? await pool.query('SELECT id, district_id, name, sort_order FROM geo_upazilas WHERE district_id=$1 ORDER BY sort_order, name', [districtId])
    : await pool.query('SELECT u.id, u.district_id, u.name, u.sort_order, d.name AS district_name FROM geo_upazilas u JOIN geo_districts d ON d.id=u.district_id ORDER BY d.name, u.sort_order, u.name LIMIT 500');
  res.json({ data: r.rows });
}));
router.get('/thanas', asyncHandler(async (req, res) => {
  const districtId = await findDistrictId(req.query);
  const upazilaId = await findUpazilaId(req.query, districtId);
  if (!upazilaId) return res.json({ data: [] });
  const r = await pool.query('SELECT id, upazila_id, name, sort_order FROM geo_thanas WHERE upazila_id=$1 ORDER BY sort_order, name', [upazilaId]);
  res.json({ data: r.rows });
}));
router.get('/wards', asyncHandler(async (req, res) => {
  const districtId = await findDistrictId(req.query);
  const upazilaId = await findUpazilaId(req.query, districtId);
  const thanaId = await findThanaId(req.query, upazilaId);
  if (!thanaId) return res.json({ data: [] });
  const r = await pool.query('SELECT id, thana_id, name, sort_order FROM geo_wards WHERE thana_id=$1 ORDER BY sort_order, name', [thanaId]);
  res.json({ data: r.rows });
}));
router.get('/villages', asyncHandler(async (req, res) => {
  const districtId = await findDistrictId(req.query);
  const upazilaId = await findUpazilaId(req.query, districtId);
  const thanaId = await findThanaId(req.query, upazilaId);
  const wardId = await findWardId(req.query, thanaId);
  if (!wardId) return res.json({ data: [] });
  const r = await pool.query('SELECT id, ward_id, name, sort_order FROM geo_villages WHERE ward_id=$1 ORDER BY sort_order, name', [wardId]);
  res.json({ data: r.rows });
}));

// ----- Reverse geocoding (server-side proxy, cached) -----
// The subscriber wizard used to call Nominatim directly from the browser,
// which leaks client IPs, hits CORS/rate limits and cannot be cached.
const REVERSE_GEOCODE_URL = process.env.GIS_REVERSE_GEOCODE_URL || 'https://nominatim.openstreetmap.org/reverse';
const reverseCache = new Map<string, { at: number; data: any }>();

router.get('/reverse', asyncHandler(async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng ?? req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new ValidationError('lat and lng must be valid coordinates');
  }
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const cached = reverseCache.get(key);
  if (cached && Date.now() - cached.at < 24 * 60 * 60 * 1000) return res.json({ ok: true, cached: true, data: cached.data });
  const rl = await reverseLimiter.checkDistributed(String(req.ip || 'unknown'));
  if (!rl.allowed) {
    return res.status(429).json({ ok: false, message: `Too many geocoding requests; retry in ${rl.retryAfterSec}s` });
  }

  const url = new URL(REVERSE_GEOCODE_URL);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('lat', String(lat));
  url.searchParams.set('lon', String(lng));
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('zoom', '18');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url.toString(), {
      signal: ctl.signal,
      headers: {
        Accept: 'application/json',
        'Accept-Language': String(req.query.lang || 'en'),
        'User-Agent': 'IzanDesk/1.0 (subscriber-onboarding)',
      },
    });
    if (!r.ok) return res.status(502).json({ ok: false, message: 'Reverse geocoding provider unavailable' });
    const data = await r.json();
    const payload = { address: data?.address || {}, display_name: data?.display_name || '' };
    if (reverseCache.size > 500) reverseCache.delete(reverseCache.keys().next().value as string);
    reverseCache.set(key, { at: Date.now(), data: payload });
    res.json({ ok: true, data: payload });
  } catch {
    res.status(504).json({ ok: false, message: 'Reverse geocoding timed out' });
  } finally {
    clearTimeout(timer);
  }
}));

// ----- Export / Import (admin) -----
router.get('/export', asyncHandler(async (_req, res) => {
  const districts = (await pool.query('SELECT id, name FROM geo_districts ORDER BY sort_order, name')).rows;
  const upazilas = (await pool.query('SELECT id, district_id, name FROM geo_upazilas ORDER BY sort_order, name')).rows;
  const thanas = (await pool.query('SELECT id, upazila_id, name FROM geo_thanas ORDER BY sort_order, name')).rows;
  const wards = (await pool.query('SELECT id, thana_id, name FROM geo_wards ORDER BY sort_order, name')).rows;
  const villages = (await pool.query('SELECT id, ward_id, name FROM geo_villages ORDER BY sort_order, name')).rows;
  const vByW = new Map<string, string[]>(); for (const v of villages) { const a = vByW.get(v.ward_id) || []; a.push(v.name); vByW.set(v.ward_id, a); }
  const wByT = new Map<string, any[]>(); for (const w of wards) { const a = wByT.get(w.thana_id) || []; a.push({ w: w.name, villages: vByW.get(w.id) || [] }); wByT.set(w.thana_id, a); }
  const tByU = new Map<string, any[]>(); for (const t of thanas) { const a = tByU.get(t.upazila_id) || []; a.push({ t: t.name, wards: wByT.get(t.id) || [] }); tByU.set(t.upazila_id, a); }
  const uByD = new Map<string, any[]>(); for (const u of upazilas) { const a = uByD.get(u.district_id) || []; a.push({ u: u.name, thanas: tByU.get(u.id) || [] }); uByD.set(u.district_id, a); }
  res.json({ data: districts.map(d => ({ d: d.name, upazilas: uByD.get(d.id) || [] })) });
}));

router.post('/import', requireGeoWrite, asyncHandler(async (req, res) => {
  const payload = req.body;
  const tree = Array.isArray(payload) ? payload : payload?.data;
  if (!Array.isArray(tree)) throw new ValidationError('Body must be an array (or { data: [...] }) of { d, upazilas: [...] }');
  let districts = 0, upazilas = 0, thanas = 0, wards = 0, villages = 0;
  for (const ds of tree) {
    const dName = cleanName(ds.d ?? ds.name ?? ds.district);
    const d = (await pool.query(`INSERT INTO geo_districts(name) VALUES($1) ON CONFLICT(name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [dName])).rows[0];
    districts++;
    for (const us of (ds.upazilas || [])) {
      const uName = cleanName(us.u ?? us.name ?? us.upazila);
      const u = (await pool.query(`INSERT INTO geo_upazilas(district_id,name) VALUES($1,$2) ON CONFLICT(district_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [d.id, uName])).rows[0];
      upazilas++;
      for (const ts of (us.thanas || [])) {
        const tName = cleanName(ts.t ?? ts.name ?? ts.thana);
        const t = (await pool.query(`INSERT INTO geo_thanas(upazila_id,name) VALUES($1,$2) ON CONFLICT(upazila_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [u.id, tName])).rows[0];
        thanas++;
        for (const ws of (ts.wards || [])) {
          const wName = cleanName(ws.w ?? ws.name ?? ws.ward);
          const w = (await pool.query(`INSERT INTO geo_wards(thana_id,name) VALUES($1,$2) ON CONFLICT(thana_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [t.id, wName])).rows[0];
          wards++;
          for (const v of (ws.villages || [])) {
            const vName = cleanName(v);
            await pool.query(`INSERT INTO geo_villages(ward_id,name) VALUES($1,$2) ON CONFLICT(ward_id,name) DO NOTHING`, [w.id, vName]);
            villages++;
          }
        }
      }
    }
  }
  res.json({ ok: true, counts: { districts, upazilas, thanas, wards, villages } });
}));

// ----- Admin CRUD -----
router.post('/districts', requireGeoWrite, asyncHandler(async (req, res) => {
  const name = cleanName(req.body?.name);
  const r = await pool.query('INSERT INTO geo_districts(name,sort_order) VALUES($1,$2) RETURNING *', [name, Number(req.body?.sort_order || 0)]).catch(e => conflict(e, `District "${name}" already exists`));
  res.status(201).json(r.rows[0]);
}));
router.put('/districts/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const name = cleanName(req.body?.name);
  const r = await pool.query('UPDATE geo_districts SET name=$1, sort_order=COALESCE($2,sort_order) WHERE id=$3 RETURNING *', [name, req.body?.sort_order ?? null, req.params.id]).catch(e => conflict(e, `District "${name}" already exists`));
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json(r.rows[0]);
}));
router.delete('/districts/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const r = await pool.query('DELETE FROM geo_districts WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json({ ok: true });
}));

router.post('/upazilas', requireGeoWrite, asyncHandler(async (req, res) => {
  const { district_id } = req.body || {}; const name = cleanName(req.body?.name);
  if (!district_id) throw new ValidationError('district_id is required');
  const r = await pool.query('INSERT INTO geo_upazilas(district_id,name,sort_order) VALUES($1,$2,$3) RETURNING *', [district_id, name, Number(req.body?.sort_order || 0)]).catch(e => conflict(e, `Upazila "${name}" already exists in this district`));
  res.status(201).json(r.rows[0]);
}));
router.put('/upazilas/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const name = req.body?.name !== undefined ? cleanName(req.body?.name) : null;
  const r = await pool.query('UPDATE geo_upazilas SET name=COALESCE($1,name), district_id=COALESCE($2,district_id), sort_order=COALESCE($3,sort_order) WHERE id=$4 RETURNING *', [name, req.body?.district_id || null, req.body?.sort_order ?? null, req.params.id]).catch(e => conflict(e, `Upazila "${name}" already exists`));
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json(r.rows[0]);
}));
router.delete('/upazilas/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const r = await pool.query('DELETE FROM geo_upazilas WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json({ ok: true });
}));

router.post('/thanas', requireGeoWrite, asyncHandler(async (req, res) => {
  const { upazila_id } = req.body || {}; const name = cleanName(req.body?.name);
  if (!upazila_id) throw new ValidationError('upazila_id is required');
  const r = await pool.query('INSERT INTO geo_thanas(upazila_id,name,sort_order) VALUES($1,$2,$3) RETURNING *', [upazila_id, name, Number(req.body?.sort_order || 0)]).catch(e => conflict(e, `Thana "${name}" already exists in this upazila`));
  res.status(201).json(r.rows[0]);
}));
router.put('/thanas/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const name = req.body?.name !== undefined ? cleanName(req.body?.name) : null;
  const r = await pool.query('UPDATE geo_thanas SET name=COALESCE($1,name), upazila_id=COALESCE($2,upazila_id), sort_order=COALESCE($3,sort_order) WHERE id=$4 RETURNING *', [name, req.body?.upazila_id || null, req.body?.sort_order ?? null, req.params.id]).catch(e => conflict(e, `Thana "${name}" already exists`));
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json(r.rows[0]);
}));
router.delete('/thanas/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const r = await pool.query('DELETE FROM geo_thanas WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json({ ok: true });
}));

router.post('/wards', requireGeoWrite, asyncHandler(async (req, res) => {
  const { thana_id } = req.body || {}; const name = cleanName(req.body?.name);
  if (!thana_id) throw new ValidationError('thana_id is required');
  const r = await pool.query('INSERT INTO geo_wards(thana_id,name,sort_order) VALUES($1,$2,$3) RETURNING *', [thana_id, name, Number(req.body?.sort_order || 0)]).catch(e => conflict(e, `Ward "${name}" already exists in this thana`));
  res.status(201).json(r.rows[0]);
}));
router.put('/wards/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const name = req.body?.name !== undefined ? cleanName(req.body?.name) : null;
  const r = await pool.query('UPDATE geo_wards SET name=COALESCE($1,name), thana_id=COALESCE($2,thana_id), sort_order=COALESCE($3,sort_order) WHERE id=$4 RETURNING *', [name, req.body?.thana_id || null, req.body?.sort_order ?? null, req.params.id]).catch(e => conflict(e, `Ward "${name}" already exists`));
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json(r.rows[0]);
}));
router.delete('/wards/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const r = await pool.query('DELETE FROM geo_wards WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json({ ok: true });
}));

router.post('/villages', requireGeoWrite, asyncHandler(async (req, res) => {
  const { ward_id } = req.body || {}; const name = cleanName(req.body?.name);
  if (!ward_id) throw new ValidationError('ward_id is required');
  const r = await pool.query('INSERT INTO geo_villages(ward_id,name,sort_order) VALUES($1,$2,$3) RETURNING *', [ward_id, name, Number(req.body?.sort_order || 0)]).catch(e => conflict(e, `Village "${name}" already exists in this ward`));
  res.status(201).json(r.rows[0]);
}));
router.put('/villages/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const name = req.body?.name !== undefined ? cleanName(req.body?.name) : null;
  const r = await pool.query('UPDATE geo_villages SET name=COALESCE($1,name), ward_id=COALESCE($2,ward_id), sort_order=COALESCE($3,sort_order) WHERE id=$4 RETURNING *', [name, req.body?.ward_id || null, req.body?.sort_order ?? null, req.params.id]).catch(e => conflict(e, `Village "${name}" already exists`));
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json(r.rows[0]);
}));
router.delete('/villages/:id', requireGeoWrite, asyncHandler(async (req, res) => {
  const r = await pool.query('DELETE FROM geo_villages WHERE id=$1 RETURNING id', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json({ ok: true });
}));

export default router;
