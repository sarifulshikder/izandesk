import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler } from './helpers';

const router: Router = Router();

function userId(req: any) {
  return String(req.user?.id || req.user?.email || '');
}

router.get('/', asyncHandler(async (req: any, res) => {
  const uid = userId(req);
  if (!uid) return res.status(401).json({ ok: false, message: 'Unauthorized' });
  const scope = String(req.query.scope || '').trim();
  const params: any[] = [uid];
  let where = 'WHERE user_id = $1';
  if (scope) { params.push(scope); where += ` AND scope = $${params.length}`; }
  const r = await pool.query(
    `SELECT id, user_id, scope, name, filters, is_default, created_at
     FROM saved_views ${where}
     ORDER BY is_default DESC, created_at DESC`, params);
  res.json({ ok: true, data: r.rows });
}));

router.post('/', asyncHandler(async (req: any, res) => {
  const uid = userId(req);
  if (!uid) return res.status(401).json({ ok: false, message: 'Unauthorized' });
  const scope = String(req.body?.scope || '').trim().slice(0, 64);
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const filters = req.body?.filters && typeof req.body.filters === 'object' && !Array.isArray(req.body.filters) ? req.body.filters : {};
  const isDefault = !!req.body?.is_default;
  if (!scope || !name) return res.status(400).json({ ok: false, message: 'scope and name are required' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (isDefault) {
      await client.query(`UPDATE saved_views SET is_default=false WHERE user_id=$1 AND scope=$2`, [uid, scope]);
    }
    const r = await client.query(
      `INSERT INTO saved_views(user_id, scope, name, filters, is_default)
       VALUES($1,$2,$3,$4::jsonb,$5) RETURNING *`,
      [uid, scope, name, JSON.stringify(filters), isDefault]
    );
    await client.query('COMMIT');
    res.status(201).json({ ok: true, data: r.rows[0] });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

router.delete('/:id', asyncHandler(async (req: any, res) => {
  const uid = userId(req);
  if (!uid) return res.status(401).json({ ok: false, message: 'Unauthorized' });
  const r = await pool.query(`DELETE FROM saved_views WHERE id=$1 AND user_id=$2 RETURNING id`, [req.params.id, uid]);
  if (!r.rows[0]) return res.status(404).json({ ok: false, message: 'Saved view not found' });
  res.json({ ok: true });
}));

router.post('/:id/default', asyncHandler(async (req: any, res) => {
  const uid = userId(req);
  if (!uid) return res.status(401).json({ ok: false, message: 'Unauthorized' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const own = await client.query(`SELECT id, scope FROM saved_views WHERE id=$1 AND user_id=$2 LIMIT 1`, [req.params.id, uid]);
    if (!own.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ ok: false, message: 'Saved view not found' }); }
    await client.query(`UPDATE saved_views SET is_default=false WHERE user_id=$1 AND scope=$2`, [uid, own.rows[0].scope]);
    const r = await client.query(`UPDATE saved_views SET is_default=true WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, uid]);
    await client.query('COMMIT');
    res.json({ ok: true, data: r.rows[0] });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

export default router;
