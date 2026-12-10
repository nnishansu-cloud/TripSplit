# TripSplit

**Travel together. Split smarter.**

TripSplit is a mobile-first, installable PWA for planning group trips and sharing expenses. It uses Next.js, TypeScript, Tailwind CSS, Cloudflare Workers and Cloudflare D1. The app requires no paid API, exchange-rate feed or email provider.

## Local development

Use Node.js 24 LTS and npm.

```sh
npm ci
npm run dev
```

Go to `http://localhost:3000`. The first visit opens a sample Gold Coast trip with four travellers. Delete it in **Edit trip** or create your own trip with **New trip**. Reopen the demo from **Settings**.

Ordinary Next.js development supports all device-local features. Run the built Worker with local D1 for invitations and synchronisation.

```sh
npx wrangler d1 migrations apply tripsplit --local
npm run worker:build
npm run preview -- --ip 127.0.0.1 --port 8787
```

## Deploy with Cloudflare's free plan

1. Sign into a Cloudflare account with Workers Free and D1 access via `npx wrangler login`.
2. Run `npx wrangler d1 create tripsplit`. Replace the placeholder `database_id` in `wrangler.jsonc` with the output ID. Keep the binding named `DB`.
3. Run `npx wrangler d1 migrations apply tripsplit --remote`.
4. Run `npm run worker:build` and `npm run deploy`. Open the HTTPS Workers URL printed by Wrangler.
5. On iPhone, open Safari's Share menu and choose **Add to Home Screen**. On Android, use Chrome's **Install app** menu. Launch once online so the service worker can cache the shell for offline use.

For CI, configure an account ID and a scoped Workers/D1 deployment token as CI secrets. Free-plan limits apply. No credentials are required by or included in the client bundle.

## Group access and offline changes

- Trips start on the current device. **Invite friends** uploads the trip to D1 and generates a single-use link that expires in 24 hours. The token travels in the URL fragment and is sent to the Worker in the join request. Each guest receives separate device-bound access and can edit shared trip records. Add the guest's display name under **Travellers** to include them in the ledger.
- Only the owner device can generate invitations, revoke group access or delete the shared trip. Private access keys are kept in the current browser's IndexedDB and stored as hashes in D1. Keep access to the owner browser profile until the trip is finished. There is no account login or account recovery. Revoking access prevents future server access, while copies previously downloaded to devices may still be available offline.
- Shared edits persist locally first and sync while online. Concurrent writes are revision-checked. If two devices edit the same revision, use **Settings** to keep the device or cloud version. Keeping one version replaces the other version of the full trip.
- Personal packing items stay in this browser. The shared checklist syncs with the trip. Clearing site data erases local-only records and access keys. Device-local records are available to anyone with access to that browser profile.
- Receipt images support JPG, PNG and WebP up to 250 KB per image. Cloud sync limits each request to 900 KB. Groups with many receipts can remove older images to stay within that limit.

## Financial calculations

Money is stored and exported as integer minor units. Manual FX rates represent units of the trip currency per unit of the original currency. Conversions round half up, and split remainders are assigned deterministically so shares sum exactly to the expense. Unequal shares are entered in the expense's original currency. Trip currency can be changed before recording expenses or repayments. Settlements minimise the number of transfers for up to 12 nonzero balances and use a bounded greedy algorithm for larger groups. Recording a repayment updates the ledger and does not initiate a money transfer.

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
PLAYWRIGHT_BASE_URL=http://127.0.0.1:8787 TRIPSPLIT_TEST_D1=1 npm run test:e2e
```

Set `CHROMIUM_PATH` to use a system Chromium executable. Tests cover financial rounding, split methods, settlements, device persistence, mobile navigation, offline launch, and D1 access and revision checks.
