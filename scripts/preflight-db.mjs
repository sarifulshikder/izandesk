/**
 * Database preflight checks for legacy rows that would block the payment
 * idempotency unique indexes and the subscribers -> resellers foreign key.
 *
 * Read-only. Uses the same DB_* variables as the API (and loads apps/api/.env
 * when present for local runs). Exits non-zero when any issue is found so CI
 * and staging checks can gate before deploying.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const apiRequire = createRequire(path.join(repoRoot, 'apps/api/package.json'));

const dotenv = apiRequire('dotenv');
const envFile = path.join(repoRoot, 'apps/api/.env');
if (existsSync(envFile)) dotenv.config({ path: envFile, quiet: true });

const { Client } = apiRequire('pg');

const config = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || 'izandesk',
  user: process.env.DB_USER || 'izandesk_user',
  password: process.env.DB_PASSWORD || '',
  connectionTimeoutMillis: 10_000,
};

const checks = [
  {
    label: 'payments duplicate (gateway, trx_id)',
    hint: 'uq_payments_gateway_trx on payments(gateway, trx_id) WHERE trx_id IS NOT NULL',
    sql: `
      SELECT gateway, trx_id, count(*)::int AS duplicates,
             array_agg(id::text ORDER BY created_at) AS payment_ids
      FROM payments
      WHERE trx_id IS NOT NULL
      GROUP BY gateway, trx_id
      HAVING count(*) > 1
      ORDER BY duplicates DESC, gateway, trx_id
    `,
  },
  {
    label: 'payments duplicate idempotency_key',
    hint: 'uq_payments_idempotency on payments(idempotency_key) WHERE idempotency_key IS NOT NULL',
    sql: `
      SELECT idempotency_key, count(*)::int AS duplicates,
             array_agg(id::text ORDER BY created_at) AS payment_ids
      FROM payments
      WHERE idempotency_key IS NOT NULL
      GROUP BY idempotency_key
      HAVING count(*) > 1
      ORDER BY duplicates DESC, idempotency_key
    `,
  },
  {
    label: 'payment_sms_events duplicate (gateway, trx_id)',
    hint: 'uq_payment_sms_gateway_trx on payment_sms_events(gateway, trx_id) WHERE trx_id IS NOT NULL',
    sql: `
      SELECT gateway, trx_id, count(*)::int AS duplicates,
             array_agg(id::text ORDER BY created_at) AS event_ids
      FROM payment_sms_events
      WHERE trx_id IS NOT NULL
      GROUP BY gateway, trx_id
      HAVING count(*) > 1
      ORDER BY duplicates DESC, gateway, trx_id
    `,
  },
  {
    label: 'orphan subscriber reseller links',
    hint: 'fk_subscribers_reseller_id foreign key on subscribers(reseller_id)',
    sql: `
      SELECT s.id, s.reseller_id, s.client_code, s.full_name
      FROM subscribers s
      LEFT JOIN resellers r ON r.id = s.reseller_id
      WHERE s.reseller_id IS NOT NULL AND r.id IS NULL
      ORDER BY s.id
    `,
  },
];

async function main() {
  const client = new Client(config);
  console.log(`Database preflight: ${config.user}@${config.host}:${config.port}/${config.database}`);
  await client.connect();

  let failed = 0;
  const details = [];

  try {
    for (const check of checks) {
      const result = await client.query(check.sql);
      if (result.rows.length === 0) {
        console.log(`  PASS  ${check.label}`);
        continue;
      }
      failed += result.rows.length;
      console.log(`  FAIL  ${check.label}: ${result.rows.length} conflicting group(s)`);
      console.log(`        blocks ${check.hint}`);
      console.log(`        ${JSON.stringify(result.rows)}`);
      details.push(`${check.label} (${result.rows.length})`);
    }
  } finally {
    await client.end().catch(() => {});
  }

  if (failed > 0) {
    console.error(`\nDatabase preflight FAILED: resolve legacy duplicates/orphans before deploying: ${details.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  console.log('\nDatabase preflight passed: no duplicate payment keys or orphan reseller links.');
}

main().catch((err) => {
  console.error(`\nDatabase preflight FAILED: ${err?.message || err}`);
  process.exitCode = 1;
});
