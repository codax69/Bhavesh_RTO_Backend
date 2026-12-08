import type { ClientSession } from 'mongoose';
import { withCustomerLock, withOptionalTransaction } from '../../db/transaction.js';
import { Customer } from '../../models/Customer.js';
import { ManualReceipt } from '../../models/ManualReceipt.js';
import { Payment, type IPayment } from '../../models/Payment.js';
import { PAYMENT_METHOD_LABELS } from '../../config/constants.js';
import { ApiError } from '../../utils/errors.js';
import { dateOnly, parseDateOnly, todayDate } from '../../utils/dates.js';
import { dec, money, moneyNumber, toDecimal128 } from '../../utils/money.js';
import { slugifyFilename } from '../../utils/strings.js';
import { isUuid } from '../../utils/uuid.js';
import { extractCustomerServices } from '../customers/serializers.js';
import { recomputeAmountPaid } from '../customers/service.js';
import { nextManualReceiptNumber, nextPaymentReceiptNumber } from './ids.js';
import { serializePayment } from './serializers.js';
import { generateManualPdfReceipt, generatePdfReceipt } from './pdf.js';

type AnyRecord = Record<string, any>;

async function createPaymentDocument(
  input: {
    customerId: string;
    amount: string;
    paymentDate?: Date;
    method?: string | null;
  },
  session: ClientSession | null = null,
): Promise<AnyRecord> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const receiptNumber = await nextPaymentReceiptNumber();
    try {
      const [payment] = await Payment.create(
        [
          {
            customer: input.customerId,
            amount: toDecimal128(input.amount),
            paymentDate: input.paymentDate || todayDate(),
            method: input.method ?? null,
            receiptNumber,
          },
        ],
        session ? { session } : undefined,
      );
      return payment!.toObject() as AnyRecord;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) continue;
      throw error;
    }
  }
  throw new Error('Could not generate a unique receipt number after several attempts.');
}

export async function recordPayment(input: {
  customer_id: string;
  amount: string;
  payment_date?: string;
  method?: string | null;
}) {
  return withCustomerLock(input.customer_id, async () =>
    withOptionalTransaction(async (session) => {
      const customer = await Customer.findOne({ _id: input.customer_id, deletedAt: null })
        .session(session)
        .lean();
      if (!customer) {
        throw new ApiError(400, 'customer_id: Customer not found.', {
          customer_id: ['Customer not found.'],
        });
      }

      const payment = await createPaymentDocument(
        {
          customerId: input.customer_id,
          amount: input.amount,
          paymentDate: input.payment_date ? parseDateOnly(input.payment_date) : undefined,
          method: input.method ?? null,
        },
        session,
      );

      let amountPending: { paid: string; pending: string };
      try {
        amountPending = await recomputeAmountPaid(input.customer_id, session);
      } catch (error) {
        if (!session) {
          try {
            await Payment.deleteOne({ _id: payment._id });
            await recomputeAmountPaid(input.customer_id, null);
          } catch (compensationError) {
            throw new AggregateError(
              [error, compensationError],
              'Payment recording failed and its standalone compensation was incomplete.',
            );
          }
        }
        throw error;
      }

      return {
        success: true,
        message: 'Payment recorded.',
        data: serializePayment(payment),
        amount_pending: amountPending.pending,
      };
    }),
  );
}

function ledgerSnapshotSignature(customers: AnyRecord[], payments: AnyRecord[]): string {
  const custSig = customers
    .map((c) => {
      const updated = c.updatedAt instanceof Date ? c.updatedAt.getTime() : '';
      return `${c._id}:${dec(c.amountTotal).toFixed(2)}:${dec(c.amountPaid).toFixed(2)}:${updated}`;
    })
    .join('|');
  const paySig = payments
    .map((p) => `${p._id}:${p.customer}:${dec(p.amount).toFixed(2)}:${p.method ?? ''}`)
    .join('|');
  return `${custSig}::${paySig}`;
}

async function readConsistentOverallLedger(): Promise<{
  customers: AnyRecord[];
  payments: AnyRecord[];
  manualReceipts: AnyRecord[];
}> {
  return withOptionalTransaction(async (session) => {
    if (session) {
      const customers = await Customer.find({ deletedAt: null })
        .sort({ createdAt: -1 })
        .session(session)
        .lean<AnyRecord[]>();
      const payments = await Payment.find({ deletedAt: null })
        .sort({ paymentDate: -1, createdAt: -1 })
        .session(session)
        .lean<AnyRecord[]>();
      const manualReceipts = await ManualReceipt.find({})
        .sort({ createdAt: -1 })
        .session(session)
        .lean<AnyRecord[]>();
      return { customers, payments, manualReceipts };
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const [customers, payments, manualReceipts] = await Promise.all([
        Customer.find({ deletedAt: null }).sort({ createdAt: -1 }).lean<AnyRecord[]>(),
        Payment.find({ deletedAt: null }).sort({ paymentDate: -1, createdAt: -1 }).lean<AnyRecord[]>(),
        ManualReceipt.find({}).sort({ createdAt: -1 }).lean<AnyRecord[]>(),
      ]);

      const [verifyCustomers, verifyPayments] = await Promise.all([
        Customer.find(
          { deletedAt: null },
          { _id: 1, amountTotal: 1, amountPaid: 1, updatedAt: 1 },
        )
          .sort({ createdAt: -1 })
          .lean<AnyRecord[]>(),
        Payment.find({ deletedAt: null }, { _id: 1, customer: 1, amount: 1, method: 1 })
          .sort({ paymentDate: -1, createdAt: -1 })
          .lean<AnyRecord[]>(),
      ]);

      if (
        ledgerSnapshotSignature(customers, payments) ===
        ledgerSnapshotSignature(verifyCustomers, verifyPayments)
      ) {
        return { customers, payments, manualReceipts };
      }
    }

    throw new ApiError(409, 'Receipt ledger changed concurrently. Please retry.');
  });
}

export async function overallReceipts() {
  const { customers, payments, manualReceipts } = await readConsistentOverallLedger();

  // Payments are already newest-first, so the first row per customer is the
  // one whose method the receipt list shows.
  const latestPayment = new Map<string, AnyRecord>();
  for (const payment of payments) {
    if (!latestPayment.has(payment.customer)) latestPayment.set(payment.customer, payment);
  }

  let grandTotal = dec(0);
  let grandPaid = dec(0);
  let grandPending = dec(0);
  const rows: AnyRecord[] = [];

  for (const customer of customers) {
    const total = dec(customer.amountTotal);
    const paid = dec(customer.amountPaid);
    const pending = total.minus(paid);
    const isBroker = Boolean(customer.isBroker);
    const latest = latestPayment.get(customer._id);
    const method =
      latest && latest.method
        ? PAYMENT_METHOD_LABELS[latest.method as keyof typeof PAYMENT_METHOD_LABELS] || latest.method
        : null;

    grandTotal = grandTotal.plus(total);
    grandPaid = grandPaid.plus(paid);
    grandPending = grandPending.plus(pending);

    const services = extractCustomerServices(customer);
    const serviceText = services.map((entry) => entry.label).join('; ') || null;

    rows.push({
      id: customer._id,
      type: isBroker ? 'broker' : 'customer',
      is_broker: isBroker,
      name: customer.name,
      broker_name: customer.brokerName ?? null,
      contact_number: customer.contactNumber,
      category: customer.category,
      categories: customer.categories?.length ? customer.categories : [customer.category],
      service: serviceText,
      services,
      vehicle_number: customer.vehicleNumber ?? null,
      method,
      amount_total: moneyNumber(total),
      amount_paid: moneyNumber(paid),
      amount_pending: moneyNumber(pending),
    });
  }

  for (const manual of manualReceipts) {
    const total = dec(manual.amountTotal);
    const paid = dec(manual.amountPaid);
    const pending = dec(manual.amountPending);

    grandTotal = grandTotal.plus(total);
    grandPaid = grandPaid.plus(paid);
    grandPending = grandPending.plus(pending);

    rows.push({
      id: manual._id,
      type: 'manual',
      is_broker: false,
      name: manual.name,
      contact_number: manual.contactNumber,
      category: null,
      service: manual.service,
      vehicle_number: manual.vehicleNumber,
      amount_total: moneyNumber(total),
      amount_paid: moneyNumber(paid),
      amount_pending: moneyNumber(pending),
      receipt_number: manual.receiptNumber,
      date: dateOnly(manual.date),
      method: manual.method,
    });
  }

  return {
    success: true,
    data: {
      summary: {
        grandTotal: moneyNumber(grandTotal),
        grandPaid: moneyNumber(grandPaid),
        grandPending: moneyNumber(grandPending),
      },
      customers: rows,
    },
  };
}

export async function updateCustomerReceiptAmount(
  customerId: string,
  input: { amount_total?: string; amount_paid?: string },
) {
  if (!isUuid(customerId)) throw new ApiError(404, 'Customer not found.');

  return withCustomerLock(customerId, async () =>
    withOptionalTransaction(async (session) => {
      const customer = await Customer.findOne({ _id: customerId, deletedAt: null })
        .session(session)
        .lean<AnyRecord>();
      if (!customer) throw new ApiError(404, 'Customer not found.');

      const originalAmountTotal = customer.amountTotal;
      let writtenAmountTotal: ReturnType<typeof toDecimal128> | null = null;
      let amountTotalUpdated = false;
      let amountPaidMutated = false;
      let createdPaymentId: string | null = null;
      const paymentsToRestore: IPayment[] = [];

      try {
        if (input.amount_total !== undefined) {
          writtenAmountTotal = toDecimal128(input.amount_total);
          await Customer.updateOne(
            { _id: customerId },
            { amountTotal: writtenAmountTotal },
            { session: session ?? undefined },
          );
          amountTotalUpdated = true;
        }

        if (input.amount_paid !== undefined) {
          const newPaid = dec(input.amount_paid);
          const aggregate = Payment.aggregate<{ total: any }>([
            { $match: { customer: customerId, deletedAt: null } },
            { $group: { _id: null, total: { $sum: '$amount' } } },
          ]);
          if (session) aggregate.session(session);
          const rows = await aggregate;
          const currentPaid = dec(rows[0]?.total ?? 0);
          const delta = newPaid.minus(currentPaid);

          if (delta.greaterThan(0)) {
            const payment = await createPaymentDocument({ customerId, amount: delta.toFixed(2) }, session);
            createdPaymentId = payment._id;
            amountPaidMutated = true;
          } else if (delta.lessThan(0)) {
            let remaining = delta.abs();
            const payments = await Payment.find({ customer: customerId, deletedAt: null })
              .sort({ paymentDate: -1, createdAt: -1 })
              .session(session)
              .lean<IPayment[]>();

            for (const payment of payments) {
              if (remaining.lessThanOrEqualTo(0)) break;
              const currentAmount = dec(payment.amount);
              const take = DecimalMin(currentAmount, remaining);
              const nextAmount = currentAmount.minus(take);
              remaining = remaining.minus(take);

              paymentsToRestore.push(payment);
              amountPaidMutated = true;
              if (nextAmount.lessThanOrEqualTo(0)) {
                await Payment.deleteOne({ _id: payment._id }, { session: session ?? undefined });
              } else {
                await Payment.updateOne(
                  { _id: payment._id },
                  { amount: toDecimal128(nextAmount) },
                  { session: session ?? undefined },
                );
              }
            }
          }

          await recomputeAmountPaid(customerId, session);
        }

        const updated = await Customer.findOne({ _id: customerId, deletedAt: null })
          .session(session)
          .lean<AnyRecord>();
        return {
          success: true,
          message: 'Receipt amount updated successfully.',
          data: {
            id: customerId,
            amount_total: money(updated?.amountTotal),
            amount_paid: money(updated?.amountPaid),
            amount_pending: dec(updated?.amountTotal).minus(dec(updated?.amountPaid)).toFixed(2),
          },
        };
      } catch (error) {
        if (!session) {
          try {
            if (amountTotalUpdated && writtenAmountTotal !== null) {
              await Customer.updateOne(
                { _id: customerId, amountTotal: writtenAmountTotal },
                { amountTotal: originalAmountTotal },
              );
            }
            if (createdPaymentId) {
              await Payment.deleteOne({ _id: createdPaymentId });
            }
            if (paymentsToRestore.length) {
              await Payment.bulkWrite(
                paymentsToRestore.map((payment) => ({
                  replaceOne: {
                    filter: { _id: payment._id },
                    replacement: payment,
                    upsert: true,
                  },
                })),
              );
            }
            if (amountPaidMutated) {
              await recomputeAmountPaid(customerId, null);
            }
          } catch (compensationError) {
            throw new AggregateError(
              [error, compensationError],
              'Receipt update failed and its standalone compensation was incomplete.',
            );
          }
        }
        throw error;
      }
    }),
  );
}

function DecimalMin(left: ReturnType<typeof dec>, right: ReturnType<typeof dec>) {
  return left.lessThan(right) ? left : right;
}

async function readConsistentCustomerPayments(customerId: string) {
  return withCustomerLock(customerId, () =>
    withOptionalTransaction(async (session) => {
      const customer = await Customer.findOne({ _id: customerId, deletedAt: null })
        .session(session)
        .lean<AnyRecord>();
      if (!customer) throw new ApiError(404, 'Customer not found.');

      const payments = await Payment.find({ customer: customerId, deletedAt: null })
        .sort({ paymentDate: -1, createdAt: -1 })
        .session(session)
        .lean<AnyRecord[]>();
      return { customer, payments };
    }),
  );
}

export async function customerReceipt(customerId: string) {
  if (!isUuid(customerId)) throw new ApiError(404, 'Customer not found.');
  const { customer, payments } = await readConsistentCustomerPayments(customerId);
  const totalPaid = payments.reduce<ReturnType<typeof dec>>(
    (sum, payment) => sum.plus(dec(payment.amount)),
    dec(0),
  );
  const totalPending = dec(customer.amountTotal).minus(totalPaid);

  return {
    success: true,
    data: {
      customer: {
        id: customer._id,
        name: customer.name,
        contact_number: customer.contactNumber,
        category: customer.category,
        categories: customer.categories?.length ? customer.categories : [customer.category],
        services: extractCustomerServices(customer),
        vehicle_number: customer.vehicleNumber ?? null,
        start_date: dateOnly(customer.startDate),
        end_date: dateOnly(customer.endDate),
        amount_total: moneyNumber(customer.amountTotal),
      },
      payments: payments.map(serializePayment),
      totalPaid: totalPaid.toFixed(2),
      totalPending: totalPending.toFixed(2),
    },
  };
}

function manualDate(input: { date?: string }, fallback: Date): Date {
  return input.date ? parseDateOnly(input.date) : fallback;
}

export async function createManualReceipt(input: AnyRecord) {
  const total = dec(input.amount_total ?? '0.00');
  const paid = dec(input.amount_paid ?? '0.00');
  const pending = DecimalMax(dec(0), total.minus(paid));

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const receiptNumber = await nextManualReceiptNumber();
    try {
      const manual = await ManualReceipt.create({
        receiptNumber,
        name: input.name,
        contactNumber: input.contact_number || '',
        vehicleNumber: input.vehicle_number || '',
        service: input.service || '',
        date: manualDate(input, todayDate()),
        amountTotal: toDecimal128(total),
        amountPaid: toDecimal128(paid),
        amountPending: toDecimal128(pending),
        method: input.method || '',
      });
      return manual.toObject() as AnyRecord;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) continue;
      throw error;
    }
  }
  throw new Error('Could not generate a unique manual receipt number.');
}

export async function saveManualReceipt(input: AnyRecord) {
  const manual = await createManualReceipt(input);
  return {
    success: true,
    message: 'Manual receipt saved successfully.',
    data: {
      id: manual._id,
      receipt_number: manual.receiptNumber,
    },
  };
}

export async function updateManualReceipt(receiptId: string, input: AnyRecord) {
  if (!isUuid(receiptId)) throw new ApiError(404, 'Manual receipt not found.');
  const updates: Record<string, unknown> = {};
  const setLiteral = (key: string, value: unknown) => {
    updates[key] = { $literal: value };
  };
  if (input.name !== undefined) setLiteral('name', input.name);
  if (input.contact_number !== undefined) setLiteral('contactNumber', input.contact_number);
  if (input.vehicle_number !== undefined) setLiteral('vehicleNumber', input.vehicle_number);
  if (input.service !== undefined) setLiteral('service', input.service);
  if (input.date !== undefined) setLiteral('date', manualDate(input, todayDate()));
  if (input.amount_total !== undefined) setLiteral('amountTotal', toDecimal128(input.amount_total));
  if (input.amount_paid !== undefined) setLiteral('amountPaid', toDecimal128(input.amount_paid));
  if (input.method !== undefined) setLiteral('method', input.method);

  const manual = await ManualReceipt.findOneAndUpdate(
    { _id: receiptId },
    [
      { $set: updates },
      {
        $set: {
          amountPending: {
            $max: [
              toDecimal128('0.00'),
              { $subtract: ['$amountTotal', '$amountPaid'] },
            ],
          },
        },
      },
    ],
    { new: true },
  ).lean<AnyRecord>();
  if (!manual) throw new ApiError(404, 'Manual receipt not found.');

  return {
    success: true,
    message: 'Manual receipt updated successfully.',
    data: {
      id: receiptId,
      receipt_number: manual.receiptNumber,
    },
  };
}

function DecimalMax(left: ReturnType<typeof dec>, right: ReturnType<typeof dec>) {
  return left.greaterThan(right) ? left : right;
}

export async function getManualReceiptOr404(receiptId: string): Promise<AnyRecord> {
  if (!isUuid(receiptId)) throw new ApiError(404, 'Manual receipt not found.');
  const manual = await ManualReceipt.findById(receiptId).lean<AnyRecord>();
  if (!manual) throw new ApiError(404, 'Manual receipt not found.');
  return manual;
}

export async function manualFormData(manual: AnyRecord) {
  return {
    name: manual.name,
    contact_number: manual.contactNumber,
    vehicle_number: manual.vehicleNumber,
    service: manual.service,
    date: dateOnly(manual.date),
    amount_total: money(manual.amountTotal),
    amount_paid: money(manual.amountPaid),
    amount_pending: money(manual.amountPending),
    method: manual.method,
    receipt_number: manual.receiptNumber,
  };
}

export async function customerPdf(customerId: string, adminName: string) {
  if (!isUuid(customerId)) throw new ApiError(404, 'Customer not found.');
  const { customer, payments } = await readConsistentCustomerPayments(customerId);
  const totalPaid = payments.reduce<ReturnType<typeof dec>>(
    (sum, payment) => sum.plus(dec(payment.amount)),
    dec(0),
  );
  const totalPending = dec(customer.amountTotal).minus(totalPaid);

  return {
    pdf: await generatePdfReceipt(
      customer,
      payments,
      totalPaid.toNumber(),
      totalPending.toNumber(),
      adminName,
    ),
    filename: `receipt_${slugifyFilename(customer.name)}.pdf`,
  };
}

export async function manualPdf(receiptId: string, adminName: string) {
  const manual = await getManualReceiptOr404(receiptId);
  return {
    pdf: await generateManualPdfReceipt(await manualFormData(manual), adminName),
    filename: `manual_receipt_${slugifyFilename(manual.name)}.pdf`,
  };
}

export async function manualReceiptPdfFromInput(input: AnyRecord, adminName: string) {
  const manual = await createManualReceipt(input);
  const formData = await manualFormData(manual);
  return {
    manual,
    pdf: await generateManualPdfReceipt(formData, adminName),
    filename: `manual_receipt_${slugifyFilename(manual.name)}.pdf`,
  };
}
