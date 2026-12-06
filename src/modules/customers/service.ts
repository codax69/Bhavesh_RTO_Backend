import mongoose, { type ClientSession, type FilterQuery } from 'mongoose';
import type { Request } from 'express';
import { withCustomerLock, withOptionalTransaction } from '../../db/transaction.js';
import { Customer, type ICustomer } from '../../models/Customer.js';
import { MessageLog, type IMessageLog } from '../../models/MessageLog.js';
import { Payment, type IPayment } from '../../models/Payment.js';
import { Remark, type IRemark } from '../../models/Remark.js';
import { ApiError } from '../../utils/errors.js';
import { addDaysIso, dateOnly, parseDateOnly, todayIso } from '../../utils/dates.js';
import { escapeRegex, sanitizeJson } from '../../utils/strings.js';
import { pageParams, pageUrl } from '../../utils/pagination.js';
import { dec, money, toDecimal128 } from '../../utils/money.js';
import { isUuid } from '../../utils/uuid.js';
import {
  CATEGORY_SERIALIZERS,
  effectiveEndDate,
  pendingAmount,
  serializeBaseCustomer,
  type RemarkSummary,
} from './serializers.js';

type CustomerLike = Record<string, any>;

interface ListQuery {
  category?: string;
  is_broker?: boolean;
  broker_name?: string;
  rto_name?: string;
  city?: string;
  application_number?: string;
  search?: string;
  month_from?: string;
  month_to?: string;
  page: number;
  page_size: number;
}

function parseMonth(value: string | undefined): number | null {
  if (!value) return null;
  const month = Number(value);
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : null;
}

async function remarksFor(ids: string[]): Promise<Map<string, RemarkSummary>> {
  const result = new Map<string, RemarkSummary>();
  if (!ids.length) return result;

  const rows = await Remark.aggregate<{ _id: string; count: number; latest: string }>([
    { $match: { customer: { $in: ids } } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$customer', count: { $sum: 1 }, latest: { $first: '$text' } } },
  ]);

  for (const row of rows) {
    result.set(row._id, { count: row.count, latest: row.latest ?? null });
  }
  return result;
}

function buildFilter(query: ListQuery): FilterQuery<ICustomer> {
  const conditions: FilterQuery<ICustomer>[] = [];

  if (query.category) {
    conditions.push({ $or: [{ category: query.category }, { categories: query.category }] });
    conditions.push({ isBroker: { $ne: true } });
  }

  if (query.is_broker !== undefined) {
    conditions.push({ isBroker: query.is_broker });
  }

  const contains = (field: string, value: string) => {
    conditions.push({ [field]: { $regex: escapeRegex(value), $options: 'i' } });
  };

  if (query.broker_name) contains('brokerName', query.broker_name);
  if (query.rto_name) contains('rtoName', query.rto_name);
  if (query.city) contains('city', query.city);
  if (query.application_number) contains('applicationNumber', query.application_number);

  if (query.search) {
    const regex = { $regex: escapeRegex(query.search), $options: 'i' };
    conditions.push({
      $or: [
        { name: regex },
        { contactNumber: regex },
        { vehicleNumber: regex },
        { referenceName: regex },
        { brokerName: regex },
        { rtoName: regex },
        { rtoAgentName: regex },
        { applicationNumber: regex },
        { city: regex },
      ],
    });
  }

  const monthFrom = parseMonth(query.month_from);
  if (monthFrom !== null) {
    conditions.push({
      $expr: {
        $and: [
          { $ne: ['$startDate', null] },
          { $gte: [{ $month: '$startDate' }, monthFrom] },
        ],
      },
    });
  }

  const monthTo = parseMonth(query.month_to);
  if (monthTo !== null) {
    conditions.push({
      $expr: {
        $and: [
          { $ne: ['$startDate', null] },
          { $lte: [{ $month: '$startDate' }, monthTo] },
        ],
      },
    });
  }

  return conditions.length ? { $and: conditions } : {};
}

function assertDateOrder(startDate: Date | null, endDate: Date | null): void {
  if (startDate && endDate && endDate.getTime() < startDate.getTime()) {
    const errors = { end_date: ['End date cannot be before start date.'] };
    throw new ApiError(400, 'end_date: End date cannot be before start date.', errors);
  }
}

function dateOrNull(value: string | null | undefined): Date | null {
  if (!value) return null;
  return parseDateOnly(value);
}

function mapWritableFields(input: Record<string, any>, category: string, categories: string[]) {
  return {
    name: input.name,
    contactNumber: input.contact_number,
    category,
    categories,
    serviceDetails: sanitizeJson(input.service_details || {}),
    vehicleNumber: input.vehicle_number ?? null,
    referenceName: input.reference_name ?? null,
    startDate: dateOrNull(input.start_date),
    endDate: dateOrNull(input.end_date),
    isBroker: Boolean(input.is_broker),
    brokerName: input.broker_name ?? null,
    rtoName: input.rto_name ?? null,
    rtoAgentName: input.rto_agent_name ?? null,
    applicationNumber: input.application_number ?? null,
    city: input.city ?? null,
    caseType: input.case_type ?? null,
    dateOfWork: dateOrNull(input.date_of_work),
    amountTotal: toDecimal128(input.amount_total),
    notes: input.notes ?? null,
  };
}

export async function listCustomers(req: Request, query: ListQuery) {
  const filter = buildFilter(query);
  const { page, pageSize, skip, limit } = pageParams(query.page, query.page_size);

  const total = await Customer.countDocuments(filter);
  const customers = await Customer.find(filter)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .lean<CustomerLike[]>();

  const categorySerializer = query.category ? CATEGORY_SERIALIZERS[query.category] : undefined;
  const remarks = categorySerializer ? new Map<string, RemarkSummary>() : await remarksFor(customers.map((c) => c._id));

  const data = customers.map((customer) =>
    categorySerializer
      ? categorySerializer(customer, query.category)
      : serializeBaseCustomer(customer, remarks.get(customer._id) || { count: 0, latest: null }),
  );

  return {
    success: true,
    total,
    next: page * pageSize < total ? pageUrl(req, page + 1) : null,
    previous: page > 1 ? pageUrl(req, page - 1) : null,
    data,
  };
}

export async function getCustomerOr404(id: string): Promise<CustomerLike> {
  if (!isUuid(id)) throw new ApiError(404, 'Not found.');
  const customer = await Customer.findById(id).lean<CustomerLike>();
  if (!customer) throw new ApiError(404, 'Not found.');
  return customer;
}

export async function retrieveCustomer(id: string) {
  const customer = await getCustomerOr404(id);
  const remarks = await remarksFor([customer._id]);
  return {
    success: true,
    data: serializeBaseCustomer(customer, remarks.get(customer._id) || { count: 0, latest: null }),
  };
}

export async function createCustomer(input: Record<string, any>) {
  const categories: string[] = input.categories || [];
  const category: string = categories[0] || input.category;
  const fields = mapWritableFields(input, category, categories);
  assertDateOrder(fields.startDate, fields.endDate);

  const customer = await Customer.create({
    ...fields,
    amountPaid: toDecimal128('0.00'),
    needsReminder: false,
  });

  return {
    success: true,
    message: 'Customer created.',
    data: serializeBaseCustomer(customer.toObject(), { count: 0, latest: null }),
  };
}

export async function updateCustomer(id: string, input: Record<string, any>, partial: boolean) {
  return withCustomerLock(id, async () => {
    const existing = await getCustomerOr404(id);

    const categories =
      input.categories !== undefined
        ? input.categories
        : input.category !== undefined
          ? [input.category]
          : existing.categories || [];
    const category =
      input.categories !== undefined
        ? input.categories[0]
        : input.category !== undefined
          ? input.category
          : existing.category;

    const startDate =
      input.start_date !== undefined ? dateOrNull(input.start_date) : existing.startDate;
    const endDate = input.end_date !== undefined ? dateOrNull(input.end_date) : existing.endDate;
    assertDateOrder(startDate, endDate);

    const updates: Record<string, unknown> = {};
    if (!partial || input.category !== undefined || input.categories !== undefined) {
      updates.category = category;
      updates.categories = categories;
    }

    if (input.name !== undefined) updates.name = input.name;
    if (input.contact_number !== undefined) updates.contactNumber = input.contact_number;
    if (input.service_details !== undefined) updates.serviceDetails = sanitizeJson(input.service_details || {});
    if (input.vehicle_number !== undefined) updates.vehicleNumber = input.vehicle_number;
    if (input.reference_name !== undefined) updates.referenceName = input.reference_name;
    if (input.start_date !== undefined) updates.startDate = startDate;
    if (input.end_date !== undefined) updates.endDate = endDate;
    if (input.is_broker !== undefined) updates.isBroker = Boolean(input.is_broker);
    if (input.broker_name !== undefined) updates.brokerName = input.broker_name;
    if (input.rto_name !== undefined) updates.rtoName = input.rto_name;
    if (input.rto_agent_name !== undefined) updates.rtoAgentName = input.rto_agent_name;
    if (input.application_number !== undefined) updates.applicationNumber = input.application_number;
    if (input.city !== undefined) updates.city = input.city;
    if (input.case_type !== undefined) updates.caseType = input.case_type;
    if (input.date_of_work !== undefined) updates.dateOfWork = dateOrNull(input.date_of_work);
    if (input.amount_total !== undefined) updates.amountTotal = toDecimal128(input.amount_total);
    if (input.notes !== undefined) updates.notes = input.notes;

    const updatingDates = input.start_date !== undefined || input.end_date !== undefined;
    const customer = await Customer.findOneAndUpdate(
      updatingDates
        ? {
            _id: id,
            startDate: existing.startDate ?? null,
            endDate: existing.endDate ?? null,
          }
        : { _id: id },
      { $set: updates },
      { new: true, runValidators: true },
    ).lean<CustomerLike>();
    if (!customer) {
      if (!(await Customer.exists({ _id: id }))) throw new ApiError(404, 'Not found.');
      throw new ApiError(409, 'Customer dates changed during the update. Please retry.');
    }

    const remarks = await remarksFor([id]);
    return {
      success: true,
      message: 'Customer updated.',
      data: serializeBaseCustomer(customer, remarks.get(id) || { count: 0, latest: null }),
      partial,
    };
  });
}

function hasExpiringServiceDate(customer: CustomerLike, startBound: number, endBound: number): boolean {
  const inRange = (iso: string | null) => {
    if (!iso) return false;
    const time = parseDateOnly(iso).getTime();
    return time >= startBound && time <= endBound;
  };

  if (inRange(dateOnly(customer.endDate))) return true;
  const categoryKeys = new Set<string>();
  if (customer.category) categoryKeys.add(customer.category);
  if (Array.isArray(customer.categories)) {
    for (const cat of customer.categories) categoryKeys.add(cat);
  }
  for (const key of Object.keys(customer.serviceDetails || {})) {
    categoryKeys.add(key);
  }
  for (const key of categoryKeys) {
    if (inRange(effectiveEndDate(customer, key))) return true;
  }
  return false;
}

interface DeletionRecoveryDoc {
  _id: string;
  customer: ICustomer;
  payments: IPayment[];
  remarks: IRemark[];
  logs: IMessageLog[];
  updatedAt: Date;
}

function recoveryCollection() {
  return mongoose.connection.readyState === 1
    ? mongoose.connection.collection<DeletionRecoveryDoc>('deletion_recoveries')
    : null;
}

async function restoreDeletedRecords(
  id: string,
  customer: ICustomer,
  payments: IPayment[],
  remarks: IRemark[],
  logs: IMessageLog[],
): Promise<boolean> {
  if (await Customer.exists({ _id: id })) {
    return false;
  }

  if (payments.length) {
    await Payment.bulkWrite(
      payments.map((row) => ({
        updateOne: {
          filter: { _id: row._id },
          update: { $setOnInsert: row as Record<string, any> },
          upsert: true,
        },
      })),
    );
  }
  if (remarks.length) {
    await Remark.bulkWrite(
      remarks.map((row) => ({
        updateOne: {
          filter: { _id: row._id },
          update: { $setOnInsert: row as Record<string, any> },
          upsert: true,
        },
      })),
    );
  }
  if (logs.length) {
    await MessageLog.bulkWrite(
      logs.map((row) => ({
        updateOne: {
          filter: { _id: row._id },
          update: { $setOnInsert: row as Record<string, any> },
          upsert: true,
        },
      })),
    );
  }
  const result = await Customer.updateOne(
    { _id: id },
    { $setOnInsert: customer as Record<string, any> },
    { upsert: true },
  );
  return result.upsertedCount > 0;
}

export async function deleteCustomer(id: string): Promise<void> {
  if (!isUuid(id)) throw new ApiError(404, 'Not found.');

  await withCustomerLock(id, () =>
    withOptionalTransaction(async (session) => {
      const recoveryCol = !session ? recoveryCollection() : null;
      const customer = await Customer.findById(id).session(session).lean<ICustomer>();
      if (!customer) {
        // Allow retrying cleanup of orphaned dependent records if an earlier
        // non-transactional deletion removed the customer before failing.
        const hasPayments = session
          ? await Payment.exists({ customer: id }).session(session)
          : await Payment.exists({ customer: id });
        const hasRemarks = session
          ? await Remark.exists({ customer: id }).session(session)
          : await Remark.exists({ customer: id });
        const hasLogs = session
          ? await MessageLog.exists({ customer: id }).session(session)
          : await MessageLog.exists({ customer: id });

        if (!hasPayments && !hasRemarks && !hasLogs) {
          if (recoveryCol) await recoveryCol.deleteOne({ _id: id });
          throw new ApiError(404, 'Not found.');
        }

        if (session) {
          await Payment.deleteMany({ customer: id }).session(session);
          await Remark.deleteMany({ customer: id }).session(session);
          await MessageLog.deleteMany({ customer: id }).session(session);
        } else {
          const results = await Promise.allSettled([
            Payment.deleteMany({ customer: id }),
            Remark.deleteMany({ customer: id }),
            MessageLog.deleteMany({ customer: id }),
          ]);
          const rejected = results.filter(
            (result): result is PromiseRejectedResult => result.status === 'rejected',
          );
          if (rejected.length === 1) {
            throw rejected[0]!.reason;
          }
          if (rejected.length > 1) {
            throw new AggregateError(
              rejected.map((result) => result.reason),
              'Failed to delete orphaned customer dependent records.',
            );
          }
          if (recoveryCol) await recoveryCol.deleteOne({ _id: id });
        }
        return;
      }

      if (session) {
        // MongoDB transactions share one ClientSession and cannot run concurrent ops.
        await Payment.deleteMany({ customer: id }).session(session);
        await Remark.deleteMany({ customer: id }).session(session);
        await MessageLog.deleteMany({ customer: id }).session(session);
        await Customer.deleteOne({ _id: id }).session(session);
        return;
      }

      // Standalone fallback: snapshot dependents and delete customer first so
      // any partial failure keeps customer unavailable until dependents are restored.
      const [payments, remarks, logs] = await Promise.all([
        Payment.find({ customer: id }).lean<IPayment[]>(),
        Remark.find({ customer: id }).lean<IRemark[]>(),
        MessageLog.find({ customer: id }).lean<IMessageLog[]>(),
      ]);

      if (recoveryCol) {
        await recoveryCol.updateOne(
          { _id: id },
          { $set: { customer, payments, remarks, logs, updatedAt: new Date() } },
          { upsert: true },
        );
      }

      const deleteResult = await Customer.deleteOne({ _id: id });
      if (deleteResult.deletedCount === 0) {
        if (recoveryCol) await recoveryCol.deleteOne({ _id: id });
        throw new ApiError(404, 'Not found.');
      }

      try {
        await Payment.deleteMany({ customer: id });
        await Remark.deleteMany({ customer: id });
        await MessageLog.deleteMany({ customer: id });
        if (recoveryCol) await recoveryCol.deleteOne({ _id: id });
      } catch (error) {
        try {
          await restoreDeletedRecords(id, customer, payments, remarks, logs);
          if (recoveryCol) await recoveryCol.deleteOne({ _id: id });
        } catch (compensationError) {
          throw new AggregateError(
            [error, compensationError],
            'Customer deletion failed and standalone rollback was incomplete; recovery state retained.',
          );
        }
        throw error;
      }
    }),
  );
}

export async function retryCustomerDeletionRecovery(id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const recoveryCol = recoveryCollection();
  if (!recoveryCol) return false;
  return withCustomerLock(id, async () => {
    const state = await recoveryCol.findOne({ _id: id });
    if (!state) return false;

    const restored = await restoreDeletedRecords(
      id,
      state.customer,
      state.payments,
      state.remarks,
      state.logs,
    );
    await recoveryCol.deleteOne({ _id: id });
    return restored;
  });
}

export async function expiringSoon(days: number, category?: string) {
  const today = todayIso();
  const future = addDaysIso(today, days);
  const startBound = parseDateOnly(today).getTime();
  const endBound = parseDateOnly(future).getTime();

  const filter: FilterQuery<ICustomer> = {
    isBroker: { $ne: true },
  };
  if (category) {
    filter.$or = [{ category }, { categories: category }];
  }

  let customers = await Customer.find(filter).sort({ createdAt: -1 }).lean<CustomerLike[]>();
  customers = customers.filter((customer) => {
    if (category) {
      const endIso = effectiveEndDate(customer, category);
      if (!endIso) return false;
      const time = parseDateOnly(endIso).getTime();
      return time >= startBound && time <= endBound;
    }
    return hasExpiringServiceDate(customer, startBound, endBound);
  });

  const serializer = category ? CATEGORY_SERIALIZERS[category] : undefined;
  const remarks = serializer ? new Map<string, RemarkSummary>() : await remarksFor(customers.map((c) => c._id));

  const data = customers.map((customer) =>
    serializer
      ? serializer(customer, category)
      : serializeBaseCustomer(customer, remarks.get(customer._id) || { count: 0, latest: null }),
  );

  return { success: true, days, total: data.length, data };
}

export async function recomputeAmountPaid(
  customerId: string,
  session: ClientSession | null = null,
): Promise<{ paid: string; pending: string }> {
  return withCustomerLock(customerId, async () => {
    const aggregate = Payment.aggregate<{ total: any }>([
      { $match: { customer: customerId } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);
    if (session) aggregate.session(session);
    const rows = await aggregate;
    const total = rows[0]?.total ?? 0;
    await Customer.updateOne(
      { _id: customerId },
      { amountPaid: toDecimal128(total) },
      { session: session ?? undefined },
    );

    const customer = await Customer.findById(customerId).session(session).lean<CustomerLike>();
    return {
      paid: money(total),
      pending: customer ? pendingAmount(customer) : '0.00',
    };
  });
}

export async function customerPending(customerId: string): Promise<string> {
  const customer = await Customer.findById(customerId).lean<CustomerLike>();
  if (!customer) return '0.00';
  return pendingAmount(customer);
}

export { dec };
