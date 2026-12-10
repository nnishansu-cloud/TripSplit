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
