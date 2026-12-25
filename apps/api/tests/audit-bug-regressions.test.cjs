'use strict';
const express = require('express');
const db = require('../dist/db/index.js');
const hotspot = require('../dist/routes/hotspot.js').default;
const network = require('../dist/routes/network.js').default;
const procurement = require('../dist/routes/procurement.js').default;
const bw = require('../dist/routes/bw.js').default;

let pass = 0, fail = 0;
function check(name, condition) {
  if (condition) pass++;
  else { fail++; console.error('FAIL:', name); }
}

async function request(router, path, body, { query, connect } = {}) {
  const originalQuery = db.pool.query;
  const originalConnect = db.pool.connect;
  const calls = [];
  db.pool.query = async (sql, params) => {
    const call = { sql: String(sql).replace(/\s+/g, ' ').trim(), params: params || [] };
    calls.push(call);
    return query ? query(call) : { rows: [] };
  };
  if (connect) db.pool.connect = connect;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'admin', email: 'admin@example.com', role: 'SUPER_ADMIN' };
    next();
  });
  app.use(router);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ message: err.message }));
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json(), calls };
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    db.pool.query = originalQuery;
    db.pool.connect = originalConnect;
  }
}

async function main() {
  let r = await request(hotspot, '/vouchers/generate', { count: 1.5 });
  check('fractional voucher batch count rejected', r.status === 400 && r.calls.length === 0);

  r = await request(hotspot, '/vouchers/v1/activate', { duration_hours: 0 }, {
    query: call => call.sql.includes('FROM hotspot_vouchers')
      ? { rows: [{ id: 'v1', status: 'AVAILABLE', duration_hours: 24 }] }
      : { rows: [] },
  });
  check('zero activation duration rejected instead of silently using default', r.status === 400 && !r.calls.some(c => c.sql.includes('SET status=')));

  r = await request(network, '/routers', { name: 'router', host: '127.0.0.1', api_port: 70000 });
  check('out-of-range router port rejected', r.status === 400 && r.calls.length === 0);

  r = await request(procurement, '/purchases', { items: [{ qty: 1.25, unit_cost: 10 }] });
  check('fractional stocked purchase quantity rejected before database write', r.status === 400 && r.calls.length === 0);

  const createCalls = [];
  r = await request(procurement, '/purchases', { items: [{ qty: 2, unit_cost: 10 }] }, {
    connect: async () => ({
      query: async sql => {
        const normalized = String(sql).replace(/\s+/g, ' ').trim();
        createCalls.push(normalized);
        if (normalized.startsWith('INSERT INTO purchases')) return { rows: [{ id: 'p1' }] };
        if (normalized.startsWith('INSERT INTO purchase_items')) throw new Error('simulated item insert failure');
        return { rows: [] };
      },
      release() {},
    }),
  });
  check('purchase creation rolls back when any item insert fails', r.status === 500 && createCalls.includes('ROLLBACK') && !createCalls.includes('COMMIT'));

  r = await request(procurement, '/assets', { name: 'Invalid asset', cost: -1 });
  check('negative asset cost rejected before database write', r.status === 400 && r.calls.length === 0);

  const purchaseCalls = [];
  r = await request(procurement, '/purchases/p1/receive', {}, {
    connect: async () => ({
      query: async sql => {
        const normalized = String(sql).replace(/\s+/g, ' ').trim();
        purchaseCalls.push(normalized);
        if (normalized.includes('FROM purchases')) return { rows: [{ id: 'p1', status: 'DRAFT', purchase_no: 'PO-1', total: 25 }] };
        if (normalized.includes('FROM purchase_items')) return { rows: [{ id: 'i1', qty: 1, inventory_item_id: 'item1' }] };
        if (normalized.startsWith('INSERT INTO finance_transactions')) throw new Error('simulated ledger failure');
        return { rows: [{ id: 'p1', status: 'RECEIVED' }] };
      },
      release() {},
    }),
  });
  check('purchase receipt rolls back stock and status when ledger posting fails', r.status === 500 && purchaseCalls.includes('ROLLBACK') && !purchaseCalls.includes('COMMIT'));

  const depreciationCalls = [];
  r = await request(procurement, '/assets/depreciate/run', { period_month: '2026-12' }, {
    connect: async () => ({
      query: async sql => {
        const normalized = String(sql).replace(/\s+/g, ' ').trim();
        depreciationCalls.push(normalized);
        if (normalized.includes("reference_type='DEPRECIATION'")) return { rows: [{ id: 'tx1' }] };
        return { rows: [] };
      },
      release() {},
    }),
  });
  check('depreciation period is idempotent', r.status === 200 && r.body.duplicate === true && !depreciationCalls.some(c => c.startsWith('UPDATE assets')));

  let connectCalls = 0;
  r = await request(bw, '/upstream/bills/b1/payments', { amount: 10 }, {
    connect: async () => { connectCalls++; throw new Error('unexpected connection'); },
  });
  check('upstream payment requires an idempotency reference', r.status === 400 && connectCalls === 0);

  const duplicateCalls = [];
  r = await request(bw, '/upstream/bills/b1/payments', { amount: 10, reference: 'bank-1' }, {
    connect: async () => ({
      query: async (sql, params) => {
        const call = { sql: String(sql).replace(/\s+/g, ' ').trim(), params: params || [] };
        duplicateCalls.push(call);
        if (call.sql.includes('FROM upstream_bills')) return { rows: [{ id: 'b1', due_amount: 10, paid_amount: 0 }] };
        if (call.sql.includes('FROM upstream_payments')) return { rows: [{ id: 'pay1', bill_id: 'b1', reference: 'bank-1', amount: 10 }] };
        return { rows: [] };
      },
      release() {},
    }),
  });
  check('upstream payment retry returns duplicate without reposting', r.status === 200 && r.body.duplicate === true && !duplicateCalls.some(c => c.sql.startsWith('UPDATE upstream_bills')));

  const txCalls = [];
  r = await request(bw, '/upstream/bills/b1/payments', { amount: 15, reference: 'bank-1' }, {
    connect: async () => ({
      query: async (sql, params) => {
        const call = { sql: String(sql).replace(/\s+/g, ' ').trim(), params: params || [] };
        txCalls.push(call);
        if (call.sql.includes('FROM upstream_bills')) return { rows: [{ id: 'b1', provider_id: 'p1', bill_no: 'B1', due_amount: 10, paid_amount: 0 }] };
        if (call.sql.includes('FROM upstream_payments')) return { rows: [] };
        return { rows: [] };
      },
      release() {},
    }),
  });
  check('upstream overpayment rejected without updating ledger', r.status === 400 && txCalls.some(c => c.sql === 'ROLLBACK') && !txCalls.some(c => c.sql.startsWith('UPDATE upstream_bills')));

  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
