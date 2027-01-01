#!/usr/bin/env node
/**
 * Generate a bcrypt hash for BOOTSTRAP_ADMIN_PASSWORD_HASH.
 * Usage:
 *   node scripts/gen-bootstrap-admin-hash.mjs
 *   BOOTSTRAP_ADMIN_PASSWORD='...' node scripts/gen-bootstrap-admin-hash.mjs
 * The password is read from BOOTSTRAP_ADMIN_PASSWORD or prompted on stdin.
 * Output is the hash only (safe to paste into env as BOOTSTRAP_ADMIN_PASSWORD_HASH).
 */
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let bcrypt;
try {
  bcrypt = require('bcrypt');
} catch {
  // Resolve from apps/api when run from repo root.
  bcrypt = createRequire(path.join(__dirname, '..', 'apps', 'api', 'package.json'))('bcrypt');
}

async function readPassword() {
  const env = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (env) return env;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const q = (prompt) => new Promise((resolve) => rl.question(prompt, resolve));
  const pw = await q('Bootstrap admin password: ');
  rl.close();
  return String(pw || '');
}

const password = await readPassword();
if (password.length < 12) {
  console.error('Password must be at least 12 characters.');
  process.exit(2);
}
const hash = await bcrypt.hash(password, 12);
process.stdout.write(hash + '\n');
