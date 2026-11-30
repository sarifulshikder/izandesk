#!/usr/bin/env node
/**
 * Smoke test for subscriber live-diagnostics endpoints.
 * Requires the web proxy/API running with demo auth and an SNMP-enabled router.
 */
const WEB = process.env.WEB_URL || 'http://localhost:3000';
const CLIENT = process.env.DIAG_CLIENT || 'IZN-00072';

function assert(cond, msg) { if (!cond) throw new Error(`Assertion failed: ${msg}`); }

async function request(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${WEB}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, json, text };
}

async function main() {
  const login = await request('/api/auth/login', {
    method: 'POST', body: { email: process.env.DEMO_EMAIL || 'admin@izandesk.com', password: process.env.DEMO_PASSWORD || 'admin123' },
  });
  assert(login.status === 200 && login.json?.token, `login failed: ${login.status} ${login.text.slice(0, 200)}`);
  const token = login.json.token;

  console.log('· find subscriber');
  const found = await request(`/api/subscribers?q=${encodeURIComponent(CLIENT)}&limit=5`, { token });
  const sub = (found.json?.data || []).find((s) => s.client_code === CLIENT) || found.json?.data?.[0];
  assert(sub?.id, `subscriber ${CLIENT} not found`);

  console.log('· diagnostics snapshot');
  const diag = await request(`/api/subscribers/${sub.id}/diagnostics`, { token });
  assert(diag.status === 200 && diag.json?.ok, `diagnostics failed: ${diag.status} ${diag.text.slice(0, 200)}`);
  assert(Array.isArray(diag.json.quality), 'quality series missing');
  assert(Array.isArray(diag.json.probes), 'probe series missing');
  assert(typeof diag.json.evidence === 'string' && diag.json.evidence.length > 40, 'evidence text missing');
  console.log(`  session: ${diag.json.session?.status || 'none'} · rate_available=${diag.json.rate_available}`);

  console.log('· focused SNMP poll');
  const focus = await request(`/api/subscribers/${sub.id}/diagnostics/focus-poll`, { method: 'POST', token });
  if (focus.status === 422) console.log('  skipped (SNMP not enabled / no session)');
  else {
    assert(focus.status === 200 && focus.json?.ok, `focus poll failed: ${focus.status} ${focus.text.slice(0, 200)}`);
    assert(typeof focus.json.rx_bps === 'number' && typeof focus.json.in_discards === 'number', 'focus sample malformed');
    console.log(`  ↓${focus.json.rx_bps} bps ↑${focus.json.tx_bps} bps · drops ${focus.json.in_discards + focus.json.out_discards}`);
  }

  console.log('· active latency/loss probe');
  const probe = await request(`/api/subscribers/${sub.id}/diagnostics/probe`, { method: 'POST', token });
  assert(probe.status === 200 && Array.isArray(probe.json?.results), `probe failed: ${probe.status} ${probe.text.slice(0, 200)}`);
  for (const r of probe.json.results) console.log(`  ${r.target}: loss=${r.loss_pct}% rtt=${r.rtt_avg_ms ?? '-'}ms jitter=${r.jitter_ms ?? '-'}ms`);

  console.log('Diagnostics smoke checks passed');
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
