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
  include_brokers?: boolean;
  broker_name?: string;
  rto_name?: string;
  rto_agent_name?: string;
  agent_name?: string;
  city?: string;
  application_number?: string;
  search?: string;
  month_from?: string;
  month_to?: string;
  page: number;
  page_size: number;
}

interface TrashListQuery {
  search?: string;
  page: number;
  page_size: number;
}

function parseMonth(value: string | undefined): number | null {
  if (!value) return null;
  const month = Number(value);
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : null;
}

async function remarksFor(
  ids: string[],
  includeDeleted = false,
  session: ClientSession | null = null,
): Promise<Map<string, RemarkSummary>> {
  const result = new Map<string, RemarkSummary>();
  if (!ids.length) return result;

  const match: Record<string, unknown> = { customer: { $in: ids } };
  if (!includeDeleted) match.deletedAt = null;

  const aggregate = Remark.aggregate<{ _id: string; count: number; latest: string }>([
    { $match: match },
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$customer', count: { $sum: 1 }, latest: { $first: '$text' } } },
  ]);
  if (session) aggregate.session(session);
  const rows = await aggregate;

  for (const row of rows) {
    result.set(row._id, { count: row.count, latest: row.latest ?? null });
  }
  return result;
}

export function buildFilter(query: ListQuery, includeDeleted = false): FilterQuery<ICustomer> {
  const conditions: FilterQuery<ICustomer>[] = [
    includeDeleted ? { deletedAt: { $ne: null } } : { deletedAt: null },
  ];

  if (query.category) {
    const categoryOr: FilterQuery<ICustomer>[] = [
      { category: query.category },
      { categories: query.category },
    ];
    if (query.include_brokers || query.is_broker === true) {
      categoryOr.push({ 'serviceDetails.broker.services': query.category });
    }
    conditions.push({ $or: categoryOr });
    if (!query.include_brokers && query.is_broker !== true) {
      conditions.push({ isBroker: { $ne: true } });
    }
  }

  if (query.is_broker !== undefined) {
    conditions.push({ isBroker: query.is_broker });
  }

  const contains = (field: string, value: string) => {
    conditions.push({ [field]: { $regex: escapeRegex(value), $options: 'i' } });
  };

  if (query.broker_name) contains('brokerName', query.broker_name);
  if (query.rto_name) contains('rtoName', query.rto_name);
  const agentName = query.rto_agent_name || query.agent_name;
  if (agentName) {
    const agentRegex = { $regex: escapeRegex(agentName), $options: 'i' };
    conditions.push({
      $or: [{ rtoAgentName: agentRegex }, { 'serviceDetails.broker.rto_agent_name': agentRegex }],
    });
  }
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
        { 'serviceDetails.transfer.buyer_name': regex },
        { 'serviceDetails.transfer.seller_name': regex },
        { 'serviceDetails.transfer.rto_office': regex },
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
  const includeRemarks = !categorySerializer || query.category === 'transfer';
  const remarks = includeRemarks
    ? await remarksFor(customers.map((c) => c._id))
    : new Map<string, RemarkSummary>();

  const data = customers.map((customer) =>
    categorySerializer
      ? categorySerializer(
          customer,
          query.category,
          remarks.get(customer._id) || { count: 0, latest: null },
        )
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

export async function listTrashedCustomers(req: Request, query: TrashListQuery) {
  const filter = buildFilter({ search: query.search, page: query.page, page_size: query.page_size }, true);
  const { page, pageSize, skip, limit } = pageParams(query.page, query.page_size);

  const total = await Customer.countDocuments(filter);
  const customers = await Customer.find(filter)
    .sort({ deletedAt: -1, createdAt: -1, _id: -1 })
    .skip(skip)
    .limit(limit)
    .lean<CustomerLike[]>();

  const remarks = await remarksFor(customers.map((c) => c._id), true);
  const data = customers.map((customer) =>
    serializeBaseCustomer(customer, remarks.get(customer._id) || { count: 0, latest: null }),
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
  const customer = await Customer.findOne({ _id: id, deletedAt: null }).lean<CustomerLike>();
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
            deletedAt: null,
            startDate: existing.startDate ?? null,
            endDate: existing.endDate ?? null,
          }
        : { _id: id, deletedAt: null },
      { $set: updates },
      { new: true, runValidators: true },
    ).lean<CustomerLike>();
    if (!customer) {
      if (!(await Customer.exists({ _id: id, deletedAt: null }))) throw new ApiError(404, 'Not found.');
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

interface HardDeletionRecoveryDoc {
  _id: string;
  customer: ICustomer;
  payments: IPayment[];
  remarks: IRemark[];
  logs: IMessageLog[];
  updatedAt: Date;
}

interface SoftStateRecoveryDoc {
  _id: string;
  kind: 'trash' | 'restore';
  status: 'pending' | 'completed';
  rollbackDeletedAt: Date | null;
  rollbackAmountPaid?: unknown;
  paymentIds: string[];
  remarkIds: string[];
  logIds: string[];
  completedAt?: Date | null;
  updatedAt: Date;
}

function softStateRecoveryCollection() {
  return mongoose.connection.readyState === 1
    ? mongoose.connection.collection<SoftStateRecoveryDoc>('customer_state_recoveries')
    : null;
}

function recoveryCollection() {
  return mongoose.connection.readyState === 1
    ? mongoose.connection.collection<HardDeletionRecoveryDoc>('deletion_recoveries')
    : null;
}

async function rollbackCustomerDeletedState(
  id: string,
  mode: 'trash' | 'restore',
  rollbackDeletedAt: Date | null,
  paymentIds: string[],
  remarkIds: string[],
  logIds: string[],
  rollbackAmountPaid?: unknown,
): Promise<unknown[]> {
  const dependentOps: Array<Promise<unknown>> = [];
  if (paymentIds.length) {
    dependentOps.push(
      Payment.updateMany({ _id: { $in: paymentIds } }, { $set: { deletedAt: rollbackDeletedAt } }),
    );
  }
  if (remarkIds.length) {
    dependentOps.push(
      Remark.updateMany({ _id: { $in: remarkIds } }, { $set: { deletedAt: rollbackDeletedAt } }),
    );
  }
  if (logIds.length) {
    dependentOps.push(
      MessageLog.updateMany({ _id: { $in: logIds } }, { $set: { deletedAt: rollbackDeletedAt } }),
    );
  }

  if (mode === 'trash') {
    // Attempt every dependent compensation independently before restoring the customer to active.
    const dependentResults = await Promise.allSettled(dependentOps);
    const failures = dependentResults
      .filter((res): res is PromiseRejectedResult => res.status === 'rejected')
      .map((res) => res.reason);

    if (failures.length > 0) {
      return failures;
    }

    try {
      await Customer.updateOne({ _id: id }, { $set: { deletedAt: rollbackDeletedAt } });
    } catch (customerError) {
      return [customerError];
    }
    return [];
  }

  const customerRollbackSet: Record<string, unknown> = { deletedAt: rollbackDeletedAt };
  if (rollbackAmountPaid !== undefined) {
    customerRollbackSet.amountPaid = rollbackAmountPaid;
  }

  const allResults = await Promise.allSettled([
    Customer.updateOne({ _id: id }, { $set: customerRollbackSet }),
    ...dependentOps,
  ]);
  return allResults
    .filter((res): res is PromiseRejectedResult => res.status === 'rejected')
    .map((res) => res.reason);
}

async function resolveSoftStateRecovery(
  id: string,
  softCol: NonNullable<ReturnType<typeof softStateRecoveryCollection>>,
  state: SoftStateRecoveryDoc,
): Promise<boolean> {
  if (state.status === 'completed') {
    await softCol.deleteOne({ _id: id });
    return true;
  }

  const failures = await rollbackCustomerDeletedState(
    id,
    state.kind,
    state.rollbackDeletedAt,
    state.paymentIds,
    state.remarkIds,
    state.logIds,
    state.rollbackAmountPaid,
  );
  if (failures.length === 1) {
    throw failures[0];
  }
  if (failures.length > 1) {
    throw new AggregateError(
      failures,
      `Customer ${state.kind} recovery was incomplete; recovery state retained.`,
    );
  }
  await softCol.deleteOne({ _id: id });
  return true;
}

async function upsertDependentRecords(
  payments: IPayment[],
  remarks: IRemark[],
  logs: IMessageLog[],
): Promise<void> {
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
}

async function allDependentsPresent(
  payments: IPayment[],
  remarks: IRemark[],
  logs: IMessageLog[],
): Promise<boolean> {
  const [payCount, remCount, logCount] = await Promise.all([
    payments.length ? Payment.countDocuments({ _id: { $in: payments.map((p) => p._id) } }) : 0,
    remarks.length ? Remark.countDocuments({ _id: { $in: remarks.map((r) => r._id) } }) : 0,
    logs.length ? MessageLog.countDocuments({ _id: { $in: logs.map((l) => l._id) } }) : 0,
  ]);
  return payCount === payments.length && remCount === remarks.length && logCount === logs.length;
}

async function resolvePendingRecoveryBeforeMutation(id: string): Promise<void> {
  const softCol = softStateRecoveryCollection();
  if (softCol) {
    const softState = await softCol.findOne({ _id: id });
    if (softState) {
      await resolveSoftStateRecovery(id, softCol, softState);
    }
  }

  const hardCol = recoveryCollection();
  if (hardCol) {
    const hardState = await hardCol.findOne({ _id: id });
    if (hardState) {
      const customerExists = Boolean(await Customer.exists({ _id: id }));
      if (!customerExists) {
        const restored = await restoreDeletedRecords(
          id,
          hardState.customer,
          hardState.payments,
          hardState.remarks,
          hardState.logs,
        );
        if (!restored) {
          throw new ApiError(
            409,
            'Pending deletion recovery record exists for this customer and could not be restored.',
          );
        }
        await hardCol.deleteOne({ _id: id });
        return;
      }

      if (await allDependentsPresent(hardState.payments, hardState.remarks, hardState.logs)) {
        await hardCol.deleteOne({ _id: id });
        return;
      }

      await upsertDependentRecords(hardState.payments, hardState.remarks, hardState.logs);
      if (!(await allDependentsPresent(hardState.payments, hardState.remarks, hardState.logs))) {
        throw new ApiError(
          409,
          'Pending deletion recovery record exists for this customer and could not be verified intact.',
        );
      }
      await hardCol.deleteOne({ _id: id });
    }
  }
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

  await upsertDependentRecords(payments, remarks, logs);
  const result = await Customer.updateOne(
    { _id: id },
    { $setOnInsert: customer as Record<string, any> },
    { upsert: true },
  );
  return result.upsertedCount > 0;
}

async function transitionCustomerDeletedState(
  id: string,
  session: ClientSession | null,
  mode: 'trash' | 'restore',
  afterTransition?: (customer: CustomerLike) => Promise<CustomerLike | void>,
): Promise<CustomerLike> {
  const fromFilter = mode === 'trash' ? { deletedAt: null } : { deletedAt: { $ne: null } };
  const notFoundMessage = mode === 'trash' ? 'Not found.' : 'Customer not found in trash.';

  if (session) {
    const customer = await Customer.findOne({ _id: id, ...fromFilter })
      .session(session)
      .lean<CustomerLike>();
    if (!customer) throw new ApiError(404, notFoundMessage);

    const nextDeletedAt = mode === 'trash' ? new Date() : null;
    await Customer.updateOne(
      { _id: id, ...fromFilter },
      { $set: { deletedAt: nextDeletedAt } },
    ).session(session);
    await Payment.updateMany(
      { customer: id, ...fromFilter },
      { $set: { deletedAt: nextDeletedAt } },
    ).session(session);
    await Remark.updateMany(
      { customer: id, ...fromFilter },
      { $set: { deletedAt: nextDeletedAt } },
    ).session(session);
    await MessageLog.updateMany(
      { customer: id, ...fromFilter },
      { $set: { deletedAt: nextDeletedAt } },
    ).session(session);
    const transitioned = { ...customer, deletedAt: nextDeletedAt };
    return (await afterTransition?.(transitioned)) || transitioned;
  }

  await resolvePendingRecoveryBeforeMutation(id);

  const customer = await Customer.findOne({ _id: id, ...fromFilter }).lean<CustomerLike>();
  if (!customer) throw new ApiError(404, notFoundMessage);

  const nextDeletedAt = mode === 'trash' ? new Date() : null;
  const rollbackDeletedAt = mode === 'trash' ? null : (customer.deletedAt as Date);
  const rollbackAmountPaid = mode === 'restore' ? customer.amountPaid : undefined;

  const softCol = softStateRecoveryCollection();
  const [paymentRows, remarkRows, logRows] = await Promise.all([
    Payment.find({ customer: id, ...fromFilter }, { _id: 1 }).lean<Array<{ _id: string }>>(),
    Remark.find({ customer: id, ...fromFilter }, { _id: 1 }).lean<Array<{ _id: string }>>(),
    MessageLog.find({ customer: id, ...fromFilter }, { _id: 1 }).lean<Array<{ _id: string }>>(),
  ]);
  const paymentIds = paymentRows.map((row) => row._id);
  const remarkIds = remarkRows.map((row) => row._id);
  const logIds = logRows.map((row) => row._id);

  if (softCol) {
    await softCol.replaceOne(
      { _id: id },
      {
        kind: mode,
        status: 'pending',
        rollbackDeletedAt,
        ...(rollbackAmountPaid !== undefined ? { rollbackAmountPaid } : {}),
        paymentIds,
        remarkIds,
        logIds,
        completedAt: null,
        updatedAt: new Date(),
      },
      { upsert: true },
    );
  }

  let customerResult: { matchedCount: number };
  try {
    customerResult = await Customer.updateOne(
      { _id: id, ...fromFilter },
      { $set: { deletedAt: nextDeletedAt } },
    );
  } catch (error) {
    if (softCol) {
      // Only remove recovery record if we can positively verify the customer update did not apply.
      const current = await Customer.findOne({ _id: id }, { deletedAt: 1 })
        .lean<{ deletedAt?: Date | null }>()
        .catch(() => undefined);
      const confirmedNotApplied =
        current !== undefined &&
        current !== null &&
        (mode === 'trash'
          ? (current.deletedAt ?? null) === null
          : current.deletedAt instanceof Date &&
            rollbackDeletedAt instanceof Date &&
            current.deletedAt.getTime() === rollbackDeletedAt.getTime());
      if (confirmedNotApplied) {
        await softCol.deleteOne({ _id: id }).catch(() => undefined);
      }
    }
    throw error;
  }
  if (customerResult.matchedCount === 0) {
    if (softCol) await softCol.deleteOne({ _id: id }).catch(() => undefined);
    throw new ApiError(404, notFoundMessage);
  }

  let finalCustomer: CustomerLike | undefined;
  let skipCompensationOnUncertainCompletion = false;
  try {
    if (paymentIds.length) {
      await Payment.updateMany({ _id: { $in: paymentIds } }, { $set: { deletedAt: nextDeletedAt } });
    }
    if (remarkIds.length) {
      await Remark.updateMany({ _id: { $in: remarkIds } }, { $set: { deletedAt: nextDeletedAt } });
    }
    if (logIds.length) {
      await MessageLog.updateMany({ _id: { $in: logIds } }, { $set: { deletedAt: nextDeletedAt } });
    }
    const transitioned = { ...customer, deletedAt: nextDeletedAt };
    finalCustomer = (await afterTransition?.(transitioned)) || transitioned;
    if (softCol) {
      let completionConfirmed = false;
      try {
        await softCol.updateOne(
          { _id: id },
          { $set: { status: 'completed', completedAt: new Date(), updatedAt: new Date() } },
        );
        completionConfirmed = true;
      } catch (completionError) {
        const record = await softCol.findOne({ _id: id }).catch(() => undefined);
        if (record?.status === 'completed') {
          completionConfirmed = true;
        } else if (record?.status === 'pending') {
          throw completionError;
        } else {
          // Outcome of completion write is uncertain; preserve journal state without compensating.
          skipCompensationOnUncertainCompletion = true;
          throw completionError;
        }
      }
      if (completionConfirmed) {
        await softCol.deleteOne({ _id: id }).catch((err) => {
          console.warn('[customers] failed to clear completed soft-state recovery doc', id, err);
        });
      }
    }
    return finalCustomer;
  } catch (error) {
    if (skipCompensationOnUncertainCompletion) {
      throw error;
    }
    if (softCol) {
      const currentRecord = await softCol.findOne({ _id: id }).catch(() => undefined);
      if (currentRecord?.status === 'completed' && finalCustomer) {
        await softCol.deleteOne({ _id: id }).catch((err) => {
          console.warn('[customers] failed to clear completed soft-state recovery doc', id, err);
        });
        return finalCustomer;
      }
      if (currentRecord?.status !== 'pending') {
        throw error;
      }
    }
    const compensationFailures = await rollbackCustomerDeletedState(
      id,
      mode,
      rollbackDeletedAt,
      paymentIds,
      remarkIds,
      logIds,
      rollbackAmountPaid,
    );
    if (compensationFailures.length > 0) {
      throw new AggregateError(
        [error, ...compensationFailures],
        `Customer ${mode} failed and standalone rollback was incomplete; recovery state retained.`,
      );
    }
    if (softCol) {
      await softCol.deleteOne({ _id: id }).catch(() => undefined);
    }
    throw error;
  }
}

export async function deleteCustomer(id: string): Promise<void> {
  if (!isUuid(id)) throw new ApiError(404, 'Not found.');

  await withCustomerLock(id, () =>
    withOptionalTransaction(async (session) => {
      await transitionCustomerDeletedState(id, session, 'trash');
    }),
  );
}

export async function restoreCustomer(id: string) {
  if (!isUuid(id)) throw new ApiError(404, 'Customer not found in trash.');

  const data = await withCustomerLock(id, () =>
    withOptionalTransaction(async (session) => {
      let remarkSummary: RemarkSummary = { count: 0, latest: null };
      const restored = await transitionCustomerDeletedState(id, session, 'restore', async (customer) => {
        await recomputeAmountPaid(id, session);
        const freshCustomer = await Customer.findOne({ _id: id, deletedAt: null })
          .session(session)
          .lean<CustomerLike>();
        const remarks = await remarksFor([id], false, session);
        remarkSummary = remarks.get(id) || { count: 0, latest: null };
        return freshCustomer || customer;
      });
      return serializeBaseCustomer(restored, remarkSummary);
    }),
  );

  return {
    success: true,
    message: 'Customer restored.',
    data,
  };
}

export async function permanentlyDeleteCustomer(id: string): Promise<void> {
  if (!isUuid(id)) throw new ApiError(404, 'Not found.');

  await withCustomerLock(id, () =>
    withOptionalTransaction(async (session) => {
      if (!session) {
        await resolvePendingRecoveryBeforeMutation(id);
      }
      const recoveryCol = !session ? recoveryCollection() : null;
      const customer = await Customer.findById(id).session(session).lean<ICustomer>();
      if (customer && !customer.deletedAt) {
        throw new ApiError(400, 'Move customer to trash before permanently deleting.');
      }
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
        const deleteResult = await Customer.deleteOne({ _id: id, deletedAt: { $ne: null } }).session(session);
        if (deleteResult.deletedCount === 0) {
          throw new ApiError(400, 'Move customer to trash before permanently deleting.');
        }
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
        await recoveryCol.replaceOne(
          { _id: id },
          { customer, payments, remarks, logs, updatedAt: new Date() },
          { upsert: true },
        );
      }

      const deleteResult = await Customer.deleteOne({ _id: id, deletedAt: { $ne: null } });
      if (deleteResult.deletedCount === 0) {
        if (recoveryCol) await recoveryCol.deleteOne({ _id: id });
        if (await Customer.exists({ _id: id })) {
          throw new ApiError(400, 'Move customer to trash before permanently deleting.');
        }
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
  const softCol = softStateRecoveryCollection();
  const hardCol = recoveryCollection();
  if (!softCol && !hardCol) return false;

  return withCustomerLock(id, async () => {
    let processed = false;
    if (softCol) {
      const softState = await softCol.findOne({ _id: id });
      if (softState) {
        processed = await resolveSoftStateRecovery(id, softCol, softState);
      }
    }

    if (hardCol) {
      const hardState = await hardCol.findOne({ _id: id });
      if (hardState) {
        const restored = await restoreDeletedRecords(
          id,
          hardState.customer,
          hardState.payments,
          hardState.remarks,
          hardState.logs,
        );
        if (!restored) {
          return processed;
        }
        await hardCol.deleteOne({ _id: id });
        return true;
      }
    }

    return processed;
  });
}

export async function expiringSoon(days: number, category?: string) {
  const today = todayIso();
  const future = addDaysIso(today, days);
  const startBound = parseDateOnly(today).getTime();
  const endBound = parseDateOnly(future).getTime();

  const filter: FilterQuery<ICustomer> = {
    deletedAt: null,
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
      { $match: { customer: customerId, deletedAt: null } },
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

    const customer = await Customer.findOne({ _id: customerId, deletedAt: null })
      .session(session)
      .lean<CustomerLike>();
    return {
      paid: money(total),
      pending: customer ? pendingAmount(customer) : '0.00',
    };
  });
}

export async function customerPending(customerId: string): Promise<string> {
  const customer = await Customer.findOne({ _id: customerId, deletedAt: null }).lean<CustomerLike>();
  if (!customer) return '0.00';
  return pendingAmount(customer);
}

export { dec };
