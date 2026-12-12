'use client';

import { Camera, FileUp, Plus, ScanLine, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { billTotal, receiptBillSchema, type ReceiptBill } from '../lib/bill';
import { categories, currencies, itemisedShares, minorUnits, money, scale, today, type Currency, type Expense, type Trip } from '../lib/model';
import type { ExtractedItem, ReceiptFields } from '../lib/receipt-parser';
import { Field, Form, value } from './forms';

const imageTypes = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif';
type Line = ExtractedItem & { id: string; method: ReceiptBill['items'][number]['method']; shares: Record<string, string> };
const adjustments = [ ['subtotal', 'Printed subtotal'], ['tax', 'Tax / GST'], ['discount', 'Discount'],
  ['service', 'Service charge'], ['tip', 'Tip'], ['total', 'Receipt total'] ] as const;

function startingFields(trip: Trip, existing?: Expense): ReceiptFields {
  const units = scale(existing?.currency ?? trip.currency);
  const bill = existing?.bill;
  const show = (amount?: number) => amount === undefined ? '' : String(amount / units);
  return {
    merchant: existing?.title ?? '', date: existing?.date ?? today(), currency: existing?.currency ?? trip.currency,
    subtotal: show(bill?.subtotal), tax: show(bill?.tax), discount: show(bill?.discount), service: show(bill?.service),
    tip: show(bill?.tip), total: show(existing?.amount), taxIncluded: bill?.taxIncluded ?? false, items: []
  };
}

export function ReceiptScanner({ trip, existing, close, save, remove }: {
  trip: Trip; existing?: Expense; close: () => void; save: (expense: Expense) => void | Promise<void>; remove?: () => void;
}) {
  const [fields, setFields] = useState(() => startingFields(trip, existing));
  const [lines, setLines] = useState<Line[]>(() => (existing?.bill?.items ?? []).map(item => ({
    id: crypto.randomUUID(), label: item.label, quantity: String(item.quantity), method: item.method,
    unitPrice: String(item.unitPrice / scale(existing!.currency)), amount: String(item.amount / scale(existing!.currency)),
    shares: Object.fromEntries(item.shares.map(s => [s.person,
      String(s.value / (item.method === 'Percentage' ? 100 : item.method === 'Custom' ? scale(existing!.currency) : 1))]))
  })));
  const [review, setReview] = useState(Boolean(existing?.bill));
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const [uncertain, setUncertain] = useState<string[]>([]);
  const [confidence, setConfidence] = useState<number>();
  const [preview, setPreview] = useState(existing?.receipt);
  const [retain, setRetain] = useState(Boolean(existing?.receipt || existing?.receiptDigest));
  const [receiptDigest, setReceiptDigest] = useState(existing?.receiptDigest);
  const [fingerprint, setFingerprint] = useState(existing?.bill?.fingerprint);
  const [duplicateAllowed, setDuplicateAllowed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const scanning = Boolean(status);
  const personDefaults = () => Object.fromEntries(trip.travellers.map(person => [person.id, '']));
  function row(item: ExtractedItem): Line {
    return { ...item, id: crypto.randomUUID(), method: 'Equal', shares: personDefaults() };
  }

  async function scan(file?: File) {
    if (!file || controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setStatus('Preparing receipt on this device…');
    setFailure('');
    try {
      const { recogniseReceipt } = await import('../lib/receipt-ocr');
      const result = await recogniseReceipt(file, trip.currency, setStatus, current.signal);
      if (current.signal.aborted) return;
      setFields(result.fields);
      setLines(result.fields.items.map(row));
      setConfidence(result.confidence);
      setUncertain(result.uncertain);
      setFingerprint(result.fingerprint);
      setPreview(result.preview);
      setReceiptDigest(undefined);
      setRetain(false);
      setDuplicateAllowed(false);
      setReview(true);
    } catch (error) {
      if (!current.signal.aborted) setFailure((error as Error).message || 'Unable to scan this receipt. Try again or enter it manually.');
    } finally { controller.current = null; setStatus(''); }
  }
  const update = <K extends keyof ReceiptFields>(key: K, next: ReceiptFields[K]) => {
    setFields(previous => ({ ...previous, [key]: next }));
    setUncertain(values => values.filter(field => field !== key));
    setDuplicateAllowed(false);
  };
  const editLine = (id: string, patch: Partial<Line>) => setLines(current => current.map(line => line.id === id ? { ...line, ...patch } : line));
  const addLine = () => setLines(current => [...current, row({ label: '', quantity: '1', unitPrice: '', amount: '' })]);
  const units = scale(fields.currency);
  const amount = (value: string) => minorUnits(value || '0', units);
  function billData() {
    return receiptBillSchema.parse({
      fingerprint, subtotal: fields.subtotal ? amount(fields.subtotal) : undefined,
      tax: amount(fields.tax), taxIncluded: fields.taxIncluded, discount: amount(fields.discount),
      service: amount(fields.service), tip: amount(fields.tip),
      items: lines.map(line => ({
        label: line.label, quantity: Number(line.quantity), unitPrice: amount(line.unitPrice || line.amount),
        amount: amount(line.amount), method: line.method,
        shares: Object.entries(line.shares).map(([person, share]) => ({ person, value: line.method === 'Equal' ? 1 :
          minorUnits(share || '0', line.method === 'Percentage' ? 100 : units) }))
      }))
    });
  }
  let duplicate = false;
  let expected: number | undefined;
  let previewShares: Expense['shares'] | undefined;
  let allocationError = '';
  try {
    const total = amount(fields.total);
    const merchant = fields.merchant.trim().toLocaleLowerCase();
    duplicate = trip.expenses.some(expense => expense.id !== existing?.id &&
      ((fingerprint && expense.bill?.fingerprint === fingerprint) ||
        (merchant && expense.title.trim().toLocaleLowerCase() === merchant && expense.date === fields.date &&
          expense.currency === fields.currency && expense.amount === total)));
    if (lines.length) {
      const bill = billData();
      expected = billTotal(bill);
      if (fields.total) previewShares = itemisedShares(bill, total, trip.travellers.map(p => p.id));
    }
  } catch (error) {
    if (error instanceof Error && error.name !== 'ZodError') allocationError = error.message;
  }
  const label = (key: string, name: string) => uncertain.includes(key) ? name + ' · check' : name;

  return <>
    <div className="settings-body scan-source">
      <p>Photos and PDFs are read on this device. Only the reviewed bill is saved unless you keep an image.</p>
      <div className="settings-buttons">
        <label className="btn primary scan-file"><Camera size={18}/> Open camera
          <input aria-label="Open receipt camera" type="file" capture="environment" accept="image/*" disabled={scanning}
            onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void scan(file); }}/>
        </label>
        <label className="btn secondary scan-file"><FileUp size={17}/> Choose photo or PDF
          <input aria-label="Choose receipt file" type="file" accept={imageTypes + ',application/pdf,.pdf'} disabled={scanning}
            onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void scan(file); }}/>
        </label>
        {!review && !scanning && <button className="btn secondary" onClick={() => {
          if (existing) {
            setFields({ ...startingFields(trip, existing), subtotal: String(existing.amount / scale(existing.currency)) });
            setLines([row({ label: existing.title, quantity: '1', unitPrice: String(existing.amount / scale(existing.currency)), amount: String(existing.amount / scale(existing.currency)) })]);
          }
          setReview(true);
        }}>Enter items manually</button>}
      </div>
      {scanning && <div className="scan-progress" role="status"><ScanLine size={16}/> {status}
        <button className="text-link" onClick={() => { controller.current?.abort(); setStatus('Stopping scan…'); }}>Stop</button></div>}
      {failure && <p className="error" role="alert">{failure}</p>}
    </div>
    {review && !scanning && <Form close={close} remove={remove} submitLabel="Save itemised expense" save={async data => {
      if (duplicate && !duplicateAllowed) throw new Error('Review the possible duplicate before saving.');
      if (!lines.length) throw new Error('Add at least one item.');
      let bill: ReceiptBill;
      try { bill = billData(); }
      catch { throw new Error('Check item names, quantities, prices and traveller allocations.'); }
      const total = amount(fields.total);
      await save({
        id: existing?.id ?? crypto.randomUUID(), title: fields.merchant.trim(), date: fields.date,
        amount: total, category: value(data, 'category') as Expense['category'], payer: value(data, 'payer'),
        currency: fields.currency, rate: fields.currency === trip.currency ? '1' : value(data, 'rate'),
        mode: 'Unequal', shares: itemisedShares(bill, total, trip.travellers.map(p => p.id)),
        bill, receipt: retain ? preview : undefined, receiptDigest: retain ? receiptDigest : undefined
      });
      setPreview(undefined);
    }}>
      <div className="scan-review">
        <h3>Review receipt</h3>
        <p className="muted">{confidence !== undefined ? `OCR confidence ${confidence}%. Review the highlighted fields and all item amounts.` : 'Enter the amounts printed on the receipt.'}</p>
      </div>
      <Field label={label('merchant', 'Merchant')}><input required maxLength={90} value={fields.merchant} onChange={e => update('merchant', e.target.value)}/></Field>
      <div className="field-grid">
        <Field label={label('date', 'Receipt date')}><input type="date" required value={fields.date} onChange={e => update('date', e.target.value)}/></Field>
        <Field label={label('currency', 'Currency')}><select value={fields.currency} onChange={e => update('currency', e.target.value as Currency)}>{currencies.map(c => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Category"><select name="category" defaultValue={existing?.category ?? 'Food & Drink'}>{categories.map(c => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Paid by"><select name="payer" defaultValue={existing?.payer}>{trip.travellers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      </div>
      {fields.currency !== trip.currency && <Field label={`Exchange rate · 1 ${fields.currency} in ${trip.currency}`}><input name="rate" inputMode="decimal" required defaultValue={existing?.currency === fields.currency ? existing.rate : ''}/></Field>}
      <div className="field-grid">
        {adjustments.map(([key, name]) => <Field key={key} label={label(key, name)}><input inputMode="decimal" required={key === 'total'}
          className={uncertain.includes(key) ? 'scan-uncertain' : undefined} value={fields[key]} onChange={e => update(key, e.target.value)} placeholder="0.00"/></Field>)}
      </div>
      <label className="scan-check"><input type="checkbox" checked={fields.taxIncluded} onChange={e => update('taxIncluded', e.target.checked)}/> Tax is already included in the item prices</label>
      <section className="scan-items">
        <h3>{label('items', 'Items and travellers')}</h3>
        {lines.map((line, index) => <fieldset key={line.id} className="scan-line">
          <legend>Item {index + 1}</legend>
          <div className="scan-line-header"><Field label="Item name"><input required maxLength={100} value={line.label}
            onChange={e => editLine(line.id, { label: e.target.value })}/></Field>
            <button className="icon-button" type="button" aria-label={`Remove item ${index + 1}`} onClick={() => setLines(items => items.filter(item => item.id !== line.id))}><Trash2 size={16}/></button>
          </div>
          <div className="scan-prices">
            <Field label="Quantity"><input required inputMode="decimal" value={line.quantity} onChange={e => editLine(line.id, { quantity: e.target.value })}/></Field>
            <Field label="Unit price"><input required inputMode="decimal" value={line.unitPrice} onChange={e => editLine(line.id, { unitPrice: e.target.value })}/></Field>
            <Field label="Line total"><input required inputMode="decimal" value={line.amount} onChange={e => editLine(line.id, { amount: e.target.value })}/></Field>
          </div>
          <button type="button" className="text-link" onClick={() => {
            try {
              const total = Math.round(Number(line.quantity) * amount(line.unitPrice));
              if (Number.isSafeInteger(total) && total > 0) editLine(line.id, { amount: String(total / units) });
            } catch { /* The editable price still needs correction. */ }
          }}>Use quantity × unit price</button>
          <Field label="Item split"><select value={line.method} onChange={e => editLine(line.id, {
            method: e.target.value as Line['method'], shares: Object.fromEntries(Object.keys(line.shares).map(id => [id, '']))
          })}><option>Equal</option><option>Percentage</option><option>Custom</option></select></Field>
          {trip.travellers.map(person => <div className="split-row" key={person.id}>
            <label><input type="checkbox" checked={person.id in line.shares} onChange={e => {
              const shares = { ...line.shares };
              if (e.target.checked) shares[person.id] = ''; else delete shares[person.id];
              editLine(line.id, { shares });
            }}/>{person.name}</label>
            {line.method !== 'Equal' && person.id in line.shares &&
              <input aria-label={`${person.name} item ${index + 1} share`} inputMode="decimal" value={line.shares[person.id]}
                placeholder={line.method === 'Percentage' ? '%' : fields.currency}
                onChange={e => editLine(line.id, { shares: { ...line.shares, [person.id]: e.target.value } })}/>}
          </div>)}
        </fieldset>)}
        <button type="button" className="btn secondary" disabled={lines.length >= 100} onClick={addLine}><Plus size={16}/> Add item</button>
      </section>
      {allocationError && <p className="muted">{allocationError}</p>}
      {expected !== undefined && <p className="muted">Items plus adjustments total {money(expected, fields.currency)}.</p>}
      {previewShares && <section className="scan-shares" aria-label="Traveller totals"><h3>Traveller totals</h3>
        {previewShares.map(share => <div className="split-row" key={share.person}><span>{trip.travellers.find(p => p.id === share.person)?.name}</span><strong>{money(share.value, fields.currency)}</strong></div>)}
      </section>}
      {duplicate && <label className="scan-check scan-uncertain"><input type="checkbox" checked={duplicateAllowed} onChange={e => setDuplicateAllowed(e.target.checked)}/> Possible duplicate. Save as a separate expense.</label>}
      {existing?.receipt && preview === existing.receipt && <a className="text-link" href={preview} download="receipt">Download receipt</a>}
      {(preview || receiptDigest) && <label className="scan-check"><input type="checkbox" checked={retain} onChange={e => setRetain(e.target.checked)}/> Keep compressed receipt image{confidence !== undefined ? ' (first page for PDFs)' : ''}</label>}
    </Form>}
  </>;
}
