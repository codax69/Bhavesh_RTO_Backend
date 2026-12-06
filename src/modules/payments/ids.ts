import { randomUUID } from 'node:crypto';
import { Counter } from '../../models/Counter.js';
import { ManualReceipt } from '../../models/ManualReceipt.js';
import { Payment } from '../../models/Payment.js';

async function nextSequence(key: string, countDocuments: () => Promise<number>): Promise<number> {
  const existing = await Counter.findById(key);
  if (!existing) {
    const count = await countDocuments();
    await Counter.updateOne({ _id: key }, { $setOnInsert: { seq: count } }, { upsert: true });
  }
  const counter = await Counter.findByIdAndUpdate(key, { $inc: { seq: 1 } }, { new: true, upsert: true });
  return counter!.seq;
}

function padded(sequence: number): string {
  return String(sequence).padStart(6, '0');
}

export async function nextPaymentReceiptNumber(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const sequence = await nextSequence('payment_receipt', () => Payment.countDocuments());
    const candidate = `RCPT-${padded(sequence)}`;
    if (!(await Payment.exists({ receiptNumber: candidate }))) return candidate;
  }
  return `RCPT-${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
}

export async function nextManualReceiptNumber(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const sequence = await nextSequence('manual_receipt', () => ManualReceipt.countDocuments());
    const candidate = `MNL-${padded(sequence)}`;
    if (!(await ManualReceipt.exists({ receiptNumber: candidate }))) return candidate;
  }
  return `MNL-${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
}
