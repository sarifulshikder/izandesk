'use strict';
/* Backup encryption round-trip + tamper detection. Run after `pnpm --filter api build`. */
const cryptoMod = require('../dist/integrations/backup-crypto.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}

async function main() {
  const plain = Buffer.from('-- pg_dump fixture\nCREATE TABLE t(id int);\n');
  const pass1 = 'correct horse battery staple 32+';
  const enc = cryptoMod.encryptBuffer(plain, pass1);
  check('encrypted output is marked', cryptoMod.isEncryptedBackup(enc) === true);
  check('plaintext is not a valid encrypted backup', cryptoMod.isEncryptedBackup(plain) === false);
  check('round-trip restores plaintext', cryptoMod.decryptBuffer(enc, pass1).equals(plain));

  let wrongThrew = false;
  try { cryptoMod.decryptBuffer(enc, 'wrong passphrase'); } catch { wrongThrew = true; }
  check('wrong passphrase fails', wrongThrew);

  const tampered = Buffer.from(enc);
  tampered[tampered.length - 1] ^= 0xff;
  let tamperThrew = false;
  try { cryptoMod.decryptBuffer(tampered, pass1); } catch { tamperThrew = true; }
  check('tampered ciphertext fails GCM verification', tamperThrew);

  let emptyThrew = false;
  try { cryptoMod.encryptBuffer(plain, ''); } catch { emptyThrew = true; }
  check('empty passphrase refused', emptyThrew);

  const dump = ['-- header', 'SET transaction_timeout = 0;', 'SET client_encoding = \'UTF8\';', 'CREATE TABLE t(id int);'].join('\n');
  const clean = cryptoMod.sanitizePgDump(dump);
  check('sanitize strips transaction_timeout', !clean.includes('transaction_timeout'));
  check('sanitize keeps compatible SET lines', clean.includes("SET client_encoding"));
  check('sanitize keeps DDL', clean.includes('CREATE TABLE t(id int);'));
  const restricted = cryptoMod.sanitizePgDump('\\restrict abc123\nCREATE TABLE t(id int);\n\\unrestrict abc123\n');
  check('sanitize strips psql \\restrict meta-commands', !restricted.includes('\\restrict') && !restricted.includes('\\unrestrict') && restricted.includes('CREATE TABLE'));

  console.log(`backup-crypto: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main();
