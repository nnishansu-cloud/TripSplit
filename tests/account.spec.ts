import { expect, test, type BrowserContext, type Page } from '@playwright/test';

async function authenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true }
  });
  return { cdp, authenticatorId };
}

test('passkey account, backup restore, profile, recovery and revocation', async ({ page, context, browser, baseURL }) => {
  test.skip(!process.env.TRIPSPLIT_TEST_D1, 'Requires local D1 and an account backup key.');
  test.setTimeout(90000);
  const original = await authenticator(context, page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Better trips/ })).toBeVisible();
  await page.getByRole('button', { name: 'Explore the demo' }).click();
  await page.getByRole('button', { name: 'Settings and profile' }).click();
  await page.getByRole('button', { name: 'Account & backup' }).click();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Display name').fill('Test Traveller');
  await page.getByLabel('Account handle').fill('traveller-' + crypto.randomUUID().slice(0, 8));
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery code' })).toBeVisible({ timeout: 12000 });
  const code = await page.locator('.recovery-card code').innerText();
  expect(code).toMatch(/^[a-f0-9]{64}$/);
  expect((await context.cookies()).find(cookie => cookie.name.endsWith('ts_session'))).toMatchObject({
    httpOnly: true, sameSite: 'Strict', secure: baseURL?.startsWith('https:') ?? false
  });
  await page.getByRole('button', { name: 'I saved it' }).click();
  await page.getByLabel('Display name').fill('Updated Traveller');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile updated.')).toBeVisible();
  await page.getByRole('button', { name: 'Back up this device' }).click();
  await expect(page.getByText('Backup saved. Automatic backup is on for this session.')).toBeVisible();
  const http = (data: object) => page.request.post('/api/account', { headers: { origin: baseURL! }, data });
  const profile = (await (await http({ action: 'me' })).json()).account;
  const saved = await (await http({ action: 'records-head', accountId: profile.id })).json();
  expect(saved.revision).toBe(1);
  expect((await http({ action: 'records-head', accountId: crypto.randomUUID() })).status()).toBe(403);
  const manifest = await (await http({ action: 'records-version', accountId: profile.id, revision: 1 })).json();
  const record = manifest.records[0];
  expect((await http({ action: 'records-get', accountId: crypto.randomUUID(), revision: 1, digest: record.digest })).status()).toBe(403);
  expect((await http({ action: 'records-get', accountId: profile.id, revision: 2, digest: record.digest })).status()).toBe(404);
  expect((await http({ action: 'records-commit', accountId: profile.id, revision: 0, operation: crypto.randomUUID(), records: manifest.records })).status()).toBe(409);
  const recoveryDigest = 'f'.repeat(64);
  expect((await http({ action: 'records-commit', accountId: profile.id, revision: 1, operation: crypto.randomUUID(), records: [{ key: 'settings', digest: recoveryDigest }] })).status()).toBe(409);
  expect((await (await http({ action: 'records-head', accountId: profile.id })).json()).revision).toBe(1);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Packing' }).click();
  await page.getByRole('textbox', { name: 'Item name' }).fill('Automatic backup check');
  await page.getByRole('button', { name: 'Add item' }).click();
  await expect.poll(async () => (await (await http({ action: 'records-head', accountId: profile.id })).json()).revision, { timeout: 15000 }).toBe(2);
  const credentials = await original.cdp.send('WebAuthn.getCredentials', { authenticatorId: original.authenticatorId });
  expect(credentials.credentials).toHaveLength(1);

  const crossDevice = await browser.newContext({ baseURL });
  const recovery = await browser.newContext({ baseURL });
  try {
    const second = await crossDevice.newPage();
    const installed = await authenticator(crossDevice, second);
    await installed.cdp.send('WebAuthn.addCredential', { authenticatorId: installed.authenticatorId, credential: credentials.credentials[0] });
    await second.goto('/');
    await second.getByRole('button', { name: 'Sign in or create account' }).click();
    await second.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(second.getByLabel('Display name')).toHaveValue('Updated Traveller');
    await second.getByRole('button', { name: 'Restore missing trips' }).click();
    await expect(second.getByText('Missing trips restored. Existing device records were preserved.')).toBeVisible();
    await second.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(second.getByRole('heading', { name: 'Gold Coast Getaway' })).toBeVisible();
    await second.getByRole('navigation').getByRole('button', { name: 'Packing' }).click();
    await expect(second.getByRole('checkbox', { name: 'Automatic backup check' })).toBeVisible();

    const third = await recovery.newPage();
    await authenticator(recovery, third);
    await third.goto('/');
    await third.getByRole('button', { name: 'Sign in or create account' }).click();
    await third.getByRole('button', { name: 'Recover account' }).click();
    await third.getByLabel('Recovery code').fill(code);
    await third.getByRole('button', { name: 'Replace lost passkeys' }).click();
    await expect(third.getByRole('heading', { name: 'Save your recovery code' })).toBeVisible();
    expect(await third.locator('.recovery-card code').innerText()).not.toBe(code);
    const oldSession = await second.request.post('/api/account', { headers: { origin: baseURL! }, data: { action: 'me' } });
    expect(await oldSession.json()).toEqual({ account: null });
    const replay = await second.request.post('/api/account', { headers: { origin: baseURL! }, data: { action: 'recover-options', code } });
    expect(replay.status()).toBe(401);
    await third.getByRole('button', { name: 'I saved it' }).click();
    await third.getByRole('button', { name: 'Restore missing trips' }).click();
    await expect(third.getByText('Missing trips restored. Existing device records were preserved.')).toBeVisible();
    await expect(third.getByRole('progressbar', { name: 'Encrypted backup storage' })).toBeVisible();
    await third.getByText('Backup history', { exact: true }).click();
    await expect(third.getByRole('button', { name: 'Recover copies' })).toHaveCount(2);
    await third.getByRole('button', { name: 'Recover copies' }).last().click();
    await expect(third.getByText('Recovery copies added to this device.')).toBeVisible();
  } finally {
    await crossDevice.close();
    await recovery.close();
  }
});

test('account rejects cross-origin, unauthenticated and replayed proof requests', async ({ request, baseURL }) => {
  test.skip(!process.env.TRIPSPLIT_TEST_D1, 'Requires local D1.');
  const post = (data: object, origin = baseURL!) => request.post('/api/account', { headers: { origin }, data });
  expect((await post({ action: 'login-options' }, 'https://other.example')).status()).toBe(403);
  expect((await post({ action: 'backup-get', accountId: crypto.randomUUID() })).status()).toBe(401);
  expect((await post({ action: 'login-finish', credential: { id: 'fake' } })).status()).toBe(401);
  const challenge = await post({ action: 'login-options' });
  expect(challenge.status()).toBe(200);
  expect(challenge.headers()['set-cookie']).toContain('HttpOnly; SameSite=Strict');
  const proof = { action: 'login-finish', credential: { id: 'fake' } };
  expect(await (await post(proof)).json()).toEqual({ error: 'Could not verify this passkey.' });
  expect(await (await post(proof)).json()).toEqual({ error: 'Start sign-in again.' });
});
