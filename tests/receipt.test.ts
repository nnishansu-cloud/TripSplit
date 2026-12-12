import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { extractReceipt } from '../lib/receipt-parser.ts';
import { billTotal, type ReceiptBill } from '../lib/bill.ts';
import { balances, expenseShares, itemisedShares, settlements } from '../lib/model.ts';
import { demoTrip } from '../lib/demo.ts';
import { receiptFixtures } from './receipt-fixtures.ts';

for (const fixture of receiptFixtures) test(`parses ${fixture.kind} receipt`, () => {
  const { fields, uncertain } = extractReceipt(fixture.lines.join('\n'), 'AUD', 93);
  for (const key of ['merchant', 'date', 'currency', 'subtotal', 'tax', 'total'] as const) assert.equal(fields[key], fixture[key], key);
  assert.deepEqual(fields.items.map(({ label, quantity, amount }) => ({ label, quantity, amount })), fixture.items);
  assert.ok(!uncertain.includes('total'));
  assert.equal(fields.taxIncluded, ['restaurant', 'grocery', 'shopping'].includes(fixture.kind));
});

test('uncertainty flags missing fields, low confidence, ambiguous dates and incorrect totals', () => {
  const report = extractReceipt('C4FE\n02/03/2026\nBurger 12.00\nTOTAL 23.00', 'AUD', 54);
  for (const field of ['merchant','date','currency','total','items','tax']) assert.ok(report.uncertain.includes(field));
});

test('itemised tax, credits, service and tip reconcile to the cent in balances, settlements and backups', async () => {
  const trip = demoTrip();
  const [a,b,c] = trip.travellers.map(person => person.id);
  const bill: ReceiptBill = { tax: 150, taxIncluded: false, discount: 97, service: 77, tip: 123, items: [
    { label: 'Starter', quantity: 1, unitPrice: 1001, amount: 1001, method: 'Equal', shares: [{ person: a, value: 1 }, { person: b, value: 1 }] },
    { label: 'Main', quantity: 1, unitPrice: 2000, amount: 2000, method: 'Percentage', shares: [{ person: b, value: 3500 }, { person: c, value: 6500 }] },
    { label: 'Tea', quantity: 1, unitPrice: 400, amount: 400, method: 'Custom', shares: [{ person: a, value: 102 }, { person: c, value: 298 }] }
  ] };
  const price = billTotal(bill);
  const shares = itemisedShares(bill, price, trip.travellers.map(p => p.id));
  assert.deepEqual(shares.map(s => s.value), [648, 1289, 1717]);
  const expense = { ...trip.expenses[0], currency: 'AUD' as const, payer: a, amount: price, shares, bill, mode: 'Unequal' as const };
  trip.expenses = [expense];
  assert.equal(expenseShares(expense, 'AUD').reduce((sum, amount) => sum + amount, 0), price);
  assert.equal(Object.values(balances(trip)).reduce((sum, amount) => sum + amount, 0), 0);
  assert.equal(settlements(trip).reduce((sum, payment) => sum + payment.amount, 0), price - shares[0].value);
  assert.throws(() => itemisedShares(bill, price + 1, [a,b,c]), /add up/);
  const { assembleBackup, splitBackup } = await import('../lib/backup-client.ts');
  const { emptyWorkspace } = await import('../lib/storage.ts');
  const encoded = await splitBackup({ ...emptyWorkspace, trips: [trip], selected: trip.id });
  const restored = assembleBackup(new Map(encoded.refs.map(ref => [ref.key, encoded.objects.get(ref.digest)!])));
  assert.deepEqual(restored.trips[0].expenses[0].bill, bill);
  assert.deepEqual(balances(restored.trips[0]), balances(trip));
});

test('rejects duplicate assignees, underallocated items and invalid people', () => {
  const trip = demoTrip();
  const [a,b] = trip.travellers.map(p => p.id);
  const bill: ReceiptBill = { tax: 9, taxIncluded: true, discount: 0, service: 0, tip: 0, items: [
    { label: 'Shared snack', amount: 99, unitPrice: 99, quantity: 1, method: 'Percentage', shares: [{ person: a, value: 5000 }, { person: b, value: 4000 }] }
  ] };
  assert.throws(() => itemisedShares(bill, 99, [a,b]), /100%/);
  bill.items[0].shares[1].person = a;
  assert.throws(() => itemisedShares(bill, 99, [a,b]), /valid travellers/);
});
