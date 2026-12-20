import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler } from './helpers';
import { dispatchMessage, getChannel, logMessage, sendViaProvider, retryMessageLog, trySendTemplateToSubscriber, resellerSmsGate, chargeResellerSms } from '../integrations/messaging';
import { encryptCredentialsObject, encryptSecretValue, decryptCredentialsObject } from '../security/secret-store';
import {
  getTelegramMe, getTelegramChat, getTelegramUpdates, getTelegramWebhookInfo,
  setTelegramWebhook, deleteTelegramWebhook, sendTelegramChatAction,
  sendTelegramPhoto, sendTelegramDocument, sendTelegramLocation,
} from '../integrations/telegram';

const router: Router = Router();
function user(req:any){ return req.user || {}; }
function requireMessagingRole(req:any,res:any){
  const role = user(req).role;
  if (!['SUPER_ADMIN','BILLING_OPERATOR','NOC_ENGINEER'].includes(role)) { res.status(403).json({ message: 'Insufficient permissions for messaging operations' }); return false; }
  return true;
}

router.get('/channels', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const r = await pool.query("SELECT id,name,channel_type,provider,enabled,is_default,config,sender_id,notes,updated_at,(credentials IS NOT NULL AND credentials <> '{}'::jsonb) as has_credentials,(webhook_secret IS NOT NULL AND webhook_secret <> '') as has_webhook_secret FROM messaging_channels ORDER BY channel_type, provider, name");
  res.json({ data: r.rows });
}));

router.post('/channels', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req,res)) return;
  const b = req.body || {};
  if (!b.channel_type || !b.provider || !b.name) return res.status(400).json({ message: 'name, channel_type, provider required' });
  const encCreds = b.credentials ? encryptCredentialsObject(b.credentials) : null;
  const encHook = encryptSecretValue(b.webhook_secret);
  const r = await pool.query(`INSERT INTO messaging_channels(name,channel_type,provider,enabled,is_default,config,credentials,webhook_secret,sender_id,notes,updated_at)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,now())
    ON CONFLICT (channel_type, provider, name) DO UPDATE SET enabled=EXCLUDED.enabled,is_default=EXCLUDED.is_default,config=EXCLUDED.config,credentials=COALESCE(EXCLUDED.credentials,messaging_channels.credentials),webhook_secret=COALESCE(EXCLUDED.webhook_secret,messaging_channels.webhook_secret),sender_id=EXCLUDED.sender_id,notes=EXCLUDED.notes,updated_at=now()
    RETURNING id,name,channel_type,provider,enabled,is_default,config,sender_id,notes,updated_at`,
    [b.name,String(b.channel_type).toUpperCase(),String(b.provider).toUpperCase(),!!b.enabled,!!b.is_default,JSON.stringify(b.config||{}),encCreds?JSON.stringify(encCreds):null,encHook,b.sender_id||null,b.notes||null]);
  res.json({ data: r.rows[0] });
}));

router.put('/channels/:id', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req,res)) return;
  const b = req.body || {};
  const encCreds = b.credentials ? encryptCredentialsObject(b.credentials) : null;
  const encHook = encryptSecretValue(b.webhook_secret);
  const r = await pool.query(`UPDATE messaging_channels SET name=COALESCE($1,name), enabled=COALESCE($2,enabled), is_default=COALESCE($3,is_default), config=COALESCE($4::jsonb,config), credentials=COALESCE($5::jsonb,credentials), webhook_secret=COALESCE($6,webhook_secret), sender_id=COALESCE($7,sender_id), notes=$8, updated_at=now() WHERE id=$9 RETURNING id,name,channel_type,provider,enabled,is_default,config,sender_id,notes,updated_at`,
    [b.name,b.enabled,b.is_default,b.config?JSON.stringify(b.config):null,encCreds?JSON.stringify(encCreds):null,encHook,b.sender_id,b.notes||null,req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Channel not found' });
  res.json({ data: r.rows[0] });
}));

router.get('/templates', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const r = await pool.query('SELECT * FROM message_templates ORDER BY channel_type, name');
  res.json({ data: r.rows });
}));

router.post('/templates', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req,res)) return;
  const b = req.body || {};
  if (!b.name || !b.channel_type || !b.body) return res.status(400).json({ message: 'name, channel_type, body required' });
  const r = await pool.query(`INSERT INTO message_templates(name,channel_type,purpose,subject,body,variables,is_active,updated_at)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,now())
    ON CONFLICT (name, channel_type) DO UPDATE SET purpose=EXCLUDED.purpose,subject=EXCLUDED.subject,body=EXCLUDED.body,variables=EXCLUDED.variables,is_active=EXCLUDED.is_active,updated_at=now()
    RETURNING *`,
    [b.name,String(b.channel_type).toUpperCase(),b.purpose||null,b.subject||null,b.body,JSON.stringify(b.variables||[]),b.is_active!==false]);
  res.json({ data: r.rows[0] });
}));

router.delete('/templates/:id', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req,res)) return;
  await pool.query('DELETE FROM message_templates WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
}));

router.get('/logs', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req,res)) return;
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
  const status = String(req.query.status || '').toUpperCase();
  if (status) {
    const r = await pool.query('SELECT * FROM message_logs WHERE status=$1 ORDER BY created_at DESC LIMIT $2', [status, limit]);
    return res.json({ data: r.rows });
  }
  const r = await pool.query('SELECT * FROM message_logs ORDER BY created_at DESC LIMIT $1', [limit]);
  res.json({ data: r.rows });
}));

/* Notification queue: per-status counts for the queue dashboard. */
router.get('/queue/stats', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const r = await pool.query(
    `SELECT status, COUNT(*)::int AS count FROM message_logs
     WHERE created_at >= now() - INTERVAL '30 days' GROUP BY status`,
  );
  const stats: Record<string, number> = { SENT: 0, FAILED: 0, QUEUED: 0, SIMULATED: 0 };
  for (const row of r.rows) stats[String(row.status).toUpperCase()] = Number(row.count || 0);
  res.json({ ok: true, data: stats });
}));

/* Manual requeue: resend one failed/queued log row in place (attempts + 1). */
router.post('/logs/:id/requeue', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  try {
    const out = await retryMessageLog(req.params.id);
    res.json({ ok: out.ok, data: out.log, message: out.ok ? 'Message resent' : (out.result?.error || out.result?.note || 'Resend failed') });
  } catch (e: any) {
    res.status(400).json({ ok: false, message: e.message });
  }
}));

/* Bulk messaging: resolve recipients by filters, then send via template or
 * raw body with per-subscriber variables. Reseller SMS balance (when enabled
 * for that reseller) gates and charges each send. */
function bulkRecipientQuery(f: any) {
  const where: string[] = [`s.phone IS NOT NULL`, `s.phone <> ''`, `s.deleted_at IS NULL`, `s.status <> 'LEFT'`, `s.status <> 'TERMINATED'`];
  const params: any[] = [];
  if (f.status) { params.push(String(f.status).toUpperCase()); where.push(`s.status=$${params.length}`); }
  if (f.area_id) { params.push(f.area_id); where.push(`s.area_id=$${params.length}`); }
  if (f.zone_id) { params.push(f.zone_id); where.push(`s.zone_id=$${params.length}`); }
  if (f.package_name) { params.push(String(f.package_name)); where.push(`s.package_name=$${params.length}`); }
  if (f.reseller_id) { params.push(f.reseller_id); where.push(`s.reseller_id=$${params.length}`); }
  if (f.due_only === true || f.due_only === 'true' || f.due_only === 1) where.push(`COALESCE(s.current_due,0) > 0`);
  if (f.expiring_days) {
    const days = Math.max(1, Math.min(365, Number(f.expiring_days) || 7));
    params.push(days); where.push(`s.expiry_date IS NOT NULL AND s.expiry_date <= CURRENT_DATE + ($${params.length} * INTERVAL '1 day')`);
  }
  return { sql: `SELECT s.id, s.full_name, s.phone, s.reseller_id FROM subscribers s WHERE ${where.join(' AND ')} ORDER BY s.full_name LIMIT 500`, params };
}

router.post('/bulk/preview', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const { sql, params } = bulkRecipientQuery((req.body || {}).filters || {});
  const r = await pool.query(sql.replace('SELECT s.id, s.full_name, s.phone, s.reseller_id', 'SELECT COUNT(*)::int AS c'), params);
  res.json({ ok: true, data: { recipients: Number(r.rows[0]?.c || 0) } });
}));

router.post('/bulk', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const templateName = b.template_name ? String(b.template_name) : null;
  const bodyText = b.body ? String(b.body) : null;
  if (!templateName && !bodyText) return res.status(400).json({ message: 'template_name or body is required' });
  const { sql, params } = bulkRecipientQuery(b.filters || {});
  const subs = (await pool.query(sql, params)).rows;
  let sent = 0, failed = 0, skipped = 0;
  for (const s of subs) {
    try {
      if (templateName) {
        const out: any = await trySendTemplateToSubscriber(s.id, templateName, { ...(b.variables || {}) }, { channel_type: b.channel_type || undefined, provider: b.provider || undefined });
        if (out?.skipped === 'insufficient_sms_balance') { skipped++; continue; }
        if (out?.ok) sent++; else failed++;
      } else {
        const gate = await resellerSmsGate(s.reseller_id);
        if (!gate.ok) { skipped++; continue; }
        const out: any = await dispatchMessage({
          channel_id: b.channel_id || undefined, channel_type: b.channel_type || undefined, provider: b.provider || undefined,
          to: s.phone, subject: b.subject || null, body: bodyText,
          variables: { name: s.full_name, due: 0, ...(b.variables || {}) },
          related_type: 'SUBSCRIBER', related_id: s.id, requireEnabled: false,
        });
        if (out?.ok) { sent++; if (gate.enabled) await chargeResellerSms(s.reseller_id, gate.price); } else failed++;
      }
    } catch { failed++; }
  }
  res.json({ ok: true, data: { total: subs.length, sent, failed, skipped_sms_balance: skipped } });
}));

/* Portal movie/streaming server links (staff CRUD; portal reads active). */
router.get('/movie-servers', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const r = await pool.query('SELECT * FROM portal_movie_servers ORDER BY sort_order ASC, name ASC');
  res.json({ ok: true, data: r.rows });
}));

router.post('/movie-servers', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  if (!String(b.name || '').trim() || !String(b.url || '').trim()) return res.status(400).json({ message: 'name and url are required' });
  const r = await pool.query(
    `INSERT INTO portal_movie_servers(name,url,category,sort_order,is_active) VALUES($1,$2,$3,$4,$5) RETURNING *`,
    [String(b.name).trim().slice(0, 120), String(b.url).trim().slice(0, 500), String(b.category || 'General').slice(0, 60), Number(b.sort_order || 0), b.is_active !== false],
  );
  res.status(201).json({ ok: true, data: r.rows[0] });
}));

router.put('/movie-servers/:id', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const r = await pool.query(
    `UPDATE portal_movie_servers SET name=COALESCE(NULLIF($1,''),name), url=COALESCE(NULLIF($2,''),url),
       category=COALESCE($3,category), sort_order=COALESCE($4,sort_order), is_active=COALESCE($5,is_active), updated_at=now()
     WHERE id=$6 RETURNING *`,
    [b.name !== undefined ? String(b.name).trim().slice(0, 120) : null,
     b.url !== undefined ? String(b.url).trim().slice(0, 500) : null,
     b.category !== undefined ? String(b.category).slice(0, 60) : null,
     b.sort_order !== undefined ? Number(b.sort_order) : null,
     typeof b.is_active === 'boolean' ? b.is_active : null, req.params.id],
  );
  if (!r.rows[0]) return res.status(404).json({ message: 'Movie server not found' });
  res.json({ ok: true, data: r.rows[0] });
}));

router.delete('/movie-servers/:id', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  await pool.query('DELETE FROM portal_movie_servers WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
}));

router.get('/announcements', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const r = await pool.query('SELECT * FROM portal_announcements ORDER BY created_at DESC LIMIT 100');
  res.json({ ok: true, data: r.rows });
}));

router.post('/announcements', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const title = String(b.title || '').trim().slice(0, 160);
  const body = String(b.body || '').trim().slice(0, 2000);
  if (!title || !body) return res.status(400).json({ message: 'title and body are required' });
  const severity = String(b.severity || 'INFO').toUpperCase();
  if (!['INFO', 'WARNING', 'DANGER', 'SUCCESS'].includes(severity)) {
    return res.status(400).json({ message: 'Invalid severity' });
  }
  const r = await pool.query(
    `INSERT INTO portal_announcements(title, body, severity, reseller_id, is_active, starts_at, ends_at, created_by, is_marquee)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [title, body, severity, b.reseller_id || null, b.is_active !== false, b.starts_at || null, b.ends_at || null, user(req).email || user(req).id || 'staff', !!b.is_marquee],
  );
  res.status(201).json({ ok: true, data: r.rows[0] });
}));

router.put('/announcements/:id', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const title = b.title !== undefined ? String(b.title || '').trim().slice(0, 160) : null;
  const body = b.body !== undefined ? String(b.body || '').trim().slice(0, 2000) : null;
  const severity = b.severity !== undefined ? String(b.severity || 'INFO').toUpperCase() : null;
  if (severity && !['INFO', 'WARNING', 'DANGER', 'SUCCESS'].includes(severity)) {
    return res.status(400).json({ message: 'Invalid severity' });
  }
  const hasStarts = Object.prototype.hasOwnProperty.call(b, 'starts_at');
  const hasEnds = Object.prototype.hasOwnProperty.call(b, 'ends_at');
  try {
    const r = await pool.query(
      `UPDATE portal_announcements SET
         title=COALESCE(NULLIF($1,''), title),
         body=COALESCE(NULLIF($2,''), body),
         severity=COALESCE($3, severity),
         is_active=COALESCE($4, is_active),
         is_marquee=COALESCE($10, is_marquee),
         starts_at=CASE WHEN $5::boolean THEN $6::timestamptz ELSE starts_at END,
         ends_at=CASE WHEN $7::boolean THEN $8::timestamptz ELSE ends_at END,
         updated_at=now()
       WHERE id=$9 RETURNING *`,
      [title, body, severity, typeof b.is_active === 'boolean' ? b.is_active : null, hasStarts, b.starts_at || null, hasEnds, b.ends_at || null, req.params.id, typeof b.is_marquee === 'boolean' ? b.is_marquee : null],
    );
    if (!r.rows[0]) return res.status(404).json({ message: 'Announcement not found' });
    res.json({ ok: true, data: r.rows[0] });
  } catch (e: any) {
    if (e?.code === '22P02') return res.status(404).json({ message: 'Announcement not found' });
    throw e;
  }
}));

router.delete('/announcements/:id', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  try {
    const r = await pool.query('DELETE FROM portal_announcements WHERE id=$1 RETURNING id', [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ message: 'Announcement not found' });
    res.json({ ok: true });
  } catch (e: any) {
    if (e?.code === '22P02') return res.status(404).json({ message: 'Announcement not found' });
    throw e;
  }
}));

router.post('/send', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req,res)) return;
  const b = req.body || {};
  try {
    const out = await dispatchMessage({ ...b, requireEnabled: b.requireEnabled === true });
    res.json(out);
  } catch (e:any) {
    // log failed attempt for visibility
    try { await logMessage({ channel_type: b.channel_type || 'UNKNOWN', provider: b.provider || 'UNKNOWN', direction:'OUTBOUND', recipient: b.to||null, subject: b.subject||null, body: b.body||null, status:'FAILED', error_message: e.message, payload: { request: b } }); } catch {}
    res.status(400).json({ ok: false, message: e.message });
  }
}));

router.post('/send-test', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req,res)) return;
  const b = req.body || {};
  try {
    const out = await dispatchMessage({ ...b, related_type: b.related_type || 'TEST', related_id: b.related_id || null, requireEnabled: false });
    res.json(out);
  } catch (e:any) {
    try { await logMessage({ channel_type: b.channel_type || 'UNKNOWN', provider: b.provider || 'UNKNOWN', direction:'OUTBOUND', recipient: b.to||null, subject: b.subject||null, body: b.body||null, status:'FAILED', error_message: e.message, payload: { request: b } }); } catch {}
    res.status(400).json({ ok: false, message: e.message });
  }
}));

// ================= Full-featured Telegram =================
// Single Telegram transport (apps/api/src/integrations/telegram.ts).
// Webhook inbound is mounted PUBLICLY in main.ts (no JWT) and verified with
// Telegram's secret token; these management routes require messaging RBAC.

async function telegramChannel(channel_id?: string) {
  const ch = await getChannel(channel_id ? { channel_id } : { channel_type: 'TELEGRAM' });
  if (!ch) return null;
  const creds = decryptCredentialsObject(ch.credentials || {});
  const cfg = ch.config || {};
  const token = creds.bot_token || creds.token || process.env.TELEGRAM_BOT_TOKEN || undefined;
  const apiUrl: string | undefined = cfg.api_url || creds.api_url || undefined;
  return { ch, creds, cfg, token, apiUrl };
}

router.get('/telegram/get-me', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const t = await telegramChannel((req.query.channel_id as string) || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const r = await getTelegramMe(t.token, t.apiUrl);
  res.json({ ok: r.ok, ...(r.ok ? { data: r.result } : { message: r.error }) });
}));

router.get('/telegram/get-chat', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const t = await telegramChannel((req.query.channel_id as string) || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const chatId = String(req.query.chat_id || t.cfg.chat_id || t.creds.chat_id || '').trim();
  if (!chatId) return res.status(400).json({ ok: false, message: 'chat_id is required' });
  const r = await getTelegramChat(t.token, chatId, t.apiUrl);
  res.json({ ok: r.ok, ...(r.ok ? { data: r.result } : { message: r.error }) });
}));

router.get('/telegram/get-updates', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const t = await telegramChannel((req.query.channel_id as string) || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const r = await getTelegramUpdates(t.token, { offset: req.query.offset ? Number(req.query.offset) : undefined, limit: req.query.limit ? Number(req.query.limit) : 100 }, t.apiUrl);
  res.json({ ok: r.ok, ...(r.ok ? { data: r.result } : { message: r.error }) });
}));

router.get('/telegram/webhook-info', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const t = await telegramChannel((req.query.channel_id as string) || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const r = await getTelegramWebhookInfo(t.token, t.apiUrl);
  res.json({ ok: r.ok, ...(r.ok ? { data: r.result } : { message: r.error }) });
}));

router.post('/telegram/set-webhook', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const t = await telegramChannel(b.channel_id || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const url = String(b.url || '').trim();
  if (!url) return res.status(400).json({ ok: false, message: 'url is required' });
  const secret = b.secret_token ? String(b.secret_token) : undefined;
  const r = await setTelegramWebhook(t.token, { url, secretToken: secret, allowedUpdates: b.allowed_updates, dropPendingUpdates: b.drop_pending_updates }, t.apiUrl);
  // Persist the secret (encrypted) so inbound webhook can verify it.
  if (r.ok) {
    await pool.query(`UPDATE messaging_channels SET webhook_secret=COALESCE($2, webhook_secret), updated_at=now() WHERE id=$1`, [t.ch.id, secret ? encryptSecretValue(secret) : null]);
  }
  res.json({ ok: r.ok, ...(r.ok ? { message: 'Webhook set' } : { message: r.error }) });
}));

router.post('/telegram/delete-webhook', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const t = await telegramChannel(b.channel_id || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const r = await deleteTelegramWebhook(t.token, !!b.drop_pending_updates, t.apiUrl);
  res.json({ ok: r.ok, ...(r.ok ? { message: 'Webhook deleted' } : { message: r.error }) });
}));

router.post('/telegram/send-chat-action', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const t = await telegramChannel(b.channel_id || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const chatId = String(b.chat_id || t.cfg.chat_id || t.creds.chat_id || '').trim();
  if (!chatId) return res.status(400).json({ ok: false, message: 'chat_id is required' });
  const r = await sendTelegramChatAction(t.token, chatId, String(b.action || 'typing'), t.apiUrl, b.message_thread_id);
  res.json({ ok: r.ok, ...(r.ok ? {} : { message: r.error }) });
}));

router.post('/telegram/send-photo', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const t = await telegramChannel(b.channel_id || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const chatId = String(b.chat_id || t.cfg.chat_id || t.creds.chat_id || '').trim();
  if (!chatId || !b.photo) return res.status(400).json({ ok: false, message: 'chat_id and photo are required' });
  const r = await sendTelegramPhoto(t.token, { chatId, photo: String(b.photo), caption: b.caption, parseMode: b.parse_mode, disableNotification: !!b.disable_notification, protectContent: !!b.protect_content, messageThreadId: b.message_thread_id, replyMarkup: b.reply_markup }, t.apiUrl);
  res.json({ ok: r.ok, ...(r.ok ? { data: { message_id: r.message_id } } : { message: r.error }) });
}));

router.post('/telegram/send-document', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const t = await telegramChannel(b.channel_id || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const chatId = String(b.chat_id || t.cfg.chat_id || t.creds.chat_id || '').trim();
  if (!chatId || !b.document) return res.status(400).json({ ok: false, message: 'chat_id and document are required' });
  const r = await sendTelegramDocument(t.token, { chatId, document: String(b.document), caption: b.caption, parseMode: b.parse_mode, disableNotification: !!b.disable_notification, protectContent: !!b.protect_content, messageThreadId: b.message_thread_id, replyMarkup: b.reply_markup }, t.apiUrl);
  res.json({ ok: r.ok, ...(r.ok ? { data: { message_id: r.message_id } } : { message: r.error }) });
}));

router.post('/telegram/send-location', asyncHandler(async (req, res) => {
  if (!requireMessagingRole(req, res)) return;
  const b = req.body || {};
  const t = await telegramChannel(b.channel_id || undefined);
  if (!t?.token) return res.status(400).json({ ok: false, message: 'Telegram bot token not configured' });
  const chatId = String(b.chat_id || t.cfg.chat_id || t.creds.chat_id || '').trim();
  if (!chatId || b.latitude == null || b.longitude == null) return res.status(400).json({ ok: false, message: 'chat_id, latitude, longitude are required' });
  const r = await sendTelegramLocation(t.token, { chatId, latitude: Number(b.latitude), longitude: Number(b.longitude), disableNotification: !!b.disable_notification, protectContent: !!b.protect_content, messageThreadId: b.message_thread_id }, t.apiUrl);
  res.json({ ok: r.ok, ...(r.ok ? { data: { message_id: r.message_id } } : { message: r.error }) });
}));

export default router;

