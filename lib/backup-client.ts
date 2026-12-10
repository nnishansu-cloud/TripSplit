import { hashToken } from './account-crypto.ts';
import { validateBackup } from './backup.ts';
import { MAX_OBJECT, MAX_RECORDS, type RecordRef } from './backup-records.ts';
import type { Workspace } from './storage';
import type { Trip, Expense } from './model';

export type BackupVersion = { revision: number; updated: number; legacy?: boolean };
export type BackupHead = { revision: number; updated?: number; versions: BackupVersion[]; bytes: number; limit: number };

export async function accountRequest<T>(action: string, data?: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/account', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ action, ...data })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Account service is unavailable.');
  return result as T;
}

export async function parallelEach<T>(items: T[], task: (item: T) => Promise<void>, lanes = 4) {
  let cursor = 0;
  let failure: unknown;
  await Promise.all(Array.from({ length: Math.min(items.length, lanes) }, async () => {
    while (!failure && cursor < items.length) {
      try { await task(items[cursor++]); }
      catch (error) { failure = error; }
    }
  }));
  if (failure) throw failure;
}

type TripRecord = Omit<Trip, 'expenses'> & { expenseIds: string[] };
export async function splitBackup(workspace: Workspace) {
  const { trips, ...settings } = workspace;
  const objects = new Map<string, string>();
  const refs: RecordRef[] = [];
  async function record(key: string, data: string) {
    if (new TextEncoder().encode(data).length > MAX_OBJECT) throw new Error('An individual backup record is too large.');
    const digest = await hashToken(data);
    refs.push({ key, digest });
    objects.set(digest, data);
  }
  await record('settings', JSON.stringify({ ...settings, tripIds: trips.map(trip => trip.id) }));
  for (const { expenses, ...trip } of trips) {
    await record('t:' + trip.id, JSON.stringify({ ...trip, expenseIds: expenses.map(expense => expense.id) }));
    await parallelEach(expenses, async ({ receipt, ...expense }) => {
      const key = trip.id + ':' + expense.id;
      await record('e:' + key, JSON.stringify(expense));
      if (receipt) await record('r:' + key, receipt);
    });
  }
  if (refs.length > MAX_RECORDS) throw new Error('The backup contains too many individual records.');
  return { objects, refs: refs.sort((a, b) => a.key.localeCompare(b.key)) };
}

export function assembleBackup(records: Map<string, string>): Workspace {
  function parse<T>(key: string): T {
    const value = records.get(key);
    if (value === undefined) throw new Error('A required recovery record is missing.');
    return JSON.parse(value);
  }
  const { tripIds, ...workspace } = parse<Omit<Workspace, 'trips'> & { tripIds: string[] }>('settings');
  const trips = tripIds.map(id => {
    const { expenseIds, ...trip } = parse<TripRecord>('t:' + id);
    const expenses = expenseIds.map(expenseId => {
      const key = id + ':' + expenseId;
      return { ...parse<Omit<Expense, 'receipt'>>('e:' + key), receipt: records.get('r:' + key) };
    });
    return { ...trip, expenses };
  });
  return validateBackup({ ...workspace, trips });
}

export const backupHead = (accountId: string) => accountRequest<BackupHead>('records-head', { accountId });

export async function recoverBackup(accountId: string, revision: number) {
  const manifest = await accountRequest<{ records?: RecordRef[]; workspace?: Workspace }>('records-version', { accountId, revision });
  if (manifest.workspace) return validateBackup(manifest.workspace);
  if (!manifest.records) throw new Error('There are no recovery records.');
  const refs = manifest.records;
  const byDigest = new Map<string, string>();
  await parallelEach([...new Set(refs.map(ref => ref.digest))], async digest => {
    const { data } = await accountRequest<{ data: string }>('records-get', { accountId, revision, digest });
    if (await hashToken(data) !== digest) throw new Error('A recovery record failed its integrity check.');
    byDigest.set(digest, data);
  });
  return assembleBackup(new Map(refs.map(({ key, digest }) => [key, byDigest.get(digest)!])));
}

export async function saveBackup(accountId: string, revision: number, workspace: Workspace) {
  const { refs, objects } = await splitBackup(workspace);
  const digests = [...objects.keys()];
  for (let i = 0; i < digests.length; i += 300) {
    const { missing } = await accountRequest<{ missing: string[] }>('records-need', { accountId, digests: digests.slice(i, i + 300) });
    await parallelEach(missing, digest => accountRequest('records-put', { accountId, digest, data: objects.get(digest) }).then(() => {}));
  }
  const payload = { accountId, revision, operation: crypto.randomUUID(), records: refs };
  const commit = () => accountRequest<{ revision: number }>('records-commit', payload);
  let committed;
  try { committed = await commit(); }
  catch (error) {
    if (!(error instanceof TypeError)) throw error;
    // Retry an ambiguous network failure with the same operation ID.
    committed = await commit();
  }
  const head = await backupHead(accountId);
  if (head.revision !== committed.revision) throw new Error('Another device saved a newer backup. Restore it before saving again.');
  return head;
}
