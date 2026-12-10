import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { hashToken, openBackup } from './account-crypto';
import { validReceipt } from './receipt-data';
import { digestSchema, recordRefs, MAX_OBJECT } from './backup-records';
import { ACCOUNT_STORAGE, cleanupObjects, HISTORY, loadObject, saveObject } from './object-storage';

const accountId = z.string().uuid();
export const backupActions = [
  z.object({ action: z.literal('records-head'), accountId }),
  z.object({ action: z.literal('records-version'), accountId, revision: z.number().int().positive() }),
  z.object({ action: z.literal('records-need'), accountId, digests: z.array(digestSchema).max(300) }),
  z.object({ action: z.literal('records-put'), accountId, digest: digestSchema, data: z.string().max(MAX_OBJECT) }),
  z.object({ action: z.literal('records-get'), accountId, digest: digestSchema, revision: z.number().int().positive() }),
  z.object({ action: z.literal('records-commit'), accountId, operation: z.string().uuid(), revision: z.number().int().nonnegative().max(2147483646), records: recordRefs })
] as const;
type Request = z.infer<(typeof backupActions)[number]>;

export async function recordBackup(db: D1Database, secret: string, id: string, request: Request,
  reply: (value: unknown, status?: number) => Response, fail: (message: string, status?: number) => Response) {
  if (request.accountId !== id) return fail('The active account changed.', 403);
  const scope = 'account:' + id;
  if (request.action === 'records-put') {
    if (new TextEncoder().encode(request.data).length > MAX_OBJECT ||
        (request.data.startsWith('data:') && !validReceipt(request.data)) || await hashToken(request.data) !== request.digest) {
      return fail('Record is too large or its checksum does not match.');
    }
    if (!await saveObject(db, secret, scope, request.digest, request.data, ACCOUNT_STORAGE)) {
      await cleanupObjects(db);
      if (!await saveObject(db, secret, scope, request.digest, request.data, ACCOUNT_STORAGE)) {
        return fail('Storage is full. Pending objects expire after 48 hours; remove receipts before retrying.', 413);
      }
    }
    return reply({});
  }
  if (request.action === 'records-need') {
    const found = await db.prepare(`SELECT digest FROM stored_objects WHERE scope=? AND digest IN (SELECT value FROM json_each(?))`)
      .bind(scope, JSON.stringify(request.digests)).all<{ digest: string }>();
    const present = new Set(found.results.map(row => row.digest));
    return reply({ missing: request.digests.filter(digest => !present.has(digest)) });
  }
  if (request.action === 'records-get') {
    const allowed = await db.prepare('SELECT 1 FROM backup_records WHERE account_id=? AND revision=? AND digest=? LIMIT 1')
      .bind(id, request.revision, request.digest).first();
    if (!allowed) return fail('This recovery record is unavailable.', 404);
    const data = await loadObject(db, secret, scope, request.digest);
    return data === null ? fail('This recovery record is unavailable.', 404) : reply({ data });
  }
  if (request.action === 'records-commit') {
    const keys = new Set(request.records.map(record => record.key));
    if (keys.size !== request.records.length || !keys.has('settings')) return fail('Backup has missing or duplicate records.');
    const prior = await db.prepare('SELECT revision,updated FROM backup_versions WHERE account_id=? AND operation=?')
      .bind(id, request.operation).first();
    if (prior) return reply(prior);
    const revision = request.revision + 1;
    const updated = Date.now();
    const records = JSON.stringify(request.records.map(({ key, digest }) => [key, digest]));
    const [inserted] = await db.batch([
      db.prepare(`INSERT OR IGNORE INTO backup_versions
        SELECT ?,?,?,?
        WHERE COALESCE((SELECT MAX(revision) FROM backup_versions WHERE account_id=?),
                       (SELECT revision FROM account_backups WHERE account_id=?),0)=?
        AND NOT EXISTS (
          SELECT 1 FROM json_each(?) r WHERE NOT EXISTS (
            SELECT 1 FROM stored_objects WHERE scope=? AND digest=json_extract(r.value,'$[1]')))
      `).bind(id, revision, request.operation, updated, id, id, request.revision, records, scope),
      db.prepare(`INSERT OR IGNORE INTO backup_records
        SELECT ?,?,json_extract(r.value,'$[0]'),json_extract(r.value,'$[1]') FROM json_each(?) r
        WHERE EXISTS (SELECT 1 FROM backup_versions WHERE account_id=? AND revision=? AND operation=?)
      `).bind(id, revision, records, id, revision, request.operation)
    ]);
    if (!inserted.meta.changes) {
      const committed = await db.prepare('SELECT revision,updated FROM backup_versions WHERE account_id=? AND operation=?')
        .bind(id, request.operation).first();
      if (committed) return reply(committed);
      return fail('Backup changed on another device or an upload is incomplete. Review the backup and retry.', 409);
    }
    // Maintenance must never turn a committed version into a reported upload failure.
    try {
      await db.prepare(`DELETE FROM backup_versions WHERE account_id=? AND revision NOT IN (
        SELECT revision FROM backup_versions WHERE account_id=? ORDER BY revision DESC LIMIT ?
      )`).bind(id, id, HISTORY).run();
      await cleanupObjects(db);
    } catch { /* Later activity retries cleanup. */ }
    return reply({ revision, updated });
  }

  const history = await db.prepare('SELECT revision,updated FROM backup_versions WHERE account_id=? ORDER BY revision DESC LIMIT ?')
    .bind(id, HISTORY).all<{ revision: number; updated: number }>();
  const legacy = await db.prepare('SELECT revision,updated FROM account_backups WHERE account_id=?')
    .bind(id).first<{ revision: number; updated: number }>();
  const versions = [...history.results, ...(legacy ? [{ ...legacy, legacy: true }] : [])];
  const bytes = await db.prepare('SELECT bytes FROM storage_totals WHERE scope=?').bind(scope).first<number>('bytes');
  if (request.action === 'records-head') {
    return reply({ revision: versions[0]?.revision ?? 0, updated: versions[0]?.updated, versions, bytes: bytes ?? 0, limit: ACCOUNT_STORAGE });
  }
  if (legacy?.revision === request.revision) {
    const ciphertext = await db.prepare('SELECT ciphertext FROM account_backups WHERE account_id=?').bind(id).first<string>('ciphertext');
    return reply({ workspace: JSON.parse(await openBackup(secret, id, legacy.revision, ciphertext!)) });
  }
  if (!history.results.some(version => version.revision === request.revision)) return fail('This recovery version is unavailable.', 404);
  const manifest = await db.prepare('SELECT record_key AS key,digest FROM backup_records WHERE account_id=? AND revision=? ORDER BY record_key')
    .bind(id, request.revision).all();
  return reply({ records: manifest.results });
}
