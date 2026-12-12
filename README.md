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
- **Account & backup** uploads encrypted, content-addressed records. A trip header, each expense, each receipt and workspace settings can be stored and repaired independently. Existing records are reused. A new recovery version becomes visible only after all referenced objects exist and the previous revision matches. Save or restore once to enable automatic backup for the current app session.
- Restore missing trips on another device without overwriting local copies. From **Backup history**, recover an older version as independent trip copies without changing shared groups. Up to five record-based versions are retained, plus any existing legacy snapshot. The backup includes trip access keys, receipt images and personal packing lists. Enable it only in a browser profile you trust. Signing out ends the remote session and preserves the local workspace. Trip group access stays available to people who already hold a group key.

## Release gate for Version 2

The development branch must pass staging validation and receive explicit production approval. The versioned `wrangler.staging.jsonc` targets only the `tripsplit-v2-staging` Worker and database. Its backup key is separate from production. [Hosted staging](https://tripsplit-v2-staging.nutrinepal.workers.dev/) The deployed Version 1.0 Worker and its existing D1 database remain in service until then.

1. Use Workers Free. For staging, select a separate Worker and D1 database. Verify passkeys on the intended staging hostname and keep staging credentials separate.
2. After production approval, record the current Worker version and take a D1 export or confirm the Time Travel recovery point. Reuse the existing production `tripsplit` D1 database. Set its ID in the deployment copy of `wrangler.jsonc`, keeping the binding named `DB`.
3. Set `TRIPSPLIT_ORIGIN` to the exact HTTPS origin users visit, such as `https://tripsplit.example.com`. Configure the Worker secret `TRIPSPLIT_BACKUP_KEY` using 32 random bytes encoded as 64 lowercase hexadecimal characters. Store a protected copy of the key. Changing or losing it makes current backups unreadable. Never commit the key.
4. Apply `npx wrangler d1 migrations apply tripsplit --remote` against that deployment configuration. `0002_accounts.sql` and `0003_record_backups.sql` are additive. Both must be applied before running the upgraded Worker. Old Workers and IndexedDB workspaces continue to use the original trip tables and store.
5. Publish the approved build to the existing TripSplit hostname and run the smoke tests. To roll back, select the previous TripSplit Worker version. Leave the additive tables in place to retain Version 2 accounts and backups.

## Group access and offline changes

- Trips start on the current device. **Invite friends** uploads the trip to D1 and generates a single-use link that expires after 1, 24 or 72 hours. The token travels in the URL fragment and is sent to the Worker in the join request. Each guest receives separate device-bound access and can edit shared trip records. Add the guest's display name under **Travellers** to include them in the ledger.
- Only the owner device can generate invitations, revoke group access or delete the shared trip. Private access keys are kept in the current browser's IndexedDB and stored as hashes in D1. Keep access to the owner browser profile until the trip is finished. The owner can revoke pending invitations individually. Revoking access prevents future server access, while copies previously downloaded to devices may still be available offline.
- Shared edits persist locally first and sync while online. Concurrent writes are revision-checked. If two devices edit the same revision, use **Settings** to keep the device or cloud version. Keeping one version replaces the other version of the full trip.
- Personal packing items stay in this browser and travel with an opted-in account backup. The shared checklist syncs with the trip. Clearing site data erases local-only records and access keys. Device-local records are available to anyone with access to that browser profile.
- Select HEIC/HEIF, JPEG, PNG or WebP files up to 15 MB. TripSplit uses native decoding where available, fetches the HEIC fallback on demand and re-encodes on-device, targeting a JPEG up to 150 KB. Small images may be below 50 KB. Crop to the receipt if small print is hard to read. The fallback decoder may require an online first use. [heic-to source and LGPL-3.0 license](https://github.com/hoppergee/heic-to) Group receipt bytes sync separately from financial records and are only served to an authorised owner or member of the group.

## Free storage and limits

Cloudflare documents an R2 free allowance, but R2 requires subscription checkout to activate. This release uses the encrypted D1 fallback exclusively. No R2 bucket or billing activation is required. [R2 setup](https://developers.cloudflare.com/r2/get-started/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)

- The app caps encrypted object storage at 100 MB per account, 90 MB per shared trip, and 320 MB across the Worker database. Account storage usage, including history and pending uploads, is shown in **Account & backup**. A backup allows up to 12,000 references, and each uploaded record is limited to 350 KB. Workers Free and D1's platform quotas still apply. Large groups may reach the storage budget before the expense-count limit.
- Receipts and backup records are AES-GCM encrypted with a unique IV and scope-bound associated data. SHA-256 hashes identify duplicate uploads within an account or a trip owner scope. TripSplit's Worker can decrypt data after checking account or group membership. This is encryption at rest, not end-to-end encryption.
- Interrupted uploads can be retried. Completed manifests are committed atomically with an expected revision and a retry identifier. Unreferenced objects older than 48 hours are eligible for bounded cleanup during normal writes and by the scheduled Worker every six hours. Restorable versions and receipts used by current trips are excluded.
- Existing inline receipt documents and legacy backups remain readable. New clients migrate receipts to separate objects on their next successful upload. Browser-local IndexedDB data keeps its existing shape for offline access. When rolling back, old clients still read financial records, but require the upgraded Worker and client to render receipts stored separately.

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

Set `CHROMIUM_PATH` to use a system Chromium executable. Set `TRIPSPLIT_IPHONE=1` for an iPhone 13 viewport in Chromium. Set `TRIPSPLIT_HEIC_FIXTURE` to a local HEIC image for the decode test and `TRIPSPLIT_STRESS=1` to run the bulk test on isolated local D1. Hosted smoke tests should omit the stress flag. Tests cover financial rounding, split methods, settlements, device persistence, mobile navigation, offline launch, receipt compression, invitation expiry controls and revocation, virtual-authenticator registration and sign-in, recovery replay and session revocation, encrypted backups, and migration of a populated Version 1 database.

## Smart receipt scanner

Choose **Scan receipt** from a trip. **Open camera** requests the phone's rear camera through the browser's file picker. You can also select HEIC/HEIF, JPEG, PNG, WebP or PDF files. OCR runs on the device using self-hosted Tesseract.js and English trained data. PDF.js rasterizes up to five pages locally. The first scan of each format may need internet access to cache its worker, language model and decoder. No receipt bytes or OCR text are sent to external services.

Review the extracted merchant, date, currency, lines and adjustments. A gold **check** label marks low confidence, missing or ambiguous data, and inconsistent totals. The English model recognises common Latin-script layouts, Australian GST and several international tax labels and money formats. Verify foreign-language text, decimal separators and tax inclusion. Mark GST as included if the prices are already GST-inclusive. Set the foreign-currency exchange rate manually.

Assign each line to one traveller or share it using equal, percentage or custom amounts. Line totals are the amounts charged for each item. The app distributes bill-level adjustments in proportion to assigned item costs and allocates remainder cents deterministically. The final bill must reconcile before it can be saved. The expense contributes to balances and settlements in the same way as other TripSplit expenses.

Duplicate warnings compare the file checksum or the reviewed merchant, date, currency and amount within the trip. The reviewed bill is saved by default. **Keep compressed receipt image** retains the compressed photo or the first page of a PDF. Camera originals in the Photos app are unaffected. Existing encrypted backup and group sync storage handle itemised expenses without a new migration.

Input files are limited to 15 MB. OCR rasters are limited to 3.2 million pixels per page. Images are handled one at a time, and scan workers are released after use. The on-device decoder, WebAssembly heap and browser may use additional memory. Retake blurry photos under even light and crop to the receipt if the scan is hard to read.

[OCR runtime](https://github.com/naptha/tesseract.js) · [PDF renderer](https://github.com/mozilla/pdf.js)

Run the OCR fixture suite with `npm run test:e2e -- tests/scanner.spec.ts`. Set `TRIPSPLIT_IPHONE=1` for an iPhone 13 viewport and `TRIPSPLIT_WEBKIT=1` to use an installed Playwright WebKit browser. The printed fixture score counts exact field matches, ignoring letter case and equivalent numeric formatting. The Chromium run also records retained page JavaScript heap after five scans. Neither measurement establishes accuracy or total memory use on physical iPhones.

### Shared expense synchronisation

Each group uses one authorised D1 trip. Expense saves and deletes are queued in IndexedDB before upload. Stable expense IDs and expected record versions let different expenses sync independently and keep retries idempotent. If two members change the same expense, both versions remain available until you pick one in **Settings**. **Save a local copy** preserves a separate draft before resolving older whole-trip conflicts. Legacy devices may need to review stale drafts because older saves recorded only a whole-trip revision.

Open trips check for changes about every five seconds while active, with a slower interval when idle. Returning to a visible PWA or reconnecting also triggers sync. The app shows **Syncing**, **Synced**, **Offline** or **Failed**. Mobile operating systems can suspend background tabs and PWAs, so foreground the app to resume. A guest's invitation label is used in new-expense notifications. Optional shared images are downloaded only when opened, after membership is checked, so image transfers never block the financial records. Previously downloaded images are available offline.

The additive `0004_trip_activity.sql` migration adds invitation labels and a bounded activity history without replacing existing trip or receipt tables.
