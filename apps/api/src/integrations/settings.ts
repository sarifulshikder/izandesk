/**
 * Settings & Security store.
 *
 * One row per key in the `settings` table (key = "<category>.<field>", value JSONB).
 * Schema-driven: SETTINGS_SCHEMA defines every editable field (type, options, default,
 * secret flag). Secrets are masked on read and never logged in plaintext.
 * A short-lived cache backs enforcement reads (auth middleware, billing) so we don't
 * hit the DB on every request.
 */
import { pool } from '../db';
import { auditLog } from './audit';
import { decryptSecretValue, encryptSecretValue, isEncryptedSecret } from '../security/secret-store';
import { redisDel, redisGetJson, redisPublish, redisSetJson, redisSubscribe } from '../infra/redis';

export type SettingType = 'string' | 'text' | 'number' | 'boolean' | 'select' | 'array' | 'password';

export interface SettingDef {
  key: string;            // "<category>.<field>"
  category: string;
  label: string;
  type: SettingType;
  options?: string[];     // for select
  min?: number; max?: number; // for number
  default: any;
  description?: string;
  secret?: boolean;       // masked on read, blank = keep old on write
  hidden?: boolean;       // internal (not rendered in UI)
}

export const SETTINGS_CATEGORIES: Record<string, { label: string; description: string }> = {
  general: { label: 'General', description: 'Company profile, localization and invoice numbering.' },
  security: { label: 'Security', description: 'Password policy, sessions, lockout, maintenance mode.' },
  notifications: { label: 'Notifications', description: 'SMTP/SMS channels and event toggles.' },
  branding: { label: 'Branding', description: 'Portal/login appearance and white-label fields.' },
  billing: { label: 'Billing', description: 'Due policy, late fees and auto-suspension.' },
  network: { label: 'Network', description: 'Default device/management parameters.' },
  acs: { label: 'ACS / TR-069', description: 'GenieACS (TR-069/CWMP) integration for CPE management.' },
  ai: { label: 'AI Copilot', description: 'Bilingual operations assistant: free local engine, optional Gemini/OpenAI for free-form questions.' },
  mcp: { label: 'MCP Server', description: 'Connect Claude, Cursor or ChatGPT to IzanDesk. Role-scoped, audited, confirmation-gated tools.' },
  kyc: { label: 'KYC & Compliance', description: 'Subscriber identity review, expiry/re-verification, retention and BTRC/PDPA evidence controls.' },
};

export const SETTINGS_SCHEMA: SettingDef[] = [
  // ---- general ----
  { key: 'general.company_name', category: 'general', label: 'Company Name', type: 'string', default: 'IzanDesk ISP' },
  { key: 'general.company_address', category: 'general', label: 'Address', type: 'text', default: '' },
  { key: 'general.company_phone', category: 'general', label: 'Phone', type: 'string', default: '' },
  { key: 'general.company_email', category: 'general', label: 'Email', type: 'string', default: '' },
  { key: 'general.support_whatsapp', category: 'general', label: 'Support WhatsApp Number', type: 'string', default: '', description: 'Shown on the captive expiry/recharge page (e.g. 8801XXXXXXXXX).' },
  { key: 'general.support_hours', category: 'general', label: 'Support Hours', type: 'string', default: '', description: 'Shown on the captive expiry/recharge page (e.g. "9:00–21:00 daily").' },
  { key: 'general.timezone', category: 'general', label: 'Timezone', type: 'select', options: ['Asia/Dhaka', 'UTC', 'Asia/Kolkata', 'Asia/Dubai', 'Europe/London'], default: 'Asia/Dhaka' },
  { key: 'general.currency', category: 'general', label: 'Currency', type: 'select', options: ['BDT', 'USD', 'EUR', 'INR', 'GBP', 'AED'], default: 'BDT' },
  { key: 'general.currency_symbol', category: 'general', label: 'Currency Symbol', type: 'string', default: '৳' },
  { key: 'general.date_format', category: 'general', label: 'Date Format', type: 'select', options: ['d/m/Y', 'm/d/Y', 'Y-m-d'], default: 'd/m/Y' },
  { key: 'general.language', category: 'general', label: 'Language', type: 'select', options: ['en', 'bn'], default: 'en' },
  { key: 'general.invoice_prefix', category: 'general', label: 'Invoice Prefix', type: 'string', default: 'INV' },
  { key: 'general.invoice_next_number', category: 'general', label: 'Next Invoice Sequence (per month)', type: 'number', min: 1, default: 1, description: 'Used as the base sequence for monthly invoice numbers.' },
  { key: 'general.fiscal_year_start', category: 'general', label: 'Fiscal Year Start (MM-DD)', type: 'string', default: '01-01' },

  // ---- security ----
  { key: 'security.password_min_length', category: 'security', label: 'Min Password Length', type: 'number', min: 6, max: 64, default: 8 },
  { key: 'security.password_require_upper', category: 'security', label: 'Require Uppercase', type: 'boolean', default: true },
  { key: 'security.password_require_lower', category: 'security', label: 'Require Lowercase', type: 'boolean', default: true },
  { key: 'security.password_require_digit', category: 'security', label: 'Require Digit', type: 'boolean', default: true },
  { key: 'security.password_require_symbol', category: 'security', label: 'Require Symbol', type: 'boolean', default: false },
  { key: 'security.password_expiry_days', category: 'security', label: 'Password Expiry (days, 0=never)', type: 'number', min: 0, max: 3650, default: 90 },
  { key: 'security.session_timeout_minutes', category: 'security', label: 'Session Timeout (minutes)', type: 'number', min: 5, max: 43200, default: 720 },
  { key: 'security.login_max_attempts', category: 'security', label: 'Max Failed Logins before Lockout', type: 'number', min: 1, max: 50, default: 5 },
  { key: 'security.login_lockout_minutes', category: 'security', label: 'Lockout Duration (minutes)', type: 'number', min: 1, max: 1440, default: 15 },
  { key: 'security.require_2fa', category: 'security', label: 'Require TOTP for all staff', type: 'boolean', default: false, description: 'Enrolled accounts get a TOTP challenge at login.' },
  { key: 'security.require_mfa_super_admin', category: 'security', label: 'Require TOTP for SUPER_ADMIN', type: 'boolean', default: false, description: 'Super admins must enroll and verify TOTP at login.' },
  { key: 'security.require_step_up', category: 'security', label: 'Require fresh TOTP for sensitive admin actions', type: 'boolean', default: true, description: 'Applies to MCP key creation/revocation when the admin has TOTP enrolled.' },
  { key: 'security.audit_retention_days', category: 'security', label: 'Audit Log Retention (days, 0=keep forever)', type: 'number', min: 0, max: 3650, default: 365 },
  { key: 'security.admin_ip_allowlist', category: 'security', label: 'Admin IP Allowlist (comma-separated, empty=all)', type: 'array', default: [] },
  { key: 'security.maintenance_mode', category: 'security', label: 'Maintenance Mode', type: 'boolean', default: false, description: 'Blocks non-admin API access with 503.' },
  { key: 'security.maintenance_message', category: 'security', label: 'Maintenance Message', type: 'text', default: 'IzanDesk is under maintenance. Please try again later.' },
  { key: 'security.password_overrides', category: 'security', label: 'Password Overrides', type: 'password', default: {}, secret: true, hidden: true, description: 'bcrypt hashes for changed staff passwords (internal).' },

  // ---- notifications ----
  { key: 'notifications.smtp_host', category: 'notifications', label: 'SMTP Host', type: 'string', default: '' },
  { key: 'notifications.smtp_port', category: 'notifications', label: 'SMTP Port', type: 'number', min: 1, max: 65535, default: 587 },
  { key: 'notifications.smtp_secure', category: 'notifications', label: 'SMTP Secure (TLS/SSL)', type: 'boolean', default: false },
  { key: 'notifications.smtp_user', category: 'notifications', label: 'SMTP Username', type: 'string', default: '' },
  { key: 'notifications.smtp_pass', category: 'notifications', label: 'SMTP Password', type: 'password', default: '', secret: true },
  { key: 'notifications.smtp_from', category: 'notifications', label: 'From Address', type: 'string', default: '' },
  { key: 'notifications.sms_gateway', category: 'notifications', label: 'Default SMS Gateway', type: 'select', options: ['none', 'greenweb', 'twilio', 'whatsapp', 'telegram'], default: 'greenweb' },
  { key: 'notifications.notify_invoice_created', category: 'notifications', label: 'Notify on invoice created', type: 'boolean', default: true },
  { key: 'notifications.notify_payment_received', category: 'notifications', label: 'Notify on payment received', type: 'boolean', default: true },
  { key: 'notifications.notify_ticket_update', category: 'notifications', label: 'Notify on ticket update', type: 'boolean', default: true },
  { key: 'notifications.notify_fup_action', category: 'notifications', label: 'Notify on FUP enforcement', type: 'boolean', default: true },
  { key: 'notifications.notify_low_stock', category: 'notifications', label: 'Notify on low stock', type: 'boolean', default: true },
  { key: 'notifications.alert_subscriber_lifecycle', category: 'notifications', label: 'Alert: subscriber created/updated/renewed/expired', type: 'boolean', default: true },
  { key: 'notifications.alert_subscriber_connectivity', category: 'notifications', label: 'Alert: subscriber offline/back online', type: 'boolean', default: true },
  { key: 'notifications.alert_device_connectivity', category: 'notifications', label: 'Alert: router/OLT offline and recovery', type: 'boolean', default: true },

  // ---- branding ----
  { key: 'branding.portal_title', category: 'branding', label: 'Portal Title', type: 'string', default: 'IzanDesk Self-Care' },
  { key: 'branding.primary_color', category: 'branding', label: 'Primary Color', type: 'string', default: '#6366f1' },
  { key: 'branding.secondary_color', category: 'branding', label: 'Secondary Color', type: 'string', default: '#22d3ee' },
  { key: 'branding.logo_url', category: 'branding', label: 'Logo URL', type: 'string', default: '' },
  { key: 'branding.login_tagline', category: 'branding', label: 'Login Tagline', type: 'text', default: 'ISP Billing & Network OSS' },

  // ---- billing ----
  { key: 'billing.auto_invoice_day', category: 'billing', label: 'Auto Invoice Day of Month', type: 'number', min: 1, max: 28, default: 1 },
  { key: 'billing.due_grace_days', category: 'billing', label: 'Due Grace Days', type: 'number', min: 0, max: 60, default: 3 },
  { key: 'billing.late_fee_percent', category: 'billing', label: 'Late Fee (%)', type: 'number', min: 0, max: 100, default: 0 },
  { key: 'billing.auto_suspend_on_overdue', category: 'billing', label: 'Auto-suspend on overdue', type: 'boolean', default: true },
  { key: 'billing.walled_garden_profile', category: 'billing', label: 'Walled-Garden PPP Profile', type: 'string', default: 'walled-garden' },
  { key: 'billing.reminder_days_before_due', category: 'billing', label: 'Reminder Days Before Due (comma-separated)', type: 'array', default: [3, 1] },

  // ---- network ----
  { key: 'network.snmp_default_community', category: 'network', label: 'Default SNMP Community', type: 'password', default: 'public', secret: true },
  { key: 'network.default_ssh_port', category: 'network', label: 'Default SSH Port', type: 'number', min: 1, max: 65535, default: 22 },
  { key: 'network.olt_poll_interval_sec', category: 'network', label: 'OLT Poll Interval (seconds)', type: 'number', min: 10, max: 3600, default: 60 },
  { key: 'mikrotik.auto_import_pools', category: 'network', label: 'Auto-import MikroTik Pools', type: 'boolean', default: true, description: 'Scheduled automation imports MikroTik /ip/pool ranges referenced by PPP profiles (excluding mikrotik.excluded_pools).' },
  { key: 'mikrotik.auto_reconcile_addresses', category: 'network', label: 'Auto-reconcile MikroTik Addresses', type: 'boolean', default: true, description: 'Scheduled automation maps live PPP session IPs into IPAM allocations for matched pools.' },
  { key: 'mikrotik.auto_discover_subscribers', category: 'network', label: 'Auto-discover Router-only Subscribers', type: 'boolean', default: true, description: 'Scheduled automation creates flagged subscriber records for MikroTik PPP secrets with no subscriber. Flagged records are exempt from invoicing and due-policy enforcement until confirmed (clear auto_discovered via subscriber edit).' },
  { key: 'mikrotik.auto_enforce_static_ips', category: 'network', label: 'Auto-enforce Static Subscriber IPs', type: 'boolean', default: true, description: 'Scheduled automation assigns static IPAM addresses outside the router dynamic pool to router-mode subscribers missing an IP, relocates addresses that overlap the dynamic pool, syncs PPP secret remote-address values, and disconnects sessions on duplicate or wrong IPs.' },
  { key: 'mikrotik.excluded_pools', category: 'network', label: 'Excluded MikroTik Pools (auto-import)', type: 'string', default: '6Mbps', description: 'Comma-separated MikroTik pool names never auto-imported (e.g. pools deleted manually on purpose).' },
  { key: 'network.telemetry_retention_days', category: 'network', label: 'Telemetry History Retention (days)', type: 'number', min: 1, max: 730, default: 180, description: 'BTRC ISP Guideline cl. 25.4 requires user-history/SNMP/bandwidth daily logs for at least 6 months (newer guidance: 6 months live + 6 months archived). Keep >=180.' },
  { key: 'network.nat_log_retention_days', category: 'network', label: 'NAT/CGNAT Log Retention (days)', type: 'number', min: 1, max: 730, default: 180, description: 'Retention for ingested NAT translation records (public IP+port -> private IP) used for BTRC/LEA IP lookups.' },

  // ---- acs / tr-069 ----
  { key: 'acs.genieacs_url', category: 'acs', label: 'GenieACS NBI URL', type: 'string', default: '', description: 'GenieACS Northbound Interface base URL (e.g. http://genieacs:7557 or http://<server>:7557). Env GENIEACS_URL is used as fallback if not set here.' },
  { key: 'acs.genieacs_user', category: 'acs', label: 'GenieACS Username', type: 'string', default: '', description: 'Optional HTTP Basic auth username for GenieACS NBI.' },
  { key: 'acs.genieacs_pass', category: 'acs', label: 'GenieACS Password', type: 'password', default: '', secret: true, description: 'Optional HTTP Basic auth password for GenieACS NBI.' },
  { key: 'acs.provision_token', category: 'acs', label: 'ACS Auto-Recovery Provision Token', type: 'password', default: '', secret: true, description: 'Shared secret GenieACS auto-recovery provisions present to IzanDesk when fetching a subscriber PPPoE credentials by CPE serial. Env ACS_PROVISION_TOKEN overrides this setting. Minimum 16 characters.' },

  // ---- ai copilot ----
  { key: 'ai.enabled', category: 'ai', label: 'Enable AI Copilot', type: 'boolean', default: true },
  { key: 'ai.provider', category: 'ai', label: 'Provider', type: 'select', options: ['auto', 'local', 'gemini', 'openai', 'nim'], default: 'auto', description: 'auto/local use the free built-in engine. Gemini/OpenAI/NVIDIA NIM are used only for free-form questions when external access is allowed.' },
  { key: 'ai.allow_external', category: 'ai', label: 'Allow external AI providers', type: 'boolean', default: false, description: 'OFF by default. When ON, free-form questions send aggregate-only metrics (never subscriber PII or credentials) to the configured provider.' },
  { key: 'ai.gemini_api_key', category: 'ai', label: 'Google Gemini API Key', type: 'password', default: '', secret: true, description: 'Optional free-tier key from Google AI Studio.' },
  { key: 'ai.gemini_model', category: 'ai', label: 'Gemini Model', type: 'string', default: 'gemini-3.8-flash' },
  { key: 'ai.openai_api_key', category: 'ai', label: 'OpenAI API Key', type: 'password', default: '', secret: true, description: 'Optional key for GPT-4o-mini.' },
  { key: 'ai.openai_model', category: 'ai', label: 'OpenAI Model', type: 'string', default: 'gpt-4o-mini' },
  { key: 'ai.nim_api_key', category: 'ai', label: 'NVIDIA NIM API Key', type: 'password', default: '', secret: true, description: 'NVIDIA API key (nvapi-…) for NIM / NVIDIA Cloud APIs.' },
  { key: 'ai.nim_base_url', category: 'ai', label: 'NIM Base URL', type: 'string', default: 'https://integrate.api.nvidia.com/v1', description: 'OpenAI-compatible base URL. Use your self-hosted NIM endpoint if applicable (e.g. http://nim-host:8000/v1).' },
  { key: 'ai.nim_model', category: 'ai', label: 'NIM Model', type: 'string', default: 'nvidia/nemotron-3-ultra-550b-a55b', description: 'NIM chat model id, e.g. nvidia/nemotron-3-ultra-550b-a55b or meta/llama-3.3-70b-instruct.' },
  { key: 'ai.rate_limit_per_min', category: 'ai', label: 'Requests per minute per user', type: 'number', min: 1, max: 300, default: 30 },
  { key: 'ai.max_history', category: 'ai', label: 'Max conversation turns sent', type: 'number', min: 0, max: 100, default: 20 },

  // ---- mcp ----
  { key: 'mcp.enabled', category: 'mcp', label: 'Enable MCP Server', type: 'boolean', default: true,
    description: 'Allow AI assistants to connect at /api/mcp. All calls inherit the connected account role and are audited.' },
  { key: 'mcp.rate_limit_per_min', category: 'mcp', label: 'Tool calls per minute', type: 'number', min: 1, max: 600, default: 90 },
  { key: 'mcp.allowed_origins', category: 'mcp', label: 'Allowed browser origins', type: 'array', default: [],
    description: 'Comma-separated origins for browser-based MCP clients. Desktop clients send no Origin and are always allowed.' },

  // ---- kyc / compliance ----
  // These are configurable policy controls, not a claim that BTRC has published
  // an ordinary-broadband ID list. See docs/compliance/btrc-kyc.md.
  { key: 'kyc.allowed_doc_types', category: 'kyc', label: 'Allowed document types', type: 'array',
    default: ['NID', 'PASSPORT', 'CONTRACT', 'PHOTO', 'UTILITY_BILL', 'TRADE_LICENSE', 'OTHER'],
    description: 'Best-practice set. BTRC has not published a public ordinary-ISP ID list; confirm against the common Subscriber Registration Form.' },
  { key: 'kyc.mandatory_doc_types', category: 'kyc', label: 'Mandatory document types for completion', type: 'array', default: [],
    description: 'Empty by default. Set only after confirming the BTRC prescribed form for your licence.' },
  { key: 'kyc.service_types', category: 'kyc', label: 'Applicable service types', type: 'array',
    default: ['FIXED_BROADBAND', 'WIRELESS_BROADBAND', 'HOTSPOT', 'CYBER_CAFE', 'LEASED_LINE'],
    description: 'Hotspot/cyber-cafe rules are scope-specific; do not apply them to all fixed broadband subscribers.' },
  { key: 'kyc.review_sla_days', category: 'kyc', label: 'Review SLA (days)', type: 'number', min: 1, max: 90, default: 3,
    description: 'Best-practice internal turnaround target. Not a published BTRC deadline.' },
  { key: 'kyc.expiry_warning_days', category: 'kyc', label: 'Expiry warning lead time (days)', type: 'number', min: 0, max: 365, default: 30,
    description: 'How early an expiring identity document is flagged for re-verification.' },
  { key: 'kyc.document_retention_days', category: 'kyc', label: 'Document retention (days, 0=manual)', type: 'number', min: 0, max: 3650, default: 0,
    description: 'No public ISP KYC-document retention period was found. 0 keeps documents until manually released and never overrides a legal hold.' },
  { key: 'kyc.legal_hold_days', category: 'kyc', label: 'Default legal hold (days)', type: 'number', min: 1, max: 180, default: 90,
    description: 'Matches the Cyber Security Act 2026 preservation order default; tribunal may extend up to 180 days total.' },
  { key: 'kyc.redact_exports', category: 'kyc', label: 'Redact identity numbers in exports', type: 'boolean', default: true,
    description: 'Always masks document/identity numbers in CSV exports. SUPER_ADMIN may temporarily disable for an evidence pack.' },
  { key: 'kyc.require_privacy_notice', category: 'kyc', label: 'Require recorded privacy notice version', type: 'boolean', default: true,
    description: 'PDPA 2026 accountability: record the notice version presented when identity data was collected.' },
  { key: 'kyc.privacy_notice_version', category: 'kyc', label: 'Current privacy notice version', type: 'string', default: '2026-11-v1' },
  { key: 'kyc.allow_reseller_upload', category: 'kyc', label: 'Allow resellers to upload KYC documents', type: 'boolean', default: true,
    description: 'Resellers remain scoped to their own subscribers and can never approve or reject.' },
  { key: 'kyc.allow_reseller_review', category: 'kyc', label: 'Allow resellers to review KYC documents', type: 'boolean', default: false,
    description: 'Off by default; reviewer role is SUPER_ADMIN, BILLING_OPERATOR or TECHNICIAN.' },
];

export function defFor(key: string): SettingDef | undefined {
  return SETTINGS_SCHEMA.find((d) => d.key === key);
}

export function maskSecret(v: any): string {
  return v === undefined || v === null || v === '' ? '' : '••••••••';
}

/* ----------------------------- reads ----------------------------- */

let cache: { at: number; data: Record<string, any> } = { at: 0, data: {} };
const CACHE_TTL_MS = 5000;
const REDIS_SETTINGS_KEY = 'iz:settings:all';
const REDIS_SETTINGS_CHAN = 'iz:settings:invalidate';

export async function initSettingsCacheSync(): Promise<void> {
  await redisSubscribe(REDIS_SETTINGS_CHAN, () => {
    cache = { at: 0, data: {} };
  }).catch(() => {});
}

async function loadAll(): Promise<Record<string, any>> {
  const r = await pool.query('SELECT key, value FROM settings');
  const data: Record<string, any> = {};
  for (const row of r.rows) {
    const def = defFor(row.key);
    const val = row.value;
    if (def?.secret && !def.hidden && typeof val === 'string' && isEncryptedSecret(val)) {
      data[row.key] = decryptSecretValue(val);
    } else {
      data[row.key] = val;
    }
  }
  return data;
}

async function ensureSeeded() {
  // seed defaults for any missing key
  for (const def of SETTINGS_SCHEMA) {
    await pool.query(
      `INSERT INTO settings(key, category, value) VALUES($1, $2, $3::jsonb) ON CONFLICT (key) DO NOTHING`,
      [def.key, def.category, JSON.stringify(def.default)]
    );
  }
}

export async function getAllSettings(): Promise<Record<string, any>> {
  await ensureSeeded();
  const all = await loadAll();
  const out: Record<string, any> = {};
  for (const def of SETTINGS_SCHEMA) {
    out[def.key] = def.key in all ? all[def.key] : def.default;
  }
  // include hidden extras not in schema (e.g. password_overrides handled via schema too)
  for (const k of Object.keys(all)) if (!(k in out)) out[k] = all[k];
  return out;
}

/** Cached read for hot paths (auth middleware etc.). Falls back to defaults on DB error. */
export async function getCached(key: string, fallback?: any): Promise<any> {
  const def = defFor(key);
  const fb = fallback !== undefined ? fallback : def?.default;
  try {
    if (Date.now() - cache.at > CACHE_TTL_MS) {
      const fromRedis = await redisGetJson<Record<string, any>>(REDIS_SETTINGS_KEY);
      if (fromRedis && typeof fromRedis === 'object') {
        cache = { at: Date.now(), data: fromRedis };
      } else {
        const fresh = await getAllSettings();
        cache = { at: Date.now(), data: fresh };
        await redisSetJson(REDIS_SETTINGS_KEY, fresh, 30);
      }
    }
    return key in cache.data ? cache.data[key] : fb;
  } catch {
    return fb;
  }
}

export async function getBusinessTimezone(): Promise<string> {
  return String(await getCached('general.timezone', 'Asia/Dhaka') || 'Asia/Dhaka');
}

export function ymdInTimezone(date: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const p: Record<string, string> = {};
  for (const part of parts) if (part.type !== 'literal') p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}`;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  ms: number;
}

/** Break an instant into calendar & wall-clock components in an IANA timezone. */
export function partsInTimezone(date: Date, tz: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const p: Record<string, string> = {};
  for (const part of parts) if (part.type !== 'literal') p[part.type] = part.value;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    second: Number(p.second),
    ms: date.getUTCMilliseconds(),
  };
}

/** Convert a wall-clock date+time in `tz` into an exact UTC Date without relying on OS TZ. */
export function zonedWallClockToDate(
  ymd: { year: number; month: number; day: number },
  hms: { hour: number; minute: number; second: number; ms?: number },
  tz: string,
): Date {
  const ms = hms.ms ?? 0;
  const targetAsUtc = Date.UTC(ymd.year, ymd.month - 1, ymd.day, hms.hour, hms.minute, hms.second, ms);
  let candidate = targetAsUtc;
  for (let i = 0; i < 2; i++) {
    const actual = partsInTimezone(new Date(candidate), tz);
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second, ms);
    const diff = actualAsUtc - targetAsUtc;
    if (diff === 0) break;
    candidate -= diff;
  }
  return new Date(candidate);
}

/** Parse a datetime string as an explicit instant (if offset/Z present) or wall-clock in `tz`. */
export function parseBusinessDateTime(rawValue: any, tz: string): Date | null {
  const raw = String(rawValue ?? '').trim();
  if (!raw) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
  if (m) {
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    const hour = Number(m[4]), minute = Number(m[5]), second = Number(m[6] || 0);
    const ms = m[7] ? Number(m[7].padEnd(3, '0')) : 0;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    const d = zonedWallClockToDate({ year, month, day }, { hour, minute, second, ms }, tz);
    const check = partsInTimezone(d, tz);
    if (check.year !== year || check.month !== month || check.day !== day) return null;
    return d;
  }
  return null;
}

/** User-facing timestamp in the configured business timezone. ISO strings are
 *  still correct for machine/log storage, but messages shown to humans must not
 *  print UTC as if it were local time. */
export function formatInTimezone(date: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    timeZoneName: 'shortOffset',
  }).formatToParts(date);
  const p: Record<string, string> = {};
  for (const part of parts) if (part.type !== 'literal') p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${p.timeZoneName || tz}`;
}

export async function formatBusinessDateTime(date = new Date()): Promise<string> {
  return formatInTimezone(date, await getBusinessTimezone());
}

export async function getBusinessDateYmd(date = new Date()): Promise<string> {
  return ymdInTimezone(date, await getBusinessTimezone());
}

/* ------------------------------------------------------------------ */
/* Calendar-date helpers.                                               */
/*                                                                      */
/* A calendar date (expiry, due date, invoice period) has no timezone.  */
/* We represent it as a UTC-midnight Date so date arithmetic is stable  */
/* no matter what timezone the host/container happens to run in. Never  */
/* use local getters/setters (`getDate`, `setMonth`, ...) on these.     */
/* ------------------------------------------------------------------ */

/** Parse YYYY-MM-DD (or an ISO timestamp) without a local-timezone shift. */
export function parseCalendarDate(value: any): Date | null {
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}

/** Format a calendar-date Date as YYYY-MM-DD (UTC getters only). */
export function calendarYmd(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** Add whole calendar days to a UTC-midnight date. */
export function addCalendarDays(date: Date, days: number): Date {
  const x = new Date(date.getTime());
  x.setUTCDate(x.getUTCDate() + days);
  return x;
}

/** Add calendar months while clamping to the last day of the target month (e.g. Jan 31 + 1m -> Feb 28/29). */
export function addCalendarMonthsClamped(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const d = date.getUTCDate();
  const targetIdx = m + months;
  const targetYear = y + Math.floor(targetIdx / 12);
  const targetMonth = ((targetIdx % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(d, lastDay)));
}

/** Extend a calendar date by a package validity (DAYS/MONTHS/CALENDAR_MONTH). */
export function addValidity(date: Date, value: number, unit: string): Date {
  const val = Math.max(1, Math.floor(Number(value) || 1));
  const x = new Date(date.getTime());
  const u = String(unit || 'CALENDAR_MONTH').toUpperCase();
  if (u === 'DAYS') {
    x.setUTCDate(x.getUTCDate() + val);
    return x;
  }
  if (u === 'MONTHS') return addCalendarMonthsClamped(x, val);
  return addCalendarMonthsClamped(x, 1);
}

/** Today as a UTC-midnight calendar date in the configured business timezone. */
export async function getBusinessToday(): Promise<Date> {
  return parseCalendarDate(await getBusinessDateYmd()) as Date;
}

export async function getSetting(key: string, fallback?: any): Promise<any> {
  const all = await getAllSettings();
  return key in all ? all[key] : (fallback !== undefined ? fallback : defFor(key)?.default);
}

export function invalidateCache() {
  cache = { at: 0, data: {} };
  void redisDel(REDIS_SETTINGS_KEY);
  void redisPublish(REDIS_SETTINGS_CHAN, String(Date.now()));
}

/* ----------------------------- writes ----------------------------- */

function coerce(def: SettingDef, raw: any): any {
  switch (def.type) {
    case 'number': {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`${def.label}: must be a number`);
      if (def.min !== undefined && n < def.min) throw new Error(`${def.label}: must be >= ${def.min}`);
      if (def.max !== undefined && n > def.max) throw new Error(`${def.label}: must be <= ${def.max}`);
      return n;
    }
    case 'boolean':
      return raw === true || raw === 'true' || raw === 1 || raw === '1' || raw === 'on';
    case 'select':
      if (def.options && !def.options.includes(String(raw))) throw new Error(`${def.label}: must be one of ${def.options.join(', ')}`);
      return String(raw);
    case 'array': {
      const arr = Array.isArray(raw) ? raw : String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
      return arr.map(String);
    }
    case 'password':
    case 'string':
    case 'text':
    default:
      return String(raw ?? '');
  }
}

export interface SetResult { category: string; updated: string[]; values: Record<string, any> }

export async function setCategory(
  category: string,
  values: Record<string, any>,
  actor?: { actor_id?: any; actor_name?: any; actor_role?: any; ip_address?: any }
): Promise<SetResult> {
  const defs = SETTINGS_SCHEMA.filter((d) => d.category === category);
  if (!defs.length) throw new Error(`Unknown category: ${category}`);
  const current = await getAllSettings();
  const updated: string[] = [];
  const out: Record<string, any> = {};
  for (const def of defs) {
    const field = def.key.slice(category.length + 1);
    if (!(field in (values || {}))) continue;
    let v = values[field];
    // secret fields: blank means "keep existing"
    if (def.secret && (v === '' || v === undefined || v === null)) {
      out[field] = current[def.key];
      continue;
    }
    v = coerce(def, v);
    if (JSON.stringify(current[def.key]) === JSON.stringify(v)) { out[field] = v; continue; }
    const persisted = (def.secret && !def.hidden && typeof v === 'string' && v.length > 0)
      ? (encryptSecretValue(v) || '')
      : v;
    await pool.query(
      `INSERT INTO settings(key, category, value, updated_by) VALUES($1,$2,$3::jsonb,$4)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [def.key, category, JSON.stringify(persisted), actor?.actor_name || null]
    );
    await auditLog({
      ...actor,
      action: 'settings.update',
      entity_type: 'settings',
      entity_id: def.key,
      details: { category, field, old: def.secret ? maskSecret(current[def.key]) : current[def.key], new: def.secret ? maskSecret(v) : v },
    });
    updated.push(def.key);
    out[field] = v;
  }
  invalidateCache();
  const fresh = await getAllSettings();
  const grouped: Record<string, any> = {};
  for (const def of defs) grouped[def.key.slice(category.length + 1)] = fresh[def.key];
  return { category, updated, values: grouped };
}

export async function resetCategory(category: string, actor?: any): Promise<{ category: string; reset: string[] }> {
  const defs = SETTINGS_SCHEMA.filter((d) => d.category === category);
  if (!defs.length) throw new Error(`Unknown category: ${category}`);
  const reset: string[] = [];
  for (const def of defs) {
    if (def.hidden) continue;
    await pool.query(
      `INSERT INTO settings(key, category, value, updated_by) VALUES($1,$2,$3::jsonb,$4)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [def.key, category, JSON.stringify(def.default), actor?.actor_name || null]
    );
    reset.push(def.key);
  }
  await auditLog({ ...actor, action: 'settings.reset', entity_type: 'settings', entity_id: category, details: { category, keys: reset } });
  invalidateCache();
  return { category, reset };
}

/* --------------------- password policy (enforcement) --------------------- */

export async function validatePasswordPolicy(pw: string): Promise<string | null> {
  const min = Number(await getCached('security.password_min_length', 8)) || 8;
  const up = await getCached('security.password_require_upper', true);
  const low = await getCached('security.password_require_lower', true);
  const digit = await getCached('security.password_require_digit', true);
  const symbol = await getCached('security.password_require_symbol', false);
  if (pw.length < min) return `Password must be at least ${min} characters`;
  if (up && !/[A-Z]/.test(pw)) return 'Password must contain an uppercase letter';
  if (low && !/[a-z]/.test(pw)) return 'Password must contain a lowercase letter';
  if (digit && !/[0-9]/.test(pw)) return 'Password must contain a digit';
  if (symbol && !/[^A-Za-z0-9]/.test(pw)) return 'Password must contain a symbol';
  return null;
}

/** Masked view for API responses: secrets become { masked, has_value }. */
export function maskedView(all: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const def of SETTINGS_SCHEMA) {
    const v = all[def.key];
    out[def.key] = def.secret ? { masked: maskSecret(v), has_value: !!(v && String(v).length) } : v;
  }
  return out;
}
