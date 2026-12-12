import { expect, test, type Page } from '@playwright/test';
import { receiptFixtures } from './receipt-fixtures';

async function receiptImage(page: Page, lines: readonly string[], blurred = false) {
  return Buffer.from(await page.evaluate(({ lines, blurred }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 980;
    canvas.height = 110 + lines.length * 52;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = '34px monospace'; ctx.fillStyle = '#111';
    if (blurred) ctx.filter = 'blur(6px)';
    lines.forEach((line, index) => ctx.fillText(line, 48, 68 + 52 * index));
    return canvas.toDataURL('image/png').split(',')[1];
  }, { lines, blurred }), 'base64');
}

function receiptPDF(lines: readonly string[]) {
  const escaped = (line: string) => line.replace(/[()\\]/g, '\\$&');
  const content = ['BT', '/F1 19 Tf', '30 640 Td', '31 TL', ...lines.map(line => `(${escaped(line)}) Tj T*`), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n ').join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

async function demo(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore the demo' }).click();
}

async function scan(page: Page, body: Buffer, mimeType = 'image/png') {
  await page.getByRole('button', { name: 'Scan receipt', exact: true }).click();
  await page.getByLabel('Choose receipt file').setInputFiles({
    name: 'receipt.' + mimeType.split('/')[1], mimeType, buffer: body
  });
  await expect(page.getByRole('heading', { name: 'Review receipt' })).toBeVisible({ timeout: 60_000 });
}

test('measures on-device OCR on five receipt layouts and keeps scanned files off the network', async ({ page, browserName }) => {
  test.setTimeout(180_000);
  await demo(page);
  const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : undefined;
  if (cdp) await cdp.send('Performance.enable');
  const usedHeap = async () => {
    if (!cdp) return 0;
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'JSHeapUsedSize')?.value ?? 0;
  };
  const initialHeap = await usedHeap();
  const origin = new URL(page.url()).origin;
  const outbound: string[] = [];
  page.on('request', request => {
    if (request.url().startsWith('http') && (!request.url().startsWith(origin + '/') || request.method() !== 'GET')) {
      outbound.push(request.method() + ' ' + new URL(request.url()).hostname);
    }
  });
  const results: { kind: string; exact: number; measured: number; missing: string[] }[] = [];
  for (const fixture of receiptFixtures) {
    await scan(page, await receiptImage(page, fixture.lines));
    const comparisons = [
      ['merchant', await page.getByLabel(/^Merchant/).inputValue(), fixture.merchant],
      ['date', await page.getByLabel(/^Receipt date/).inputValue(), fixture.date],
      ['currency', await page.getByLabel(/^Currency/).inputValue(), fixture.currency],
      ['subtotal', await page.getByLabel(/^Printed subtotal/).inputValue(), fixture.subtotal],
      ['tax', await page.getByLabel(/^Tax \/ GST/).inputValue(), fixture.tax],
      ['total', await page.getByLabel(/^Receipt total/).inputValue(), fixture.total]
    ];
    for (const [index, item] of fixture.items.entries()) {
      for (const [label, target] of [['Item name', item.label], ['Quantity', item.quantity], ['Line total', item.amount]]) {
        comparisons.push([`${label} ${index + 1}`, await page.getByLabel(label, { exact: true }).nth(index).inputValue({ timeout: 3000 }).catch(() => ''), target]);
      }
    }
    const missing = comparisons.filter(([, actual, correct]) => {
      if (/^-?\d+(\.\d+)?$/.test(correct)) return !actual || Number(actual) !== Number(correct);
      return actual.toLowerCase() !== correct.toLowerCase();
    }).map(([field]) => field);
    results.push({ kind: fixture.kind, exact: comparisons.length - missing.length, measured: comparisons.length, missing });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  console.log('OCR accuracy (controlled synthetic fixtures): ' + JSON.stringify(results));
  expect(results.every(result => result.exact / result.measured >= 0.65)).toBe(true);
  expect(outbound).toEqual([]);
  if (cdp) {
    const heapGrowth = (await usedHeap()) - initialHeap;
    console.log('Chromium page JS heap retained after five scans (bytes): ' + heapGrowth);
    expect(heapGrowth).toBeLessThan(32_000_000);
    await cdp.detach();
  }
});

test('scans a PDF, reviews uncertainty, saves structured items, catches a duplicate and scans offline', async ({ page, context }) => {
  test.setTimeout(150_000);
  await demo(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const fixture = receiptFixtures[0];
  const image = await receiptImage(page, fixture.lines);
  await scan(page, receiptPDF(fixture.lines), 'application/pdf');
  await expect(page.getByLabel(/^Merchant/)).toHaveValue(fixture.merchant);
  await expect(page.getByLabel(/^Receipt total/)).toHaveValue(/38(\.00)?/);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await scan(page, image);
  await page.getByLabel(/^Merchant/).fill(fixture.merchant);
  await page.getByLabel(/^Receipt date/).fill(fixture.date);
  await page.getByLabel(/^Receipt total/).fill('38.00');
  await expect(page.getByRole('checkbox', { name: /Keep compressed receipt image/ })).not.toBeChecked();
  const first = page.getByRole('group', { name: 'Item 1', exact: true });
  await first.getByRole('checkbox', { name: 'Mia' }).uncheck();
  await first.getByRole('checkbox', { name: 'Noah' }).uncheck();
  await first.getByLabel('Item split').selectOption('Percentage');
  await first.getByLabel('Sophie item 1 share').fill('60');
  await first.getByLabel('Liam item 1 share').fill('40');
  await expect(page.getByRole('region', { name: 'Traveller totals' })).toBeVisible();
  await page.getByRole('button', { name: 'Save itemised expense' }).click();
  await page.getByRole('button', { name: 'Edit HARBOUR CAFE' }).click();
  await expect(page.getByRole('heading', { name: 'Edit itemised expense' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Keep compressed receipt image/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await context.setOffline(true);
  await page.reload();
  await scan(page, image);
  await expect(page.getByRole('checkbox', { name: /Possible duplicate/ })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  const blurred = await receiptImage(page, ['B L U R R E D', 'TOTAL  99.00'], true);
  await scan(page, blurred);
  await expect(page.getByText(/OCR confidence/)).toBeVisible();
  await expect(page.getByLabel(/check/).first()).toBeVisible();
});

test('accepts JPEG and WebP from the camera or file workflow and keeps an image only on request', async ({ page }) => {
  test.setTimeout(120_000);
  await demo(page);
  const fixture = receiptFixtures[4];
  const png = await receiptImage(page, fixture.lines);
  const formats = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    return ['image/jpeg', 'image/webp'].map(mimeType => ({ mimeType, bytes: canvas.toDataURL(mimeType, 0.9).split(',')[1] }));
  }, png.toString('base64'));
  for (const format of formats) {
    await scan(page, Buffer.from(format.bytes, 'base64'), format.mimeType);
    await expect(page.getByLabel(/^Merchant/)).toHaveValue(fixture.merchant);
    if (format.mimeType === 'image/jpeg') {
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      continue;
    }
    await page.getByLabel(/Exchange rate/).fill('1.95');
    await page.getByRole('checkbox', { name: /Keep compressed receipt image/ }).check();
    await page.getByRole('button', { name: 'Save itemised expense' }).click();
    await page.getByRole('button', { name: 'Edit MUSEUM SHOP' }).click();
    await expect(page.getByRole('checkbox', { name: /Keep compressed receipt image/ })).toBeChecked();
  }
});

test('decodes an actual HEIC with the receipt scanner', async ({ page }) => {
  test.skip(!process.env.TRIPSPLIT_HEIC_FIXTURE, 'Set a real HEIC file for the decoder check.');
  test.setTimeout(120_000);
  await demo(page);
  await page.getByRole('button', { name: 'Scan receipt', exact: true }).click();
  await page.getByLabel('Choose receipt file').setInputFiles(process.env.TRIPSPLIT_HEIC_FIXTURE!);
  await expect(page.getByRole('heading', { name: 'Review receipt' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/OCR confidence/)).toBeVisible();
});
