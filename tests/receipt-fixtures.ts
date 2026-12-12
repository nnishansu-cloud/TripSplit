export const receiptFixtures = [
  { kind: 'restaurant', merchant: 'HARBOUR CAFE', date: '2026-10-18', currency: 'AUD', subtotal: '34.00', tax: '3.09', total: '38.00',
    items: [{ label: 'Latte', quantity: '2', amount: '10.00' }, { label: 'Toast', quantity: '1', amount: '24.00' }],
    lines: ['HARBOUR CAFE','AUD','18/10/2026','2 x Latte @ 5.00   10.00','Toast   24.00','Subtotal   34.00','GST included   3.09','Tip   4.00','TOTAL   38.00'] },
  { kind: 'grocery', merchant: 'PARK MARKET', date: '2026-10-18', currency: 'NZD', subtotal: '14.20', tax: '1.76', total: '13.20',
    items: [{ label: 'Apples', quantity: '1', amount: '6.20' }, { label: 'Bread', quantity: '2', amount: '8.00' }],
    lines: ['PARK MARKET','NZD','2026-10-18','Apples   6.20','2 x Bread   8.00','SUBTOTAL   14.20','Discount   -1.00','GST incl   1.76','TOTAL   13.20'] },
  { kind: 'hotel', merchant: 'RIVER HOTEL', date: '2026-10-18', currency: 'EUR', subtotal: '210.00', tax: '21.00', total: '235.00',
    items: [{ label: 'Room', quantity: '1', amount: '190.00' }, { label: 'Breakfast', quantity: '2', amount: '20.00' }],
    lines: ['RIVER HOTEL','EUR','18.10.2026','Room   190,00','2 x Breakfast   20,00','Subtotal   210,00','VAT   21,00','Service charge   4,00','GRAND TOTAL   235,00'] },
  { kind: 'fuel', merchant: 'OAK FUEL', date: '2026-10-18', currency: 'USD', subtotal: '36.40', tax: '3.60', total: '40.00',
    items: [{ label: 'Fuel', quantity: '10', amount: '36.40' }],
    lines: ['OAK FUEL','USD','10/18/2026','10 x Fuel @ 3.64   36.40','Subtotal   36.40','Sales tax   3.60','TOTAL   40.00'] },
  { kind: 'shopping', merchant: 'MUSEUM SHOP', date: '2026-10-18', currency: 'GBP', subtotal: '18.50', tax: '3.08', total: '18.50',
    items: [{ label: 'Guide', quantity: '1', amount: '12.50' }, { label: 'Postcard', quantity: '3', amount: '6.00' }],
    lines: ['MUSEUM SHOP','GBP','18 Oct 2026','Guide   12.50','3 x Postcard   6.00','Subtotal   18.50','VAT incl   3.08','TOTAL   18.50'] }
] as const;
