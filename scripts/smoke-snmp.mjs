#!/usr/bin/env node
/**
 * Smoke test for router/NAS SNMP configuration endpoints.
 * Requires the web proxy and API to be running with demo auth enabled.
 * Creates and removes a disposable router; it never touches live devices.
 */
const WEB = process.env.WEB_URL || 'http://localhost:3000';

function assert(cond, message) {
  if (!cond) throw new Error(`Assertion failed: ${message}`);
}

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
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error */ }
  return { status: res.status, json, text };
}

async function main() {
  const login = await request('/api/auth/login', {
    method: 'POST',
    body: { email: process.env.DEMO_EMAIL || 'admin@izandesk.com', password: process.env.DEMO_PASSWORD || 'admin123' },
  });
  assert(login.status === 200 && login.json?.token, `login failed: ${login.status} ${login.text.slice(0, 200)}`);
  const token = login.json.token;
  let routerId = null;

  try {
    console.log('· create disposable SNMP-enabled router');
    const name = `SNMP-E2E-${Date.now()}`;
    const created = await request('/api/network/routers', {
      method: 'POST', token,
      body: { name, host: '127.0.0.1', integration_mode: 'RADIUS', radius_secret: 'smoke-secret', snmp_enabled: true, snmp_community: 'smoke-public', snmp_port: 1161 },
    });
    assert(created.status === 201 && created.json?.id, `create failed: ${created.status} ${created.text.slice(0, 200)}`);
    routerId = created.json.id;
    assert(created.json.snmp_enabled === true, 'snmp_enabled was not persisted on create');
    assert(Number(created.json.snmp_port) === 1161, 'snmp_port was not persisted on create');
    assert(created.json.snmp_community === undefined, 'SNMP community must never be returned to the client');
    assert(created.json.has_snmp_community === true, 'has_snmp_community flag missing');

    console.log('· update SNMP settings');
    const updated = await request(`/api/network/routers/${routerId}`, {
      method: 'PUT', token,
      body: { name, host: '127.0.0.1', integration_mode: 'RADIUS', radius_secret: '', snmp_enabled: false, snmp_community: '', snmp_port: 161 },
    });
    assert(updated.status === 200, `update failed: ${updated.status} ${updated.text.slice(0, 200)}`);
    assert(updated.json.snmp_enabled === false, 'snmp_enabled was not persisted on update');
    assert(Number(updated.json.snmp_port) === 161, 'snmp_port was not persisted on update');
    assert(updated.json.snmp_community === undefined, 'SNMP community leaked on update');

    console.log('· saved community survives a blank update');
    const blank = await request(`/api/network/routers/${routerId}`, {
      method: 'PUT', token,
      body: { name, host: '127.0.0.1', integration_mode: 'RADIUS', snmp_enabled: true, snmp_community: '' },
    });
    assert(blank.status === 200 && blank.json.snmp_enabled === true, 'blank community update failed');
    assert(blank.json.has_snmp_community === true, 'blank community must preserve the saved community');

    console.log('· SNMP test endpoint responds safely for an unreachable host');
    const probe = await request(`/api/network/routers/${routerId}/snmp-test`, { method: 'POST', token });
    assert([200, 502].includes(probe.status), `snmp-test failed unexpectedly: ${probe.status} ${probe.text.slice(0, 200)}`);
    assert(typeof probe.json?.ok === 'boolean', 'snmp-test did not return an ok flag');

    console.log('SNMP smoke checks passed');
  } finally {
    if (routerId) {
      const removed = await request(`/api/network/routers/${routerId}`, { method: 'DELETE', token });
      if (removed.status !== 200) console.warn(`cleanup failed for ${routerId}: ${removed.status}`);
    }
  }
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
