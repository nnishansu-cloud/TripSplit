import { z } from 'zod';
import { billTotal, receiptBillSchema, type ReceiptBill } from './bill.ts';

export const currencies = ['AUD', 'USD', 'EUR', 'GBP', 'NZD', 'CAD', 'JPY', 'IDR', 'SGD', 'THB', 'INR', 'CHF', 'KRW', 'MXN', 'AED', 'CNY', 'HKD', 'VND'] as const;
export const categories = ['Accommodation', 'Food & Drink', 'Transport', 'Activities', 'Shopping', 'Other'] as const;
export const modes = ['Equal', 'Unequal', 'Percentage', 'Individual'] as const;
const id = z.string().uuid();
const name = z.string().trim().min(1).max(90);
const date = z.iso.date();
const maxMinor = 999_999_999;
export const maxRepayment = maxMinor * 500;
const minor = z.number().int().min(0).max(maxMinor);
export const tripSchema = z.object({
  id, title: name, destination: name, start: date, end: date,
  currency: z.enum(currencies), budget: minor, demo: z.boolean().optional(),
  travellers: z.array(z.object({ id, name })).min(1).max(30),
  expenses: z.array(z.object({
    id, title: name, date, category: z.enum(categories), payer: id,
    amount: minor.positive(), currency: z.enum(currencies),
    rate: z.string().regex(/^\d{1,7}(\.\d{1,8})?$/),
    mode: z.enum(modes),
    shares: z.array(z.object({ person: id, value: minor })).min(1).max(30),
    bill: receiptBillSchema.optional(),
    receiptDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    receipt: z.string().max(340_000).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/).optional()
  })).max(500),
  repayments: z.array(z.object({ id, from: id, to: id, amount: z.number().int().positive().max(maxRepayment), date })).max(500),
  itinerary: z.array(z.object({ id, title: name, date, time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), note: z.string().max(400) })).max(250),
  packing: z.array(z.object({ id, title: name, done: z.boolean() })).max(250)
});
export type Trip = z.infer<typeof tripSchema>;
export type Expense = Trip['expenses'][number];
export type PackingItem = Trip['packing'][number];
export type Currency = Trip['currency'];

export function scale(currency: Currency) {
  return ['JPY', 'KRW', 'VND'].includes(currency) ? 1 : 100;
}

export function minorUnits(value: string, unit = 100, maximum = maxMinor) {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match || (unit === 1 && match[2])) throw new Error('Enter a valid amount for this currency.');
  const amount = Number(match[1]) * unit + Number((match[2] ?? '').padEnd(2, '0'));
  if (amount > maximum) throw new Error('This amount is too large.');
  return amount;
}

export function converted(expense: Expense, base: Currency) {
  if (expense.currency === base) return expense.amount;
  const [whole, fraction = ''] = expense.rate.split('.');
  const divisor = 10n ** BigInt(fraction.length) * BigInt(scale(expense.currency));
  const numerator = BigInt(whole + fraction) * BigInt(expense.amount) * BigInt(scale(base));
  const result = Number((numerator + divisor / 2n) / divisor);
  if (result < 1 || result > maxMinor) throw new Error('The exchange rate produces an amount outside the supported range.');
  return result;
}

export function allocate(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum || weights.some(weight => !Number.isSafeInteger(weight) || weight < 0)) throw new Error('Enter a positive split.');
  const portions = weights.map((weight, index) => {
    const product = BigInt(total) * BigInt(weight);
    return { index, amount: Number(product / BigInt(sum)), remainder: product % BigInt(sum) };
  });
  const remaining = total - portions.reduce((acc, p) => acc + p.amount, 0);
  const ranked = [...portions].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const portion of ranked.slice(0, remaining)) portion.amount++;
  return portions.map(p => p.amount);
}

export function itemisedShares(bill: ReceiptBill, final: number, travellers: string[]) {
  if (billTotal(bill) !== final || final < 1) {
    throw new Error('Items and adjustments must add up to the receipt total. Check whether tax is included.');
  }
  const totals = new Map(travellers.map(person => [person, 0]));
  for (const item of bill.items) {
    if (new Set(item.shares.map(s => s.person)).size !== item.shares.length || item.shares.some(s => !totals.has(s.person))) {
      throw new Error('Choose valid travellers for each item.');
    }
    const weights = item.shares.map(share => item.method === 'Equal' ? 1 : share.value);
    const sum = weights.reduce((total, weight) => total + weight, 0);
    if (item.method === 'Percentage' && sum !== 10000) throw new Error('Each percentage item must add to 100%.');
    if (item.method === 'Custom' && sum !== item.amount) throw new Error('Custom shares must add to their item total.');
    const pieces = allocate(item.amount, weights);
    item.shares.forEach((share, index) => totals.set(share.person, totals.get(share.person)! + pieces[index]));
  }
  // Apply bill-wide charges and discounts in proportion to the assigned item costs.
  const active = travellers.filter(person => totals.get(person)! > 0);
  const adjusted = allocate(final, active.map(person => totals.get(person)!));
  return active.map((person, index) => ({ person, value: adjusted[index] }));
}

export function expenseShares(expense: Expense, base: Currency) {
  const weights = expense.shares.map(share => share.value);
  const sum = weights.reduce((a, b) => a + b, 0);
  const total = converted(expense, base);
  switch (expense.mode) {
    case 'Equal': return allocate(total, weights.map(() => 1));
    case 'Unequal':
      if (sum !== expense.amount) throw new Error('Split amounts must add up to the expense.');
      return allocate(total, weights);
    case 'Percentage':
      if (sum !== 10000) throw new Error('Percentages must add up to 100%.');
      return allocate(total, weights);
    case 'Individual':
      if (weights.length !== 1) throw new Error('Select one traveller for an individual expense.');
      return [total];
  }
}

export function validateTrip(input: unknown): Trip {
  const result = tripSchema.safeParse(input);
  if (!result.success) throw new Error('Check required fields, dates, amounts and record limits.');
  const trip = result.data;
  if (trip.end < trip.start) throw new Error('The end date must follow the start date.');
  for (const collection of [trip.travellers, trip.expenses, trip.repayments, trip.itinerary, trip.packing]) {
    if (new Set(collection.map(item => item.id)).size !== collection.length) throw new Error('Duplicate records are not supported.');
  }
  const people = new Set(trip.travellers.map(person => person.id));
  for (const expense of trip.expenses) {
    if (!people.has(expense.payer) || expense.shares.some(share => !people.has(share.person)) ||
      new Set(expense.shares.map(share => share.person)).size !== expense.shares.length) throw new Error('Choose valid travellers.');
    if (expense.bill) {
      const calculated = itemisedShares(expense.bill, expense.amount, trip.travellers.map(p => p.id));
      if (expense.mode !== 'Unequal' || calculated.length !== expense.shares.length ||
          calculated.some(expected => !expense.shares.some(actual => actual.person === expected.person && actual.value === expected.value))) {
        throw new Error('Itemised shares do not match the expense.');
      }
    }
    expenseShares(expense, trip.currency);
  }
  for (const payment of trip.repayments) {
    if (!people.has(payment.from) || !people.has(payment.to) || payment.from === payment.to) throw new Error('Choose two different travellers.');
  }
  return trip;
}

export function balances(trip: Trip) {
  const result = Object.fromEntries(trip.travellers.map(p => [p.id, 0]));
  for (const expense of trip.expenses) {
    result[expense.payer] += converted(expense, trip.currency);
    const amounts = expenseShares(expense, trip.currency);
    expense.shares.forEach((share, index) => { result[share.person] -= amounts[index]; });
  }
  for (const payment of trip.repayments) {
    result[payment.from] += payment.amount;
    result[payment.to] -= payment.amount;
  }
  return result;
}

export function settlements(trip: Trip) {
  const people = Object.entries(balances(trip)).filter(([, value]) => value !== 0);
  type Payment = Pick<Trip['repayments'][number], 'from' | 'to' | 'amount'>;
  function greedy(entries: typeof people): Payment[] {
    const debt = entries.filter(([, n]) => n < 0).map(([id, n]) => ({ id, amount: -n })).sort((a, b) => b.amount - a.amount);
    const credit = entries.filter(([, n]) => n > 0).map(([id, amount]) => ({ id, amount })).sort((a, b) => b.amount - a.amount);
    const payments: Payment[] = [];
    let i = 0;
    let j = 0;
    while (i < debt.length && j < credit.length) {
      const amount = Math.min(debt[i].amount, credit[j].amount);
      payments.push({ from: debt[i].id, to: credit[j].id, amount });
      if (!(debt[i].amount -= amount)) i++;
      if (!(credit[j].amount -= amount)) j++;
    }
    return payments;
  }
  // A partition into the most zero-sum groups gives the fewest transfers.
  if (people.length > 12 || !people.length) return greedy(people);
  const full = (1 << people.length) - 1;
  const memo = new Map<number, number[]>();
  const sums = Array.from({ length: full + 1 }, (_, mask) =>
    people.reduce((sum, [, value], index) => sum + ((mask & (1 << index)) ? value : 0), 0));
  function partition(mask: number): number[] {
    if (!mask) return [];
    const saved = memo.get(mask);
    if (saved) return saved;
    let best = [mask];
    for (let group = (mask - 1) & mask; group; group = (group - 1) & mask) {
      if (!(group & (mask & -mask)) || sums[group]) continue;
      const tail = partition(mask ^ group);
      if (tail.length + 1 > best.length) best = [group, ...tail];
    }
    memo.set(mask, best);
    return best;
  }
  return partition(full).flatMap(mask => greedy(people.filter((_, i) => mask & (1 << i))));
}

export const money = (amount: number, currency: Currency) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(amount / scale(currency));
export const today = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
export const shortDate = (value: string, options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Intl.DateTimeFormat('en-AU', { ...options, timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z'));
