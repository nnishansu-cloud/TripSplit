import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBackup, randomToken, sealBackup } from '../lib/account-crypto.ts';
import { mergeBackup, validateBackup } from '../lib/backup.ts';
import { demoTrip } from '../lib/demo.ts';
import { emptyWorkspace } from '../lib/storage.ts';

test('authenticated encryption binds account and revision and hides group keys', async () => {
  const secret = randomToken();
  const access = randomToken();
  const data = JSON.stringify({ access });
  const ciphertext = await sealBackup(secret, 'a', 3, data);
  assert.ok(!ciphertext.includes(access));
  assert.notEqual(await sealBackup(secret, 'a', 3, data), ciphertext);
  assert.equal(await openBackup(secret, 'a', 3, ciphertext), data);
  await assert.rejects(openBackup(secret, 'b', 3, ciphertext));
  await assert.rejects(openBackup(secret, 'a', 2, ciphertext));
  await assert.rejects(openBackup(randomToken(), 'a', 3, ciphertext));
  const [iv, encoded] = ciphertext.split('.');
  await assert.rejects(openBackup(secret, 'a', 3, iv + '.' + (encoded.startsWith('A') ? 'B' : 'A') + encoded.slice(1)));
});

test('restoring trips preserves local edits, access removals and packing data', () => {
  const trip = demoTrip();
  const other = demoTrip();
  const removed = demoTrip();
  const share = { key: randomToken(), revision: 1, role: 'owner' as const, dirty: false };
  const snapshot = { ...emptyWorkspace, trips: [trip, other, removed], shared: { [other.id]: share } };
  const local = { ...emptyWorkspace, trips: [{ ...trip, title: 'Local edit' }],
    shared: { [removed.id]: { ...share, deleted: true } }, selected: trip.id };
  const merged = mergeBackup(local, validateBackup(snapshot));
  assert.deepEqual(merged.trips.map(item => item.title), ['Local edit', other.title]);
  assert.equal(merged.selected, trip.id);
  assert.equal(merged.shared[other.id].key, share.key);
  assert.throws(() => validateBackup({ ...snapshot, trips: [trip, trip] }));
});

test('incremental backups round-trip 320 expenses and receipts without duplicating images', async () => {
  const { assembleBackup, splitBackup } = await import('../lib/backup-client.ts');
  const trip = demoTrip();
  const receipt = 'data:image/jpeg;base64,' + 'A'.repeat(80_000);
  trip.expenses = Array.from({ length: 320 }, (_, i) => ({
    ...trip.expenses[0], id: crypto.randomUUID(), title: 'Expense ' + i, receipt
  }));
  const original = { ...emptyWorkspace, selected: trip.id, trips: [trip] };
  assert.ok(JSON.stringify(original).length > 24_000_000);
  const { refs, objects } = await splitBackup(original);
  assert.equal(refs.length, 642);
  assert.equal(objects.size, 323);
  const changed = structuredClone(original);
  changed.trips[0].expenses[0].title = 'Corrected title';
  const next = await splitBackup(changed);
  assert.equal([...next.objects.keys()].filter(digest => !objects.has(digest)).length, 1);
  assert.deepEqual(assembleBackup(new Map(refs.map(ref => [ref.key, objects.get(ref.digest)!]))), original);
  const missing = new Map(refs.map(ref => [ref.key, objects.get(ref.digest)!]));
  missing.delete('settings');
  assert.throws(() => assembleBackup(missing));
});
