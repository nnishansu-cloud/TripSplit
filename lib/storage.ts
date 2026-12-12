import { hashToken } from './account-crypto.ts';
import { parallelEach } from './backup-client.ts';
import type { PendingExpense, TripActivity } from './expense-sync';
import type { Expense, PackingItem, Trip } from './model';

export type Shared = { key: string; revision: number; role: 'owner' | 'member'; dirty: boolean; deleted?: boolean; pending?: PendingExpense[] };
export type Workspace = {
  trips: Trip[];
  selected: string;
  personal: Record<string, PackingItem[]>;
  shared: Record<string, Shared>;
  dark: boolean;
};
export const emptyWorkspace: Workspace = { trips: [], selected: '', personal: {}, shared: {}, dark: false };

async function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('tripsplit', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('workspace');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readWorkspace() {
  const db = await open();
  try {
    return await new Promise<Workspace | undefined>((resolve, reject) => {
      const request = db.transaction('workspace').objectStore('workspace').get('current');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function writeWorkspace(state: Workspace) {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('workspace', 'readwrite');
      transaction.objectStore('workspace').put(state, 'current');
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

export const accessKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');

export class SyncError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export type Invitation = { id: string; expires: number; label: string };

type ReceiptRef = { expense: string; digest: string };
type SyncResult = { trip?: Trip; revision: number; invitations?: Invitation[]; receiptRefs?: ReceiptRef[]; missing?: string[]; data?: string; activity?: TripActivity[] };
type SyncOptions = { trip?: Trip; revision?: number; token?: string; label?: string; expiresIn?: number; inviteId?: string; localTrip?: Trip };

async function requestSync(action: string, id: string, key: string, fields?: Record<string, unknown>): Promise<SyncResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch('/api/sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({ action, id, key, ...fields }), signal: controller.signal
    });
    const result = await response.json().catch(() => { throw new SyncError('Cloud sync returned an invalid response.', response.status); });
    if (!response.ok) throw new SyncError(result.error ?? 'Cloud sync failed.', response.status);
    return result;
  } finally { clearTimeout(timeout); }
}

export async function sync(action: string, id: string, key: string, options: SyncOptions = {}) {
  const { localTrip, trip, ...fields } = options;
  const known = new Map<string, string>();
  const refs: ReceiptRef[] = [];
  if (trip && (action === 'create' || action === 'push')) {
    await parallelEach(trip.expenses, async expense => {
      const digest = expense.receiptDigest ?? (expense.receipt ? await hashToken(expense.receipt) : undefined);
      if (!digest) return;
      refs.push({ expense: expense.id, digest });
      if (expense.receipt) known.set(digest, expense.receipt);
    });
    if (refs.length) {
      if (action === 'create') await requestSync('receipt-reserve', id, key);
      const digests = [...known.keys()];
      for (let i = 0; i < digests.length; i += 300) {
        const { missing } = await requestSync('receipt-need', id, key, { digests: digests.slice(i, i + 300) });
        await parallelEach(missing ?? [], digest => requestSync('receipt-put', id, key, { digest, data: known.get(digest) }).then(() => {}));
      }
    }
    const compact = { ...trip, expenses: trip.expenses.map(expense => ({ ...expense, receipt: undefined, receiptDigest: undefined })) };
    const result = await requestSync(action, id, key, { ...fields, trip: compact, receiptRefs: refs });
    // A successful create saved exactly this client document, including its receipts.
    if (action === 'create' && result.trip) result.trip = trip;
    return result;
  }
  const result = await requestSync(action, id, key, fields);
  if (result.trip && result.receiptRefs?.length) {
    const refsByExpense = new Map(result.receiptRefs.map(ref => [ref.expense, ref.digest]));
    const localById = new Map(localTrip?.expenses.map(expense => [expense.id, expense]));
    result.trip = { ...result.trip, expenses: await Promise.all(result.trip.expenses.map(async expense => {
      const digest = refsByExpense.get(expense.id);
      if (!digest) return expense;
      const local = localById.get(expense.id);
      const localDigest = local?.receiptDigest ?? (local?.receipt ? await hashToken(local.receipt) : undefined);
      return { ...expense, receiptDigest: digest, receipt: localDigest === digest ? local?.receipt : undefined };
    })) };
  }
  return result;
}

export async function syncExpense(id: string, key: string, entry: PendingExpense, expense?: Expense) {
  const digest = expense?.receiptDigest ?? (expense?.receipt ? await hashToken(expense.receipt) : undefined);
  if (digest && expense?.receipt) {
    const { missing } = await requestSync('receipt-need', id, key, { digests: [digest] });
    if (missing?.length) await requestSync('receipt-put', id, key, { digest, data: expense.receipt });
  }
  return requestSync('expense', id, key, {
    expenseId: entry.id, before: entry.before, digest,
    expense: expense ? { ...expense, receipt: undefined, receiptDigest: undefined } : undefined
  });
}

export async function loadSharedReceipt(id: string, key: string, digest: string) {
  const { data } = await requestSync('receipt-get', id, key, { digest });
  if (!data || await hashToken(data) !== digest) throw new SyncError('The shared receipt could not be verified.',503);
  return data;
}
