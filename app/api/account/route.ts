import { getCloudflareContext } from '@opennextjs/cloudflare';
import type { D1Database } from '@cloudflare/workers-types';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse
} from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';
import { decodeBytes, encodeBytes, hashToken, openBackup, randomToken, sealBackup } from '../../../lib/account-crypto';
import { backupActions, recordBackup } from '../../../lib/backup-server';
import { BACKUP_LIMIT, validateBackup } from '../../../lib/backup';

const HANDLE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const TOKEN = /^[a-f0-9]{64}$/;
const profileName = z.string().trim().min(1).max(80);
const sessionAge = 30 * 86400;
const challengeAge = 300;
const schema = z.discriminatedUnion('action', [
  ...backupActions,
  z.object({ action: z.enum(['me', 'logout', 'login-options', 'add-options', 'rotate-recovery']) }),
  z.object({ action: z.literal('register-options'), handle: z.string().trim().toLowerCase().regex(HANDLE), name: profileName }),
  z.object({ action: z.literal('recover-options'), code: z.string().trim().toLowerCase().regex(TOKEN) }),
  z.object({ action: z.enum(['register-finish', 'recover-finish', 'add-finish', 'login-finish']), credential: z.record(z.string(), z.unknown()) }),
  z.object({ action: z.literal('profile'), name: profileName }),
  z.object({ action: z.literal('backup-get'), accountId: z.string().uuid() }),
  z.object({ action: z.literal('backup-put'), accountId: z.string().uuid(), revision: z.number().int().nonnegative().max(2147483646), workspace: z.unknown() })
]);
type Account = { id: string; handle: string; name: string; expires: number };
type Challenge = { challenge: string; purpose: string; account_id: string; handle: string | null; proof_hash: string | null };
type Credential = { id: string; account_id: string; public_key: string; counter: number };
const reply = (data: unknown, status = 200, headers?: Headers) => {
  const result = headers ?? new Headers();
  result.set('Cache-Control', 'no-store');
  return Response.json(data, { status, headers: result });
};
const fail = (error: string, status = 400) => reply({ error }, status);

function readCookie(request: Request, name: string) {
  return (request.headers.get('cookie') ?? '').split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1) ?? '';
}
function cookies(url: URL) {
  const secure = url.protocol === 'https:';
  const prefix = secure ? '__Host-' : '';
  const headers = new Headers();
  const set = (name: string, value: string, age: number) => {
    headers.append('Set-Cookie', `${prefix}${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`);
  };
  return { prefix, headers, set };
}
async function input(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error();
  const decoder = new TextDecoder();
  let raw = '';
  let length = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.length;
    if (length > 2_000_000) {
      await reader.cancel();
      throw new Error();
    }
    raw += decoder.decode(chunk.value, { stream: true });
  }
  return schema.parse(JSON.parse(raw + decoder.decode()));
}

export async function POST(request: Request) {
  const context = await getCloudflareContext({ async: true }).catch(() => null);
  const env = context?.env as { DB?: D1Database; TRIPSPLIT_BACKUP_KEY?: string; TRIPSPLIT_ORIGIN?: string } | undefined;
  if (!env?.DB) return fail('Account storage is unavailable.', 503);
  const url = new URL(env.TRIPSPLIT_ORIGIN || request.url);
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return fail('HTTPS is required.', 403);
  if (request.headers.get('origin') !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site' ||
    !request.headers.get('content-type')?.startsWith('application/json')) return fail('Invalid request origin.', 403);
  let body: z.infer<typeof schema>;
  try { body = await input(request); }
  catch { return fail('Invalid request or backup too large.'); }

  try {
    const db = env.DB;
    const now = Date.now();
    const { prefix, headers, set } = cookies(url);
    const session = readCookie(request, prefix + 'ts_session');
    const sessionHash = TOKEN.test(session) ? await hashToken(session) : '';
    const account = sessionHash ? await db.prepare(
      'SELECT a.id, a.handle, a.display_name AS name, s.expires FROM account_sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=? AND s.expires>?'
    ).bind(sessionHash, now).first<Account>() : null;
    const profile = account && { id: account.id, handle: account.handle, name: account.name };
    const createSession = async (accountId: string) => {
      const token = randomToken();
      const tokenHash = await hashToken(token);
      return {
        token,
        statement: db.prepare('INSERT INTO account_sessions VALUES (?, ?, ?)').bind(tokenHash, accountId, now + sessionAge * 1000)
      };
    };
    const issue = async (challenge: string, purpose: string, id: string, handle?: string, proof?: string) => {
      const token = randomToken();
      await db.batch([
        db.prepare('DELETE FROM account_challenges WHERE expires<=?').bind(now),
        db.prepare('INSERT INTO account_challenges VALUES (?, ?, ?, ?, ?, ?, ?)').bind(await hashToken(token), challenge, purpose, id, handle ?? null, proof ?? null, now + challengeAge * 1000)
      ]);
      set('ts_challenge', token, challengeAge);
    };
    const consume = async (purpose: string) => {
      const token = readCookie(request, prefix + 'ts_challenge');
      if (!TOKEN.test(token)) return null;
      return db.prepare('DELETE FROM account_challenges WHERE token_hash=? AND purpose=? AND expires>? RETURNING challenge,purpose,account_id,handle,proof_hash')
        .bind(await hashToken(token), purpose, now).first<Challenge>();
    };

    if (body.action === 'me') return reply({ account: profile });
    if (body.action === 'logout') {
      if (sessionHash) await db.prepare('DELETE FROM account_sessions WHERE token_hash=?').bind(sessionHash).run();
      set('ts_session', '', 0);
      set('ts_challenge', '', 0);
      return reply({ account: null }, 200, headers);
    }
    if (body.action === 'login-options') {
      const options = await generateAuthenticationOptions({ rpID: url.hostname, userVerification: 'required', timeout: 120000 });
      await issue(options.challenge, 'login', '');
      return reply({ options }, 200, headers);
    }
    if (body.action === 'login-finish' && 'credential' in body) {
      const challenge = await consume('login');
      const response = body.credential as unknown as AuthenticationResponseJSON;
      if (!challenge || typeof response.id !== 'string') return fail('Start sign-in again.', 401);
      const credential = await db.prepare('SELECT * FROM passkeys WHERE id=?').bind(response.id).first<Credential>();
      if (!credential) return fail('Could not verify this passkey.', 401);
      const verification = await verifyAuthenticationResponse({
        response, expectedChallenge: challenge.challenge, expectedOrigin: url.origin, expectedRPID: url.hostname,
        credential: { id: credential.id, publicKey: decodeBytes(credential.public_key), counter: credential.counter },
        requireUserVerification: true
      }).catch(() => null);
      if (!verification?.verified) return fail('Could not verify this passkey.', 401);
      const next = await createSession(credential.account_id);
      // The guarded insert also prevents a login racing a recovery from reviving a revoked passkey.
      const tokenHash = await hashToken(next.token);
      const [inserted] = await db.batch([
        db.prepare('INSERT INTO account_sessions SELECT ?,account_id,? FROM passkeys WHERE id=? AND counter=?')
          .bind(tokenHash, now + sessionAge * 1000, credential.id, credential.counter),
        db.prepare('UPDATE passkeys SET counter=? WHERE id=? AND counter=?').bind(verification.authenticationInfo.newCounter, credential.id, credential.counter),
        ...(sessionHash ? [db.prepare('DELETE FROM account_sessions WHERE token_hash=?').bind(sessionHash)] : [])
      ]);
      if (!inserted.meta.changes) return fail('Start sign-in again.', 401);
      set('ts_session', next.token, sessionAge);
      return reply({ account: await db.prepare('SELECT id,handle,display_name AS name FROM accounts WHERE id=?').bind(credential.account_id).first() }, 200, headers);
    }

    if (body.action === 'register-options' || body.action === 'recover-options' || body.action === 'add-options') {
      let id: string;
      let handle: string;
      let userLabel: string;
      let proof: string | undefined;
      const purpose = body.action.replace('-options', '');
      if (body.action === 'register-options' && 'handle' in body) {
        if (await db.prepare('SELECT 1 FROM accounts WHERE handle=?').bind(body.handle).first()) return fail('That handle is already taken.', 409);
        id = crypto.randomUUID();
        handle = body.handle;
        userLabel = body.name;
        proof = body.name;
      } else if (body.action === 'recover-options' && 'code' in body) {
        proof = await hashToken(body.code);
        const recovery = await db.prepare('SELECT id,handle FROM accounts WHERE recovery_hash=?').bind(proof).first<{ id: string; handle: string }>();
        if (!recovery) return fail('That recovery code is invalid or was already used.', 401);
        id = recovery.id;
        handle = recovery.handle;
        userLabel = handle;
      } else {
        if (!account) return fail('Sign in first.', 401);
        if (account.expires < now + (sessionAge - 600) * 1000) return fail('Sign in again to add a passkey.', 403);
        id = account.id;
        handle = account.handle;
        userLabel = account.name;
        proof = sessionHash;
      }
      const options = await generateRegistrationOptions({
        rpName: 'TripSplit', rpID: url.hostname, userName: handle, userDisplayName: userLabel, userID: new TextEncoder().encode(id),
        attestationType: 'none', supportedAlgorithmIDs: [-7], timeout: 120000,
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
      });
      await issue(options.challenge, purpose, id, handle, proof);
      return reply({ options }, 200, headers);
    }

    if ('credential' in body) {
      const purpose = body.action.replace('-finish', '');
      const ch = await consume(purpose);
      if (!ch?.handle || !ch.proof_hash || !['register', 'recover', 'add'].includes(purpose)) return fail('Start passkey setup again.', 401);
      if (purpose === 'add' && (!account || ch.account_id !== account.id || ch.proof_hash !== sessionHash)) return fail('Sign in again.', 401);
      const registration = await verifyRegistrationResponse({
        response: body.credential as unknown as RegistrationResponseJSON,
        expectedChallenge: ch.challenge, expectedOrigin: url.origin, expectedRPID: url.hostname,
        requireUserVerification: true, supportedAlgorithmIDs: [-7]
      }).catch(() => null);
      if (!registration?.verified) return fail('Could not verify the new passkey.', 401);
      const credential = registration.registrationInfo.credential;
      if (purpose === 'add') {
        const added = await db.prepare(
          'INSERT INTO passkeys SELECT ?,account_id,?,? FROM account_sessions WHERE token_hash=? AND account_id=? AND expires>?'
        ).bind(credential.id, encodeBytes(credential.publicKey), credential.counter, sessionHash, ch.account_id, now).run();
        if (!added.meta.changes) return fail('Sign in again.', 401);
        return reply({ account: profile });
      }
      const code = randomToken();
      const digest = await hashToken(code);
      const next = await createSession(ch.account_id);
      const passkey = db.prepare('INSERT INTO passkeys VALUES (?, ?, ?, ?)').bind(credential.id, ch.account_id, encodeBytes(credential.publicKey), credential.counter);
      if (purpose === 'register') {
        try {
          await db.batch([
            db.prepare('INSERT INTO accounts VALUES (?, ?, ?, ?)').bind(ch.account_id, ch.handle, ch.proof_hash, digest),
            passkey, next.statement
          ]);
        } catch (error) {
          if (String(error).includes('UNIQUE')) return fail('That handle or passkey is already registered.', 409);
          throw error;
        }
      } else {
        const [changed] = await db.batch([
          db.prepare('UPDATE accounts SET recovery_hash=? WHERE id=? AND recovery_hash=?').bind(digest, ch.account_id, ch.proof_hash),
          db.prepare('DELETE FROM passkeys WHERE account_id=? AND EXISTS (SELECT 1 FROM accounts WHERE id=? AND recovery_hash=?)')
            .bind(ch.account_id, ch.account_id, digest),
          db.prepare('DELETE FROM account_sessions WHERE account_id=? AND EXISTS (SELECT 1 FROM accounts WHERE id=? AND recovery_hash=?)')
            .bind(ch.account_id, ch.account_id, digest),
          db.prepare('INSERT INTO passkeys SELECT ?,id,?,? FROM accounts WHERE id=? AND recovery_hash=?')
            .bind(credential.id, encodeBytes(credential.publicKey), credential.counter, ch.account_id, digest),
          db.prepare('INSERT INTO account_sessions SELECT ?,id,? FROM accounts WHERE id=? AND recovery_hash=?')
            .bind(await hashToken(next.token), now + sessionAge * 1000, ch.account_id, digest)
        ]);
        if (!changed.meta.changes) return fail('That recovery code was already used.', 401);
      }
      set('ts_session', next.token, sessionAge);
      return reply({
        account: await db.prepare('SELECT id,handle,display_name AS name FROM accounts WHERE id=?').bind(ch.account_id).first(),
        code
      }, 200, headers);
    }
    if (!account) return fail('Sign in first.', 401);
    if (body.action === 'profile' && 'name' in body) {
      await db.prepare('UPDATE accounts SET display_name=? WHERE id=?').bind(body.name, account.id).run();
      return reply({ account: { ...profile, name: body.name } });
    }
    if (body.action === 'rotate-recovery') {
      if (account.expires < now + (sessionAge - 600) * 1000) return fail('Sign in again to replace your recovery code.', 403);
      const code = randomToken();
      const updated = await db.prepare(
        'UPDATE accounts SET recovery_hash=? WHERE id=? AND EXISTS (SELECT 1 FROM account_sessions WHERE token_hash=? AND account_id=? AND expires>?)'
      ).bind(await hashToken(code), account.id, sessionHash, account.id, now).run();
      if (!updated.meta.changes) return fail('Sign in again.', 401);
      return reply({ code });
    }
    const backupKey = env.TRIPSPLIT_BACKUP_KEY;
    if (!backupKey) return fail('Account backup is not configured.', 503);
    if (body.action === 'records-head' || body.action === 'records-version' || body.action === 'records-need' ||
        body.action === 'records-get' || body.action === 'records-put' || body.action === 'records-commit') {
      return await recordBackup(db, backupKey, account.id, body, reply, fail);
    }
    if (body.action === 'backup-get' && 'accountId' in body) {
      if (body.accountId !== account.id) return fail('The active account changed. Reopen your account before restoring.', 403);
      const row = await db.prepare('SELECT revision,updated,ciphertext FROM account_backups WHERE account_id=?').bind(account.id)
        .first<{ revision: number; updated: number; ciphertext: string }>();
      if (!row) return reply({ revision: 0 });
      const workspace = JSON.parse(await openBackup(backupKey, account.id, row.revision, row.ciphertext));
      return reply({ revision: row.revision, updated: row.updated, workspace });
    }
    if (body.action === 'backup-put' && 'workspace' in body) {
      if (body.accountId !== account.id) return fail('The active account changed. Sign in again before saving.', 403);
      if (await db.prepare('SELECT 1 FROM backup_versions WHERE account_id=? LIMIT 1').bind(account.id).first()) {
        return fail('Update your app to save record-based backups.', 409);
      }
      let workspace;
      try { workspace = validateBackup(body.workspace); }
      catch { return fail('The backup contains invalid records.'); }
      const document = JSON.stringify(workspace);
      if (new TextEncoder().encode(document).length > BACKUP_LIMIT) return fail('Backup exceeds the current storage limit.', 413);
      const revision = body.revision + 1;
      const ciphertext = await sealBackup(backupKey, account.id, revision, document);
      const result = body.revision === 0
        ? await db.prepare('INSERT OR IGNORE INTO account_backups SELECT ?, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM backup_versions WHERE account_id=?)').bind(account.id, now, ciphertext, account.id).run()
        : await db.prepare('UPDATE account_backups SET revision=?,updated=?,ciphertext=? WHERE account_id=? AND revision=? AND NOT EXISTS (SELECT 1 FROM backup_versions WHERE account_id=?)')
          .bind(revision, now, ciphertext, account.id, body.revision, account.id).run();
      if (!result.meta.changes) return fail('Another device saved a newer backup. Review and restore it first.', 409);
      return reply({ revision, updated: now });
    }
    return fail('Unknown account action.');
  } catch {
    return fail('Account storage is temporarily unavailable. Try again shortly.', 503);
  }
}
