import type { D1Database } from '@cloudflare/workers-types';
import { openBackup, sealBackup } from './account-crypto.ts';

export const ACCOUNT_STORAGE = 100_000_000;
export const TRIP_STORAGE = 90_000_000;
export const GLOBAL_STORAGE = 320_000_000;
export const HISTORY = 5;
const ORPHAN_AGE = 48 * 3600_000;

export async function saveObject(db: D1Database, secret: string, scope: string, digest: string, data: string, limit: number) {
  const now = Date.now();
  const existing = await db.prepare('UPDATE stored_objects SET touched=? WHERE scope=? AND digest=? RETURNING digest')
    .bind(now, scope, digest).first();
  if (existing) return true;
  const ciphertext = await sealBackup(secret, scope + ':' + digest, 0, data);
  const bytes = ciphertext.length;
  const result = await db.prepare(`
    INSERT OR IGNORE INTO stored_objects
    SELECT ?,?,?,?,?
    WHERE COALESCE((SELECT bytes FROM storage_totals WHERE scope=?),0)+?<=?
    AND COALESCE((SELECT bytes FROM storage_totals WHERE scope='*'),0)+?<=?
  `).bind(scope, digest, ciphertext, bytes, now, scope, bytes, limit, bytes, GLOBAL_STORAGE).run();
  return !!result.meta.changes || !!await db.prepare('SELECT 1 FROM stored_objects WHERE scope=? AND digest=?').bind(scope, digest).first();
}

export async function loadObject(db: D1Database, secret: string, scope: string, digest: string) {
  const row = await db.prepare('SELECT ciphertext FROM stored_objects WHERE scope=? AND digest=?')
    .bind(scope, digest).first<{ ciphertext: string }>();
  return row && openBackup(secret, scope + ':' + digest, 0, row.ciphertext);
}

export async function cleanupObjects(db: D1Database, now = Date.now()) {
  // Bounded batches; an in-progress upload has 48 hours to publish its references.
  await db.prepare(`
    DELETE FROM stored_objects WHERE rowid IN (
      SELECT o.rowid FROM stored_objects o
      WHERE o.touched < ?
      AND NOT EXISTS (SELECT 1 FROM backup_records b WHERE b.account_id=substr(o.scope,9) AND b.digest=o.digest AND o.scope LIKE 'account:%')
      AND NOT EXISTS (
        SELECT 1 FROM trip_receipts r JOIN trips t ON t.id=r.trip_id
        WHERE r.trip_id=substr(o.scope,6,36) AND r.digest=o.digest
          AND o.scope='trip:'||t.id||':'||t.owner_hash
      )
      LIMIT 100
    )
  `).bind(now - ORPHAN_AGE).run();
}
