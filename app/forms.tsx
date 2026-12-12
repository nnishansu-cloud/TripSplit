'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { compressReceipt } from '../lib/receipt';
import { Trash2, X } from 'lucide-react';
import { categories, currencies, minorUnits, modes, scale, today, type Currency, type Expense, type Trip } from '../lib/model';

export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="modal" aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); close(); }} onClick={event => {
    if (event.target === event.currentTarget) {
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
    }
  }}>
    <div className="modal-head"><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Close" onClick={close}><X size={20}/></button></div>
    {children}
  </dialog>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export const value = (data: FormData, key: string) => String(data.get(key) ?? '').trim();

export function Form({ children, save, close, remove, submitLabel = 'Save changes' }: {
  children: ReactNode; save: (data: FormData) => void | Promise<void>; close: () => void;
  remove?: () => void; submitLabel?: string;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setError('');
    setBusy(true);
    const data = new FormData(event.currentTarget);
    try { await save(data); }
    catch (issue) { setError((issue as Error).message); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <form onSubmit={submit} className="edit-form">
    {children}
    {error && <p role="alert" className="error">{error}</p>}
    <div className="form-actions">
      {remove && <button type="button" className="btn danger" onClick={remove}><Trash2 size={16}/> Delete</button>}
      <button type="button" className="btn secondary ml-auto" onClick={close}>Cancel</button>
      <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
    </div>
  </form>;
}

export function TripForm({ trip, save, close, remove }: { trip?: Trip; save: (trip: Trip) => void; close: () => void; remove?: () => void }) {
  return <Form close={close} remove={remove} submitLabel={trip ? 'Save trip' : 'Create trip'} save={data => {
    const currency = (value(data, 'currency') || trip?.currency || 'AUD') as Currency;
    const fields = { title: value(data, 'title'), destination: value(data, 'destination'), start: value(data, 'start'), end: value(data, 'end'),
      currency, budget: minorUnits(value(data, 'budget') || '0', scale(currency)) };
    save(trip ? { ...trip, ...fields } : {
      ...fields, id: crypto.randomUUID(), travellers: [{ id: crypto.randomUUID(), name: value(data, 'name') }],
      expenses: [], itinerary: [], repayments: [], packing: []
    });
  }}>
    <Field label="Trip name"><input name="title" required maxLength={90} defaultValue={trip?.title} placeholder="e.g. Weekend in Hobart"/></Field>
    <Field label="Destination"><input name="destination" required maxLength={90} defaultValue={trip?.destination} placeholder="City or region"/></Field>
    <div className="field-grid">
      <Field label="Start date"><input name="start" type="date" required defaultValue={trip?.start ?? today()}/></Field>
      <Field label="End date"><input name="end" type="date" required defaultValue={trip?.end ?? today()}/></Field>
    </div>
    <div className="field-grid">
      <Field label="Trip currency"><select name="currency" defaultValue={trip?.currency ?? 'AUD'} disabled={Boolean(trip?.expenses.length || trip?.repayments.length)}>{currencies.map(c => <option key={c}>{c}</option>)}</select></Field>
      <Field label="Budget"><input name="budget" inputMode="decimal" defaultValue={trip ? trip.budget / scale(trip.currency) : ''} placeholder="0.00"/></Field>
    </div>
    {!trip && <Field label="Your name"><input name="name" required maxLength={90} placeholder="Name shown to travellers"/></Field>}
  </Form>;
}

export function ExpenseForm({ trip, expense, save, close, remove, itemise }: {
  trip: Trip; expense?: Expense; save: (expense: Expense) => void | Promise<void>; close: () => void; remove?: () => void; itemise: () => void;
}) {
  const [mode, setMode] = useState<Expense['mode']>(expense?.mode ?? 'Equal');
  const [currency, setCurrency] = useState(expense?.currency ?? trip.currency);
  const [selected, setSelected] = useState(expense?.shares.map(s => s.person) ?? trip.travellers.map(p => p.id));
  const [receipt, setReceipt] = useState(expense?.receipt);
  const [receiptDigest, setReceiptDigest] = useState(expense?.receiptDigest);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(() => Object.fromEntries(
    expense && ['Percentage', 'Unequal'].includes(expense.mode) ? expense.shares.map(s => [
      s.person, String(s.value / (expense.mode === 'Percentage' ? 100 : scale(expense.currency)))
    ]) : []
  ));
  return <Form close={close} remove={remove} submitLabel={expense ? 'Save expense' : 'Add expense'} save={async data => {
    const file = data.get('receipt');
    let image = receipt;
    if (file instanceof File && file.size) image = await compressReceipt(file);
    const ids = mode === 'Individual' ? [value(data, 'individual')] : selected;
    if (!ids.length) throw new Error('Select at least one traveller.');
    const shares = trip.travellers.filter(p => ids.includes(p.id)).map(p => ({
      person: p.id, value: mode === 'Equal' || mode === 'Individual' ? 1 : minorUnits(fieldValues[p.id] || '0', mode === 'Percentage' ? 100 : scale(currency))
    }));
    await save({ id: expense?.id ?? crypto.randomUUID(), title: value(data, 'title'), date: value(data, 'date'),
      category: value(data, 'category') as Expense['category'], amount: minorUnits(value(data, 'amount'), scale(currency)),
      currency, payer: value(data, 'payer'), mode, shares, receipt: image, receiptDigest: file instanceof File && file.size ? undefined : receiptDigest, rate: currency === trip.currency ? '1' : value(data, 'rate') });
  }}>
    <button type="button" className="text-link" onClick={itemise}>{expense ? 'Itemise this expense' : 'Scan or itemise a receipt'}</button>
    <Field label="Expense name"><input name="title" required maxLength={90} defaultValue={expense?.title} placeholder="e.g. Dinner by the beach"/></Field>
    <div className="field-grid">
      <Field label="Amount"><input name="amount" inputMode="decimal" required defaultValue={expense ? expense.amount / scale(expense.currency) : ''} placeholder="0.00"/></Field>
      <Field label="Currency"><select value={currency} onChange={event => setCurrency(event.target.value as Currency)}>{currencies.map(c => <option key={c}>{c}</option>)}</select></Field>
    </div>
    {currency !== trip.currency && <Field label={`Exchange rate · 1 ${currency} in ${trip.currency}`}><input key={currency} name="rate" inputMode="decimal" required defaultValue={currency === expense?.currency ? expense?.rate : ''} placeholder="e.g. 1.52"/></Field>}
    <div className="field-grid">
      <Field label="Category"><select name="category" defaultValue={expense?.category ?? 'Food & Drink'}>{categories.map(c => <option key={c}>{c}</option>)}</select></Field>
      <Field label="Date"><input name="date" type="date" required defaultValue={expense?.date ?? today()}/></Field>
    </div>
    <div className="field-grid">
      <Field label="Paid by"><select name="payer" defaultValue={expense?.payer}>{trip.travellers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="Split method"><select value={mode} onChange={event => {
        setMode(event.target.value as Expense['mode']);
        setFieldValues({});
      }}>{modes.map(m => <option key={m}>{m}</option>)}</select></Field>
    </div>
    {mode === 'Individual' ? <Field label="Assigned to"><select name="individual" defaultValue={selected[0]}>{trip.travellers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field> :
      <fieldset className="split-field"><legend>Split between</legend>{trip.travellers.map(p => <div className="split-row" key={p.id}>
        <label><input type="checkbox" checked={selected.includes(p.id)} onChange={event => setSelected(event.target.checked ? [...selected, p.id] : selected.filter(id => id !== p.id))}/>{p.name}</label>
        {mode !== 'Equal' && selected.includes(p.id) && <input aria-label={p.name + ' share'} inputMode="decimal" value={fieldValues[p.id] ?? ''} onChange={event => setFieldValues({ ...fieldValues, [p.id]: event.target.value })} placeholder={mode === 'Percentage' ? '%' : currency}/>}
      </div>)}</fieldset>}
    <Field label="Receipt image (optional, compressed on device)"><input name="receipt" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"/></Field>
    {(receipt || receiptDigest) && <div className="split-row">
      {receipt ? <a className="text-link" href={receipt} download="receipt">Download receipt</a> : <span className="muted">Shared image unavailable. Reopen while online to download.</span>}
      <button type="button" className="text-link" onClick={() => { setReceipt(undefined); setReceiptDigest(undefined); }}>Remove receipt</button>
    </div>}
  </Form>;
}
