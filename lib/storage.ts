import type { PackingItem, Trip } from './model';

export type Shared = { key: string; revision: number; role: 'owner' | 'member'; dirty: boolean; deleted?: boolean };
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

export async function sync(action: string, id: string, key: string, options: { trip?: Trip; revision?: number; token?: string; label?: string; expiresIn?: number; inviteId?: string } = {}) {
  const response = await fetch('/api/sync', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ action, id, key, ...options })
  });
  const result = await response.json();
  if (!response.ok) throw new SyncError(result.error ?? 'Cloud sync failed.', response.status);
  return result as { trip: Trip; revision: number; invitations?: Invitation[] };
}
