import { deepEqual, equal, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { allocate, balances, converted, expenseShares, minorUnits, settlements, validateTrip, type Expense, type Trip } from '../lib/model.ts';
import { demoTrip } from '../lib/demo.ts';

test('minor units preserve decimal values and reject fractional yen', () => {
  equal(minorUnits('10.29'), 1029);
  equal(minorUnits('4.1'), 410);
  equal(minorUnits('420', 1), 420);
  throws(() => minorUnits('420.01', 1));
  throws(() => minorUnits('1.005'));
});

test('largest remainder conserves an indivisible cent', () => {
  deepEqual(allocate(1000, [1, 1, 1]), [334, 333, 333]);
  deepEqual(allocate(101, [3333, 3333, 3334]), [34, 33, 34]);
});

test('manual FX uses source and destination minor units and rounds half up', () => {
  const e = demoTrip().expenses[0];
  equal(converted({ ...e, currency: 'JPY', amount: 1000, rate: '0.010015' }, 'AUD'), 1002);
  equal(converted({ ...e, currency: 'AUD', amount: 101, rate: '100.50' }, 'JPY'), 102);
});

test('all four split methods conserve the original and converted amount', () => {
  const t = demoTrip();
  const e: Expense = { ...t.expenses[0], amount: 1001 };
  const shares = (values: number[]) => values.map((value, i) => ({ person: t.travellers[i].id, value }));
  deepEqual(expenseShares({ ...e, mode: 'Equal', shares: shares([1, 1]) }, 'AUD'), [501, 500]);
  deepEqual(expenseShares({ ...e, mode: 'Unequal', shares: shares([100, 901]) }, 'AUD'), [100, 901]);
  deepEqual(expenseShares({ ...e, mode: 'Percentage', shares: shares([2500, 7500]) }, 'AUD'), [250, 751]);
  deepEqual(expenseShares({ ...e, mode: 'Individual', shares: shares([1]) }, 'AUD'), [1001]);
  throws(() => expenseShares({ ...e, mode: 'Unequal', shares: shares([100, 900]) }, 'AUD'));
  throws(() => expenseShares({ ...e, mode: 'Percentage', shares: shares([5000, 4999]) }, 'AUD'));
});

test('settlements exploit zero-sum groups and recorded repayments clear balances', () => {
  const demo = demoTrip();
  const people = Array.from({ length: 5 }, (_, i) => ({ id: crypto.randomUUID(), name: 'Traveller ' + i }));
  const t: Trip = { ...demo, travellers: people, expenses: [], repayments: [
    { id: crypto.randomUUID(), from: people[0].id, to: people[2].id, amount: 800, date: demo.start },
    { id: crypto.randomUUID(), from: people[0].id, to: people[3].id, amount: 100, date: demo.start },
    { id: crypto.randomUUID(), from: people[1].id, to: people[3].id, amount: 500, date: demo.start },
    { id: crypto.randomUUID(), from: people[1].id, to: people[4].id, amount: 300, date: demo.start }
  ] };
  equal(settlements(t).length, 3);
  t.repayments.push(...settlements(t).map(payment => ({ ...payment, id: crypto.randomUUID(), date: demo.start })));
  deepEqual(Object.values(balances(t)), [0, 0, 0, 0, 0]);
  equal(settlements(t).length, 0);
});

test('trip validation checks references and dates', () => {
  const demo = demoTrip();
  deepEqual(validateTrip(demo), demo);
  throws(() => validateTrip({ ...demo, end: '2026-01-01' }));
  throws(() => validateTrip({ ...demo, travellers: demo.travellers.slice(1) }));
});
