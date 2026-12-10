'use client';

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { Cloud, Fingerprint, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { mergeBackup } from '../lib/backup';
import { accountRequest, backupHead, recoverBackup, saveBackup, type BackupHead } from '../lib/backup-client';
import type { Workspace } from '../lib/storage';
import { Field, Form, Modal, value } from './forms';

type Profile = { id: string; name: string; handle: string };
type Backup = BackupHead & { ownerId: string };

export function AccountPanel({ open, close, workspace, restore, online }: {
  open: boolean; close: () => void; workspace: Workspace; restore: (backup: Workspace) => void; online: boolean;
}) {
  const [mode, setMode] = useState<'signin' | 'register' | 'recover'>('signin');
  const [profile, setProfile] = useState<Profile | null>();
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState<Backup>();
  const [autoAccount, setAutoAccount] = useState<string>();
  const [autoBase, setAutoBase] = useState<Workspace>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);

  useEffect(() => {
    if (!open || !online) return;
    let active = true;
    accountRequest<{ account: Profile | null }>('me').then(result => {
      if (active) {
        setProfile(result.account);
      }
    }).catch(error => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [open, online]);

  const accountId = profile?.id;
  const auto = Boolean(accountId && autoAccount === accountId);
  useEffect(() => {
    if (!accountId || !open || !online) return;
    let active = true;
    backupHead(accountId).then(result => {
      if (active) setBackup(current => current?.ownerId === accountId ? current : { ...result, ownerId: accountId });
    }).catch(error => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [accountId, open, online]);

  useEffect(() => {
    if (!auto || !accountId || !online || busy || autoSaving || backup?.ownerId !== accountId || workspace === autoBase) return;
    const revision = backup.revision;
    const timer = window.setTimeout(async () => {
      setAutoSaving(true);
      try {
        const result = await saveBackup(accountId, revision, workspace);
        setBackup(previous => previous?.ownerId === accountId && previous.revision === revision
          ? { ...result, ownerId: accountId } : previous);
        setAutoBase(workspace);
        setMessage('Automatic backup saved.');
      } catch (error) {
        setAutoAccount(previous => previous === accountId ? undefined : previous);
        setMessage((error as Error).message);
      } finally {
        setAutoSaving(false);
      }
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [accountId, auto, autoBase, autoSaving, backup, busy, online, workspace]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try { await task(); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }

  async function setup(purpose: 'register' | 'recover' | 'add', data?: Record<string, unknown>) {
    if (!window.PublicKeyCredential) throw new Error('Passkeys require a supported browser and HTTPS.');
    const result = await accountRequest<{ options: PublicKeyCredentialCreationOptionsJSON }>(purpose + '-options', data);
    const credential = await startRegistration({ optionsJSON: result.options });
    const finished = await accountRequest<{ account: Profile; code?: string }>(purpose + '-finish', { credential });
    if (purpose !== 'add') { setBackup(undefined); setAutoAccount(undefined); }
    setProfile(finished.account);
    if (finished.code) setCode(finished.code);
    if (purpose === 'add') setMessage('Passkey added.');
  }

  async function signIn() {
    if (!window.PublicKeyCredential) throw new Error('Passkeys require a supported browser and HTTPS.');
    const result = await accountRequest<{ options: PublicKeyCredentialRequestOptionsJSON }>('login-options');
    const credential = await startAuthentication({ optionsJSON: result.options });
    const finished = await accountRequest<{ account: Profile }>('login-finish', { credential });
    if (profile?.id !== finished.account.id) { setBackup(undefined); setAutoAccount(undefined); }
    setProfile(finished.account);
  }

  function dismiss() {
    if (code && !window.confirm('Close without keeping this recovery code on screen? Store it before you leave.')) return;
    setCode('');
    close();
  }

  if (!open) return null;
  return <Modal title={profile ? 'Account & backup' : 'Your TripSplit account'} close={dismiss}>
    {code ? <div className="settings-body recovery-card">
      <ShieldCheck size={26}/><h3>Save your recovery code</h3>
      <p>Store this single-use code in your password manager. It can replace your passkeys if you lose access.</p>
      <code>{code}</code>
      <div className="settings-buttons">
        <button className="btn secondary" onClick={() => void run(async () => { await navigator.clipboard.writeText(code); setMessage('Recovery code copied.'); })}>Copy code</button>
        <button className="btn primary" onClick={() => setCode('')}>I saved it</button>
      </div>
    </div> : !online ? <div className="settings-body"><p>Sign in and cloud backups are available when you reconnect. Your trips remain on this device.</p></div> :
      profile ? <div className="settings-body">
        <p className="muted">@{profile.handle}</p>
        <form className="account-profile" onSubmit={event => {
          event.preventDefault();
          const name = value(new FormData(event.currentTarget), 'name');
          void run(async () => {
            const result = await accountRequest<{ account: Profile }>('profile', { name });
            setProfile(result.account); setMessage('Profile updated.');
          });
        }}><Field label="Display name"><input name="name" defaultValue={profile.name} maxLength={80} required/></Field>
          <button className="btn secondary" disabled={busy}>Save profile</button>
        </form>
        <section className="backup-area">
          <h3><Cloud size={18}/> Cloud backup</h3>
          <p className="muted">{backup?.updated ? 'Last saved ' + new Date(backup.updated).toLocaleString() : 'Back up trips, receipts, packing lists and group access.'}</p>
          <p className="muted">Only back up this device if its trip data belongs in your account.</p>
          {backup && <div className="storage-usage">
            <progress aria-label="Encrypted backup storage" value={backup.bytes} max={backup.limit}/>
            <small>{(backup.bytes / 1_000_000).toFixed(2)} MB of {backup.limit / 1_000_000} MB used, including history and pending uploads</small>
          </div>}
          <div className="settings-buttons">
            <button className="btn primary" disabled={busy || autoSaving || backup?.ownerId !== profile.id} onClick={() => void run(async () => {
              if (!backup) return;
              // Existing backups are merged before upload so a new device cannot silently erase them.
              const latest = await backupHead(profile.id);
              if (latest.revision !== backup.revision) {
                setBackup({ ...latest, ownerId: profile.id }); setAutoAccount(undefined);
                throw new Error('Another device saved a new backup. Restore it before saving.');
              }
              const snapshot = latest.revision && !auto ? mergeBackup(workspace, await recoverBackup(profile.id, latest.revision)) : workspace;
              const result = await saveBackup(profile.id, latest.revision, snapshot);
              if (snapshot !== workspace) restore(snapshot);
              setBackup({ ...result, ownerId: profile.id }); setAutoBase(snapshot); setAutoAccount(profile.id);
              setMessage('Backup saved. Automatic backup is on for this session.');
            })}>Back up this device</button>
            <button className="btn secondary" disabled={busy || autoSaving || backup?.ownerId !== profile.id || !backup.revision} onClick={() => void run(async () => {
              const latest = await backupHead(profile.id);
              if (!latest.revision) throw new Error('There is no backup to restore.');
              const merged = mergeBackup(workspace, await recoverBackup(profile.id, latest.revision));
              restore(merged); setBackup({ ...latest, ownerId: profile.id }); setAutoBase(merged); setAutoAccount(profile.id);
              setMessage('Missing trips restored. Existing device records were preserved.');
            })}>Restore missing trips</button>
            {auto && <button className="btn secondary" onClick={() => setAutoAccount(undefined)}>Pause automatic backup</button>}
          </div>
          {backup?.versions.length ? <details className="recovery-history">
            <summary>Backup history</summary>
            <p className="muted">Recover a version as separate local trip copies. Group links stay with the original trips.</p>
            {backup.versions.map(version => <div className="split-row" key={version.revision}>
              <span>{new Date(version.updated).toLocaleString()} {version.legacy && '· Legacy'}</span>
              <button className="btn secondary" disabled={busy || autoSaving} onClick={() => void run(async () => {
                const archived = await recoverBackup(profile.id, version.revision);
                const copies = archived.trips.map(trip => ({ ...trip, id: crypto.randomUUID() }));
                const personal = Object.fromEntries(copies.map((trip, index) => [trip.id, archived.personal[archived.trips[index].id] ?? []]));
                setAutoAccount(undefined);
                restore({ ...archived, trips: copies, personal, shared: {}, selected: copies[0]?.id ?? '' });
                setMessage('Recovery copies added to this device.');
              })}>Recover copies</button>
            </div>)}
          </details> : null}
        </section>
        <div className="settings-buttons">
          <button className="btn secondary" disabled={busy} onClick={() => void run(() => setup('add'))}>Add a passkey</button>
          <button className="btn secondary" disabled={busy} onClick={() => void run(async () => {
            const result = await accountRequest<{ code: string }>('rotate-recovery'); setCode(result.code);
          })}>Replace recovery code</button>
          <button className="btn secondary" disabled={busy} onClick={() => void run(signIn)}>Verify passkey again</button>
          <button className="btn secondary" disabled={busy} onClick={() => void run(async () => {
            await accountRequest('logout'); setAutoAccount(undefined); setProfile(null); setBackup(undefined); setMode('signin');
          })}>Sign out</button>
        </div>
      </div> : mode === 'signin' ? <div className="settings-body">
        <p>Use a passkey to access your account and restore trips on another device.</p>
        <button className="btn primary" disabled={busy} onClick={() => void run(signIn)}><Fingerprint size={18}/> Sign in with a passkey</button>
        <div className="settings-buttons">
          <button className="btn secondary" onClick={() => setMode('register')}>Create account</button>
          <button className="btn secondary" onClick={() => setMode('recover')}>Recover account</button>
        </div>
      </div> : <Form close={() => setMode('signin')} submitLabel={mode === 'register' ? 'Create passkey' : 'Replace lost passkeys'} save={data => setup(mode, mode === 'register' ? {
        name: value(data, 'name'), handle: value(data, 'handle')
      } : { code: value(data, 'code') })}>
        {mode === 'register' ? <>
          <Field label="Display name"><input name="name" required maxLength={80}/></Field>
          <Field label="Account handle"><input name="handle" required minLength={3} maxLength={32} pattern={'[a-zA-Z0-9][a-zA-Z0-9_\\-]{2,31}'} autoCapitalize="none"/></Field>
        </> : <>
          <p className="muted">Recovery revokes your old passkeys and signs out other devices. You will receive a fresh recovery code.</p>
          <Field label="Recovery code"><input name="code" type="password" required minLength={64} maxLength={64} autoComplete="off"/></Field>
        </>}
      </Form>}
    {message && <p className="account-message" role="status">{message}</p>}
  </Modal>;
}
