import { expect, test, type Page } from '@playwright/test';
import { receiptFixtures } from './receipt-fixtures';

const name = (title: string) => ({ name: 'Edit ' + title, exact: true });
const button = (page: Page, title: string) => page.getByRole('button', { name: title, exact: true });
const status = (page: Page) => page.getByRole('status', { name: 'Trip sync status' });
async function expenses(page: Page) {
  await page.getByRole('navigation').getByRole('button', { name: 'Expenses', exact: true }).click();
}
async function add(page: Page, title: string, price: string) {
  await button(page, 'Add expense').click();
  await page.getByLabel('Expense name').fill(title);
  await page.getByLabel('Amount', { exact: true }).fill(price);
  await page.getByRole('dialog').getByRole('button', { name: 'Add expense', exact: true }).click();
}
async function invite(owner: Page, guest: Page, label: string) {
  await button(owner, 'Invite friends').click();
  await owner.getByLabel('Guest label (optional)').fill(label);
  await button(owner, 'Generate invite').click();
  const link = owner.getByRole('textbox', { name: 'Invite link' });
  await expect(link).toBeVisible();
  await guest.goto(await link.inputValue());
  await button(guest, 'Join trip').click();
  await expect(guest.getByRole('heading', { name: 'Gold Coast Getaway' })).toBeVisible();
  await button(owner, 'Cancel').click();
}
async function expectExpense(page: Page, title: string) {
  await expect(page.getByRole('button', name(title))).toBeVisible({ timeout: 18000 });
}

test('three independent trip members sync offline adds, receipt scans, edits, conflicts and deletions without refresh', async ({ page: owner, browser, baseURL }) => {
  test.skip(!process.env.TRIPSPLIT_TEST_D1, 'Requires an isolated or staging D1 database.');
  test.setTimeout(180000);
  const alexContext = await browser.newContext({ baseURL });
  const samContext = await browser.newContext({ baseURL });
  const alex = await alexContext.newPage();
  const sam = await samContext.newPage();
  try {
    await owner.goto('/');
    await button(owner, 'Explore the demo').click();
    await invite(owner, alex, 'Alex');
    await invite(owner, sam, 'Sam');
    await Promise.all([owner, alex, sam].map(expenses));
    await expect(status(alex)).toHaveText('Synced');

    // Both guests started from the same server revision before Alex went offline.
    await alexContext.setOffline(true);
    await expect(status(alex)).toHaveText('Offline');
    await add(alex, 'Alex offline parking', '12.00');
    await add(sam, 'Sam added transit', '18.00');
    await expectExpense(owner,'Sam added transit');
    await expect(owner.getByRole('button', name('Alex offline parking'))).toHaveCount(0);
    await alexContext.setOffline(false);
    await expectExpense(owner,'Alex offline parking');
    await expectExpense(sam,'Alex offline parking');
    await expectExpense(alex,'Sam added transit');
    await expect(status(alex)).toHaveText('Synced', { timeout: 18000 });

    const png = await alex.evaluate(lines => {
      const canvas = document.createElement('canvas');
      canvas.width = 980; canvas.height = 110 + lines.length * 52;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#111'; ctx.font = '34px monospace';
      lines.forEach((line, index) => ctx.fillText(line,48,68 + index * 52));
      return canvas.toDataURL('image/png').split(',')[1];
    }, receiptFixtures[0].lines);
    await button(alex,'Scan receipt').click();
    await alex.getByLabel('Choose receipt file').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from(png,'base64') });
    await expect(alex.getByRole('heading',{name:'Review receipt'})).toBeVisible({ timeout: 65000 });
    await alex.getByLabel('Paid by').selectOption({ label: 'Liam' });
    const first = alex.getByRole('group', { name: 'Item 1', exact: true });
    await first.getByRole('checkbox', { name: 'Mia' }).uncheck();
    await first.getByRole('checkbox', { name: 'Noah' }).uncheck();
    await alex.getByRole('checkbox', { name: /Keep compressed receipt image/ }).check();
    await button(alex,'Save itemised expense').click();
    await expectExpense(owner,'HARBOUR CAFE');
    await expect(owner.getByText('Alex added a $38.00 receipt.')).toBeVisible();
    await expectExpense(sam,'HARBOUR CAFE');
    await sam.getByRole('button', name('HARBOUR CAFE')).click();
    await expect(sam.getByLabel(/^Tax \/ GST/)).toHaveValue('3.09');
    await expect(sam.getByLabel('Item name', { exact: true }).first()).toHaveValue('Latte');
    await expect(sam.getByLabel('Line total', { exact: true }).first()).toHaveValue('10');
    await expect(sam.getByLabel('Paid by').locator('option:checked')).toHaveText('Liam');
    await expect(sam.getByRole('link', { name: 'Download receipt' })).toHaveAttribute('href', /^data:image\/jpeg;base64,/);
    await expect(sam.getByRole('region', { name: 'Traveller totals' })).toBeVisible();
    await button(sam,'Cancel').click();

    // A competing edit to the same record stays on Alex's device until explicitly resolved.
    await alexContext.setOffline(true);
    await alex.getByRole('button', name('HARBOUR CAFE')).click();
    await alex.getByLabel(/^Merchant/).fill('Alex private draft');
    await button(alex,'Save itemised expense').click();
    await sam.getByRole('button', name('HARBOUR CAFE')).click();
    await sam.getByLabel(/^Merchant/).fill('Harbour Cafe edited');
    await button(sam,'Save itemised expense').click();
    await expectExpense(owner,'Harbour Cafe edited');
    await alexContext.setOffline(false);
    await expect(status(alex)).toHaveText('Failed', { timeout: 18000 });
    await expectExpense(alex,'Alex private draft');
    await add(alex, 'Alex separate snack', '3.00');
    await expectExpense(owner,'Alex separate snack');
    await expectExpense(sam,'Alex separate snack');
    await alex.getByRole('button', { name: 'Settings and profile' }).click();
    alex.once('dialog', dialog => dialog.accept());
    await button(alex,'Keep cloud version').click();
    await expectExpense(alex,'Harbour Cafe edited');
    await expect(alex.getByRole('button', name('Alex private draft'))).toHaveCount(0);

    await owner.getByRole('button', name('Harbour Cafe edited')).click();
    owner.once('dialog', dialog => dialog.accept());
    await button(owner,'Delete').click();
    await expect(alex.getByRole('button', name('Harbour Cafe edited'))).toHaveCount(0, { timeout: 18000 });
    await expect(sam.getByRole('button', name('Harbour Cafe edited'))).toHaveCount(0, { timeout: 18000 });
    for (const page of [owner, alex, sam]) {
      await expect(page.getByRole('button', name('Alex offline parking'))).toHaveCount(1);
      await expect(page.getByRole('button', name('Sam added transit'))).toHaveCount(1);
      await page.getByRole('navigation').getByRole('button',{name:'Overview'}).click();
      await expect(page.getByText('Total expenses', { exact: true }).locator('..')).toContainText('$1,315.50');
      await expect(page.getByText('Sophie’s balance', { exact: true }).locator('..')).toContainText('$544.12');
      await page.getByRole('navigation').getByRole('button',{name:'Settle up'}).click();
      await expect(page.getByRole('heading',{name:'Suggested repayments'})).toBeVisible();
    }
  } finally {
    await alexContext.close();
    await samContext.close();
    // Only the isolated synthetic trip gets removed.
    await owner.keyboard.press('Escape');
    await owner.getByRole('navigation').getByRole('button',{name:'Overview'}).click().catch(() => {});
    const edit = owner.getByRole('button', { name: 'Edit trip', exact: true });
    if (await edit.isVisible()) {
      await edit.click();
      const done = owner.waitForResponse(response => response.url().endsWith('/api/sync') &&
        response.request().postDataJSON()?.action === 'delete' && response.ok(), { timeout: 8000 }).catch(() => {});
      owner.once('dialog', dialog => dialog.accept());
      await button(owner,'Delete').click();
      await done;
    }
  }
});
