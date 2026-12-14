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

export async function dumpGenieacsMongo(url?: string): Promise<{ sectionJson: string; collections: Record<string, number> } | null> {
  const client = new MongoClient(url || genieacsMongoUrl(), { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db();
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c: any) => String(c.name)).sort();
    const collections: Record<string, number> = {};
    // Stream per-document with a running byte budget: abort as soon as the
    // section would exceed the cap instead of loading every document into
    // memory first and only then discovering the dump is too large (OOM).
    const parts: string[] = [`{"v":1,"created_at":${JSON.stringify(new Date().toISOString())},"data":{`];
    let bytes = parts[0].length;
    let firstCol = true;
    for (const name of names) {
      if (!firstCol) { parts.push(','); bytes++; }
      firstCol = false;
      parts.push(`${JSON.stringify(name)}:[`);
      bytes += name.length + 4;
      let count = 0;
      let firstDoc = true;
      const cursor = db.collection(name).find({});
      for await (const doc of cursor) {
        const piece = `${firstDoc ? '' : ','}${EJSON.stringify(doc)}`;
        firstDoc = false;
        bytes += Buffer.byteLength(piece);
        if (bytes > MAX_SECTION_BYTES) return null;
        parts.push(piece);
        count++;
      }
      parts.push(']');
      collections[name] = count;
    }
    parts.push('}}');
    return { sectionJson: parts.join(''), collections };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function restoreGenieacsMongo(sectionJson: string, url?: string): Promise<{ collections: Record<string, number> }> {
  const parsed: any = EJSON.parse(sectionJson);
  const data: Record<string, any[]> = (parsed && typeof parsed === 'object' && parsed.data) || {};
  const client = new MongoClient(url || genieacsMongoUrl(), { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db();
    const collections: Record<string, number> = {};
    for (const [name, docs] of Object.entries(data)) {
      const arr = Array.isArray(docs) ? docs : [];
      const tmpName = `${name}__restore_tmp`;
      const tmp = db.collection(tmpName);
      // Build the replacement beside the live collection first (with copies
      // of its indexes), then swap by rename. A crash mid-load leaves the
      // live collection intact instead of deleted/partial (the old
      // delete-then-insert sequence), and collections absent from the
      // backup are left untouched rather than wiped.
      await tmp.drop().catch(() => {});
      // Materialize the temp collection even for empty sources: renaming a
      // non-existent temp fails ("does not exist or is drop pending").
      await db.createCollection(tmpName).catch(() => {});
      try {
        for (let i = 0; i < arr.length; i += 1000) {
          const chunk = arr.slice(i, i + 1000);
          if (chunk.length) await tmp.insertMany(chunk, { ordered: false });
        }
        const existing = db.collection(name);
        const idxs = await existing.indexes().catch(() => [] as any[]);
        for (const idx of idxs) {
          if (idx.name === '_id_') continue;
          const { name: _n, v: _v, ns: _ns, key, ...opts } = idx as any;
          if (key) await tmp.createIndex(key, opts).catch(() => {});
        }
        await tmp.rename(name, { dropTarget: true });
      } catch (e) {
        await tmp.drop().catch(() => {});
        throw e;
      }
      collections[name] = arr.length;
    }
    return { collections };
  } finally {
    await client.close().catch(() => {});
  }
}
