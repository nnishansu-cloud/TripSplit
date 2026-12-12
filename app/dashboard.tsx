import {
  ArrowDownLeft, ArrowRight, ArrowUpRight, BedDouble, CalendarDays, ChevronRight, CircleDollarSign, ClipboardList,
  Compass, CreditCard, HandCoins, MapPin, Pencil, Plane, Plus, ReceiptText, ScanLine, ShoppingBag, Users, Utensils, Wallet
} from 'lucide-react';
import { balances, categories, converted, money, shortDate, type Expense, type Trip } from '../lib/model';

export const categoryIcons = [BedDouble, Utensils, Plane, Compass, ShoppingBag, ReceiptText];
export const categoryColors = ['#7352d1', '#e2ad64', '#7791d9', '#59a995', '#bf78b2', '#9ba0b3'];
export const totalSpent = (trip: Trip) => trip.expenses.reduce((total, expense) => total + converted(expense, trip.currency), 0);
export const personName = (trip: Trip, id: string) => trip.travellers.find(p => p.id === id)?.name ?? 'Traveller';
export const initials = (name: string) => name.split(/\s+/).slice(0, 2).map(part => part[0].toUpperCase()).join('');

export function Avatar({ name, index }: { name: string; index: number }) {
  return <span className={`avatar avatar-${index % 4}`} title={name}>{initials(name)}</span>;
}

export function Empty({ title, description, icon: Icon = ClipboardList }: {
  title: string; description: string; icon?: typeof ClipboardList;
}) {
  return <div className="empty"><span><Icon size={23}/></span><strong>{title}</strong><p>{description}</p></div>;
}

export function ExpenseList({ trip, expenses, edit }: { trip: Trip; expenses: Expense[]; edit: (expense: Expense) => void }) {
  return expenses.length ? <div className="expense-list">{expenses.map(expense => {
    const index = categories.indexOf(expense.category);
    const Icon = categoryIcons[index];
    return <button className="expense-row" key={expense.id} onClick={() => edit(expense)} aria-label={`Edit ${expense.title}`}>
      <span className={`category-icon category-${index}`}><Icon size={19}/></span>
      <span className="expense-info"><strong>{expense.title}</strong><small>{expense.category} <i/> {shortDate(expense.date)}</small></span>
      <span className="expense-amount"><strong>{money(converted(expense, trip.currency), trip.currency)}</strong><small>Paid by {personName(trip, expense.payer)}</small></span>
      <ChevronRight size={16} className="row-chevron"/>
    </button>;
  })}</div> : <Empty icon={ReceiptText} title="No expenses yet" description="Add an expense to start tracking the trip." />;
}

export function Budget({ trip, edit }: { trip: Trip; edit: () => void }) {
  const spent = totalSpent(trip);
  const remaining = trip.budget - spent;
  const percent = trip.budget ? Math.round(spent / trip.budget * 100) : 0;
  const groups = categories.map((category, index) => ({
    category, color: categoryColors[index],
    amount: trip.expenses.filter(e => e.category === category).reduce((sum, e) => sum + converted(e, trip.currency), 0)
  })).filter(g => g.amount);
  const segments = groups.map((group, index) => {
    const start = groups.slice(0, index).reduce((sum, previous) => sum + previous.amount, 0);
    return `${group.color} ${start / spent * 100}% ${(start + group.amount) / spent * 100}%`;
  });
  return <section className="panel budget-panel">
    <div className="panel-heading"><div><h2>Trip budget</h2><p>Spending by category</p></div>
      <button className="icon-button outlined" aria-label="Edit budget" onClick={edit}><Pencil size={16}/></button></div>
    <div className="donut-wrap">
      <div className="donut" role="img" aria-label={`Spending by category. ${groups.map(g => g.category + ' ' + money(g.amount, trip.currency)).join(', ')}`}
        style={{ background: segments.length ? `conic-gradient(${segments.join(',')})` : undefined }}>
        <div><strong>{money(spent, trip.currency)}</strong><small>Total spent</small></div>
      </div>
      <div className="legend">{groups.length ? groups.map(g => <div key={g.category}><span style={{ background: g.color }}/>{g.category}</div>) : <p>No spending yet</p>}</div>
    </div>
    <div className="budget-foot">
      <div><span>{trip.budget ? (remaining < 0 ? 'Over budget' : 'Budget remaining') : 'No budget set'}</span><strong>{trip.budget ? money(Math.abs(remaining), trip.currency) : '—'}</strong></div>
      <div className="progress" role="progressbar" aria-label="Budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(percent, 100)}><span style={{ width: Math.min(percent, 100) + '%' }}/></div>
      {trip.budget > 0 && <small>{percent}% of {money(trip.budget, trip.currency)} budget used</small>}
    </div>
  </section>;
}

export function Travellers({ trip, add, manage }: { trip: Trip; add: () => void; manage: () => void }) {
  const names = trip.travellers.map(t => t.name);
  return <section className="panel people-panel">
    <div className="panel-heading"><div><h2>Travellers</h2><p>{names.length} {names.length === 1 ? 'person' : 'people'} on this trip</p></div>
      <button className="icon-button outlined" aria-label="Add traveller" onClick={add}><Plus size={18}/></button></div>
    <div className="people-strip">{names.slice(0, 6).map((name, index) => <button className="person" key={trip.travellers[index].id} onClick={manage}>
      <Avatar name={name} index={index}/><small>{name}</small>
    </button>)}{names.length > 6 && <button className="text-link" onClick={manage}>+{names.length - 6} more</button>}</div>
  </section>;
}

export function Overview({ trip, scanReceipt, addExpense, editExpense, editTrip, addTraveller, manageTravellers, invite, navigate }: {
  trip: Trip; scanReceipt: () => void; addExpense: () => void; editExpense: (expense: Expense) => void; editTrip: () => void;
  addTraveller: () => void; manageTravellers: () => void; invite: () => void; navigate: (tab: 'Expenses' | 'Settle up') => void;
}) {
  const spent = totalSpent(trip);
  const balance = balances(trip)[trip.travellers[0].id];
  const dated = `${shortDate(trip.start)} – ${shortDate(trip.end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return <>
    <section className={`hero ${trip.demo ? 'hero-photo' : ''}`} aria-labelledby="trip-title">
      <div className="hero-content">
        <span className="hero-tag"><Plane size={14}/> {trip.demo ? 'DEMO TRIP' : 'YOUR TRIP'}</span>
        <h1 id="trip-title">{trip.title}</h1>
        <div className="hero-meta"><span><MapPin size={16}/>{trip.destination}</span><span><CalendarDays size={16}/>{dated}</span></div>
        <div className="hero-actions">
          <button className="btn hero-primary" onClick={scanReceipt}><ScanLine size={18}/> Scan receipt</button>
          <button className="btn hero-secondary" onClick={addExpense}><Plus size={18}/> Add expense</button>
          <button className="btn hero-secondary" onClick={invite}><Users size={16}/> Invite friends</button>
        </div>
      </div>
      <button className="icon-button hero-edit" aria-label="Edit trip" onClick={editTrip}><Pencil size={17}/></button>
    </section>
    <div className="stats">
      <section className="panel stat"><span className="stat-icon purple"><Wallet size={20}/></span><div><p>Total expenses</p><strong>{money(spent, trip.currency)}</strong><small>{trip.currency} · {trip.expenses.length} {trip.expenses.length === 1 ? 'expense' : 'expenses'}</small></div></section>
      <section className="panel stat"><span className="stat-icon mint"><HandCoins size={20}/></span><div><p>{trip.travellers[0].name}’s balance</p><strong className={balance > 0 ? 'positive' : balance < 0 ? 'negative' : ''}>{balance > 0 ? '+' : balance < 0 ? '−' : ''}{money(Math.abs(balance), trip.currency)}</strong>
        <small>{balance > 0 ? <><ArrowDownLeft size={13}/> Gets back</> : balance < 0 ? <><ArrowUpRight size={13}/> Owes the group</> : 'All settled'}</small></div></section>
      <section className="panel stat"><span className="stat-icon gold"><CircleDollarSign size={20}/></span><div><p>Trip budget</p><strong>{trip.budget ? money(trip.budget, trip.currency) : '—'}</strong><small>{trip.budget ? `${Math.round(spent / trip.budget * 100)}% used` : 'Set a spending limit'}</small></div></section>
    </div>
    <div className="dashboard-grid">
      <div className="column">
        <section className="panel recent-panel">
          <div className="panel-heading"><div><h2>Recent expenses</h2><p>Latest spending for this trip</p></div>
            <button className="text-link" onClick={() => navigate('Expenses')}>View all <ArrowRight size={15}/></button></div>
          <ExpenseList trip={trip} expenses={trip.expenses.slice(0, 4)} edit={editExpense}/>
        </section>
        <section className="panel quick-panel">
          <div><span className="stat-icon purple"><CreditCard size={20}/></span><div><h2>Ready to settle up?</h2><p>See who owes whom and record repayments.</p></div></div>
          <button className="text-link" onClick={() => navigate('Settle up')}>Settle up <ArrowRight size={15}/></button>
        </section>
      </div>
      <div className="column"><Budget trip={trip} edit={editTrip}/><Travellers trip={trip} add={addTraveller} manage={manageTravellers}/></div>
    </div>
  </>;
}

export function NoTrip({ create, loadDemo, account, continueLocal }: {
  create: () => void; loadDemo: () => void; account: () => void; continueLocal?: () => void;
}) {
  return <section className="premium-welcome">
    <div className="welcome-copy">
      <span className="welcome-tag"><Plane size={15}/> TripSplit</span>
      <h1>Better trips.<br/>Simpler splits.</h1>
      <p>Share expenses, organise the details and settle up in one place.</p>
      <div className="hero-actions">
        <button className="btn hero-primary" onClick={create}><Plus size={18}/> Create trip</button>
        <button className="btn hero-secondary" onClick={account}>Sign in or create account</button>
      </div>
      <button className="welcome-link" onClick={continueLocal ?? loadDemo}>{continueLocal ? 'Continue to your trips' : 'Explore the demo'} <ArrowRight size={16}/></button>
    </div>
    <div className="welcome-photo" role="img" aria-label="Golden sunset over the Gold Coast shoreline"/>
  </section>;
}
