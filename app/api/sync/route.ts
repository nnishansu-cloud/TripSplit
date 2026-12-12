import { getCloudflareContext } from '@opennextjs/cloudflare';
import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { applyExpense, expenseVersion } from '../../../lib/expense-sync';
import { validateTrip, type Trip } from '../../../lib/model';
import { cleanupObjects, loadObject, saveObject, TRIP_STORAGE } from '../../../lib/object-storage';
import { validReceipt } from '../../../lib/receipt-data';
import { digestSchema } from '../../../lib/backup-records';

const schema = z.object({
  id: z.string().uuid(),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(['create', 'pull', 'push', 'expense', 'delete', 'invite', 'join', 'revoke', 'invite-list', 'invite-revoke', 'receipt-reserve', 'receipt-put', 'receipt-get', 'receipt-need']),
  revision: z.number().int().positive().optional(),
  token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  label: z.string().trim().max(80).optional(),
  expiresIn: z.union([z.literal(1), z.literal(24), z.literal(72)]).optional(),
  inviteId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  receiptRefs: z.array(z.object({ expense: z.string().uuid(), digest: digestSchema })).max(500).optional(),
  data: z.string().max(340_000).optional(),
  digest: digestSchema.optional(),
  digests: z.array(digestSchema).max(300).optional(),
  expenseId: z.string().uuid().optional(),
  before: digestSchema.nullable().optional(),
  expense: z.unknown().optional(),
  trip: z.unknown().optional()
});
const reply = (data: unknown, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'no-store' }
});
const fail = (error: string, status: number) => reply({ error }, status);
async function hash(token: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
type Row = { owner_hash: string; document: string; revision: number; receipts: string };

export async function POST(request: Request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return fail('Cross-site requests are blocked.', 403);
  const reader = request.body?.getReader();
  if (!reader) return fail('Request is required.', 400);
  let raw = '';
  let bytes = 0;
  const decoder = new TextDecoder();
  let parsed: z.infer<typeof schema>;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > 900_000) {
        await reader.cancel();
        return fail('Trip records exceed the sync size limit. Split large bills or trips into smaller records.', 413);
      }
      raw += decoder.decode(chunk.value, { stream: true });
    }
    parsed = schema.parse(JSON.parse(raw + decoder.decode()));
  } catch {
    return fail('Invalid sync request.', 400);
  }
  let db: D1Database;
  let secret: string | undefined;
  try {
    const context = await getCloudflareContext({ async: true });
    const env = context.env as { DB?: D1Database; TRIPSPLIT_BACKUP_KEY?: string };
    db = env.DB as D1Database;
    secret = env.TRIPSPLIT_BACKUP_KEY;
    if (!db) throw new Error('Missing binding');
  } catch {
    return fail('Cloud sync requires a configured Cloudflare D1 binding.', 503);
  }
  const { id, key, action, revision, token } = parsed;
  const keyHash = await hash(key);
  const scopeFor = (ownerHash: string) => 'trip:' + id + ':' + ownerHash;
  const find = () => db.prepare(`SELECT owner_hash,document,revision,
      (SELECT json_group_array(json_object('expense',expense_id,'digest',digest)) FROM trip_receipts WHERE trip_id=trips.id) AS receipts
      FROM trips WHERE id=?`).bind(id).first<Row>();
  const tripReply = async (row: Row) => {
    const activity = action === 'pull' && revision !== undefined
      ? await db.prepare(`SELECT revision,actor,title,amount,currency,receipt FROM trip_activity
          WHERE trip_id=? AND revision>? AND revision<=? AND actor_hash<>? ORDER BY revision DESC LIMIT 10`)
        .bind(id,revision,row.revision,keyHash).all()
      : null;
    return reply({ trip: JSON.parse(row.document), revision: row.revision, receiptRefs: JSON.parse(row.receipts), activity: activity?.results });
  };
  const refs = parsed.receiptRefs ? JSON.stringify(parsed.receiptRefs.map(r => [r.expense,r.digest])) : undefined;
  const available = `NOT EXISTS (
    SELECT 1 FROM json_each(?) r WHERE NOT EXISTS (
      SELECT 1 FROM stored_objects WHERE scope=? AND digest=json_extract(r.value,'$[1]')))`;
  const mutation = crypto.randomUUID();
  const mark = () => db.prepare('INSERT OR REPLACE INTO trip_receipt_mutations SELECT ?,? WHERE changes()>0').bind(id, mutation);
  const retirement = () => db.prepare(`DELETE FROM trip_receipts WHERE trip_id=?
    AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE json_extract(value,'$[0]')=expense_id AND json_extract(value,'$[1]')=digest)
    AND EXISTS (SELECT 1 FROM trip_receipt_mutations WHERE trip_id=? AND mutation=?)`).bind(id, refs ?? '[]', id, mutation);
  const link = () => db.prepare(`INSERT OR IGNORE INTO trip_receipts
    SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)
    WHERE EXISTS (SELECT 1 FROM trip_receipt_mutations WHERE trip_id=? AND mutation=?)`).bind(id, refs ?? '[]', id, mutation);
  const clear = () => db.prepare('DELETE FROM trip_receipt_mutations WHERE trip_id=? AND mutation=?').bind(id, mutation);
  let document: string | undefined;
  if (action === 'create' || action === 'push') {
    try {
      const trip = validateTrip(parsed.trip);
      if (trip.id !== id) return fail('Trip ID mismatch.', 400);
      if (parsed.receiptRefs) {
        const expenses = new Set(trip.expenses.map(expense => expense.id));
        if (new Set(parsed.receiptRefs.map(r => r.expense)).size !== parsed.receiptRefs.length ||
            parsed.receiptRefs.some(r => !expenses.has(r.expense))) return fail('Invalid receipt references.', 400);
      }
      document = JSON.stringify({ ...trip, expenses: trip.expenses.map(expense => ({ ...expense, receiptDigest: undefined })) });
    } catch (error) {
      return fail((error as Error).message, 400);
    }
  }
  try {
    if (action === 'pull' && revision !== undefined) {
      const head = await db.prepare(`SELECT revision FROM trips WHERE id=? AND
        (owner_hash=? OR EXISTS (SELECT 1 FROM members WHERE trip_id=? AND key_hash=?))`)
        .bind(id,keyHash,id,keyHash).first<number>('revision');
      if (head === null) return fail('Trip unavailable or access revoked.',404);
      if (head === revision) return reply({ revision: head });
    }
    let row = await find();
    const scope = scopeFor(row?.owner_hash ?? keyHash);
    const member = async () => Boolean(await db.prepare('SELECT 1 FROM members WHERE trip_id=? AND key_hash=?').bind(id, keyHash).first());
    const canAccess = async () => !!row && (row.owner_hash === keyHash || await member());
    if (action === 'receipt-reserve') {
      if (row) return row.owner_hash === keyHash ? reply({}) : fail('Trip unavailable.', 404);
      const now = Date.now();
      await db.batch([
        db.prepare('DELETE FROM trip_uploads WHERE expires<?').bind(now),
        db.prepare('INSERT OR IGNORE INTO trip_uploads VALUES (?, ?, ?)').bind(id, keyHash, now + 3600000)
      ]);
      const lease = await db.prepare('SELECT owner_hash FROM trip_uploads WHERE trip_id=?').bind(id).first<string>('owner_hash');
      return lease === keyHash ? reply({}) : fail('Trip unavailable.', 404);
    }
    if (action === 'receipt-need' || action === 'receipt-put' || action === 'receipt-get') {
      const lease = !row && action !== 'receipt-get' && await db.prepare('SELECT 1 FROM trip_uploads WHERE trip_id=? AND owner_hash=? AND expires>?')
        .bind(id,keyHash,Date.now()).first();
      if (!lease && !await canAccess()) return fail('Trip unavailable or access revoked.', 404);
      if (!secret) return fail('Receipt storage is unavailable.', 503);
      if (action === 'receipt-need') {
        const digests = parsed.digests ?? [];
        const found = await db.prepare('SELECT digest FROM stored_objects WHERE scope=? AND digest IN (SELECT value FROM json_each(?))')
          .bind(scope,JSON.stringify(digests)).all<{ digest: string }>();
        const present = new Set(found.results.map(r => r.digest));
        return reply({ missing: digests.filter(digest => !present.has(digest)) });
      }
      if (action === 'receipt-put') {
        if (!parsed.data || !parsed.digest || !validReceipt(parsed.data) || await hash(parsed.data) !== parsed.digest) {
          return fail('Invalid receipt or checksum.', 400);
        }
        if (!await saveObject(db,secret,scope,parsed.digest,parsed.data,TRIP_STORAGE)) {
          await cleanupObjects(db);
          if (!await saveObject(db,secret,scope,parsed.digest,parsed.data,TRIP_STORAGE)) return fail('Receipt storage is full.', 413);
        }
        return reply({});
      }
      const linked = await db.prepare('SELECT 1 FROM trip_receipts WHERE trip_id=? AND digest=? LIMIT 1').bind(id,parsed.digest ?? '').first();
      if (!linked) return fail('Receipt unavailable.',404);
      const data = await loadObject(db,secret,scope,parsed.digest!);
      return data === null ? fail('Receipt unavailable.',404) : reply({ data });
    }
    if (action === 'create' && !row) {
      const insert = db.prepare(`INSERT OR IGNORE INTO trips (id,owner_hash,document)
        SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM trip_uploads WHERE trip_id=? AND owner_hash<>? AND expires>?)
        AND ${available}`).bind(id,keyHash,document,id,keyHash,Date.now(),refs ?? '[]',scope);
      if (refs) await db.batch([insert,mark(),link(),clear()]);
      else await insert.run();
      row = await find();
      if (!row) return fail('Group creation is incomplete. Retry to finish uploading receipts.',409);
    }
    if (!row) {
      if (action === 'delete') return reply({});
      return fail('Trip unavailable or access revoked.', 404);
    }
    const owner = row.owner_hash === keyHash;
    if (action === 'join') {
      if (!token) return fail('An invite token is required.', 400);
      if (owner || await member()) return await tripReply(row);
      const tokenHash = await hash(token);
      const now = Date.now();
      const [added] = await db.batch([
        db.prepare('INSERT OR IGNORE INTO members (trip_id,key_hash) SELECT trip_id, ? FROM invitations WHERE trip_id = ? AND token_hash = ? AND expires > ?').bind(keyHash, id, tokenHash, now),
        db.prepare(`INSERT OR IGNORE INTO trip_member_labels
          SELECT d.trip_id,?,d.label FROM invitation_details d JOIN invitations i
          ON i.trip_id=d.trip_id AND i.token_hash=d.token_hash
          WHERE d.trip_id=? AND d.token_hash=? AND i.expires>?
          AND EXISTS (SELECT 1 FROM members WHERE trip_id=? AND key_hash=?)`).bind(keyHash,id,tokenHash,now,id,keyHash),
        db.prepare('DELETE FROM invitations WHERE trip_id = ? AND token_hash = ?').bind(id, tokenHash)
      ]);
      if (!added.meta.changes) return fail('This invitation has expired or has already been used.', 403);
      const latest = await find();
      if (!latest) return fail('Trip unavailable.', 404);
      return await tripReply(latest);
    }
    if (!owner && (!['pull', 'push', 'expense'].includes(action) || !await member())) return fail('Trip unavailable or access revoked.', 404);
    if (action === 'invite-list') {
      const pending = await db.prepare(
        'SELECT i.token_hash AS id,i.expires,COALESCE(d.label,\'Guest\') AS label FROM invitations i LEFT JOIN invitation_details d ON d.trip_id=i.trip_id AND d.token_hash=i.token_hash WHERE i.trip_id=? AND i.expires>? ORDER BY i.expires'
      ).bind(id, Date.now()).all();
      return reply({ invitations: pending.results });
    }
    if (action === 'invite-revoke') {
      if (!parsed.inviteId) return fail('Select an invitation.', 400);
      await db.prepare('DELETE FROM invitations WHERE trip_id=? AND token_hash=?').bind(id, parsed.inviteId).run();
      return reply({});
    }
    if (action === 'invite') {
      if (!token) return fail('An invite token is required.', 400);
      const tokenHash = await hash(token);
      const now = Date.now();
      const [insert] = await db.batch([
        db.prepare('INSERT INTO invitations SELECT ?,?,? WHERE (SELECT COUNT(*) FROM invitations WHERE trip_id=? AND expires>?) < 30')
          .bind(id, tokenHash, now + (parsed.expiresIn ?? 24) * 3600000, id, now),
        db.prepare('DELETE FROM invitations WHERE trip_id = ? AND expires <= ?').bind(id, now),
        ...(parsed.label ? [db.prepare('INSERT INTO invitation_details SELECT trip_id,token_hash,? FROM invitations WHERE trip_id=? AND token_hash=?')
          .bind(parsed.label, id, tokenHash)] : [])
      ]);
      if (!insert.meta.changes) return fail('Revoke a pending invite before adding another.', 409);
      return reply({});
    }
    if (action === 'revoke') {
      await db.batch([
        db.prepare('DELETE FROM invitations WHERE trip_id = ?').bind(id),
        db.prepare('DELETE FROM members WHERE trip_id = ?').bind(id)
      ]);
      return reply({});
    }
    if (action === 'delete') {
      await db.prepare('DELETE FROM trips WHERE id = ? AND owner_hash = ?').bind(id, keyHash).run();
      return reply({});
    }
    if (action === 'expense') {
      const { expenseId, before, digest } = parsed;
      if (!expenseId || before === undefined || (digest && !parsed.expense)) return fail('Invalid expense change.',400);
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!row || !await canAccess()) return fail('Trip unavailable or access revoked.',404);
        const current = JSON.parse(row.document) as Trip;
        const old = current.expenses.find(expense => expense.id === expenseId);
        const linked = (JSON.parse(row.receipts) as { expense: string; digest: string }[]).find(ref => ref.expense === expenseId)?.digest;
        let next: Trip;
        try {
          if (parsed.expense && (typeof parsed.expense !== 'object' || !('id' in parsed.expense) || parsed.expense.id !== expenseId)) {
            return fail('Expense ID mismatch.',400);
          }
          const expense = parsed.expense ? { ...(parsed.expense as Trip['expenses'][number]), receipt: undefined, receiptDigest: undefined } : undefined;
          next = validateTrip(applyExpense(current, expenseId, expense));
        } catch (error) {
          return fail((error as Error).message,400);
        }
        const desired = next.expenses.find(expense => expense.id === expenseId);
        const existingVersion = await expenseVersion(old,linked);
        if (existingVersion === await expenseVersion(desired,digest)) return reply({ revision: row.revision });
        if (existingVersion !== before) return fail('Another member changed this expense. Review the local and shared versions in Settings.',409);
        const nextDocument = JSON.stringify(next);
        if (new TextEncoder().encode(nextDocument).length > 1_800_000) return fail('This shared trip has reached its record storage limit.',413);
        const nextRevision = row.revision + 1;
        const writes = [
          db.prepare(`UPDATE trips SET document=?,revision=revision+1 WHERE id=? AND revision=?
            AND (owner_hash=? OR EXISTS (SELECT 1 FROM members WHERE trip_id=? AND key_hash=?))
            AND (? IS NULL OR EXISTS (SELECT 1 FROM stored_objects WHERE scope=? AND digest=?))`)
            .bind(nextDocument,id,row.revision,keyHash,id,keyHash,digest ?? null,scope,digest ?? null),
          mark(),
          db.prepare(`DELETE FROM trip_receipts WHERE trip_id=? AND expense_id=?
            AND EXISTS (SELECT 1 FROM trip_receipt_mutations WHERE trip_id=? AND mutation=?)`).bind(id,expenseId,id,mutation)
        ];
        if (digest) writes.push(db.prepare(`INSERT INTO trip_receipts SELECT ?,?,?
          WHERE EXISTS (SELECT 1 FROM trip_receipt_mutations WHERE trip_id=? AND mutation=?)`).bind(id,expenseId,digest,id,mutation));
        if (!old && desired) {
          const actor = row.owner_hash === keyHash ? 'The trip owner'
            : await db.prepare('SELECT name FROM trip_member_labels WHERE trip_id=? AND key_hash=?').bind(id,keyHash).first<string>('name') ?? 'A trip member';
          writes.push(db.prepare(`INSERT INTO trip_activity SELECT ?,?,?,?,?,?,?,?
            WHERE EXISTS (SELECT 1 FROM trip_receipt_mutations WHERE trip_id=? AND mutation=?)`)
            .bind(id,nextRevision,keyHash,actor,desired.title,desired.amount,desired.currency,desired.bill || digest ? 1 : 0,id,mutation));
          writes.push(db.prepare(`DELETE FROM trip_activity WHERE trip_id=? AND revision<?
            AND EXISTS (SELECT 1 FROM trip_receipt_mutations WHERE trip_id=? AND mutation=?)`).bind(id,nextRevision - 50,id,mutation));
        }
        const [updated] = await db.batch([...writes,clear()]);
        if (updated.meta.changes) return reply({ revision: nextRevision });
        row = await find();
      }
      return fail('The trip is busy or an attachment is still uploading. Retry sync.',503);
    }
    if (action === 'push') {
      if (!revision) return fail('A revision is required.', 400);
      const update = db.prepare(`UPDATE trips SET document=?,revision=revision+1 WHERE id=? AND revision=?
        AND (owner_hash=? OR EXISTS (SELECT 1 FROM members WHERE trip_id=? AND key_hash=?)) AND ${available}`)
        .bind(document,id,revision,keyHash,id,keyHash,refs ?? '[]',scope);
      const cleanLegacy = db.prepare(`DELETE FROM trip_receipts WHERE trip_id=?
        AND NOT EXISTS (SELECT 1 FROM json_each(?,'$.expenses') WHERE json_extract(value,'$.id')=expense_id)
        AND EXISTS (SELECT 1 FROM trip_receipt_mutations WHERE trip_id=? AND mutation=?)`).bind(id,document,id,mutation);
      const [updated] = await db.batch([update,mark(),...(refs ? [retirement(),link()] : [cleanLegacy]),clear()]);
      if (updated.meta.changes) {
        try { await cleanupObjects(db); } catch { /* Later writes retry maintenance. */ }
        return reply({ revision: revision + 1 });
      }
      if (!owner && !await member()) return fail('Trip unavailable or access revoked.', 404);
      const latest = await find();
      if (!latest) return fail('Trip unavailable.', 404);
      const sameRefs = !parsed.receiptRefs || JSON.stringify([...parsed.receiptRefs].sort((a,b) => a.expense.localeCompare(b.expense))) ===
        JSON.stringify((JSON.parse(latest.receipts) as NonNullable<typeof parsed.receiptRefs>).sort((a,b) => a.expense.localeCompare(b.expense)));
      if (latest.document === document && sameRefs) return reply({ revision: latest.revision });
      return fail('Someone updated this trip. Choose which version to keep.', 409);
    }
    if (action === 'create') {
      const sorted = (items: { expense: string; digest: string }[]) => JSON.stringify([...items].sort((a,b) => a.expense.localeCompare(b.expense)));
      if (document !== row.document || (parsed.receiptRefs && sorted(parsed.receiptRefs) !== sorted(JSON.parse(row.receipts)))) {
        return fail('This trip already exists in the cloud.', 409);
      }
    }
    if (action === 'pull' && revision === row.revision) return reply({ revision: row.revision });
    return await tripReply(row);
  } catch {
    return fail('Cloud storage is temporarily unavailable. Try again shortly.', 503);
  }
}
