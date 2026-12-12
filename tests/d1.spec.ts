import { expect, test } from '@playwright/test';
import { demoTrip } from '../lib/demo';
import { accessKey } from '../lib/storage';

test('D1 protects trip access, consumes invites and rejects stale updates', async ({ request }) => {
  test.skip(!process.env.TRIPSPLIT_TEST_D1, 'Run against the local Cloudflare Worker with D1 migrations applied.');
  const trip = demoTrip();
  const owner = accessKey();
  const member = accessKey();
  const outsider = accessKey();
  const token = accessKey();
  const call = (action: string, key: string, extras: object = {}) =>
    request.post('/api/sync', { data: { action, key, id: trip.id, ...extras } });

  expect((await call('create', owner, { trip })).status()).toBe(200);
  try {
    expect((await call('pull', outsider)).status()).toBe(404);
    const revokedToken = accessKey();
    expect((await call('invite', owner, { token: revokedToken, label: 'Revoked guest', expiresIn: 1 })).status()).toBe(200);
    const list = await (await call('invite-list', owner)).json();
    expect(list.invitations).toHaveLength(1);
    expect(list.invitations[0].label).toBe('Revoked guest');
    expect(JSON.stringify(list)).not.toContain(revokedToken);
    expect((await call('invite-list', outsider)).status()).toBe(404);
    expect((await call('invite-revoke', owner, { inviteId: list.invitations[0].id })).status()).toBe(200);
    expect((await call('join', outsider, { token: revokedToken })).status()).toBe(403);
    expect((await call('invite', owner, { token })).status()).toBe(200);
    const joined = await call('join', member, { token });
    expect(joined.status()).toBe(200);
    expect((await joined.json()).revision).toBe(1);
    expect((await call('join', outsider, { token })).status()).toBe(403);
    expect((await call('invite', member, { token: accessKey() })).status()).toBe(404);
    expect((await call('delete', member)).status()).toBe(404);
    const next = { ...trip, title: 'D1 integration update' };
    const pushed = await call('push', member, { trip: next, revision: 1 });
    expect(pushed.status()).toBe(200);
    expect((await pushed.json()).revision).toBe(2);
    expect((await call('push', owner, { trip, revision: 1 })).status()).toBe(409);
    const latest = await call('pull', owner);
    expect(await latest.json()).toMatchObject({ revision: 2, trip: { title: next.title } });
    const receipt = { ...trip.expenses[0], id: crypto.randomUUID(), title: 'Retry-safe addition' };
    const change = { before: null, expenseId: receipt.id, expense: receipt };
    expect((await call('expense', outsider, change)).status()).toBe(404);
    const committed = await call('expense', member, change);
    expect(committed.status()).toBe(200);
    expect((await committed.json()).revision).toBe(3);
    const replay = await call('expense', member, change);
    expect((await replay.json()).revision).toBe(3);
    const canonical = await (await call('pull', owner)).json();
    expect(canonical.trip.expenses.filter((item: { id: string }) => item.id === receipt.id)).toHaveLength(1);
    expect((await call('revoke', owner)).status()).toBe(200);
    expect((await call('pull', member)).status()).toBe(404);
  } finally {
    expect((await call('delete', owner)).status()).toBe(200);
  }
  expect((await call('pull', owner)).status()).toBe(404);
});

test('an invitation opens a shared trip on a separate device', async ({ page, browser, baseURL }) => {
  test.skip(!process.env.TRIPSPLIT_TEST_D1, 'Run against the local Cloudflare Worker with D1 migrations applied.');
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore the demo' }).click();
  const receiptImage = await page.screenshot({ type: 'png' });
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByLabel('Expense name').fill('Shared hotel receipt');
  await page.getByLabel('Amount', { exact: true }).fill('24.10');
  await page.getByLabel(/Receipt image/).setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: receiptImage });
  await page.getByRole('dialog').getByRole('button', { name: 'Add expense' }).click();
  await page.getByRole('button', { name: 'Invite friends' }).click();
  await page.getByRole('button', { name: 'Generate invite' }).click();
  const link = page.getByRole('textbox', { name: 'Invite link' });
  await expect(link).toBeVisible();
  const guest = await browser.newContext({ baseURL });
  try {
    const phone = await guest.newPage();
    await phone.goto(await link.inputValue());
    await phone.getByRole('button', { name: 'Join trip' }).click();
    await expect(phone.getByRole('heading', { name: 'Gold Coast Getaway' })).toBeVisible();
    await phone.getByRole('button', { name: 'Edit Shared hotel receipt' }).click();
    await expect(phone.getByRole('link', { name: 'Download receipt' })).toHaveAttribute('href', /^data:image\/jpeg;base64,/);
    await phone.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await phone.getByRole('button', { name: 'Add expense' }).click();
    await phone.getByLabel('Expense name').fill('Shared parking');
    await phone.getByLabel('Amount', { exact: true }).fill('12.00');
    await phone.getByRole('dialog').getByRole('button', { name: 'Add expense' }).click();
    await expect(phone.getByRole('button', { name: 'Edit Shared parking' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit Shared parking' })).toBeVisible({ timeout: 18000 });
  } finally {
    await guest.close();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Edit trip', exact: true }).click();
    const deleted = page.waitForResponse(response => response.url().endsWith('/api/sync') &&
      response.request().postDataJSON()?.action === 'delete' && response.ok());
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await deleted;
  }
});
