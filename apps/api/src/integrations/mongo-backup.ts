/**
 * GenieACS MongoDB dump/restore section for IzanDesk backups.
 *
 * The main backup stays a single (optionally encrypted) pg_dump file;
 * when GenieACS MongoDB is reachable we append a delimited EJSON section,
 * which the restore path splits off before feeding SQL to psql and then
 * replays into MongoDB. Older backups without the marker restore exactly
 * as before. MongoDB problems never fail the PostgreSQL backup/restore:
 * dump failures are reported as "skipped", restore failures as
 * { restored: false, error } alongside a successful SQL restore.
 *
 * Note on server versions: this host's CPU (Intel Celeron N2840, no AVX)
 * cannot run MongoDB >= 5.0 (SIGILL, verified live), so the bundled
 * MongoDB stays at 4.4 here. The driver used below talks to 4.4 fine,
 * and the same code works unchanged against newer servers.
 */
import { MongoClient } from 'mongodb';
import { EJSON } from 'bson';

export const MONGO_SECTION_MARKER = '\n-- IZANDESK-MONGO-DUMP-V1 --\n';
const MAX_SECTION_BYTES = 256 * 1024 * 1024;

export function appendMongoSection(sql: string, sectionJson: string): string {
  return `${sql}${MONGO_SECTION_MARKER}${sectionJson}\n`;
}

export function extractMongoSection(plain: string): { sql: string; mongoJson: string | null } {
  const idx = plain.indexOf(MONGO_SECTION_MARKER);
  if (idx < 0) return { sql: plain, mongoJson: null };
  return { sql: plain.slice(0, idx), mongoJson: plain.slice(idx + MONGO_SECTION_MARKER.length).trim() || null };
}

export function genieacsMongoUrl(): string {
  return String(process.env.GENIEACS_MONGODB_URL || 'mongodb://mongo:27017/genieacs').trim();
}

export async function dumpGenieacsMongo(): Promise<{ sectionJson: string; collections: Record<string, number> } | null> {
  const client = new MongoClient(genieacsMongoUrl(), { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db();
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c: any) => String(c.name)).sort();
    const data: Record<string, any[]> = {};
    const collections: Record<string, number> = {};
    for (const name of names) {
      const docs = await db.collection(name).find({}).toArray();
      data[name] = docs;
      collections[name] = docs.length;
    }
    const sectionJson = EJSON.stringify({ v: 1, created_at: new Date().toISOString(), data });
    if (Buffer.byteLength(sectionJson) > MAX_SECTION_BYTES) return null;
    return { sectionJson, collections };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function restoreGenieacsMongo(sectionJson: string): Promise<{ collections: Record<string, number> }> {
  const parsed: any = EJSON.parse(sectionJson);
  const data: Record<string, any[]> = (parsed && typeof parsed === 'object' && parsed.data) || {};
  const client = new MongoClient(genieacsMongoUrl(), { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db();
    const collections: Record<string, number> = {};
    for (const [name, docs] of Object.entries(data)) {
      const col = db.collection(name);
      await col.deleteMany({});
      const arr = Array.isArray(docs) ? docs : [];
      for (let i = 0; i < arr.length; i += 1000) {
        const chunk = arr.slice(i, i + 1000);
        if (chunk.length) await col.insertMany(chunk, { ordered: false });
      }
      collections[name] = arr.length;
    }
    return { collections };
  } finally {
    await client.close().catch(() => {});
  }
}
