import { hashToken } from './account-crypto.ts';
import type { Expense, Trip } from './model.ts';

export type PendingExpense = { id: string; before: string | null; change: string };
export type TripActivity = { revision: number; actor: string; title: string; amount: number; currency: Expense['currency']; receipt: boolean };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, entry]) => [key, canonical(entry)]));
  }
  return value;
}

export async function expenseVersion(expense?: Expense, linked?: string) {
  if (!expense) return null;
  const { receipt, receiptDigest, ...record } = expense;
  const image = linked ?? receiptDigest ?? (receipt ? await hashToken(receipt) : undefined);
  return hashToken(JSON.stringify(canonical({ ...record, image })));
}

export function applyExpense(trip: Trip, id: string, value?: Expense): Trip {
  const exists = trip.expenses.some(expense => expense.id === id);
  const expenses = exists
    ? trip.expenses.flatMap(expense => expense.id === id ? value ? [value] : [] : [expense])
    : value ? [value, ...trip.expenses] : trip.expenses;
  return { ...trip, expenses };
}

export function overlayExpenses(remote: Trip, local: Trip, pending: PendingExpense[]) {
  const changed = new Set(pending.map(entry => entry.id));
  const remoteIds = new Set(remote.expenses.map(expense => expense.id));
  const localById = new Map(local.expenses.map(expense => [expense.id, expense]));
  return { ...remote, expenses: [
    ...local.expenses.filter(expense => changed.has(expense.id) && !remoteIds.has(expense.id)),
    ...remote.expenses.flatMap(expense => {
      if (!changed.has(expense.id)) return [expense];
      const localEdit = localById.get(expense.id);
      return localEdit ? [localEdit] : [];
    })
  ] };
}
