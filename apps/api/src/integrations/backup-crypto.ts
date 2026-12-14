/**
 * Authenticated encryption for pg_dump backups.
 *
 * Format: MAGIC(6) || salt(16) || iv(12) || gcmTag(16) || ciphertext
 * Key: scrypt(passphrase, salt). A wrong passphrase or any tampering fails
 * GCM verification instead of producing a silently corrupted restore.
 */
import crypto = require('crypto');

const MAGIC = Buffer.from('IZBD1\n', 'utf8');
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN;

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.scryptSync(String(passphrase), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export function isEncryptedBackup(buf: Buffer): boolean {
  return buf.length >= HEADER_LEN && buf.subarray(0, MAGIC.length).equals(MAGIC);
}

export function encryptBuffer(plain: Buffer, passphrase: string): Buffer {
  if (!passphrase) throw new Error('backup encryption passphrase is required');
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  const cipherText = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, salt, iv, tag, cipherText]);
}

/**
 * Strip dump pragmas the target server may not understand. pg_dump >= 17
 * emits `SET transaction_timeout = 0;`, which a PostgreSQL 16 server
 * rejects outright (verified live: restore aborted at line 13). Removing
 * unrecognised SET lines keeps dumps restorable across client/server
 * major-version skew in either direction.
 */
export function isSanitizedDumpLine(line: string): boolean {
  return !/^\s*SET\s+transaction_timeout\s*=/i.test(line) &&
    // PG17+ pg_dump emits \restrict / \unrestrict psql meta-commands that
    // older psql builds reject as invalid commands.
    !/^\s*\\(un)?restrict\b/i.test(line);
}

export function sanitizePgDump(sql: string): string {
  return String(sql).split('\n').filter(isSanitizedDumpLine).join('\n');
}

export function decryptBuffer(enc: Buffer, passphrase: string): Buffer {
  if (!isEncryptedBackup(enc)) throw new Error('not an encrypted IzanDesk backup (bad header)');
  const salt = enc.subarray(MAGIC.length, MAGIC.length + SALT_LEN);
  const iv = enc.subarray(MAGIC.length + SALT_LEN, MAGIC.length + SALT_LEN + IV_LEN);
  const tag = enc.subarray(MAGIC.length + SALT_LEN + IV_LEN, HEADER_LEN);
  const cipherText = enc.subarray(HEADER_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(cipherText), decipher.final()]);
}
