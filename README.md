# TripSplit

**Travel together. Split smarter.**

TripSplit is a mobile-first, installable PWA for planning group trips and sharing expenses. It uses Next.js, TypeScript, Tailwind CSS, Cloudflare Workers and Cloudflare D1. The app requires no paid API, exchange-rate feed or email provider.

## Local development

Use Node.js 24 LTS and npm.

```sh
npm ci
npm run dev
```

Go to `http://localhost:3000`. The welcome screen offers a new trip, account access, or a four-traveller Gold Coast demo. Existing workspaces open without an import step.

Ordinary Next.js development supports all device-local features. Run the built Worker with local D1 for invitations and synchronisation.

```sh
umask 077
test -f .dev.vars || printf 'TRIPSPLIT_BACKUP_KEY=%s\n' "$(openssl rand -hex 32)" > .dev.vars
npx wrangler d1 migrations apply tripsplit --local
npm run worker:build
npm run preview -- --ip 127.0.0.1 --port 8787
```

Open the Worker at `http://localhost:8787` for passkey testing. Chromium requires a valid domain such as `localhost` for the passkey relying-party ID.

## Authentication and cloud backup

We evaluated hosted identity free tiers, OAuth-only sign-in, passwords plus email recovery, and passkeys. Hosted options such as Supabase Auth and Auth0 introduce an external tenant and quota dependencies. OAuth-only requires an external identity account. Passwords and email recovery require a strong hashing budget and a deliverable recovery channel. TripSplit uses WebAuthn with SimpleWebAuthn, D1-backed sessions and high-entropy recovery codes. It needs no hosted identity provider, paid integration or email delivery. [WebAuthn](https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API) · [Supabase Auth pricing](https://supabase.com/pricing) · [Auth0 pricing](https://auth0.com/pricing)

- Passkeys require HTTPS or local loopback and are scoped to the deployment hostname. A synced passkey, cross-device authenticator, or an extra enrolled passkey can sign in on another device. Lose all passkeys and the recovery code and the account cannot be recovered. Keep the code in a password manager.
- Account recovery consumes the code, replaces the passkeys, revokes sessions, and issues a new code. Recovery codes and session tokens are stored as hashes. Account endpoints are same-origin, session cookies are HttpOnly and SameSite=Strict, and production cookies are Secure.
- **Account & backup** saves an encrypted workspace snapshot to D1. Save or restore once to enable automatic backups for the current app session. New devices can sign in and restore missing trips. To protect local edits, restores keep the local copy when a trip ID already exists. Shared trips then reconcile via normal group sync. This is a snapshot backup, with one retained cloud version per account and a 1.2 MB plaintext size limit.
- The backup includes trip access keys, receipt images and personal packing lists. Enable it only in a browser profile you trust. Signing out ends the remote session and preserves the local workspace. Trip group access stays available to people who already hold a group key.

## Release gate for Version 2

The development branch must pass staging validation and receive explicit production approval. The deployed Version 1.0 Worker and its existing D1 database remain in service until then.

1. Use Workers Free. For staging, select a separate Worker and D1 database. Verify passkeys on the intended staging hostname and keep staging credentials separate.
2. After production approval, record the current Worker version and take a D1 export or confirm the Time Travel recovery point. Reuse the existing production `tripsplit` D1 database. Set its ID in the deployment copy of `wrangler.jsonc`, keeping the binding named `DB`.
3. Set `TRIPSPLIT_ORIGIN` to the exact HTTPS origin users visit, such as `https://tripsplit.example.com`. Configure the Worker secret `TRIPSPLIT_BACKUP_KEY` using 32 random bytes encoded as 64 lowercase hexadecimal characters. Store a protected copy of the key. Changing or losing it makes current backups unreadable. Never commit the key.
4. Apply `npx wrangler d1 migrations apply tripsplit --remote` against that deployment configuration. `0002_accounts.sql` only adds tables and indexes. Old Workers and IndexedDB workspaces continue to use the original trip tables and store.
5. Publish the approved build to the existing TripSplit hostname and run the smoke tests. To roll back, select the previous TripSplit Worker version. Leave the additive tables in place to retain Version 2 accounts and backups.

## Group access and offline changes

- Trips start on the current device. **Invite friends** uploads the trip to D1 and generates a single-use link that expires after 1, 24 or 72 hours. The token travels in the URL fragment and is sent to the Worker in the join request. Each guest receives separate device-bound access and can edit shared trip records. Add the guest's display name under **Travellers** to include them in the ledger.
- Only the owner device can generate invitations, revoke group access or delete the shared trip. Private access keys are kept in the current browser's IndexedDB and stored as hashes in D1. Keep access to the owner browser profile until the trip is finished. The owner can revoke pending invitations individually. Revoking access prevents future server access, while copies previously downloaded to devices may still be available offline.
- Shared edits persist locally first and sync while online. Concurrent writes are revision-checked. If two devices edit the same revision, use **Settings** to keep the device or cloud version. Keeping one version replaces the other version of the full trip.
- Personal packing items stay in this browser and travel with an opted-in account backup. The shared checklist syncs with the trip. Clearing site data erases local-only records and access keys. Device-local records are available to anyone with access to that browser profile.
- Select JPEG, PNG or WebP receipt files up to 15 MB. TripSplit re-encodes each on-device as JPEG under 250 KB, removing embedded metadata. Cloud sync limits each request to 900 KB. Groups with many receipts can remove older images to stay within that limit.

## Financial calculations

Money is stored and exported as integer minor units. Manual FX rates represent units of the trip currency per unit of the original currency. Conversions round half up, and split remainders are assigned deterministically so shares sum exactly to the expense. Unequal shares are entered in the expense's original currency. Trip currency can be changed before recording expenses or repayments. Settlements minimise the number of transfers for up to 12 nonzero balances and use a bounded greedy algorithm for larger groups. Recording a repayment updates the ledger and does not initiate a money transfer. WhatsApp sharing opens a preview of the trip name and suggested repayments, and lets the sender choose the recipients.

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Run the D1 integration test against the local Worker started above.

```sh
PLAYWRIGHT_BASE_URL=http://localhost:8787 TRIPSPLIT_TEST_D1=1 npm run test:e2e
```

Set `CHROMIUM_PATH` to use a system Chromium executable. Tests cover financial rounding, split methods, settlements, device persistence, mobile navigation, offline launch, receipt compression, invitation expiry controls and revocation, virtual-authenticator registration and sign-in, recovery replay and session revocation, encrypted backups, and migration of a populated Version 1 database.
