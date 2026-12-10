import { expect, test } from '@playwright/test';

test('mobile navigation, expense editing and persistence', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore the demo' }).click();
  await expect(page.getByRole('heading', { name: 'Gold Coast Getaway' })).toBeVisible();
  const navigation = page.getByRole('navigation', { name: 'Mobile navigation' });
  await navigation.getByRole('button', { name: 'Expenses' }).click();
  await expect(navigation.getByRole('button', { name: 'Expenses' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByLabel('Expense name').fill('Ferry tickets');
  await page.getByLabel('Amount', { exact: true }).fill('42.50');
  await page.getByLabel('Split method').selectOption('Percentage');
  for (const name of ['Sophie', 'Liam', 'Mia', 'Noah']) await page.getByLabel(name + ' share').fill('25');
  await page.getByRole('dialog').getByRole('button', { name: 'Add expense' }).click();
  await expect(page.getByRole('button', { name: 'Edit Ferry tickets' })).toContainText('$42.50');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Edit Ferry tickets' })).toBeVisible();
  await navigation.getByRole('button', { name: 'Settle up' }).click();
  await expect(page.getByRole('heading', { name: 'Suggested repayments' })).toBeVisible();
  const link = await page.getByRole('link', { name: 'Share on WhatsApp' }).getAttribute('href');
  expect(link).toContain('https://wa.me/?text=');
  expect(decodeURIComponent(link ?? '')).toContain('Gold Coast Getaway (AUD)');
  await page.getByRole('button', { name: 'Record', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Record repayment' }).click();
  await expect(page.getByRole('button', { name: 'Remove repayment' })).toBeVisible();
  await navigation.getByRole('button', { name: 'Itinerary' }).click();
  await expect(page.getByText('Burleigh Head National Park walk')).toBeVisible();
  await navigation.getByRole('button', { name: 'Packing' }).click();
  await page.getByRole('button', { name: 'Personal' }).click();
  await page.getByRole('textbox', { name: 'Item name' }).fill('Passport');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByRole('checkbox', { name: 'Passport' }).check();
  await page.reload();
  await navigation.getByRole('button', { name: 'Packing' }).click();
  await page.getByRole('button', { name: 'Personal' }).click();
  await expect(page.getByRole('checkbox', { name: 'Passport' })).toBeChecked();
});

test('cold offline reload keeps the app and allows edits', async ({ page, context }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore the demo' }).click();
  await expect(page.getByRole('heading', { name: 'Gold Coast Getaway' })).toBeVisible();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('Offline. Changes are saved on this device.')).toBeVisible();
  await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Packing' }).click();
  await page.getByRole('textbox', { name: 'Item name' }).fill('Offline towel');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.reload();
  await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Packing' }).click();
  await expect(page.getByRole('checkbox', { name: 'Offline towel' })).toBeVisible();
});

test('create and edit a trip, manage itinerary, and export CSV', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore the demo' }).click();
  await expect(page.getByRole('heading', { name: 'Gold Coast Getaway' })).toBeVisible();
  await page.getByRole('button', { name: 'New trip' }).click();
  await page.getByLabel('Trip name').fill('Hobart Weekend');
  await page.getByLabel('Destination').fill('Tasmania');
  await page.getByLabel('Your name').fill('Casey');
  await page.getByLabel('Budget', { exact: true }).fill('700.00');
  await page.getByRole('button', { name: 'Create trip', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hobart Weekend' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit trip', exact: true }).click();
  await page.getByLabel('Trip name').fill('Hobart Escape');
  await page.getByRole('button', { name: 'Save trip' }).click();
  await expect(page.getByRole('heading', { name: 'Hobart Escape' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
  await nav.getByRole('button', { name: 'Itinerary' }).click();
  await page.getByRole('button', { name: 'Add activity' }).click();
  await page.getByLabel('Activity name').fill('Salamanca Market');
  await page.getByLabel('Local time').fill('10:15');
  await page.getByRole('dialog').getByRole('button', { name: 'Add activity' }).click();
  await expect(page.getByRole('button', { name: /Salamanca Market/ })).toContainText('10:15');
  await nav.getByRole('button', { name: 'Expenses' }).click();
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await exported).suggestedFilename()).toBe('tripsplit-expenses.csv');
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(page.locator('html')).toHaveClass('dark');
  await nav.getByRole('button', { name: 'Overview' }).click();
  await page.getByRole('button', { name: 'Edit trip', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Gold Coast Getaway' })).toBeVisible();
});

test('automatic receipt compression keeps a large image attachable', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore the demo' }).click();
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1100;
    canvas.height = 1100;
    const ctx = canvas.getContext('2d')!;
    const pixels = ctx.createImageData(canvas.width, canvas.height);
    for (let offset = 0; offset < pixels.data.length; offset += 4) {
      pixels.data[offset] = (offset * 6173 >>> 11) % 256;
      pixels.data[offset + 1] = (offset * 17297 >>> 9) % 256;
      pixels.data[offset + 2] = (offset * 1327 >>> 5) % 256;
      pixels.data[offset + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const raw = Buffer.from(image, 'base64');
  expect(raw.length).toBeGreaterThan(250_000);
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByLabel('Expense name').fill('Hotel receipt');
  await page.getByLabel('Amount', { exact: true }).fill('15.00');
  await page.getByLabel(/Receipt image/).setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: raw });
  await page.getByRole('dialog').getByRole('button', { name: 'Add expense' }).click();
  await page.getByRole('button', { name: 'Edit Hotel receipt' }).click();
  const receipt = await page.getByRole('link', { name: 'Download receipt' }).getAttribute('href');
  expect(receipt).toMatch(/^data:image\/jpeg;base64,/);
  expect(Buffer.from(receipt!.split(',')[1], 'base64').length).toBeLessThanOrEqual(150_000);
});

test('HEIC on a mobile viewport decodes to a compressed JPEG receipt', async ({ page }) => {
  const fixture = process.env.TRIPSPLIT_HEIC_FIXTURE;
  test.skip(!fixture, 'Set TRIPSPLIT_HEIC_FIXTURE to an actual HEIC image.');
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore the demo' }).click();
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByLabel('Expense name').fill('HEIC hotel receipt');
  await page.getByLabel('Amount', { exact: true }).fill('19.20');
  await page.getByLabel(/Receipt image/).setInputFiles(fixture!);
  await page.getByRole('dialog').getByRole('button', { name: 'Add expense' }).click();
  await page.getByRole('button', { name: 'Edit HEIC hotel receipt' }).click({ timeout: 20_000 });
  const receipt = await page.getByRole('link', { name: 'Download receipt' }).getAttribute('href');
  expect(receipt).toMatch(/^data:image\/jpeg;base64,/);
  expect(Buffer.from(receipt!.split(',')[1], 'base64').length).toBeLessThanOrEqual(150_000);
});
