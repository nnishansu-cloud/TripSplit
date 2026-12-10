import { expect, test } from '@playwright/test';
import { demoTrip } from '../lib/demo';
import { accessKey } from '../lib/storage';
import { hashToken } from '../lib/account-crypto';
import { parallelEach } from '../lib/backup-client';

test('large shared trip commits 320 private receipts and repairs an interrupted upload', async ({ page, request }) => {
  test.skip(!process.env.TRIPSPLIT_STRESS, 'Run with isolated local D1 and TRIPSPLIT_STRESS=1.');
  test.setTimeout(120000);
  await page.goto('/');
  const sample = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 150;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 320, 150);
    ctx.fillStyle = 'black'; ctx.font = '24px sans-serif'; ctx.fillText('Receipt AUD 12.00', 15, 55);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  const owner = accessKey();
  const member = accessKey();
  const token = accessKey();
  const trip = demoTrip();
  const baseExpense = trip.expenses[0];
  trip.expenses = Array.from({ length: 320 }, (_, i) => ({ ...baseExpense, id: crypto.randomUUID(), title: 'Receipt ' + i, amount: 1200 }));
  const data = await Promise.all(trip.expenses.map(async (expense, i) => {
    const image = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from(sample,'base64'), Buffer.alloc(50_000), Buffer.from(String(i))]).toString('base64');
    return { expense: expense.id, digest: await hashToken(image), image };
  }));
  const receiptRefs = data.map(({ expense, digest }) => ({ expense, digest }));
  const call = (action: string, key = owner, fields: object = {}) =>
    request.post('/api/sync', { data: { action, key, id: trip.id, ...fields } });
  expect((await call('receipt-reserve')).status()).toBe(200);
  expect((await call('create', owner, { trip, receiptRefs })).status()).toBe(409);
  expect((await call('pull')).status()).toBe(404);
  await parallelEach(data, async ({ digest, image }) => {
    expect((await call('receipt-put', owner, { digest, data: image })).status()).toBe(200);
  }, 6);
  expect((await call('receipt-get', owner, { digest: data[0].digest })).status()).toBe(404);
  const needed = await call('receipt-need', owner, { digests: data.slice(0,300).map(r => r.digest) });
  expect(await needed.json()).toEqual({ missing: [] });
  expect((await call('create', owner, { trip, receiptRefs })).status()).toBe(200);
  try {
    expect((await call('create', owner, { trip, receiptRefs })).status()).toBe(200);
    expect((await call('receipt-get', member, { digest: data[0].digest })).status()).toBe(404);
    expect((await call('invite', owner, { token })).status()).toBe(200);
    const joined = await call('join', member, { token });
    expect((await joined.json()).receiptRefs).toHaveLength(320);
    const readable = await call('receipt-get', member, { digest: data[0].digest });
    expect(await readable.json()).toEqual({ data: data[0].image });
    const newest = { ...trip, title: 'Bulk expenses updated' };
    expect((await call('push', member, { trip: newest, revision: 1, receiptRefs })).status()).toBe(200);
    expect((await call('push', owner, { trip, revision: 1, receiptRefs: [] })).status()).toBe(409);
    const pull = await (await call('pull')).json();
    expect(pull.receiptRefs).toHaveLength(320);
    expect(pull.trip.expenses).toHaveLength(320);
    expect(pull.trip.expenses[0]).not.toHaveProperty('receipt');
    expect((await call('revoke')).status()).toBe(200);
    expect((await call('receipt-get', member, { digest: data[0].digest })).status()).toBe(404);
  } finally { await call('delete'); }
});
