/**
 * Production-readiness smoke probe.
 *
 * Runs against an already deployed stack (disposable staging or a CI stack).
 * It is read-only: it authenticates, reads health/system endpoints and checks
 * browser hardening headers. No fixture, payment or subscriber is created.
 *
 * Demo/CI profile:
 *   API_URL=http://localhost:4000 WEB_URL=http://localhost:3000 pnpm test:readiness
 *
 * Strict production profile:
 *   EXPECT_PRODUCTION_PROFILE=1 EXPECT_DEMO_DISABLED=1 \
 *   ADMIN_EMAIL=... ADMIN_PASSWORD=... pnpm test:readiness
 *
 * Optional:
 *   ALLOW_FAILED_ENFORCEMENT=1  tolerate legacy terminal enforcement failures
 *                               (never enabled for the production profile)
 */
const API_URL = (process.env.API_URL || process.env.E2E_API_URL || 'http://localhost:4000').replace(/\/+$/, '');
const WEB_URL = (process.env.WEB_URL || process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const PRODUCTION = process.env.EXPECT_PRODUCTION_PROFILE === '1';
const EXPECT_DEMO_DISABLED = PRODUCTION || process.env.EXPECT_DEMO_DISABLED === '1';
const ALLOW_FAILED_ENFORCEMENT = !PRODUCTION && process.env.ALLOW_FAILED_ENFORCEMENT === '1';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || process.env.E2E_ADMIN_EMAIL || (PRODUCTION ? '' : 'admin@izandesk.com');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || process.env.E2E_ADMIN_PASSWORD || (PRODUCTION ? '' : 'admin123');
const DEMO_EMAIL = process.env.E2E_ADMIN_EMAIL || 'admin@izandesk.com';
const DEMO_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'admin123';

const passed = [];
function ok(label, detail = '') {
  passed.push(label);
  console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`);
}

function fail(message) {
  throw new Error(message);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

async function request(url, options = {}) {
  let res;
  try {
    res = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    fail(`request failed: ${options.method || 'GET'} ${url}: ${e?.message || e}`);
  }
  const text = await res.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch { /* HTML or plain text */ }
  }
  return { res, text, json, headers: res.headers, status: res.status };
}

function header(res, name) {
  return String(res.headers.get(name) || '');
}

function expectHeaders(res, label) {
  assert(header(res, 'x-content-type-options').toLowerCase() === 'nosniff', `${label}: missing X-Content-Type-Options: nosniff`);
  assert(header(res, 'x-frame-options').toUpperCase() === 'SAMEORIGIN', `${label}: missing X-Frame-Options: SAMEORIGIN`);
  assert(header(res, 'referrer-policy').toLowerCase() === 'strict-origin-when-cross-origin', `${label}: missing Referrer-Policy`);
  assert(header(res, 'permissions-policy').includes('camera=()'), `${label}: missing Permissions-Policy`);
  assert(/frame-ancestors\s+'self'/.test(header(res, 'content-security-policy')), `${label}: missing frame-ancestors CSP`);
  assert(!header(res, 'x-powered-by'), `${label}: X-Powered-By must not be exposed`);
}

async function api(path, { token, method = 'GET', body } = {}) {
  return request(`${API_URL}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function expectOk(r, label) {
  assert(r.status >= 200 && r.status < 300, `${label}: expected 2xx, got HTTP ${r.status}: ${r.text.slice(0, 240)}`);
}

async function main() {
  console.log(`Readiness probe: API=${API_URL} WEB=${WEB_URL} profile=${PRODUCTION ? 'production' : 'demo/standard'}`);
  assert(ADMIN_EMAIL && ADMIN_PASSWORD, 'ADMIN_EMAIL / ADMIN_PASSWORD (or E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD) are required');

  // 1. Liveness, readiness and aggregate health probes.
  const live = await api('/api/live');
  assert(live.status === 200 && live.json?.ok === true && live.json?.live === true, `/api/live should return 200 with live:true (got ${live.status})`);
  expectHeaders(live.res, 'API /api/live');
  ok('GET /api/live', '200 live=true');

  const ready = await api('/api/ready');
  assert(ready.status === 200 && ready.json?.ok === true && ready.json?.ready === true, `/api/ready should be ready (got ${ready.status}: ${ready.text.slice(0, 180)})`);
  assert(ready.json?.dbReady === true && ready.json?.kernelReady === true, '/api/ready reports DB or kernel not ready');
  assert(Number(ready.json?.pluginCount || 0) > 0, '/api/ready reports zero loaded plugins');
  ok('GET /api/ready', `db/kernel ready, ${ready.json.pluginCount} plugin(s)`);

  const health = await api('/api/health');
  assert(health.status === 200 && health.json?.ok === true && health.json?.dbReady === true && health.json?.kernelReady === true,
    `/api/health should return 200 ok with db/kernel ready (got ${health.status}: ${health.text.slice(0, 180)})`);
  assert(health.json?.acs && typeof health.json.acs === 'object', '/api/health should include ACS status object');
  ok('GET /api/health', '200 dbReady=true kernelReady=true');

  // 2. Browser hardening headers on API and web responses.
  const web = await request(`${WEB_URL}/`);
  assert(web.status === 200, `GET ${WEB_URL}/ expected 200, got ${web.status}`);
  expectHeaders(web.res, 'web /');
  ok('Web hardening headers', 'nosniff / SAMEORIGIN / referrer / permissions / frame-ancestors');

  // 3. API docs must not expose the OpenAPI spec anonymously.
  const openapiAnon = await api('/api/docs/openapi.json');
  assert(openapiAnon.status === 401, `/api/docs/openapi.json without auth should be 401, got ${openapiAnon.status}`);
  const docsShell = await api('/api/docs/');
  assert(docsShell.status === 200 && docsShell.text.includes('IzanDesk API Reference'), '/api/docs/ HTML shell should be reachable');
  ok('API docs auth', 'anonymous spec=401, shell=200');

  // 4. Production demo-account gate: well-known demo identities must not sign in.
  if (EXPECT_DEMO_DISABLED) {
    const demoLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
    });
    assert(demoLogin.status === 401 || demoLogin.status === 403,
      `demo account login must be rejected when demo accounts are disabled (got ${demoLogin.status})`);
    assert(!demoLogin.json?.token, 'disabled demo account returned a session token');
    ok('Demo account rejected', `${DEMO_EMAIL} -> HTTP ${demoLogin.status}`);
  }

  // 5. Authenticate as the operational admin.
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  assert(login.status === 200 && login.json?.token, `admin login failed for ${ADMIN_EMAIL}: HTTP ${login.status}: ${login.text.slice(0, 200)}`);
  const token = login.json.token;
  ok('Admin login', ADMIN_EMAIL);

  const openapi = await api('/api/docs/openapi.json', { token });
  expectOk(openapi, 'authenticated /api/docs/openapi.json');
  assert(openapi.json?.paths && Object.keys(openapi.json.paths).length > 0, 'OpenAPI spec has no paths');
  assert(header(openapi.res, 'cache-control').includes('no-store'), 'OpenAPI response must be private/no-store');
  ok('Authenticated OpenAPI spec', `${Object.keys(openapi.json.paths).length} paths`);

  // 6. Security posture endpoint (runtime flags, not just deployment docs).
  const security = await api('/api/system/security-status', { token });
  expectOk(security, '/api/system/security-status');
  const sec = security.json?.status || {};
  if (PRODUCTION) {
    assert(sec.production === true, 'production profile: security-status.production must be true');
    assert(sec.strict === true, 'production profile: security-status.strict must be true');
  }
  if (EXPECT_DEMO_DISABLED) {
    assert(sec.demoAccountsDisabled === true, 'demoAccountsDisabled must be true');
  }
  if (PRODUCTION) {
    for (const key of [
      'webOriginConfigured', 'jwtSecretConfigured', 'dbPasswordConfigured',
      'kycEncryptionConfigured', 'secretsEncryptionConfigured', 'genieacsSecretConfigured',
    ]) {
      assert(sec[key] === true, `production profile: security-status.${key} must be true`);
    }
    assert(sec.lanOriginsAllowed === false, 'production profile: ALLOW_LAN_ORIGINS must be false');
    assert(Array.isArray(sec.warnings) && sec.warnings.length === 0,
      `production profile has security warnings: ${(sec.warnings || []).join('; ')}`);
    ok('Security status', 'strict production profile, zero warnings');
  } else {
    const warnings = Array.isArray(sec.warnings) ? sec.warnings.length : 0;
    ok('Security status', `demo/standard profile${warnings ? ` (${warnings} expected warning(s))` : ''}`);
  }

  // 7. Database migrations: every shipped migration applied with matching checksum.
  const migrations = await api('/api/system/migrations', { token });
  expectOk(migrations, '/api/system/migrations');
  const rows = Array.isArray(migrations.json?.data) ? migrations.json.data : [];
  assert(rows.length > 0, 'no migrations reported by /api/system/migrations');
  const pending = rows.filter((m) => !m.applied).map((m) => m.file || m.name);
  assert(pending.length === 0, `pending database migrations: ${pending.join(', ')}`);
  const drifted = rows.filter((m) => m.checksum_match === false).map((m) => m.file || m.name);
  assert(drifted.length === 0, `migration checksum drift: ${drifted.join(', ')}`);
  ok('Database migrations', `${rows.length} applied, checksums match`);

  // 8. Redis + BullMQ queues are actually registered.
  const queues = await api('/api/system/queues', { token });
  expectOk(queues, '/api/system/queues');
  assert(queues.json?.ok === true && queues.json?.redis_ready === true, 'queues: Redis is not ready');
  assert(queues.json?.active === true, 'queues: BullMQ is not active');
  const queueNames = (queues.json?.queues || []).map((q) => q.name);
  for (const name of ['billing', 'network', 'messaging', 'ops']) {
    assert(queueNames.includes(name), `queues: missing ${name} queue`);
  }
  ok('Queues', `${queueNames.join(', ')} active on Redis`);

  // 9. Deeper system health (DB/Redis/disk/memory).
  const sysHealth = await api('/api/system/health', { token });
  expectOk(sysHealth, '/api/system/health');
  const checks = sysHealth.json?.checks || {};
  assert(checks.api?.ok === true, 'system health: api check failed');
  assert(checks.db?.ok === true, 'system health: db check failed');
  assert(checks.memory?.ok === true, 'system health: memory check failed');
  assert(checks.redis?.ok !== false, 'system health: redis check failed');
  assert(checks.disk?.ok !== false, 'system health: disk check failed');
  ok('System health', 'api/db/redis/disk/memory OK');

  // 10. Billing convergence health (stuck money / webhooks / enforcement).
  const billing = await api('/api/system/billing-health', { token });
  expectOk(billing, '/api/system/billing-health');
  const counts = billing.json?.counts || {};
  const mustBeZero = ['stuckPayments', 'stuckWebhooks', 'overdueEnforcement', 'paidNotActive'];
  for (const key of mustBeZero) {
    assert(Number(counts[key] || 0) === 0, `billing-health: ${key}=${counts[key]} (expected 0)`);
  }
  const failedEnforcement = Number(counts.failedEnforcement || 0);
  if (failedEnforcement > 0) {
    assert(ALLOW_FAILED_ENFORCEMENT,
      `billing-health: failedEnforcement=${failedEnforcement} (resolve terminal enforcement failures or set ALLOW_FAILED_ENFORCEMENT=1 for a demo stack only)`);
    console.log(`  WARN  billing-health: failedEnforcement=${failedEnforcement} allowed by ALLOW_FAILED_ENFORCEMENT=1`);
  }
  ok('Billing health', `counts=${JSON.stringify(counts)}`);

  // 11. Backup configuration is encrypted and scheduled in production mode.
  const backups = await api('/api/system/backups', { token });
  expectOk(backups, '/api/system/backups');
  const backupConfig = backups.json?.config || {};
  if (PRODUCTION) {
    assert(backupConfig.enabled === true, 'production profile: scheduled backups are not enabled');
    assert(backupConfig.encryption_configured === true, 'production profile: backup encryption passphrase is not configured');
    ok('Backups', 'schedule enabled, encryption configured');
  } else {
    ok('Backups endpoint', `enabled=${backupConfig.enabled} encrypted=${backupConfig.encryption_configured}`);
  }

  console.log(`\nReadiness smoke passed (${passed.length} checks).`);
}

main().catch((err) => {
  console.error(`\nReadiness smoke FAILED: ${err?.message || err}`);
  process.exit(1);
});
