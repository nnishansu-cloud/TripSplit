'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight, CalendarDays, Check, ChevronDown, ClipboardList, Cloud, CloudOff, Download, HandCoins,
  LayoutDashboard, MapPin, MessageCircle, Moon, Plane, Plus, ReceiptText, ScanLine, Settings, Sun, Trash2, Users, X
} from 'lucide-react';
import { AccountPanel } from './account';
import { ReceiptScanner } from './receipt-scanner';
import { mergeBackup } from '../lib/backup';
import { applyExpense, expenseVersion, overlayExpenses, type PendingExpense } from '../lib/expense-sync';
import { demoTrip } from '../lib/demo';
import { balances, converted, maxRepayment, minorUnits, money, scale, settlements, shortDate, today, validateTrip, type Expense, type PackingItem, type Trip } from '../lib/model';
import { accessKey, emptyWorkspace, loadSharedReceipt, readWorkspace, sync, syncExpense, SyncError, writeWorkspace, type Invitation, type Workspace } from '../lib/storage';
import { Avatar, Empty, ExpenseList, initials, NoTrip, Overview, personName } from './dashboard';
import { ExpenseForm, Field, Form, Modal, TripForm, value } from './forms';

const navigation = [
  ['Overview', LayoutDashboard], ['Expenses', ReceiptText], ['Settle up', HandCoins],
  ['Itinerary', CalendarDays], ['Packing', ClipboardList]
] as const;
type Tab = typeof navigation[number][0];
type SyncIssue = { message: string; conflicts?: string[] };
type Dialog =
  | { kind: 'trip'; editing?: boolean }
  | { kind: 'expense' | 'scanner'; expense?: Expense }
  | { kind: 'traveller'; traveller?: Trip['travellers'][number] }
  | { kind: 'activity'; activity?: Trip['itinerary'][number] }
  | { kind: 'repayment'; payment?: Pick<Trip['repayments'][number], 'from' | 'to' | 'amount'> }
  | { kind: 'people' | 'invite' | 'settings' }
  | { kind: 'join'; id: string; token: string; key: string };

function exportExpenses(trip: Trip) {
  const quote = (field: string | number) => {
    let text = String(field);
    if (typeof field === 'string' && /^[\s]*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const rows = [
    ['Date', 'Expense', 'Category', 'Paid by', 'Original minor units', 'Currency', 'Exchange rate', 'Trip minor units', 'Trip currency', 'Split method'],
    ...trip.expenses.map(e => [e.date, e.title, e.category, personName(trip, e.payer), e.amount, e.currency, e.rate, converted(e, trip.currency), trip.currency, e.mode])
  ].map(row => row.map(quote).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', rows], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'tripsplit-expenses.csv';
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function TripSplit() {
  const [workspace, setWorkspace] = useState<Workspace>(emptyWorkspace);
  const [ready, setReady] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [tab, setTab] = useState<Tab>('Overview');
  const [dialog, setDialog] = useState<Dialog>();
  const [tripMenu, setTripMenu] = useState(false);
  const [message, setMessage] = useState('');
  const [storageError, setStorageError] = useState('');
  const [personal, setPersonal] = useState(false);
  const [inviteLink, setInviteLink] = useState('');
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [copyStatus, setCopyStatus] = useState('');
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState<string>();
  const [issues, setIssues] = useState<Record<string, SyncIssue | undefined>>({});
  const issueRef = useRef<Record<string, SyncIssue | undefined>>({});
  const lastEvent = useRef(0);
  const current = useRef(workspace);
  const writing = useRef<Promise<void>>(Promise.resolve());
  const locked = useRef(false);
  const close = () => setDialog(undefined);

  const update = useCallback((change: (state: Workspace) => Workspace) => {
    const next = change(current.current);
    if (next === current.current) return;
    current.current = next;
    setWorkspace(next);
    writing.current = writing.current.catch(() => {}).then(() => writeWorkspace(next));
    void writing.current.then(() => setStorageError(''), () => setStorageError('Could not save to this device. Check available storage before closing TripSplit.'));
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function initialize() {
      try {
        const saved = await readWorkspace();
        if (cancelled) return;
        update(() => saved ?? emptyWorkspace);
      } catch {
        if (!cancelled) setStorageError('Device storage is unavailable. Changes may not survive a reload.');
      }
      if (cancelled) return;
      const params = new URLSearchParams(location.hash.slice(1));
      const id = params.get('trip');
      const token = params.get('invite');
      if (id && token && /^[a-f0-9-]{36}$/i.test(id) && /^[a-f0-9]{64}$/.test(token)) {
        let key = accessKey();
        try {
          const stored = JSON.parse(sessionStorage.getItem('tripsplit-invite') ?? 'null');
          if (stored?.id === id && stored?.token === token && /^[a-f0-9]{64}$/.test(stored.key)) key = stored.key;
          sessionStorage.setItem('tripsplit-invite', JSON.stringify({ id, token, key }));
        } catch { /* Joining still works if the browser disables session storage. */ }
        setDialog({ kind: 'join', id, token, key });
      }
      setWelcome(!current.current.trips.length && !token);
      setReady(true);
    }
    void initialize();
    if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      void navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    return () => { cancelled = true; };
  }, [update]);

  useEffect(() => {
    const connection = () => setOnline(navigator.onLine);
    connection();
    window.addEventListener('online', connection);
    window.addEventListener('offline', connection);
    return () => { window.removeEventListener('online', connection); window.removeEventListener('offline', connection); };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', workspace.dark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', workspace.dark ? '#191429' : '#f8f7fc');
  }, [workspace.dark]);

  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(() => setMessage(''), 7500);
    return () => window.clearTimeout(timeout);
  }, [message]);

  const reportIssue = useCallback((id: string, issue?: SyncIssue) => {
    const previous = issueRef.current[id];
    if (previous?.message === issue?.message && (previous?.conflicts ?? []).join() === (issue?.conflicts ?? []).join()) return;
    issueRef.current = { ...issueRef.current, [id]: issue };
    setIssues(issueRef.current);
  }, []);

  const reconcile = useCallback(async (id: string, resolution?: 'cloud' | 'device' | 'check') => {
    if (!navigator.onLine) {
      if (resolution) throw new Error('Reconnect to sync this trip.');
      return;
    }
    if (locked.current) {
      if (resolution) throw new Error('Sync is already in progress. Try again in a moment.');
      return;
    }
    const state = current.current;
    const share = state.shared[id];
    const trip = state.trips.find(item => item.id === id);
    if (!share) return;
    locked.current = true;
    const pendingConflict = issueRef.current[id]?.conflicts ?? [];
    if (share.dirty || share.pending?.some(entry => !pendingConflict.includes(entry.id)) || share.deleted || resolution) setSyncing(id);
    try {
      if (share.deleted) {
        await sync('delete', id, share.key);
        update(latest => {
          const shared = { ...latest.shared };
          delete shared[id];
          return { ...latest, shared };
        });
        reportIssue(id);
        return;
      }
      if (!trip) return;
      const pull = (force = false) => sync('pull', id, share.key, { revision: force ? undefined : share.revision || undefined, localTrip: trip });
      const full = share.dirty || !share.revision;
      let origin = trip;
      let committedRevision = share.revision;
      let confirmedFull = false;
      const conflicts: string[] = [];
      const discardAfterPull: PendingExpense[] = [];

      const acknowledge = (entry: PendingExpense, before: string | null) => {
        update(latest => {
          const access = latest.shared[id];
          if (access?.key !== share.key || !access.pending?.some(item => item.id === entry.id)) return latest;
          const pending = access.pending.flatMap(item => item.id !== entry.id ? [item]
            : item.change === entry.change ? [] : [{ ...item, before }]);
          return { ...latest, shared: { ...latest.shared, [id]: { ...access, pending } } };
        });
      };
      // Disk first: a crash or reload cannot lose the intent of an outgoing write.
      if (full || share.pending?.length) await writing.current;
      if (full && resolution !== 'cloud') {
        const result = !share.revision ? await sync('create', id, share.key, { trip })
          : await sync('push', id, share.key, { trip, revision: resolution === 'device' ? (await pull(true)).revision : share.revision });
        committedRevision = result.revision;
        confirmedFull = true;
        for (const entry of share.pending ?? []) {
          acknowledge(entry, await expenseVersion(trip.expenses.find(expense => expense.id === entry.id)));
        }
        update(latest => {
          const access = latest.shared[id];
          if (access?.key !== share.key || access.deleted) return latest;
          const changed = latest.trips.find(item => item.id === id) !== trip;
          return { ...latest, shared: { ...latest.shared, [id]: { ...access, revision: committedRevision, dirty: changed && access.dirty } } };
        });
      } else if (!full && share.pending?.length) {
        if (resolution === 'device') {
          const shared = (await pull(true)).trip;
          if (!shared) throw new Error('The shared copy is unavailable.');
          origin = validateTrip(shared);
        }
        for (const entry of share.pending) {
          if (pendingConflict.includes(entry.id) && resolution === 'cloud') {
            discardAfterPull.push(entry);
            continue;
          }
          if (pendingConflict.includes(entry.id) && !resolution) { conflicts.push(entry.id); continue; }
          const desired = trip.expenses.find(expense => expense.id === entry.id);
          const outgoing = resolution === 'device' && pendingConflict.includes(entry.id)
            ? { ...entry, before: await expenseVersion(origin.expenses.find(expense => expense.id === entry.id)) } : entry;
          try {
            await syncExpense(id, share.key, outgoing, desired);
            acknowledge(entry, await expenseVersion(desired));
          } catch (error) {
            if (error instanceof SyncError && error.status === 409) { conflicts.push(entry.id); continue; }
            throw error;
          }
        }
      }
      const result = await pull(resolution === 'cloud' || confirmedFull);
      const downloaded = result.trip ? validateTrip(result.trip) : undefined;
      if (downloaded) {
        for (const entry of discardAfterPull) acknowledge(entry, await expenseVersion(downloaded.expenses.find(expense => expense.id === entry.id)));
        lastEvent.current = Date.now();
        update(latest => {
          const access = latest.shared[id];
          const local = latest.trips.find(item => item.id === id);
          if (access?.key !== share.key || access.deleted || !local) return latest;
          const discard = resolution === 'cloud' && full && local === trip;
          // Don't rebase unrelated whole-trip edits behind a member's back.
          if (access.dirty && !discard) return latest;
          const pending = discard ? [] : access.pending ?? [];
          // A local draft may refer to a traveller removed on another device. Keep that draft
          // recoverable without letting an invalid projection break the expense and balance views.
          let hydrated: Trip;
          try { hydrated = pending.length ? validateTrip(overlayExpenses(downloaded, local, pending)) : downloaded; }
          catch { return latest; }
          return { ...latest, trips: latest.trips.map(item => item.id === id ? hydrated : item),
            shared: { ...latest.shared, [id]: { ...access, revision: result.revision, pending, dirty: false } } };
        });
        const activity = result.activity?.[0];
        if (activity && !resolution) {
          const text = `${activity.actor} added a ${money(activity.amount, activity.currency)} ${activity.receipt ? 'receipt' : 'expense'}.`;
          setMessage(text + (result.activity!.length > 1 ? ` +${result.activity!.length - 1} more.` : ''));
        }
      }
      if (conflicts.length) {
        const issue = { message: 'Another member changed an expense you edited. Review which version to keep.', conflicts };
        reportIssue(id, issue);
        if (resolution) throw new Error(issue.message);
      } else reportIssue(id);
    } catch (error) {
      const message = error instanceof Error && error.name === 'AbortError'
        ? 'Sync timed out. Your edits are saved on this device and will retry.'
        : error instanceof Error ? error.message : 'Cloud sync failed.';
      reportIssue(id, { message, conflicts: issueRef.current[id]?.conflicts });
      if (resolution) throw new Error(message);
    } finally {
      locked.current = false;
      setSyncing(undefined);
    }
  }, [reportIssue, update]);

  const reconcileAll = useCallback(async () => {
    const state = current.current;
    const ids = Object.keys(state.shared).filter(id => state.shared[id].dirty || state.shared[id].deleted || state.shared[id].pending?.length);
    const active = state.selected || state.trips[0]?.id;
    if (active && state.shared[active] && !ids.includes(active)) ids.push(active);
    for (const id of ids) await reconcile(id);
  }, [reconcile]);

  useEffect(() => {
    if (!ready || !online) return;
    let ticks = 0;
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      lastEvent.current = Date.now();
      void reconcileAll();
    };
    wake();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && (Date.now() - lastEvent.current < 90000 || ++ticks % 3 === 0)) void reconcileAll();
    }, 5000);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [ready, online, reconcileAll, workspace.selected]);

  const trip = workspace.trips.find(item => item.id === workspace.selected) ?? workspace.trips[0];
  const share = trip && workspace.shared[trip.id];
  const issue = trip && issues[trip.id];
  const syncStatus = !online ? 'Offline' : syncing === trip?.id ? 'Syncing'
    : issue ? 'Failed' : share?.dirty || share?.pending?.length ? 'Syncing' : 'Synced';
  const navigate = (next: Tab) => {
    setWelcome(false);
    setTab(next);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };
  const selectTrip = (id: string) => { update(state => ({ ...state, selected: id })); setTripMenu(false); navigate('Overview'); };
  const storeTrip = (input: Trip) => {
    const next = validateTrip(input);
    update(state => {
      const entry = state.shared[next.id];
      return {
        ...state, selected: next.id,
        trips: state.trips.some(item => item.id === next.id) ? state.trips.map(item => item.id === next.id ? next : item) : [...state.trips, next],
        shared: entry ? { ...state.shared, [next.id]: { ...entry, dirty: true } } : state.shared
      };
    });
    void reconcile(next.id);
  };
  const loadDemo = () => {
    const existing = workspace.trips.find(t => t.demo);
    if (existing) selectTrip(existing.id);
    else { storeTrip(demoTrip()); navigate('Overview'); }
    close();
  };
  const removeTrip = () => {
    if (!trip || !window.confirm(share?.role === 'owner' ? 'Delete this trip for everyone?' : 'Remove this trip from this device?')) return;
    update(state => {
      const shared = { ...state.shared };
      const personalLists = { ...state.personal };
      delete personalLists[trip.id];
      if (share?.role === 'owner') shared[trip.id] = { ...share, deleted: true };
      else delete shared[trip.id];
      const trips = state.trips.filter(item => item.id !== trip.id);
      return { ...state, trips, selected: trips[0]?.id ?? '', shared, personal: personalLists };
    });
    close();
    navigate('Overview');
    void reconcile(trip.id);
  };
  const saveAndClose = (next: Trip) => { storeTrip(next); close(); };
  async function editingExpense(expense?: Expense) {
    if (trip && share && expense?.receiptDigest && !expense.receipt && navigator.onLine) {
      const digest = expense.receiptDigest;
      const expenseId = expense.id;
      try {
        const data = await loadSharedReceipt(trip.id, share.key, digest);
        const latest = current.current.trips.find(item => item.id === trip.id)?.expenses.find(item => item.id === expenseId);
        if (!latest || latest.receiptDigest !== digest || (current.current.selected || current.current.trips[0]?.id) !== trip.id) return;
        expense = { ...latest, receipt: data };
        const hydrated = expense;
        update(state => ({ ...state, trips: state.trips.map(item => item.id === trip.id ? applyExpense(item, expenseId, hydrated) : item) }));
      } catch { setMessage('Receipt image unavailable. Your shared expenses are still available.'); }
    }
    setDialog({ kind: expense?.bill ? 'scanner' : 'expense', expense });
  }

  async function saveExpense(before: Expense | undefined, after?: Expense) {
    if (!trip || (!before && !after)) return;
    const id = (after ?? before)!.id;
    const baseline = await expenseVersion(before);
    const change = crypto.randomUUID();
    update(state => {
      const local = state.trips.find(item => item.id === trip.id);
      if (!local) return state;
      const updated = validateTrip(applyExpense(local, id, after));
      const access = state.shared[trip.id];
      const pending = access?.pending ?? [];
      const prior = pending.find(entry => entry.id === id);
      return {
        ...state, trips: state.trips.map(item => item.id === trip.id ? updated : item),
        shared: access ? { ...state.shared, [trip.id]: { ...access,
          pending: [...pending.filter(entry => entry.id !== id), { id, before: prior ? prior.before : baseline, change }] } } : state.shared
      };
    });
    await writing.current;
    close();
    void reconcile(trip.id);
  }

  function deleteExpense(expense: Expense) {
    if (window.confirm('Delete this expense?')) void saveExpense(expense).catch(error => setMessage(error.message));
  }
  const saveLocalDraft = () => {
    if (!trip) return;
    const id = crypto.randomUUID();
    const copy = { ...trip, id, title: trip.title.slice(0, 76) + ' (local copy)',
      expenses: trip.expenses.map(expense => ({ ...expense, receiptDigest: undefined })) };
    update(state => ({ ...state, selected: id, trips: [...state.trips, copy],
      personal: { ...state.personal, [id]: state.personal[trip.id] ?? [] } }));
    close();
    navigate('Overview');
    setMessage('Saved a separate local copy of your draft.');
  };
  const openInvite = () => {
    setInviteLink(''); setCopyStatus(''); setInvitations([]); setDialog({ kind: 'invite' });
    if (trip && share?.role === 'owner' && share.revision && online) {
      void sync('invite-list', trip.id, share.key).then(result => setInvitations(result.invitations ?? []),
        error => setCopyStatus(error.message));
    }
  };
  const settings = () => setDialog({ kind: 'settings' });
  const toggleTheme = () => update(state => ({ ...state, dark: !state.dark }));
  const packing = trip ? (personal ? workspace.personal[trip.id] ?? [] : trip.packing) : [];
  const savePacking = (items: PackingItem[]) => {
    if (!trip) return;
    if (personal) update(state => ({ ...state, personal: { ...state.personal, [trip.id]: items } }));
    else storeTrip({ ...trip, packing: items });
  };

  async function generateInvite(data: FormData) {
    if (!trip) throw new Error('Open a trip first.');
    if (!online) throw new Error('Reconnect to generate a group invitation.');
    let entry = current.current.shared[trip.id];
    if (!entry?.revision) {
      if (locked.current) throw new Error('Wait for the current sync to finish.');
      const key = entry?.key ?? accessKey();
      if (!entry) {
        update(state => ({ ...state, shared: { ...state.shared, [trip.id]: { key, revision: 0, dirty: true, role: 'owner' } } }));
      }
      locked.current = true;
      try {
        const created = await sync('create', trip.id, key, { trip });
        update(state => ({ ...state, shared: {
          ...state.shared, [trip.id]: { ...state.shared[trip.id], revision: created.revision, dirty: state.trips.find(t => t.id === trip.id) !== trip }
        } }));
      } finally { locked.current = false; }
      entry = current.current.shared[trip.id];
    } else if (entry.dirty || entry.pending?.length) {
      await reconcile(trip.id);
      if (current.current.shared[trip.id]?.dirty || current.current.shared[trip.id]?.pending?.length) throw new Error('Resolve pending changes in Settings before inviting a traveller.');
    }
    const token = accessKey();
    await sync('invite', trip.id, entry.key, { token, label: value(data, 'label'), expiresIn: Number(value(data, 'lifetime') || 24) });
    const pending = await sync('invite-list', trip.id, entry.key);
    setInvitations(pending.invitations ?? []);
    setCopyStatus('');
    setInviteLink(location.origin + location.pathname + '#trip=' + trip.id + '&invite=' + token);
  }

  function renderDialog() {
    if (!dialog) return null;
    if (dialog.kind === 'trip') return <Modal title={dialog.editing ? 'Edit trip' : 'Create a trip'} close={close}>
      <TripForm trip={dialog.editing ? trip : undefined} close={close} remove={dialog.editing ? removeTrip : undefined}
        save={next => { saveAndClose(next); if (!dialog.editing) navigate('Overview'); }}/>
    </Modal>;
    if (dialog.kind === 'join') return <Modal title="Join a shared trip" close={close}><Form close={close} submitLabel="Join trip" save={async () => {
      const finish = () => {
        history.replaceState(null, '', location.pathname + location.search);
        try { sessionStorage.removeItem('tripsplit-invite'); } catch { /* Device storage is optional. */ }
      };
      if (current.current.shared[dialog.id]?.revision) { await writing.current; selectTrip(dialog.id); finish(); close(); return; }
      const result = await sync('join', dialog.id, dialog.key, { token: dialog.token });
      const joined = validateTrip(result.trip);
      update(state => ({ ...state, selected: joined.id,
        trips: [...state.trips.filter(t => t.id !== joined.id), joined],
        shared: { ...state.shared, [joined.id]: { key: dialog.key, role: 'member', revision: result.revision, dirty: false } }
      }));
      await writing.current;
      finish();
      close();
      navigate('Overview');
    }}><p className="muted">Accept this invitation to access the itinerary, shared packing list and expenses.</p></Form></Modal>;
    if (dialog.kind === 'settings') return <Modal title="Settings" close={close}>
      <div className="settings-body">
        <div className="settings-row"><div><strong>TripSplit account</strong><p>Manage passkeys and restore trips on your devices.</p></div><button className="btn secondary" onClick={() => { close(); setAccountOpen(true); }}>Account &amp; backup</button></div>
        <div className="settings-row"><div><strong>Appearance</strong><p>Choose the theme for this device.</p></div><button className="btn secondary" onClick={toggleTheme}>{workspace.dark ? <Sun size={17}/> : <Moon size={17}/>} {workspace.dark ? 'Light mode' : 'Dark mode'}</button></div>
        <div className="settings-row"><div><strong>Install TripSplit</strong><p>Use Add to Home Screen in Safari on iPhone, or Install app in Chrome on Android.</p></div></div>
        <div className="settings-row"><div><strong>Gold Coast demo</strong><p>Explore a trip with four travellers and sample expenses.</p></div><button className="btn secondary" onClick={loadDemo}>Open demo</button></div>
        {share && trip && <div className="settings-sync"><strong>Cloud sync</strong><p className="muted">{syncStatus}{issue ? ` · ${issue.message}` : ''}</p>
          <div className="settings-buttons">
            <button className="btn secondary" onClick={async () => {
              try { await reconcile(trip.id, 'check'); close(); setMessage('Trip synced.'); }
              catch (error) { close(); setMessage((error as Error).message); }
            }}>Sync now</button>
            {issue && (share.dirty || !!issue.conflicts?.length) && <button className="btn secondary" onClick={saveLocalDraft}>Save a local copy</button>}
            {(share.dirty || issue?.conflicts?.length) && share.revision > 0 && (['cloud', 'device'] as const).map(option => <button className="btn secondary" key={option} onClick={async () => {
              if (!window.confirm(share.dirty ? 'Replace the other version of this trip?' : 'Replace the other version of the conflicting expenses only?')) return;
              try { await reconcile(trip.id, option); close(); setMessage('Trip version saved.'); } catch (error) { close(); setMessage((error as Error).message); }
            }}>Keep {option === 'cloud' ? 'cloud' : 'device'} version</button>)}
            {share.role === 'owner' && <button className="btn danger" onClick={async () => {
              if (!window.confirm('Revoke all invitations and other devices for this trip?')) return;
              try { await sync('revoke', trip.id, share.key); close(); setMessage('Group access revoked.'); } catch (error) { close(); setMessage((error as Error).message); }
            }}>Revoke group access</button>}
          </div>
        </div>}
      </div>
    </Modal>;
    if (!trip) return null;
    if (dialog.kind === 'scanner') {
      const expense = dialog.expense;
      return <Modal title={expense?.bill ? 'Edit itemised expense' : 'Scan receipt'} close={close}><ReceiptScanner trip={trip} existing={expense} close={close}
        remove={expense ? () => deleteExpense(expense) : undefined}
        save={next => saveExpense(expense,next)}/></Modal>;
    }
    if (dialog.kind === 'expense') {
      const expense = dialog.expense;
      return <Modal title={expense ? 'Edit expense' : 'Add an expense'} close={close}><ExpenseForm trip={trip} expense={expense} close={close} itemise={() => setDialog({ kind: 'scanner', expense })}
        remove={expense ? () => deleteExpense(expense) : undefined}
        save={next => saveExpense(expense,next)}/></Modal>;
    }
    if (dialog.kind === 'invite') return <Modal title="Invite friends" close={close}>
      {share?.role === 'member' ? <div className="settings-body"><p className="muted">Ask the trip owner to create an invitation.</p></div> :
        <Form close={close} submitLabel="Generate invite" save={generateInvite}>
          <p className="muted">Create a private, single-use link for one traveller.</p>
          <div className="field-grid">
            <Field label="Guest label (optional)"><input name="label" placeholder="e.g. Alex" maxLength={80}/></Field>
            <Field label="Link expires in"><select name="lifetime" defaultValue="24"><option value="1">1 hour</option><option value="24">24 hours</option><option value="72">3 days</option></select></Field>
          </div>
          {!!invitations.length && <div className="backup-area"><h3>Pending invitations</h3>
            {invitations.map(invitation => <div className="split-row" key={invitation.id}>
              <span>{invitation.label} <small className="muted">{new Date(invitation.expires).toLocaleString()}</small></span>
              <button type="button" className="btn danger" aria-label={`Revoke invitation for ${invitation.label}`} onClick={async () => {
                if (!share) return;
                try {
                  await sync('invite-revoke', trip.id, share.key, { inviteId: invitation.id });
                  setInvitations(items => items.filter(item => item.id !== invitation.id));
                  setInviteLink(''); setCopyStatus('Invitation revoked.');
                } catch (error) { setCopyStatus((error as Error).message); }
              }}>Revoke</button>
            </div>)}
          </div>}
          {inviteLink && <><Field label="Invite link"><input readOnly value={inviteLink} onFocus={e => e.target.select()}/></Field>
            <button type="button" className="btn secondary" onClick={async () => {
              try { await navigator.clipboard.writeText(inviteLink); setCopyStatus('Invite link copied.'); }
              catch { setCopyStatus('Select the invite link and copy it manually.'); }
            }}>Copy invite link</button>
            {typeof navigator !== 'undefined' && navigator.share && <button type="button" className="btn secondary" onClick={async () => {
              try { await navigator.share({ title: 'Join my TripSplit trip', url: inviteLink }); }
              catch (error) { if ((error as Error).name !== 'AbortError') setCopyStatus('Use Copy invite link to share this invitation.'); }
            }}>Share invite</button>}</>}
          {copyStatus && <p role="status" className="muted">{copyStatus}</p>}
        </Form>}
    </Modal>;
    if (dialog.kind === 'people') return <Modal title="Trip travellers" close={close}><div className="settings-body">
      {trip.travellers.map((p, index) => <button className="manage-person" key={p.id} onClick={() => setDialog({ kind: 'traveller', traveller: p })}><Avatar name={p.name} index={index}/><strong>{p.name}</strong><span className="text-link">Edit</span></button>)}
      <button className="btn primary" onClick={() => setDialog({ kind: 'traveller' })}><Plus size={17}/> Add traveller</button>
    </div></Modal>;
    if (dialog.kind === 'traveller') {
      const person = dialog.traveller;
      const referenced = person && (trip.expenses.some(e => e.payer === person.id || e.shares.some(s => s.person === person.id)) || trip.repayments.some(p => [p.from, p.to].includes(person.id)));
      return <Modal title={person ? 'Edit traveller' : 'Add traveller'} close={close}><Form close={close} submitLabel={person ? 'Save traveller' : 'Add traveller'}
        remove={person && !referenced && trip.travellers.length > 1 ? () => saveAndClose({ ...trip, travellers: trip.travellers.filter(p => p.id !== person.id) }) : undefined}
        save={data => {
          const next = { id: person?.id ?? crypto.randomUUID(), name: value(data, 'name') };
          saveAndClose({ ...trip, travellers: person ? trip.travellers.map(p => p.id === person.id ? next : p) : [...trip.travellers, next] });
        }}><Field label="Traveller name"><input name="name" required maxLength={90} defaultValue={person?.name} placeholder="Name shown on the trip"/></Field></Form></Modal>;
    }
    if (dialog.kind === 'activity') {
      const activity = dialog.activity;
      return <Modal title={activity ? 'Edit activity' : 'Add an activity'} close={close}><Form close={close} submitLabel={activity ? 'Save activity' : 'Add activity'}
        remove={activity ? () => saveAndClose({ ...trip, itinerary: trip.itinerary.filter(item => item.id !== activity.id) }) : undefined}
        save={data => {
          const next = { id: activity?.id ?? crypto.randomUUID(), title: value(data, 'title'), date: value(data, 'date'), time: value(data, 'time'), note: value(data, 'note') };
          saveAndClose({ ...trip, itinerary: activity ? trip.itinerary.map(item => item.id === activity.id ? next : item) : [...trip.itinerary, next] });
        }}>
        <Field label="Activity name"><input name="title" required maxLength={90} defaultValue={activity?.title}/></Field>
        <div className="field-grid"><Field label="Date"><input type="date" name="date" required defaultValue={activity?.date ?? trip.start}/></Field>
          <Field label="Local time"><input type="time" name="time" required defaultValue={activity?.time ?? '09:00'}/></Field></div>
        <Field label="Notes or location"><textarea name="note" maxLength={400} defaultValue={activity?.note}/></Field>
      </Form></Modal>;
    }
    if (dialog.kind === 'repayment') {
      const payment = dialog.payment;
      return <Modal title="Record a repayment" close={close}><Form close={close} submitLabel="Record repayment" save={data => {
        const next = { id: crypto.randomUUID(), from: value(data, 'from'), to: value(data, 'to'), amount: minorUnits(value(data, 'amount'), scale(trip.currency), maxRepayment), date: value(data, 'date') };
        saveAndClose({ ...trip, repayments: [next, ...trip.repayments] });
      }}>
        <div className="field-grid">{(['from', 'to'] as const).map((field, index) => <Field key={field} label={index ? 'Paid to' : 'Paid by'}>
          <select name={field} defaultValue={payment?.[field] ?? trip.travellers[index]?.id}>{trip.travellers.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select>
        </Field>)}</div>
        <div className="field-grid"><Field label={`Amount (${trip.currency})`}><input name="amount" required inputMode="decimal" defaultValue={payment ? payment.amount / scale(trip.currency) : ''}/></Field>
          <Field label="Payment date"><input type="date" name="date" required defaultValue={today()}/></Field></div>
      </Form></Modal>;
    }
    return null;
  }

  function renderTab() {
    if (!ready) return <div className="loading" role="status">Loading TripSplit…</div>;
    if (welcome || !trip) return <NoTrip create={() => setDialog({ kind: 'trip' })} loadDemo={loadDemo}
      account={() => setAccountOpen(true)} continueLocal={trip ? () => setWelcome(false) : undefined}/>;
    if (tab === 'Overview') return <Overview trip={trip} scanReceipt={() => setDialog({ kind: 'scanner' })} addExpense={() => editingExpense()} editExpense={editingExpense} editTrip={() => setDialog({ kind: 'trip', editing: true })}
      addTraveller={() => setDialog({ kind: 'traveller' })} manageTravellers={() => setDialog({ kind: 'people' })} invite={openInvite} navigate={navigate}/>;
    if (tab === 'Expenses') return <>
      <div className="section-head"><div><h1>Expenses</h1><p>Track and split spending for {trip.title}.</p></div>
        <div className="settings-buttons"><button className="btn secondary" onClick={() => exportExpenses(trip)}><Download size={17}/> Export CSV</button><button className="btn primary" onClick={() => setDialog({ kind: 'scanner' })}><ScanLine size={18}/> Scan receipt</button><button className="btn secondary" onClick={() => editingExpense()}><Plus size={18}/> Add expense</button></div></div>
      <section className="panel list-panel"><ExpenseList trip={trip} expenses={trip.expenses} edit={editingExpense}/></section>
    </>;
    if (tab === 'Settle up') {
      const outstanding = settlements(trip);
      const totals = balances(trip);
      return <>
        <div className="section-head"><div><h1>Settle up</h1><p>See what everyone owes and record completed repayments.</p></div>
          <div className="settings-buttons">
            {outstanding.length > 0 && <a className="btn secondary" target="_blank" rel="noopener noreferrer"
              href={'https://wa.me/?text=' + encodeURIComponent([`TripSplit · ${trip.title} (${trip.currency})`,
                ...outstanding.map(payment => `${personName(trip, payment.from)} → ${personName(trip, payment.to)}: ${money(payment.amount, trip.currency)}`)].join('\n'))}>
              <MessageCircle size={17}/> Share on WhatsApp</a>}
            <button className="btn primary" disabled={trip.travellers.length < 2} onClick={() => setDialog({ kind: 'repayment' })}><Plus size={18}/> Record repayment</button>
          </div></div>
        <div className="dashboard-grid">
          <div className="column">
            <section className="panel list-panel"><div className="panel-heading"><h2>Suggested repayments</h2></div>
              {outstanding.length ? outstanding.map(payment => <div className="detail-row" key={payment.from + payment.to}>
                <div><strong>{personName(trip, payment.from)} <ArrowRight size={15}/> {personName(trip, payment.to)}</strong><small>{money(payment.amount, trip.currency)} {trip.currency}</small></div>
                <button className="btn secondary" onClick={() => setDialog({ kind: 'repayment', payment })}>Record</button>
              </div>) : <Empty icon={HandCoins} title="Everyone is settled" description="There are no outstanding repayments."/>}
            </section>
            <section className="panel list-panel"><div className="panel-heading"><h2>Completed repayments</h2></div>
              {trip.repayments.length ? trip.repayments.map(payment => <div className="detail-row" key={payment.id}><div><strong>{personName(trip, payment.from)} <ArrowRight size={15}/> {personName(trip, payment.to)}</strong><small>{shortDate(payment.date)} · {money(payment.amount, trip.currency)}</small></div>
                <button className="icon-button" aria-label="Remove repayment" onClick={() => { if (window.confirm('Remove this repayment from the ledger?')) storeTrip({ ...trip, repayments: trip.repayments.filter(p => p.id !== payment.id) }); }}><Trash2 size={17}/></button></div>)
                : <Empty title="No repayments recorded" description="Completed repayments will appear here."/>}
            </section>
          </div>
          <section className="panel list-panel self-start"><div className="panel-heading"><h2>Traveller balances</h2></div>
            {trip.travellers.map((person, index) => <div className="detail-row" key={person.id}><span className="balance-person"><Avatar name={person.name} index={index}/>{person.name}</span>
              <strong className={totals[person.id] > 0 ? 'positive' : totals[person.id] < 0 ? 'negative' : ''}>{money(totals[person.id], trip.currency)}</strong></div>)}
          </section>
        </div>
      </>;
    }
    if (tab === 'Itinerary') {
      const items = [...trip.itinerary].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      const dates = [...new Set(items.map(item => item.date))];
      return <>
        <div className="section-head"><div><h1>Itinerary</h1><p>Keep your day-by-day travel plans in one place.</p></div>
          <button className="btn primary" onClick={() => setDialog({ kind: 'activity' })}><Plus size={18}/> Add activity</button></div>
        <div className="column">{dates.length ? dates.map(date => <section className="panel list-panel" key={date}>
          <div className="panel-heading"><h2>{shortDate(date, { weekday: 'long', day: 'numeric', month: 'long' })}</h2></div>
          {items.filter(item => item.date === date).map(item => <button className="detail-row activity" key={item.id} onClick={() => setDialog({ kind: 'activity', activity: item })}>
            <span className="time">{item.time}</span><span><strong>{item.title}</strong>{item.note && <small>{item.note}</small>}</span><ArrowRight size={16}/></button>)}
        </section>) : <section className="panel"><Empty icon={CalendarDays} title="Nothing planned yet" description="Add your first activity with a date and local time."/></section>}</div>
      </>;
    }
    return <>
      <div className="section-head"><div><h1>Packing</h1><p>Check off what you need before you leave.</p></div></div>
      <section className="panel list-panel">
        <div className="packing-head"><div className="segmented" aria-label="Packing list"><button aria-pressed={!personal} onClick={() => setPersonal(false)}>Shared</button><button aria-pressed={personal} onClick={() => setPersonal(true)}>Personal</button></div>
          <span className="muted">{packing.filter(item => item.done).length} / {packing.length} packed</span></div>
        <form className="packing-form" onSubmit={event => {
          event.preventDefault();
          const title = value(new FormData(event.currentTarget), 'item');
          if (!title || packing.length >= 250) { setMessage('Enter an item name. Each checklist supports up to 250 items.'); return; }
          savePacking([...packing, { id: crypto.randomUUID(), title, done: false }]);
          event.currentTarget.reset();
        }}><input aria-label="Item name" name="item" placeholder="Add a packing item" required maxLength={90}/><button className="btn primary"><Plus size={18}/> Add item</button></form>
        {packing.length ? packing.map(item => <div className="detail-row" key={item.id}>
          <label className={item.done ? 'packed' : ''}><input type="checkbox" checked={item.done} onChange={() => savePacking(packing.map(p => p.id === item.id ? { ...p, done: !p.done } : p))}/>{item.title}</label>
          <button className="icon-button" aria-label={`Remove ${item.title}`} onClick={() => savePacking(packing.filter(p => p.id !== item.id))}><Trash2 size={17}/></button>
        </div>) : <Empty title="Your list is empty" description={personal ? 'Personal items are saved on this device.' : 'Add items to share with your group.'}/>}
      </section>
    </>;
  }

  return <div className="shell">
    <aside className="sidebar">
      <button className="brand" aria-label="TripSplit home" onClick={() => navigate('Overview')}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/mark.svg" alt="" width="39" height="39"/><span>Trip<span>Split</span><small>Travel together. Split smarter.</small></span>
      </button>
      <nav className="side-nav" aria-label="Trip navigation">{navigation.map(([name, Icon]) => <button key={name} aria-current={tab === name ? 'page' : undefined} onClick={() => navigate(name)}><Icon size={19}/>{name}</button>)}</nav>
      <div className="side-bottom">
        <button className="side-settings" onClick={settings}><Settings size={19}/> Settings</button>
        <div className="side-status">{online ? <Cloud size={17}/> : <CloudOff size={17}/>} {online ? 'Saved on this device' : 'Offline mode'}</div>
      </div>
    </aside>
    <div className="main-shell">
      <header className="topbar">
        <div className="top-inner">
          <div className="trip-switch">
            <button className="trip-trigger" onClick={() => setTripMenu(!tripMenu)} aria-expanded={tripMenu}><span className="top-trip-icon"><Plane size={18}/></span>
              <span>{trip?.title ?? 'My trips'}</span><ChevronDown size={15}/></button>
            {tripMenu && <><button className="menu-backdrop" aria-label="Close trip menu" onClick={() => setTripMenu(false)}/><div className="trip-menu">
              {workspace.trips.map(item => <button key={item.id} onClick={() => selectTrip(item.id)}><MapPin size={17}/><span>{item.title}</span>{trip?.id === item.id && <Check size={16}/>}</button>)}
              <button onClick={() => { setTripMenu(false); setDialog({ kind: 'trip' }); }}><Plus size={18}/><span>New trip</span></button>
            </div></>}
          </div>
          <div className="top-actions">
            <button className="btn secondary new-trip" aria-label="New trip" onClick={() => setDialog({ kind: 'trip' })}><Plus size={17}/> <span>New trip</span></button>
            <button className="icon-button theme-button" aria-label={workspace.dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={toggleTheme}>{workspace.dark ? <Sun size={20}/> : <Moon size={19}/>}</button>
            <button className="profile" aria-label="Settings and profile" onClick={settings}>{trip ? initials(trip.travellers[0].name) : <Users size={17}/>}</button>
          </div>
        </div>
      </header>
      <main className="main-content">
        {share && <div className="group-sync-status">
          <button className="btn secondary" type="button" onClick={settings}>
            {online ? <Cloud size={15}/> : <CloudOff size={15}/>} <span role="status" aria-label="Trip sync status">{syncStatus}</span>
          </button>
          {issue && online && <span className="muted">{issue.message}</span>}
        </div>}
        {storageError && <p className="notice" role="alert">{storageError}</p>}
        {!online && <p className="notice"><CloudOff size={16}/> Offline. Changes are saved on this device.</p>}
        {renderTab()}
      </main>
    </div>
    <nav className="mobile-nav" aria-label="Mobile navigation">{navigation.map(([name, Icon]) => <button key={name} aria-current={tab === name ? 'page' : undefined} onClick={() => navigate(name)}><Icon size={21}/><span>{name}</span></button>)}</nav>
    {/* The dialog closures access workspace refs only in event handlers. */}
    {/* eslint-disable-next-line react-hooks/refs */}
    {renderDialog()}
    <AccountPanel open={accountOpen} close={() => setAccountOpen(false)} workspace={workspace} online={online}
      restore={snapshot => { update(latest => mergeBackup(latest, snapshot)); setWelcome(false); }}/>
    {message && <div className="toast" role="status">{message}<button className="icon-button" aria-label="Dismiss message" onClick={() => setMessage('')}><X size={17}/></button></div>}
  </div>;
}
