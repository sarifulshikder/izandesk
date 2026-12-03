'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'izandesk-test-secret-change-me';
const express = require('express');
const db = require('../dist/db/index.js');
const subscribersRouter = require('../dist/routes/subscribers.js').default;
let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } }
function makeDb(handlers) {
  const original = db.pool.query;
  db.pool.query = async function (text, params) {
    const call = { sql: String(text).replace(/\s+/g, ' ').trim(), params: params || [] };
    for (const h of handlers) {
      if (!h.when(call)) continue;
      const out = typeof h.return === 'function' ? h.return(call) : h.return;
      if (out && out.throw) throw out.throw;
      return out;
    }
    return { rows: [] };
  };
  return { restore: () => { db.pool.query = original; } };
}
async function withApp(handlers, fn) {
  const fake = makeDb(handlers);
  const app = express();
  app.use(express.json());
  app.use('/api/subscribers', subscribersRouter);
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try { return await fn(server.address().port); }
  finally { server.closeAllConnections?.(); await new Promise(r => server.close(r)); fake.restore(); }
}
(async () => {
  await withApp([
    { when: c => c.sql.includes('FROM subscribers WHERE LOWER(username)=LOWER($1)'), return: { rows: [] } },
  ], async port => {
    const res = await fetch(`http://127.0.0.1:${port}/api/subscribers/check-username?username=testuser`);
    const json = await res.json();
    check('available when no match', json.available === true);
  });
  await withApp([
    { when: c => c.sql.includes('FROM subscribers WHERE LOWER(username)=LOWER($1)'), return: { rows: [{ id: 'x' }] } },
  ], async port => {
    const res = await fetch(`http://127.0.0.1:${port}/api/subscribers/check-username?username=testuser`);
    const json = await res.json();
    check('not available when match', json.available === false);
  });
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
