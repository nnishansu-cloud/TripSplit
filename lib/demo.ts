import type { Trip } from './model';

export function demoTrip(): Trip {
  const uuid = (n: number) => '3d101310-0b22-4e35-9784-' + String(n).padStart(12, '0');
  const travellers = ['Sophie', 'Liam', 'Mia', 'Noah'].map((name, index) => ({ id: uuid(index + 1), name }));
  return {
    id: crypto.randomUUID(), title: 'Gold Coast Getaway', destination: 'Queensland, Australia', start: '2026-10-12', end: '2026-10-18',
    currency: 'AUD', budget: 250000, demo: true, travellers,
    expenses: [
      { id: uuid(10), title: 'Beachfront apartment', category: 'Accommodation', amount: 84000, payer: travellers[0].id, date: '2026-10-12' },
      { id: uuid(11), title: 'Dinner at Burleigh Pavilion', category: 'Food & Drink', amount: 18650, payer: travellers[1].id, date: '2026-10-13' },
      { id: uuid(12), title: 'Airport transfer', category: 'Transport', amount: 12400, payer: travellers[2].id, date: '2026-10-12' },
      { id: uuid(13), title: 'Surf lesson', category: 'Activities', amount: 13200, payer: travellers[3].id, date: '2026-10-12' }
    ].map(expense => ({ ...expense, mode: 'Equal', rate: '1', currency: 'AUD',
      shares: travellers.map(t => ({ person: t.id, value: 1 })) })) as Trip['expenses'],
    itinerary: [
      { id: uuid(20), title: 'Check in at beachfront apartment', date: '2026-10-12', time: '15:00', note: 'Surfers Paradise' },
      { id: uuid(21), title: 'Burleigh Head National Park walk', date: '2026-10-13', time: '09:00', note: 'Meet at the Oceanview track entrance.' }
    ],
    repayments: [],
    packing: [{ id: uuid(30), title: 'Sunscreen', done: true }, { id: uuid(31), title: 'Beach towels', done: false }]
  };
}
