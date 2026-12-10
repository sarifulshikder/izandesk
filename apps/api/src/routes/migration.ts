import { Router } from 'express';
import multer = require('multer');
import { pool } from '../db';
import { asyncHandler } from './helpers';
import { CANONICAL_FIELDS, SOURCE_PRESETS, createPreviewBatch, commitBatch, rollbackBatch, detectSource, mapRow, parseWorkbookRows } from '../integrations/migration';
import { auditLog, reqActor } from '../integrations/audit';

/**
 * Data migration: preview (dry run) → commit → rollback.
 *
 * Previews are persisted so the operator commits exactly what they reviewed.
 * Commit preserves source status/expiry and does not provision the network;
 * rollback never deletes a subscriber that already has business records.
 */
const router: Router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const okType = ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv', 'application/csv'].includes(file.mimetype);
    if (!okType && !/\.(xlsx|csv)$/i.test(file.originalname)) {
      return cb(new Error('Only XLSX or CSV files are allowed'));
    }
    cb(null, true);
  },
});

const MIGRATION_ROLES = ['SUPER_ADMIN', 'BILLING_OPERATOR'];
function requireRole(req: any, res: any, roles = MIGRATION_ROLES) {
  const role = String(req.user?.role || '');
  if (!roles.includes(role)) { res.status(403).json({ message: `Requires ${roles.join(' or ')}` }); return false; }
  return true;
}
const truthy = (v: any) => v === true || ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());

router.get('/sources', asyncHandler(async (req, res) => {
  if (!requireRole(req, res)) return;
  res.json({
    ok: true,
    sources: Object.values(SOURCE_PRESETS).map((p) => ({ key: p.key, label: p.label, description: p.description })),
    fields: CANONICAL_FIELDS,
    aliases: Object.fromEntries(Object.values(SOURCE_PRESETS).map((p) => [p.key, p.aliases])),
  });
}));

router.post('/detect', upload.single('file'), asyncHandler(async (req, res) => {
  if (!requireRole(req, res)) return;
  if (!req.file) return res.status(400).json({ message: 'file is required' });
  const { rows, headers } = await parseWorkbookRows(req.file.buffer);
  const detected = detectSource(headers);
  const sample = rows.slice(0, 3).map((r) => mapRow(r, detected.source));
  res.json({ ok: true, file_name: req.file.originalname, headers, rows: rows.length, detected_source: detected.source, scores: detected.matches, sample });
}));

router.post('/preview', upload.single('file'), asyncHandler(async (req, res) => {
  if (!requireRole(req, res)) return;
  if (!req.file) return res.status(400).json({ message: 'file is required' });
  const { rows, headers } = await parseWorkbookRows(req.file.buffer);
  if (!rows.length) return res.status(400).json({ message: 'No data rows found in the first sheet' });
  const b = req.body || {};
  const source = SOURCE_PRESETS[String(b.source || '').toUpperCase()] ? String(b.source).toUpperCase() : detectSource(headers).source;
  const options = {
    update_existing: truthy(b.update_existing),
    strict_refs: truthy(b.strict_refs),
    default_package: b.default_package ? String(b.default_package) : null,
    default_area: b.default_area ? String(b.default_area) : null,
    default_reseller: b.default_reseller ? String(b.default_reseller) : null,
  };
  const { batch, rows: prepared, summary } = await createPreviewBatch({ rows, source, fileName: req.file.originalname, options, actor: reqActor(req).actor_name || reqActor(req).actor_id });
  await auditLog({ ...reqActor(req), action: 'MIGRATION_PREVIEW', entity_type: 'migration_batch', entity_id: batch.id, details: { source, file: req.file.originalname, rows: rows.length, summary } });
  res.status(201).json({ ok: true, batch, summary, rows: prepared.slice(0, 300), truncated: prepared.length > 300 });
}));

router.get('/batches', asyncHandler(async (req, res) => {
  if (!requireRole(req, res)) return;
  const rows = (await pool.query(`SELECT b.*,
      (SELECT COUNT(*)::int FROM migration_rows r WHERE r.batch_id=b.id) AS row_count,
      (SELECT COUNT(*)::int FROM migration_rows r WHERE r.batch_id=b.id AND r.subscriber_id IS NOT NULL) AS applied_count
    FROM migration_batches b ORDER BY b.created_at DESC LIMIT 50`)).rows;
  res.json({ ok: true, data: rows });
}));

router.get('/batches/:id', asyncHandler(async (req, res) => {
  if (!requireRole(req, res)) return;
  const batch = (await pool.query('SELECT * FROM migration_batches WHERE id=$1', [req.params.id])).rows[0];
  if (!batch) return res.status(404).json({ message: 'Batch not found' });
  const limit = Math.min(1000, Math.max(1, parseInt(String(req.query.limit || '300'), 10) || 300));
  const rows = (await pool.query('SELECT * FROM migration_rows WHERE batch_id=$1 ORDER BY row_no LIMIT $2', [req.params.id, limit])).rows;
  res.json({ ok: true, batch, rows });
}));

router.post('/batches/:id/commit', asyncHandler(async (req, res) => {
  if (!requireRole(req, res)) return;
  const result = await commitBatch(req.params.id);
  await auditLog({ ...reqActor(req), action: 'MIGRATION_COMMIT', entity_type: 'migration_batch', entity_id: req.params.id, details: result.summary });
  res.json(result);
}));

router.post('/batches/:id/rollback', asyncHandler(async (req, res) => {
  if (!requireRole(req, res, ['SUPER_ADMIN'])) return;
  const result = await rollbackBatch(req.params.id);
  await auditLog({ ...reqActor(req), action: 'MIGRATION_ROLLBACK', entity_type: 'migration_batch', entity_id: req.params.id, details: result });
  res.json(result);
}));

export default router;
