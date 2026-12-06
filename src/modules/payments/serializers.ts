import { dateOnly, isoDateTime } from '../../utils/dates.js';
import { money } from '../../utils/money.js';

type PaymentLike = Record<string, any>;

export function serializePayment(payment: PaymentLike) {
  return {
    id: payment._id,
    customer: payment.customer,
    amount: money(payment.amount),
    payment_date: dateOnly(payment.paymentDate),
    method: payment.method ?? null,
    receipt_number: payment.receiptNumber,
    created_at: isoDateTime(payment.createdAt),
  };
}
