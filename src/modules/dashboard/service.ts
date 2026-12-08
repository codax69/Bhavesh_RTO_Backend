import type { Request } from 'express';
import type { ClientSession } from 'mongoose';
import { DASHBOARD_CATEGORIES, BROKER_CATEGORIES } from '../../config/constants.js';
import { withOptionalTransaction } from '../../db/transaction.js';
import { Customer } from '../../models/Customer.js';
import { ManualReceipt } from '../../models/ManualReceipt.js';
import { Payment } from '../../models/Payment.js';
import { ApiError } from '../../utils/errors.js';
import { daysInMonth, formatDayLabel, formatMonthLabel, localYear } from '../../utils/dates.js';
import { dec } from '../../utils/money.js';

type AnyRecord = Record<string, any>;
type YearMonth = { year: number | null; month: number | null };

/**
 * Mirrors dashboard._parse_year_month: invalid values produce a plain
 * `{ success: false, message }` 400 (no field-level `errors` object).
 */
export function parseYearMonth(req: Request): YearMonth {
  const rawYear = req.query.year;
  const rawMonth = req.query.month;
  let year: number | null = null;
  let month: number | null = null;

  if (rawYear !== undefined && rawYear !== '') {
    year = Number(rawYear);
    if (!Number.isInteger(year)) {
      throw new ApiError(400, 'year must be an integer.');
    }
    if (year < 1900 || year > 2100) {
      throw new ApiError(400, 'year out of range.');
    }
  }

  if (rawMonth !== undefined && rawMonth !== '') {
    month = Number(rawMonth);
    if (!Number.isInteger(month)) {
      throw new ApiError(400, 'month must be an integer.');
    }
    if (month < 1 || month > 12) {
      throw new ApiError(400, 'month must be between 1 and 12.');
    }
  }

  return { year, month };
}

function rangeFor(year: number, month: number | null): { $gte: Date; $lt: Date } {
  if (month !== null) {
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1));
    return { $gte: start, $lt: end };
  }
  return {
    $gte: new Date(Date.UTC(year, 0, 1)),
    $lt: new Date(Date.UTC(year + 1, 0, 1)),
  };
}

/**
 * DateField filtering equivalent. When only `month` is supplied Django filters
 * on the month of the year regardless of the year, so this uses $expr.
 */
function periodFilter(field: string, { year, month }: YearMonth): AnyRecord {
  if (year !== null) return { [field]: rangeFor(year, month) };
  if (month !== null) {
    return { $expr: { $eq: [{ $month: `$${field}` }, month] } };
  }
  return {};
}

function customerFilter(isBroker: boolean, period: YearMonth): AnyRecord {
  return {
    deletedAt: null,
    isBroker,
    ...periodFilter('startDate', period),
  };
}

function manualFilter(period: YearMonth): AnyRecord {
  return periodFilter('date', period);
}

interface CategoryStat {
  count: number;
  total: ReturnType<typeof dec>;
  paid: ReturnType<typeof dec>;
}

function emptyStats(categories: readonly string[]): Record<string, CategoryStat> {
  const stats: Record<string, CategoryStat> = {};
  for (const category of categories) {
    stats[category] = { count: 0, total: dec(0), paid: dec(0) };
  }
  return stats;
}

function formattedStats(stats: Record<string, CategoryStat>) {
  const result: Record<string, { count: number; total: string; paid: string; pending: string }> = {};
  for (const [category, info] of Object.entries(stats)) {
    result[category] = {
      count: info.count,
      total: info.total.toFixed(2),
      paid: info.paid.toFixed(2),
      pending: info.total.minus(info.paid).greaterThan(0)
        ? info.total.minus(info.paid).toFixed(2)
        : '0.00',
    };
  }
  return result;
}

function addCustomerToStats(
  stats: Record<string, CategoryStat>,
  customer: AnyRecord,
): void {
  const matched = new Set<string>();
  if (stats[customer.category]) matched.add(customer.category);
  for (const category of customer.categories || []) {
    if (stats[category]) matched.add(category);
  }

  for (const category of matched) {
    const bucket = stats[category];
    bucket.count += 1;
    bucket.total = bucket.total.plus(dec(customer.amountTotal));
    bucket.paid = bucket.paid.plus(dec(customer.amountPaid));
  }
}

async function manualSummary() {
  const receipts = await ManualReceipt.find({}).lean<AnyRecord[]>();
  const total = receipts.reduce<ReturnType<typeof dec>>(
    (sum, row) => sum.plus(dec(row.amountTotal)),
    dec(0),
  );
  const paid = receipts.reduce<ReturnType<typeof dec>>(
    (sum, row) => sum.plus(dec(row.amountPaid)),
    dec(0),
  );
  const pending = receipts.reduce<ReturnType<typeof dec>>(
    (sum, row) => sum.plus(dec(row.amountPending)),
    dec(0),
  );

  return {
    count: receipts.length,
    total,
    paid,
    pending,
    years: receipts
      .map((row) => (row.date instanceof Date ? row.date.getUTCFullYear() : null))
      .filter((year): year is number => year !== null),
  };
}

function customerOverallTotals(customers: AnyRecord[]) {
  let paid = dec(0);
  let pending = dec(0);
  for (const customer of customers) {
    const custTotal = dec(customer.amountTotal);
    const custPaid = dec(customer.amountPaid);
    paid = paid.plus(custPaid);
    const custPending = custTotal.minus(custPaid);
    if (custPending.greaterThan(0)) {
      pending = pending.plus(custPending);
    }
  }
  return { paid, pending };
}

export async function dashboardSummary() {
  const customers = await Customer.find({ deletedAt: null, isBroker: { $ne: true } }).lean<AnyRecord[]>();
  const stats = emptyStats(DASHBOARD_CATEGORIES);
  const years = new Set<number>();

  for (const customer of customers) {
    addCustomerToStats(stats, customer);
    if (customer.startDate instanceof Date) years.add(customer.startDate.getUTCFullYear());
  }

  const manual = await manualSummary();
  manual.years.forEach((year) => years.add(year));
  stats.manual = {
    count: manual.count,
    total: manual.total,
    paid: manual.paid,
  };

  const categoryTotals = formattedStats(stats);
  // Manual receipts store their own pending amount; prefer it over the derived
  // total-paid value, matching dashboard/views.py.
  if (categoryTotals.manual) {
    categoryTotals.manual.pending = manual.pending.toFixed(2);
  }
  const categoryCounts: Record<string, number> = {};
  for (const [category, info] of Object.entries(categoryTotals)) {
    categoryCounts[category] = info.count;
  }

  // Sum whole-customer totals once per customer so multi-category customers
  // are not double-counted in overall metrics while keeping per-category stats.
  const customerTotals = customerOverallTotals(customers);
  const totalCollection = customerTotals.paid.plus(manual.paid);
  const pendingCollection = customerTotals.pending.plus(manual.pending);
  const totalCustomers = customers.length + manual.count;

  return {
    success: true,
    data: {
      total_customers: totalCustomers,
      totalCustomers,
      total_collection: totalCollection.toFixed(2),
      totalCollection: totalCollection.toFixed(2),
      pending_collection: pendingCollection.toFixed(2),
      pendingCollection: pendingCollection.toFixed(2),
      years: [...years].sort((a, b) => b - a),
      category_counts: categoryCounts,
      categoryCounts,
      category_totals: categoryTotals,
      categoryTotals,
    },
  };
}

/**
 * Sums payments grouped by customer. Payments are attributed to the customer's
 * start_date (not the payment date), which is how the dashboard has always
 * bucketed collection.
 */
async function paymentTotalsByCustomer(
  customerIds: string[],
  session: ClientSession | null = null,
): Promise<Map<string, ReturnType<typeof dec>>> {
  const totals = new Map<string, ReturnType<typeof dec>>();
  if (!customerIds.length) return totals;

  const aggregate = Payment.aggregate<{ _id: string; total: any }>([
    { $match: { customer: { $in: customerIds }, deletedAt: null } },
    { $group: { _id: '$customer', total: { $sum: '$amount' } } },
  ]);
  if (session) aggregate.session(session);
  const rows = await aggregate;

  for (const row of rows) {
    totals.set(row._id, dec(row.total));
  }
  return totals;
}

function customerSnapshotSignature(customers: AnyRecord[], totals: Map<string, ReturnType<typeof dec>>): string {
  return customers
    .map((c) => {
      const id = String(c._id);
      const start = c.startDate instanceof Date ? c.startDate.getTime() : '';
      const updated = c.updatedAt instanceof Date ? c.updatedAt.getTime() : '';
      const total = totals.get(id)?.toFixed(2) ?? '0.00';
      return `${id}:${start}:${updated}:${total}`;
    })
    .sort()
    .join('|');
}

async function readCollectionSnapshot(isBroker: boolean, period: YearMonth): Promise<{
  customers: AnyRecord[];
  byCustomer: Map<string, ReturnType<typeof dec>>;
  manualReceipts: AnyRecord[];
}> {
  return withOptionalTransaction(async (session) => {
    const filter = customerFilter(isBroker, period);
    if (session) {
      const customers = await Customer.find(filter).session(session).lean<AnyRecord[]>();
      const byCustomer = await paymentTotalsByCustomer(
        customers.map((customer) => customer._id),
        session,
      );
      const manualReceipts = isBroker
        ? []
        : await ManualReceipt.find(manualFilter(period)).session(session).lean<AnyRecord[]>();
      return { customers, byCustomer, manualReceipts };
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const customers = await Customer.find(filter).lean<AnyRecord[]>();
      const ids = customers.map((customer) => customer._id);
      const byCustomer = await paymentTotalsByCustomer(ids, null);
      const manualReceipts = isBroker
        ? []
        : await ManualReceipt.find(manualFilter(period)).lean<AnyRecord[]>();

      const verifyCustomers = await Customer.find(filter, { _id: 1, startDate: 1, updatedAt: 1 }).lean<AnyRecord[]>();
      const verifyTotals = await paymentTotalsByCustomer(
        verifyCustomers.map((customer) => customer._id),
        null,
      );
      if (
        customerSnapshotSignature(customers, byCustomer) ===
        customerSnapshotSignature(verifyCustomers, verifyTotals)
      ) {
        return { customers, byCustomer, manualReceipts };
      }
    }

    throw new ApiError(409, 'Collection data changed concurrently. Please retry.');
  });
}

export async function monthlyCollection(period: YearMonth) {
  const { year, month } = period;
  const { customers, byCustomer, manualReceipts } = await readCollectionSnapshot(false, period);

  if (month !== null) {
    const y = year ?? localYear();
    const byDay = new Map<number, ReturnType<typeof dec>>();

    for (const customer of customers) {
      if (!(customer.startDate instanceof Date)) continue;
      const total = byCustomer.get(customer._id);
      if (!total) continue;
      const day = customer.startDate.getUTCDate();
      byDay.set(day, (byDay.get(day) || dec(0)).plus(total));
    }

    for (const receipt of manualReceipts) {
      if (!(receipt.date instanceof Date)) continue;
      const day = receipt.date.getUTCDate();
      byDay.set(day, (byDay.get(day) || dec(0)).plus(dec(receipt.amountPaid)));
    }

    const data = [];
    for (let day = 1; day <= daysInMonth(y, month); day += 1) {
      data.push({
        month: formatDayLabel(y, month, day),
        total: (byDay.get(day) || dec(0)).toNumber(),
      });
    }
    return { success: true, data };
  }

  const byKey = new Map<string, ReturnType<typeof dec>>();
  const add = (key: string, value: ReturnType<typeof dec>) => {
    byKey.set(key, (byKey.get(key) || dec(0)).plus(value));
  };

  for (const customer of customers) {
    if (!(customer.startDate instanceof Date)) continue;
    const total = byCustomer.get(customer._id);
    if (!total) continue;
    add(
      `${customer.startDate.getUTCFullYear()}-${customer.startDate.getUTCMonth() + 1}`,
      total,
    );
  }

  for (const receipt of manualReceipts) {
    if (!(receipt.date instanceof Date)) continue;
    add(
      `${receipt.date.getUTCFullYear()}-${receipt.date.getUTCMonth() + 1}`,
      dec(receipt.amountPaid),
    );
  }

  return { success: true, data: monthlySeries(byKey, year) };
}

export async function monthlyCustomers(period: YearMonth) {
  const { year, month } = period;
  const customers = await Customer.find(customerFilter(false, period)).lean<AnyRecord[]>();
  const manualReceipts = await ManualReceipt.find(manualFilter(period)).lean<AnyRecord[]>();

  if (month !== null) {
    const y = year ?? localYear();
    const byDay = new Map<number, number>();

    for (const customer of customers) {
      if (!(customer.startDate instanceof Date)) continue;
      const day = customer.startDate.getUTCDate();
      byDay.set(day, (byDay.get(day) || 0) + 1);
    }
    for (const receipt of manualReceipts) {
      if (!(receipt.date instanceof Date)) continue;
      const day = receipt.date.getUTCDate();
      byDay.set(day, (byDay.get(day) || 0) + 1);
    }

    const data = [];
    for (let day = 1; day <= daysInMonth(y, month); day += 1) {
      data.push({ month: formatDayLabel(y, month, day), count: byDay.get(day) || 0 });
    }
    return { success: true, data };
  }

  const byKey = new Map<string, number>();
  const add = (date: Date) => {
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}`;
    byKey.set(key, (byKey.get(key) || 0) + 1);
  };

  for (const customer of customers) {
    if (customer.startDate instanceof Date) add(customer.startDate);
  }
  for (const receipt of manualReceipts) {
    if (receipt.date instanceof Date) add(receipt.date);
  }

  return { success: true, data: monthlyCountSeries(byKey, year) };
}

function seriesYears(byKey: Map<string, unknown>, year: number | null): number[] {
  const years = [...new Set([...byKey.keys()].map((key) => Number(key.split('-')[0])))];
  years.sort((a, b) => a - b);

  if (year !== null) return [year];
  if (!years.length) return [localYear()];
  return years;
}

function monthlySeries(byKey: Map<string, ReturnType<typeof dec>>, year: number | null) {
  const years = seriesYears(byKey, year);
  const data = [];
  for (let y = years[0]; y <= years[years.length - 1]; y += 1) {
    for (let m = 1; m <= 12; m += 1) {
      data.push({
        month: formatMonthLabel(y, m),
        total: (byKey.get(`${y}-${m}`) || dec(0)).toNumber(),
      });
    }
  }
  return data;
}

function monthlyCountSeries(byKey: Map<string, number>, year: number | null) {
  const years = seriesYears(byKey, year);
  const data = [];
  for (let y = years[0]; y <= years[years.length - 1]; y += 1) {
    for (let m = 1; m <= 12; m += 1) {
      data.push({
        month: formatMonthLabel(y, m),
        count: byKey.get(`${y}-${m}`) || 0,
      });
    }
  }
  return data;
}

// ─── Broker-scoped dashboard ───────────────────────────────────────────────

export async function brokerDashboardSummary() {
  const customers = await Customer.find({ deletedAt: null, isBroker: true }).lean<AnyRecord[]>();
  const stats = emptyStats(BROKER_CATEGORIES);
  const years = new Set<number>();

  for (const customer of customers) {
    addCustomerToStats(stats, customer);
    if (customer.startDate instanceof Date) years.add(customer.startDate.getUTCFullYear());
  }

  const categoryTotals = formattedStats(stats);
  const categoryCounts: Record<string, number> = {};
  for (const [category, info] of Object.entries(categoryTotals)) {
    categoryCounts[category] = info.count;
  }

  const brokerTotals = customerOverallTotals(customers);
  const totalCollection = brokerTotals.paid;
  const pendingCollection = brokerTotals.pending;

  return {
    success: true,
    data: {
      totalCustomers: customers.length,
      totalCollection: totalCollection.toFixed(2),
      pendingCollection: pendingCollection.toFixed(2),
      years: [...years].sort((a, b) => b - a),
      categoryCounts,
      categoryTotals,
    },
  };
}

export async function brokerMonthlyCollection(period: YearMonth) {
  const { year, month } = period;
  const { customers, byCustomer } = await readCollectionSnapshot(true, period);

  if (month !== null) {
    const y = year ?? localYear();
    const byDay = new Map<number, ReturnType<typeof dec>>();

    for (const customer of customers) {
      if (!(customer.startDate instanceof Date)) continue;
      const total = byCustomer.get(customer._id);
      if (!total) continue;
      const day = customer.startDate.getUTCDate();
      byDay.set(day, (byDay.get(day) || dec(0)).plus(total));
    }

    const data = [];
    for (let day = 1; day <= daysInMonth(y, month); day += 1) {
      data.push({
        month: formatDayLabel(y, month, day),
        total: (byDay.get(day) || dec(0)).toNumber(),
      });
    }
    return { success: true, data };
  }

  const byKey = new Map<string, ReturnType<typeof dec>>();
  for (const customer of customers) {
    if (!(customer.startDate instanceof Date)) continue;
    const total = byCustomer.get(customer._id);
    if (!total) continue;
    const key = `${customer.startDate.getUTCFullYear()}-${customer.startDate.getUTCMonth() + 1}`;
    byKey.set(key, (byKey.get(key) || dec(0)).plus(total));
  }

  return { success: true, data: monthlySeries(byKey, year) };
}

export async function brokerMonthlyCustomers(period: YearMonth) {
  const { year, month } = period;
  const customers = await Customer.find(customerFilter(true, period)).lean<AnyRecord[]>();

  if (month !== null) {
    const y = year ?? localYear();
    const byDay = new Map<number, number>();

    for (const customer of customers) {
      if (!(customer.startDate instanceof Date)) continue;
      const day = customer.startDate.getUTCDate();
      byDay.set(day, (byDay.get(day) || 0) + 1);
    }

    const data = [];
    for (let day = 1; day <= daysInMonth(y, month); day += 1) {
      data.push({ month: formatDayLabel(y, month, day), count: byDay.get(day) || 0 });
    }
    return { success: true, data };
  }

  const byKey = new Map<string, number>();
  for (const customer of customers) {
    if (!(customer.startDate instanceof Date)) continue;
    const key = `${customer.startDate.getUTCFullYear()}-${customer.startDate.getUTCMonth() + 1}`;
    byKey.set(key, (byKey.get(key) || 0) + 1);
  }

  return { success: true, data: monthlyCountSeries(byKey, year) };
}
