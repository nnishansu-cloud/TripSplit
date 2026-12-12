import assert from 'node:assert/strict';
import test from 'node:test';
import { demoTrip } from '../lib/demo.ts';
import { hashToken } from '../lib/account-crypto.ts';
import { applyExpense, expenseVersion, overlayExpenses } from '../lib/expense-sync.ts';

test('receipt attachment bytes and the authorised digest describe the same expense version', async () => {
  const sample = demoTrip().expenses[0];
  const receipt = 'data:image/jpeg;base64,/9j/AAAA';
  const digest = await hashToken(receipt);
  assert.equal(await expenseVersion({ ...sample, receipt }), await expenseVersion({ ...sample, receiptDigest: digest }));
  assert.equal(await expenseVersion(sample, digest), await expenseVersion({ ...sample, receipt }));
  assert.notEqual(await expenseVersion(sample), await expenseVersion({ ...sample, receipt }));
  assert.notEqual(await expenseVersion(sample), await expenseVersion({ ...sample, amount: sample.amount + 1 }));
});

test('projecting offline drafts keeps disjoint remote adds, edits and deletes', async () => {
  const trip = demoTrip();
  const [a,b,c,d] = trip.expenses;
  const local = applyExpense(applyExpense(trip, a.id, { ...a, title: 'Local revision' }), b.id);
  const remote = applyExpense(applyExpense(applyExpense(trip, c.id, { ...c, title: 'Member revision' }), d.id),
    crypto.randomUUID(), { ...d, id: crypto.randomUUID(), title: 'Member add' });
  const result = overlayExpenses(remote, local, [
    { id: a.id, before: await expenseVersion(a), change: crypto.randomUUID() },
    { id: b.id, before: await expenseVersion(b), change: crypto.randomUUID() }
  ]);
  assert.deepEqual(result.expenses.map(expense => expense.title), ['Member add', 'Local revision', 'Member revision']);
});
