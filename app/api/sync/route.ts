import { getCloudflareContext } from '@opennextjs/cloudflare';
import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { validateTrip } from '../../../lib/model';

const schema = z.object({
  id: z.string().uuid(),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(['create', 'pull', 'push', 'delete', 'invite', 'join', 'revoke']),
  revision: z.number().int().positive().optional(),
  token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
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
type Row = { owner_hash: string; document: string; revision: number };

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
        return fail('Trip storage limit reached. Remove some receipt images.', 413);
      }
      raw += decoder.decode(chunk.value, { stream: true });
    }
    parsed = schema.parse(JSON.parse(raw + decoder.decode()));
  } catch {
    return fail('Invalid sync request.', 400);
  }
  let db: D1Database;
  try {
    const context = await getCloudflareContext({ async: true });
    db = (context.env as { DB?: D1Database }).DB as D1Database;
    if (!db) throw new Error('Missing binding');
  } catch {
    return fail('Cloud sync requires a configured Cloudflare D1 binding.', 503);
  }
  const { id, key, action, revision, token } = parsed;
  const keyHash = await hash(key);
  const find = () => db.prepare('SELECT owner_hash, document, revision FROM trips WHERE id = ?').bind(id).first<Row>();
  let document: string | undefined;
  if (action === 'create' || action === 'push') {
    try {
      const trip = validateTrip(parsed.trip);
      if (trip.id !== id) return fail('Trip ID mismatch.', 400);
      document = JSON.stringify(trip);
    } catch (error) {
      return fail((error as Error).message, 400);
    }
  }
  try {
    if (action === 'create') {
      await db.prepare('INSERT OR IGNORE INTO trips (id, owner_hash, document) VALUES (?, ?, ?)').bind(id, keyHash, document).run();
    }
    const row = await find();
    if (!row) {
      if (action === 'delete') return reply({});
      return fail('Trip unavailable or access revoked.', 404);
    }
    const owner = row.owner_hash === keyHash;
    const member = async () => Boolean(await db.prepare('SELECT 1 FROM members WHERE trip_id = ? AND key_hash = ?').bind(id, keyHash).first());
    if (action === 'join') {
      if (!token) return fail('An invite token is required.', 400);
      if (owner || await member()) return reply({ trip: JSON.parse(row.document), revision: row.revision });
      const tokenHash = await hash(token);
      const now = Date.now();
      const [added] = await db.batch([
        db.prepare('INSERT OR IGNORE INTO members SELECT trip_id, ? FROM invitations WHERE trip_id = ? AND token_hash = ? AND expires > ?').bind(keyHash, id, tokenHash, now),
        db.prepare('DELETE FROM invitations WHERE trip_id = ? AND token_hash = ?').bind(id, tokenHash)
      ]);
      if (!added.meta.changes) return fail('This invitation has expired or has already been used.', 403);
      const latest = await find();
      if (!latest) return fail('Trip unavailable.', 404);
      return reply({ trip: JSON.parse(latest.document), revision: latest.revision });
    }
    if (!owner && (!['pull', 'push'].includes(action) || !await member())) return fail('Trip unavailable or access revoked.', 404);
    if (action === 'invite') {
      if (!token) return fail('An invite token is required.', 400);
      const tokenHash = await hash(token);
      const now = Date.now();
      await db.batch([
        db.prepare('DELETE FROM invitations WHERE trip_id = ? AND expires <= ?').bind(id, now),
        db.prepare('INSERT INTO invitations VALUES (?, ?, ?)').bind(id, tokenHash, now + 86400000)
      ]);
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
    if (action === 'push') {
      if (!revision) return fail('A revision is required.', 400);
      const updated = await db.prepare(
        'UPDATE trips SET document = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND (owner_hash = ? OR EXISTS (SELECT 1 FROM members WHERE trip_id = ? AND key_hash = ?))'
      ).bind(document, id, revision, keyHash, id, keyHash).run();
      if (updated.meta.changes) return reply({ revision: revision + 1 });
      if (!owner && !await member()) return fail('Trip unavailable or access revoked.', 404);
      const latest = await find();
      if (!latest) return fail('Trip unavailable.', 404);
      if (latest.document === document) return reply({ revision: latest.revision });
      return fail('Someone updated this trip. Choose which version to keep.', 409);
    }
    if (action === 'create' && document !== row.document) return fail('This trip already exists in the cloud.', 409);
    return reply({ trip: JSON.parse(row.document), revision: row.revision });
  } catch {
    return fail('Cloud storage is temporarily unavailable. Try again shortly.', 503);
  }
}
