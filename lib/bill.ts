import { z } from 'zod';

const minor = z.number().int().min(0).max(999_999_999);
export const receiptBillSchema = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  subtotal: minor.optional(),
  tax: minor,
  taxIncluded: z.boolean(),
  discount: minor,
  service: minor,
  tip: minor,
  items: z.array(z.object({
    label: z.string().trim().min(1).max(100),
    quantity: z.number().positive().max(10_000),
    unitPrice: minor,
    amount: minor.positive(),
    method: z.enum(['Equal', 'Percentage', 'Custom']),
    shares: z.array(z.object({ person: z.string().uuid(), value: minor })).min(1).max(30)
  })).min(1).max(100)
});
export type ReceiptBill = z.infer<typeof receiptBillSchema>;

export function billTotal(bill: ReceiptBill) {
  const items = bill.items.reduce((sum, item) => sum + item.amount, 0);
  return items - bill.discount + bill.service + bill.tip + (bill.taxIncluded ? 0 : bill.tax);
}
