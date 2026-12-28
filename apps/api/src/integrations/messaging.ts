import { pool } from '../db';
import { sendEmail } from './mailer';
import { getBusinessDateYmd } from './settings';
import { decryptCredentialsObject } from '../security/secret-store';
import { sendTelegramMessage, sendTelegramPhoto, sendTelegramDocument, sendTelegramLocation, type TelegramParseMode, type TelegramReplyMarkup } from './telegram';

function renderTemplate(body: string, vars: Record<string, any> = {}) {
  return String(body || '').replace(/\{\{\s*([a-zA-Z0-9_\.]+)\s*\}\}/g, (_m, k) => {
    const parts = String(k).split('.');
    let v: any = vars;
    for (const p of parts) v = v?.[p];
    return v == null ? '' : String(v);
  });
}

async function postJson(url: string, payload: any, headers: Record<string,string> = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload), signal: ctrl.signal } as any);
    const text = await r.text();
    let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { ok: r.ok, status: r.status, data };
  } finally { clearTimeout(t); }
}

async function postForm(url: string, form: Record<string, any>, headers: Record<string,string> = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const params = new URLSearchParams();
    Object.entries(form || {}).forEach(([k,v]) => { if (v != null) params.append(k, String(v)); });
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: params.toString(), signal: ctrl.signal } as any);
    const text = await r.text();
    let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { ok: r.ok, status: r.status, data };
  } finally { clearTimeout(t); }
}

export async function sendViaProvider(channel: any, payload: { to?: string|null; subject?: string|null; body: string; meta?: any }) {
  const provider = String(channel?.provider || '').toUpperCase();
  const type = String(channel?.channel_type || '').toUpperCase();
  const creds = decryptCredentialsObject(channel?.credentials || {});
  const cfg = channel?.config || {};
  const nowId = `${provider}-${Date.now()}-${Math.floor(Math.random()*10000)}`;
  const to = payload.to || cfg.chat_id || creds.chat_id || null;

  try {
    if (provider === 'SMTP' || type === 'EMAIL') {
      if (!to) return { ok: false, status: 'FAILED', provider_message_id: nowId, mode: 'error', note: 'Recipient email address required', error: 'Recipient email address required' };
      const res = await sendEmail({
        to: String(to),
        subject: payload.subject || 'IzanDesk Notification',
        text: payload.body,
        html: payload.meta?.html,
        attachments: payload.meta?.attachments,
        override: {
          ...(cfg.host || creds.host ? { host: cfg.host || creds.host } : {}),
          ...(cfg.port || creds.port ? { port: Number(cfg.port || creds.port) } : {}),
          ...(cfg.secure !== undefined ? { secure: !!cfg.secure } : {}),
          ...(creds.user || creds.username ? { user: creds.user || creds.username } : {}),
          ...(creds.pass || creds.password ? { pass: creds.pass || creds.password } : {}),
          ...(channel?.sender_id || cfg.from ? { from: channel?.sender_id || cfg.from } : {}),
        },
      });
      return {
        ok: res.ok,
        status: res.status,
        provider_message_id: res.messageId || nowId,
        mode: res.mode,
        note: res.note,
        ...(res.error ? { error: res.error } : {}),
      };
    }
    if (provider === 'GREENWEB') {
      const token = creds.token || creds.api_key;
      if (token) {
        // Common BD SMS API patterns supported best-effort
        const url = cfg.api_url || creds.api_url || 'https://api.greenweb.com.bd/api.php';
        const res = cfg.json ? await postJson(url, { token, to, message: payload.body, ...(cfg.params||{}) }) : await postForm(url, { token, to, message: payload.body, ...(cfg.params||{}) });
        return { ok: res.ok, status: res.ok ? 'SENT' : 'FAILED', provider_message_id: res.data?.message_id || res.data?.id || nowId, mode: 'live', response: res.data, note: res.ok ? 'Dispatched via GreenWeb' : 'GreenWeb dispatch failed' };
      }
      return { ok: true, status: 'SIMULATED', provider_message_id: nowId, mode: 'simulated', note: 'GreenWeb not configured with live credentials; simulated.' };
    }
    if (provider === 'TWILIO') {
      const sid = creds.account_sid;
      const token = creds.auth_token || creds.api_key;
      const from = channel?.sender_id || cfg.from || creds.from;
      if (sid && token && from && to) {
        const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`;
        const auth = Buffer.from(`${sid}:${token}`).toString('base64');
        const ctrl = new AbortController();
        const t = setTimeout(()=>ctrl.abort(), 8000);
        try {
          const params = new URLSearchParams({ To: String(to), From: String(from), Body: String(payload.body) });
          const r = await fetch(url, { method:'POST', headers: { 'Authorization': `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: params.toString(), signal: ctrl.signal } as any);
          const data = await r.json().catch(()=>null);
          return { ok: r.ok, status: r.ok ? 'SENT' : 'FAILED', provider_message_id: data?.sid || nowId, mode: 'live', response: data, note: r.ok ? 'Dispatched via Twilio' : 'Twilio dispatch failed' };
        } finally { clearTimeout(t); }
      }
      return { ok: true, status: 'SIMULATED', provider_message_id: nowId, mode: 'simulated', note: 'Twilio not fully configured (sid/token/from/to); simulated.' };
    }
    if (provider === 'META_CLOUD' || type === 'WHATSAPP') {
      const token = creds.access_token || creds.token;
      const phoneId = creds.phone_number_id || cfg.phone_number_id;
      if (token && phoneId && to) {
        const url = cfg.api_url || `https://graph.facebook.com/v19.0/${encodeURIComponent(String(phoneId))}/messages`;
        const body: any = payload.meta?.template
          ? { messaging_product: 'whatsapp', to, type: 'template', template: payload.meta.template }
          : { messaging_product: 'whatsapp', to, type: 'text', text: { body: payload.body, preview_url: true } };
        const res = await postJson(url, body, { Authorization: `Bearer ${token}` });
        return { ok: res.ok, status: res.ok ? 'SENT' : 'FAILED', provider_message_id: res.data?.messages?.[0]?.id || nowId, mode: 'live', response: res.data, note: res.ok ? 'Dispatched via WhatsApp Cloud API' : 'WhatsApp dispatch failed' };
      }
      return { ok: true, status: 'SIMULATED', provider_message_id: nowId, mode: 'simulated', note: 'WhatsApp Cloud not configured (token/phone_number_id/to); simulated.' };
    }
    if (provider === 'TELEGRAM_BOT' || type === 'TELEGRAM') {
      const token = creds.bot_token || creds.token;
      const chatId = to || cfg.chat_id || creds.chat_id;
      if (!token || !chatId) return { ok: true, status: 'SIMULATED', provider_message_id: nowId, mode: 'simulated', note: 'Telegram bot not configured (token/chat_id); simulated.' };

      // Full-featured Telegram transport (single implementation in ./telegram).
      const meta = payload.meta || {};
      const parseMode: TelegramParseMode = meta.parse_mode ?? meta.parseMode ?? cfg.parse_mode ?? 'HTML';
      const disablePreview = meta.disable_preview ?? meta.disable_web_page_preview ?? meta.disablePreview ?? cfg.disable_preview ?? cfg.disable_web_page_preview ?? true;
      const disableNotification = meta.disable_notification ?? meta.silent ?? meta.disableNotification ?? cfg.disable_notification ?? cfg.silent ?? false;
      const protectContent = meta.protect_content ?? meta.protectContent ?? cfg.protect_content ?? false;
      const messageThreadId = meta.message_thread_id ?? meta.messageThreadId ?? meta.thread_id ?? cfg.message_thread_id;
      const replyMarkup: TelegramReplyMarkup | undefined = meta.reply_markup ?? meta.replyMarkup ?? cfg.reply_markup;
      const apiUrl: string | undefined = cfg.api_url || creds.api_url || cfg.telegram_api_url;
      const caption: string = meta.caption ?? payload.body ?? '';
      const common = { chatId, disableNotification, protectContent, messageThreadId, replyMarkup };

      // Optional media variants (photo/document/location) carried in meta.
      if (meta.photo) {
        const res = await sendTelegramPhoto(token, { ...common, photo: String(meta.photo), caption, parseMode }, apiUrl);
        return { ok: res.ok, status: res.ok ? 'SENT' : 'FAILED', provider_message_id: res.message_id != null ? String(res.message_id) : nowId, mode: 'live', response: res.raw, note: res.ok ? 'Telegram photo sent' : 'Telegram photo failed', ...(res.error ? { error: res.error } : {}) };
      }
      if (meta.document) {
        const res = await sendTelegramDocument(token, { ...common, document: String(meta.document), caption, parseMode }, apiUrl);
        return { ok: res.ok, status: res.ok ? 'SENT' : 'FAILED', provider_message_id: res.message_id != null ? String(res.message_id) : nowId, mode: 'live', response: res.raw, note: res.ok ? 'Telegram document sent' : 'Telegram document failed', ...(res.error ? { error: res.error } : {}) };
      }
      if (meta.location && Number.isFinite(Number(meta.location.latitude)) && Number.isFinite(Number(meta.location.longitude))) {
        const res = await sendTelegramLocation(token, { ...common, latitude: Number(meta.location.latitude), longitude: Number(meta.location.longitude) }, apiUrl);
        return { ok: res.ok, status: res.ok ? 'SENT' : 'FAILED', provider_message_id: res.message_id != null ? String(res.message_id) : nowId, mode: 'live', response: res.raw, note: res.ok ? 'Telegram location sent' : 'Telegram location failed', ...(res.error ? { error: res.error } : {}) };
      }

      const res = await sendTelegramMessage(token, { chatId, text: payload.body, parseMode, disablePreview, disableNotification, protectContent, messageThreadId, replyMarkup }, apiUrl);
      return { ok: res.ok, status: res.ok ? 'SENT' : 'FAILED', provider_message_id: res.message_id != null ? String(res.message_id) : nowId, mode: 'live', response: res.raw, note: res.ok ? `Dispatched via Telegram Bot API${(res.chunks && res.chunks > 1) ? ` (${res.chunks} parts)` : ''}` : 'Telegram dispatch failed', ...(res.error ? { error: res.error } : {}) };
    }
    return { ok: true, status: 'SIMULATED', provider_message_id: nowId, mode: 'simulated', note: 'Provider dispatch simulated.' };
  } catch (e: any) {
    return { ok: false, status: 'FAILED', provider_message_id: nowId, mode: 'error', error: e?.message || String(e), note: 'Dispatch exception' };
  }
}

export async function logMessage(row: any) {
  const r = await pool.query(`INSERT INTO message_logs(channel_type,provider,channel_id,direction,recipient,subject,body,status,provider_message_id,related_type,related_id,payload,error_message,sent_at,attempts,last_attempt_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,1,now()) RETURNING *`,
    [row.channel_type,row.provider,row.channel_id||null,row.direction||'OUTBOUND',row.recipient||null,row.subject||null,row.body||null,row.status||'QUEUED',row.provider_message_id||null,row.related_type||null,row.related_id||null,JSON.stringify(row.payload||{}),row.error_message||null,row.sent_at||null]);
  return r.rows[0];
}

/** Reseller SMS balance gate. Enforcement is opt-in per reseller
 *  (sms_balance_enabled + sms_unit_price > 0); other resellers send freely. */
export async function resellerSmsGate(resellerId: string | null | undefined): Promise<{ enabled: boolean; price: number; ok: boolean }> {
  if (!resellerId) return { enabled: false, price: 0, ok: true };
  const r = await pool.query('SELECT sms_balance_enabled, sms_unit_price, sms_balance FROM resellers WHERE id=$1', [resellerId]).catch(() => ({ rows: [] as any[] }));
  const row = r.rows[0];
  const price = Number(row?.sms_unit_price || 0);
  const enabled = !!row?.sms_balance_enabled && price > 0;
  return { enabled, price, ok: !enabled || Number(row?.sms_balance || 0) >= price };
}

export async function chargeResellerSms(resellerId: string | null | undefined, price: number): Promise<boolean> {
  if (!resellerId || !(price > 0)) return true;
  const r = await pool.query(
    `UPDATE resellers SET sms_balance=sms_balance-$2::numeric, updated_at=now()
     WHERE id=$1 AND sms_balance_enabled=true AND sms_balance >= $2::numeric RETURNING id`,
    [resellerId, price],
  ).catch(() => ({ rows: [] as any[] }));
  return !!r.rows[0];
}

/** Retry one queued log row in place (no duplicate log row): re-send the
 *  stored rendered body through its channel and update attempts/status. */
export async function retryMessageLog(logId: string) {
  const row = (await pool.query('SELECT * FROM message_logs WHERE id=$1', [logId])).rows[0];
  if (!row) throw new Error('Message log not found');
  if (String(row.status || '').toUpperCase() === 'SENT') throw new Error('Message already sent');
  const channel = await getChannel({ channel_id: row.channel_id || undefined, channel_type: row.channel_type || undefined, provider: row.provider || undefined });
  if (!channel) throw new Error('Messaging channel not found');
  const result = await sendViaProvider(channel, { to: row.recipient, subject: row.subject, body: row.body || '', meta: {} });
  const ok = !!result.ok || result.status === 'SIMULATED';
  const upd = await pool.query(
    `UPDATE message_logs SET attempts=COALESCE(attempts,1)+1, last_attempt_at=now(),
       status=$2, provider_message_id=COALESCE($3, provider_message_id),
       error_message=$4, sent_at=CASE WHEN $5::boolean THEN COALESCE(sent_at, now()) ELSE sent_at END
     WHERE id=$1 RETURNING *`,
    [logId, result.status || (ok ? 'SENT' : 'FAILED'), result.provider_message_id || null, ok ? null : (result.error || result.note || 'Failed'), ok && result.status === 'SENT'],
  ).catch(() => ({ rows: [] as any[] }));
  return { ok, result, log: upd.rows[0] || row };
}

export async function getChannel(opts: { channel_id?: string; channel_type?: string; provider?: string }) {
  if (opts.channel_id) return (await pool.query('SELECT * FROM messaging_channels WHERE id=$1', [opts.channel_id])).rows[0] || null;
  if (opts.channel_type && opts.provider) return (await pool.query('SELECT * FROM messaging_channels WHERE channel_type=$1 AND provider=$2 ORDER BY enabled DESC, is_default DESC, updated_at DESC LIMIT 1', [String(opts.channel_type).toUpperCase(), String(opts.provider).toUpperCase()])).rows[0] || null;
  if (opts.channel_type) return (await pool.query('SELECT * FROM messaging_channels WHERE channel_type=$1 ORDER BY enabled DESC, is_default DESC, updated_at DESC LIMIT 1', [String(opts.channel_type).toUpperCase()])).rows[0] || null;
  if (opts.provider) return (await pool.query('SELECT * FROM messaging_channels WHERE provider=$1 ORDER BY enabled DESC, is_default DESC, updated_at DESC LIMIT 1', [String(opts.provider).toUpperCase()])).rows[0] || null;
  return null;
}

export async function dispatchMessage(opts: { channel_id?: string; channel_type?: string; provider?: string; to?: string|null; subject?: string|null; body?: string; template_id?: string; template_name?: string; variables?: Record<string,any>; related_type?: string; related_id?: string; meta?: any; requireEnabled?: boolean }) {
  const channel = await getChannel(opts);
  if (!channel) throw new Error('Messaging channel not found');
  if (opts.requireEnabled && !channel.enabled) throw new Error('Messaging channel is disabled');
  let body = opts.body || '';
  let subject = opts.subject || null;
  if (opts.template_id) {
    const t = (await pool.query('SELECT * FROM message_templates WHERE id=$1', [opts.template_id])).rows[0];
    if (t) { body = renderTemplate(t.body, opts.variables || {}); subject = subject || (t.subject ? renderTemplate(t.subject, opts.variables || {}) : null); }
  } else if (opts.template_name) {
    const t = (await pool.query('SELECT * FROM message_templates WHERE name=$1 AND ($2::text IS NULL OR channel_type=$2)', [opts.template_name, opts.channel_type ? String(opts.channel_type).toUpperCase() : channel.channel_type])).rows[0]
      || (await pool.query('SELECT * FROM message_templates WHERE name=$1 LIMIT 1', [opts.template_name])).rows[0];
    if (t) { body = renderTemplate(t.body, opts.variables || {}); subject = subject || (t.subject ? renderTemplate(t.subject, opts.variables || {}) : null); }
  } else if (body) {
    body = renderTemplate(body, opts.variables || {});
  }
  if (!body) throw new Error('Message body or template is required');
  const to = opts.to || channel?.config?.chat_id || channel?.credentials?.chat_id || null;
  if (!to && String(channel.channel_type).toUpperCase() !== 'TELEGRAM') throw new Error('Recipient (to/chat_id) is required');
  const result = await sendViaProvider(channel, { to, subject, body, meta: opts.meta || {} });
  const log = await logMessage({
    channel_type: channel.channel_type,
    provider: channel.provider,
    channel_id: channel.id,
    direction: 'OUTBOUND',
    recipient: to,
    subject,
    body,
    status: result.status || (result.ok ? 'SENT' : 'FAILED'),
    provider_message_id: result.provider_message_id || null,
    related_type: opts.related_type || null,
    related_id: opts.related_id || null,
    payload: { variables: opts.variables || {}, meta: opts.meta || {}, result },
    error_message: result.ok ? null : (result.error || result.note || 'Failed'),
    sent_at: result.ok && result.status === 'SENT' ? new Date() : null,
  });
  return { ok: !!result.ok || result.status === 'SIMULATED', result, log, channel };
}

export async function trySendTemplateToSubscriber(subscriberId: string, templateName: string, extraVars: Record<string,any> = {}, channelPref?: { channel_type?: string; provider?: string }) {
  try {
    const s = (await pool.query(`SELECT s.*, r.name as reseller_name, i.invoice_number, i.total_amount::float as invoice_total, i.due_amount::float as invoice_due
      FROM subscribers s LEFT JOIN resellers r ON r.id=s.reseller_id
      LEFT JOIN LATERAL (SELECT invoice_number,total_amount,due_amount FROM invoices WHERE subscriber_id=s.id ORDER BY issue_date DESC LIMIT 1) i ON true
      WHERE s.id=$1`, [subscriberId])).rows[0];
    if (!s) return null;
    const to = s.phone || s.whatsapp || s.email || null;
    // Seeded templates use {{invoice_no}}/{{brand}}/{{amount}}. Callers have
    // historically passed invoice_number instead, which rendered blank values.
    const vars = {
      ...s,
      ...extraVars,
      brand: extraVars.brand ?? 'IzanDesk',
      name: s.full_name,
      invoice_no: extraVars.invoice_no ?? extraVars.invoice_number ?? s.invoice_number,
      due: extraVars.due ?? s.current_due,
      amount: extraVars.amount ?? s.monthly_bill,
      due_date: extraVars.due_date,
      pdf_url: extraVars.pdf_url || '',
    };
    const gate = await resellerSmsGate(s.reseller_id);
    if (!gate.ok) return { ok: false, skipped: 'insufficient_sms_balance', result: null, log: null };
    const out: any = await dispatchMessage({ template_name: templateName, channel_type: channelPref?.channel_type, provider: channelPref?.provider, to, variables: vars, related_type: 'SUBSCRIBER', related_id: subscriberId, requireEnabled: false });
    if (gate.enabled && out?.ok) await chargeResellerSms(s.reseller_id, gate.price);
    return out;
  } catch { return null; }
}

export async function runMessagingSchedulerSweep() {
  // Notification queue auto-retry: failed outbound messages with attempts < 3
  // are retried in place (bounded per sweep; manual requeue is uncapped).
  try {
    const due = (await pool.query(
      `SELECT id FROM message_logs
       WHERE status='FAILED' AND direction='OUTBOUND' AND COALESCE(attempts,1) < 3
         AND created_at < now() - INTERVAL '5 minutes'
       ORDER BY created_at ASC LIMIT 10`,
    ).catch(() => ({ rows: [] as any[] }))).rows;
    for (const row of due) {
      await retryMessageLog(row.id).catch(() => null);
    }
  } catch {}

  // Send daily revenue summary to enabled Telegram/NOC channels if not sent today (best-effort)
  try {
    const channels = (await pool.query(`SELECT * FROM messaging_channels WHERE enabled=true AND (provider='TELEGRAM_BOT' OR channel_type='TELEGRAM')`)).rows;
    if (channels.length) {
      const today = await getBusinessDateYmd();
      const metrics = (await pool.query(`SELECT COALESCE(SUM(amount),0)::float as revenue_today, COUNT(*)::int as payments_today FROM payments WHERE status='COMPLETED' AND created_at::date = CURRENT_DATE`)).rows[0] || { revenue_today: 0, payments_today: 0 };
      const due = (await pool.query(`SELECT COALESCE(SUM(due_amount),0)::float as due, COUNT(*)::int as due_invoices FROM invoices WHERE status IN ('UNPAID','PARTIAL','OVERDUE')`)).rows[0] || { due: 0, due_invoices: 0 };
      // The seeded Telegram template expects collections/invoices/outstanding.
      const vars = {
        date: today,
        collections: metrics.revenue_today,
        invoices: metrics.payments_today,
        outstanding: due.due,
        revenue_today: metrics.revenue_today,
        payments_today: metrics.payments_today,
        due_total: due.due,
        due_invoices: due.due_invoices,
      };
      for (const ch of channels) {
        // Failed sends must be retried; only a delivered (SENT) send counts.
        // SIMULATED means the provider is not configured yet — counting it
        // would silently suppress the reminder forever.
        const sent = (await pool.query(`SELECT 1 FROM message_logs WHERE channel_id=$1 AND related_type='DAILY_REVENUE_SUMMARY' AND status='SENT' AND created_at::date=CURRENT_DATE LIMIT 1`, [ch.id])).rows[0];
        if (sent) continue;
        await dispatchMessage({ channel_id: ch.id, template_name: 'daily_revenue_summary_telegram', variables: vars, related_type: 'DAILY_REVENUE_SUMMARY', to: ch.config?.chat_id || ch.credentials?.chat_id || null, requireEnabled: false }).catch(()=>{});
      }
    }
  } catch {}

  // Due/expiry reminders: multi-stage dunning (configurable via automation rule), quiet hours respected.
  try {
    const { getAutomationRule } = await import('./automation-rules');
    const rule = await getAutomationRule('dunning_multi_stage_reminders').catch(() => null);
    if (rule?.enabled === false) {
      // disabled
    } else {
      const cfg = (rule?.config || {}) as any;
      const stages: number[] = Array.isArray(cfg.stages) && cfg.stages.length ? cfg.stages.map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n)) : [-3, 0, 1, 3, 7];
      const quietStart = Number.isFinite(Number(cfg.quiet_start_hour)) ? Number(cfg.quiet_start_hour) : 9;
      const quietEnd = Number.isFinite(Number(cfg.quiet_end_hour)) ? Number(cfg.quiet_end_hour) : 21;
      const tzRow = await pool.query("SELECT value FROM settings WHERE key='general.timezone'").catch(() => ({ rows: [] as any[] }));
      const tz = (tzRow.rows[0] as any)?.value || 'Asia/Dhaka';
      const hourStr = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hour12: false }).format(new Date());
      const hour = Number(hourStr);
      const inWindow = hour >= quietStart && hour < quietEnd;
      // Allow send in business window; also allow when rule is absent (legacy/default behavior/tests).
      if (inWindow || !rule) {
        const policy = (await pool.query('SELECT * FROM billing_policies ORDER BY is_default DESC, created_at ASC LIMIT 1')).rows[0];
        const warnDays = Number(policy?.warning_days ?? 3);
        const rows = (await pool.query(`
          SELECT i.id as invoice_id, i.invoice_number, i.due_amount::float as due_amount, i.due_date, s.id as subscriber_id, s.full_name, s.phone,
                 (CURRENT_DATE - i.due_date::date)::int AS days_past_due
          FROM invoices i JOIN subscribers s ON s.id=i.subscriber_id
          WHERE i.status IN ('UNPAID','PARTIAL','OVERDUE') AND i.due_amount > 0 AND s.phone IS NOT NULL AND s.phone <> ''
            AND i.due_date <= (CURRENT_DATE + ($1::int * INTERVAL '1 day'))
          ORDER BY i.due_date ASC LIMIT 200`, [warnDays])).rows;
        for (const r of rows) {
          const daysPastDue = Number(r.days_past_due || 0);
          const stage = stages.includes(daysPastDue) ? daysPastDue : 0;
          if (rule && !stages.includes(daysPastDue)) continue;
          const stageKey = stage === 0 ? 'INVOICE_DUE_REMINDER' : `INVOICE_DUE_REMINDER_S${stage}`;
          const sent = (await pool.query(`SELECT 1 FROM message_logs WHERE related_type='${stageKey}' AND related_id=$1 AND status='SENT' LIMIT 1`, [String(r.invoice_id)])).rows[0];
          if (sent) continue;
          await dispatchMessage({ channel_type: 'SMS', template_name: 'invoice_due_reminder_sms', to: r.phone, variables: { name: r.full_name, invoice_no: r.invoice_number, invoice_number: r.invoice_number, amount: r.due_amount, due: r.due_amount, due_date: r.due_date, brand: 'IzanDesk', stage_days: String(stage) }, related_type: stageKey, related_id: String(r.invoice_id), requireEnabled: false }).catch(()=>{});
        }
      }
    }
  } catch {}

  // Expiry reminders: notify subscribers whose validity expires within warning window
  // (subscribers with auto_suspend_enabled, not terminated, validity_date in warn window)
  try {
    const policy = (await pool.query('SELECT * FROM billing_policies ORDER BY is_default DESC, created_at ASC LIMIT 1')).rows[0];
    const warnDays = Number(policy?.warning_days ?? 3);
    const tz = await (async () => { const r = await pool.query("SELECT value FROM settings WHERE key='general.timezone'"); return r.rows[0]?.value || 'Asia/Dhaka'; })();
    const today = await getBusinessDateYmd();
    const expiryRows = (await pool.query(`
      SELECT s.id as subscriber_id, s.full_name, s.phone, s.expiry_date, s.client_code, s.username
      FROM subscribers s
      WHERE s.auto_suspend_enabled=true
        AND s.status NOT IN ('TERMINATED','EXPIRED')
        AND s.expiry_date IS NOT NULL
        AND s.expiry_date::date <= (CURRENT_DATE + ($1::int * INTERVAL '1 day'))
        AND s.expiry_date::date >= CURRENT_DATE
        AND s.phone IS NOT NULL AND s.phone <> ''
      ORDER BY s.expiry_date ASC LIMIT 100`, [warnDays])).rows;
    for (const r of expiryRows) {
      const sent = (await pool.query(`SELECT 1 FROM message_logs WHERE related_type='VALIDITY_EXPIRY_REMINDER' AND related_id=$1 AND status='SENT' AND created_at::date=CURRENT_DATE LIMIT 1`, [String(r.subscriber_id)])).rows[0];
      if (sent) continue;
      await dispatchMessage({ channel_type: 'SMS', template_name: 'validity_expiry_reminder_sms', to: r.phone, variables: { name: r.full_name, client_code: r.client_code, username: r.username, expiry_date: r.expiry_date, days_left: Math.ceil((new Date(r.expiry_date).getTime() - new Date(today).getTime()) / (1000*60*60*24)), brand: 'IzanDesk' }, related_type: 'VALIDITY_EXPIRY_REMINDER', related_id: String(r.subscriber_id), requireEnabled: false }).catch(()=>{});
    }
  } catch {}
}
