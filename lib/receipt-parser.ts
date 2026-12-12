import { currencies, scale, type Currency } from './model.ts';

export type ExtractedItem = { label: string; quantity: string; unitPrice: string; amount: string };
export type ReceiptFields = {
  merchant: string; date: string; currency: Currency; subtotal: string; tax: string; discount: string;
  service: string; tip: string; total: string; taxIncluded: boolean; items: ExtractedItem[];
};
export type ReceiptExtraction = { fields: ReceiptFields; uncertain: string[]; confidence: number };

const amountTail = /(?:^|[\s$€£¥])(-?\d+(?:[.,'’\u00a0 ]\d{3})*(?:[.,]\d{1,2})?)(?:\s*(?:CR|[A-Z]{3}|[$€£¥]))?\s*$/i;
const adjustments = [
  ['subtotal', /\b(?:sub[ -]?total|sous.total|zwischensumme|net amount|netto|net sales)\b/i],
  ['discount', /\b(?:discount|savings|coupon|rabatt|remise|descuento)\b/i],
  ['service', /\b(?:service(?: charge| fee)?|coperto|servicio)\b/i],
  ['tip', /\b(?:tip|gratuity|pourboire|trinkgeld|propina)\b/i],
  ['tax', /\b(?:gst|vat|sales tax|tax|tva|iva|mwst|hst|ust|moms)\b/i],
  ['total', /\b(?:grand total|amount (?:due|paid)|balance due|total|gesamt(?:betrag|summe)?|summe|importe|à payer)\b/i]
] as const;

export function normaliseAmount(raw: string, currency: Currency): string {
  const cleaned = raw.trim().replace(/[^0-9,.\-]/g, '');
  if (!/^-?\d[\d,.]*$/.test(cleaned)) return '';
  const last = Math.max(cleaned.lastIndexOf('.'), cleaned.lastIndexOf(','));
  const fractions = last < 0 ? 0 : cleaned.length - last - 1;
  if (scale(currency) === 100 && (fractions === 1 || fractions === 2)) {
    return cleaned.slice(0, last).replace(/[^\d-]/g, '') + '.' + cleaned.slice(last + 1);
  }
  return cleaned.replace(/[^\d-]/g, '');
}

function dateIn(line: string, currency: Currency) {
  const match = /\b(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4})\b/.exec(line);
  const named = /\b(\d{1,2})[ -]([a-z]{3})[a-z]*[ ,\-]+(\d{2,4})\b/i.exec(line);
  if (!match && !named) return null;
  let y: number, m: number, d: number;
  let ambiguous = false;
  if (match) {
    const [, a, b, c] = match;
    const us = a.length !== 4 && (Number(b) > 12 || (Number(a) <= 12 && ['USD'].includes(currency)));
    ambiguous = a.length !== 4 && Number(a) <= 12 && Number(b) <= 12 && a !== b;
    [y, m, d] = a.length === 4 ? [+a, +b, +c] : us ? [+c, +a, +b] : [+c, +b, +a];
  } else {
    y = +named![3]; d = +named![1];
    m = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(named![2].toLowerCase()) + 1;
  }
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && y <= 2100 && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? { date: date.toISOString().slice(0, 10), ambiguous } : null;
}

export function extractReceipt(text: string, fallback: Currency, confidence: number): ReceiptExtraction {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 650);
  const explicit = currencies.find(code => new RegExp(`\\b${code}\\b`, 'i').test(text));
  const symbol: Currency | undefined = /€/.test(text) ? 'EUR' : /£/.test(text) ? 'GBP' : /\bA\$|\bABN\b/.test(text) ? 'AUD'
    : /\bUS\$/.test(text) ? 'USD' : /\bNZ\$/.test(text) ? 'NZD' : undefined;
  const currency = explicit ?? symbol ?? fallback;
  const date = lines.map(line => dateIn(line, currency)).find(Boolean);
  const merchant = lines.slice(0, 8).find(line => /\p{L}{3}/u.test(line) &&
    !/^(?:tax invoice|invoice|receipt|welcome|original|duplicate|abn|date|docket|order)\b/i.test(line) &&
    !dateIn(line, currency))?.slice(0, 90) ?? '';
  const fields: ReceiptFields = { merchant, date: date?.date ?? '', currency, subtotal: '', tax: '', discount: '',
    service: '', tip: '', total: '', taxIncluded: false, items: [] };
  const uncertain = new Set<string>();
  let totalPriority = -1;
  for (const line of lines) {
    if (dateIn(line, currency) || /^\s*(?:cash|change|tender|visa|mastercard|eftpos|card|auth|ref|rounding|points)\b/i.test(line)) continue;
    const amount = amountTail.exec(line);
    if (!amount) continue;
    const label = line.slice(0, amount.index).replace(/\s+[$€£¥]?\s*$/, '').trim();
    const price = normaliseAmount(amount[1], currency);
    if (!label || !price) continue;
    const kind = adjustments.find(([, pattern]) => pattern.test(label))?.[0];
    if (kind) {
      if (kind === 'total') {
        const priority = /grand|due|à payer|gesamt/i.test(label) ? 2 : /paid/i.test(label) ? 0 : 1;
        if (priority >= totalPriority) { fields.total = price; totalPriority = priority; }
      } else {
        const positive = Number(price.replace('-', ''));
        const existing = Number(fields[kind] || 0);
        fields[kind] = scale(currency) === 1 ? String(existing + positive) : (existing + positive).toFixed(2);
      }
      if (kind === 'tax' && /incl|including|included|compris|enthalt|inkl/i.test(label)) fields.taxIncluded = true;
      continue;
    }
    if (fields.items.length === 100 || label === merchant || !/\p{L}/u.test(label) ||
        /^(?:tel|phone|www|customer|table|store|invoice|receipt|terminal|abn|tax id|page)\b/i.test(label)) continue;
    if (Number(price) <= 0) { uncertain.add('items'); continue; }
    const units = /^(?:QTY\s+)?(\d+(?:[.,]\d+)?)\s*[x×@]\s*(.+)$/i.exec(label);
    const after = /^(.*?)\s+(\d+(?:[.,]\d+)?)\s*[x×@]\s*[$€£¥]?\s*(\d+[.,]\d+)$/i.exec(label);
    const labelled = units?.[2] ?? after?.[1] ?? label;
    const trailingUnit = /^(.*?)\s+@\s*[$€£¥]?\s*(\d+[.,]\d+)$/i.exec(labelled);
    const quantity = (units?.[1] ?? after?.[2] ?? '1').replace(',', '.');
    const unitPrice = trailingUnit?.[2] || after?.[3]
      ? normaliseAmount(trailingUnit?.[2] ?? after![3], currency)
      : String(Number((Number(price) / Number(quantity)).toFixed(scale(currency) === 1 ? 0 : 2)));
    fields.items.push({ label: (trailingUnit?.[1] ?? labelled).slice(0, 100), quantity, unitPrice, amount: price });
  }
  for (const field of ['merchant', 'date', 'total'] as const) if (!fields[field]) uncertain.add(field);
  if (!explicit && !symbol) uncertain.add('currency');
  if (date?.ambiguous) uncertain.add('date');
  if (!fields.items.length) uncertain.add('items');
  const sum = fields.items.reduce((n, item) => n + Math.round(Number(item.amount) * scale(currency)), 0);
  const units = (value: string) => Math.round(Number(value || 0) * scale(currency));
  const net = sum - units(fields.discount) + units(fields.tip) + units(fields.service);
  if (fields.tax && fields.total && net === units(fields.total)) fields.taxIncluded = true;
  if (fields.total && net + (fields.taxIncluded ? 0 : units(fields.tax)) !== units(fields.total)) {
    uncertain.add('items'); uncertain.add('total');
  }
  if (fields.subtotal && sum !== units(fields.subtotal)) uncertain.add('subtotal');
  if (confidence < 78) {
    for (const field of ['merchant', 'date', 'items', 'total', 'tax', 'tip', 'service', 'discount', 'subtotal']) uncertain.add(field);
  }
  return { fields, uncertain: [...uncertain], confidence };
}
