import { CATEGORY_LABELS } from '../../config/constants.js';
import { dateOnly, isoDateTime, isValidDateOnly } from '../../utils/dates.js';
import { dec, money } from '../../utils/money.js';

type CustomerLike = Record<string, any>;

export function pendingAmount(customer: CustomerLike): string {
  return dec(customer.amountTotal).minus(dec(customer.amountPaid)).toFixed(2);
}

function baseAmounts(customer: CustomerLike) {
  return {
    amount_total: money(customer.amountTotal),
    amount_paid: money(customer.amountPaid),
    amount_pending: pendingAmount(customer),
  };
}

const LEGACY_DATE_KEYS: Record<string, string[]> = {
  fitness: ['fitness_puc'],
  puc: ['fitness_puc'],
  tax: ['permit'],
};

function serviceDates(customer: CustomerLike, key: string, legacyKeys: string[] = []) {
  const details = customer.serviceDetails || {};
  let activeKey = key;
  let service = details[key] || {};
  for (const legacyKey of legacyKeys) {
    if (service && Object.keys(service).length) break;
    activeKey = legacyKey;
    service = details[legacyKey] || {};
  }
  const serviceDate = (value: unknown): string | null => {
    if (typeof value === 'string') return isValidDateOnly(value) ? value : null;
    if (value instanceof Date && !Number.isNaN(value.getTime())) return dateOnly(value);
    return null;
  };
  return {
    start_date:
      serviceDate(service[`${activeKey}_start`]) ??
      serviceDate(service.start_date) ??
      serviceDate(customer.startDate),
    end_date:
      serviceDate(service[`${activeKey}_end`]) ??
      serviceDate(service.end_date) ??
      serviceDate(customer.endDate),
  };
}

/** Matches the category serializer's effective end_date selection (including legacy fallbacks). */
export function effectiveEndDate(customer: CustomerLike, category?: string): string | null {
  if (!category) return dateOnly(customer.endDate);
  return serviceDates(customer, category, LEGACY_DATE_KEYS[category] || []).end_date;
}

export interface RemarkSummary {
  count: number;
  latest: string | null;
}

export function serializeBaseCustomer(
  customer: CustomerLike,
  remarks: RemarkSummary = { count: 0, latest: null },
) {
  return {
    id: customer._id,
    name: customer.name,
    contact_number: customer.contactNumber,
    category: customer.category,
    vehicle_number: customer.vehicleNumber ?? null,
    categories: Array.isArray(customer.categories) ? customer.categories : [],
    service_details: customer.serviceDetails || {},
    reference_name: customer.referenceName ?? null,
    is_broker: Boolean(customer.isBroker),
    broker_name: customer.brokerName ?? null,
    rto_name: customer.rtoName ?? null,
    rto_agent_name: customer.rtoAgentName ?? null,
    application_number: customer.applicationNumber ?? null,
    city: customer.city ?? null,
    case_type: customer.caseType ?? null,
    date_of_work: dateOnly(customer.dateOfWork),
    start_date: dateOnly(customer.startDate),
    end_date: dateOnly(customer.endDate),
    ...baseAmounts(customer),
    notes: customer.notes ?? null,
    needs_reminder: Boolean(customer.needsReminder),
    created_at: isoDateTime(customer.createdAt),
    updated_at: isoDateTime(customer.updatedAt),
    remarks_count: remarks.count,
    latest_remark: remarks.latest,
  };
}

function serializeSimple(customer: CustomerLike, dates: { start_date: string | null; end_date: string | null }) {
  return {
    id: customer._id,
    name: customer.name,
    contact_number: customer.contactNumber,
    start_date: dates.start_date,
    end_date: dates.end_date,
    ...baseAmounts(customer),
    needs_reminder: Boolean(customer.needsReminder),
  };
}

export function serializeInsuranceCustomer(
  customer: CustomerLike,
  categoryKey: string = customer.category,
) {
  return {
    id: customer._id,
    name: customer.name,
    contact_number: customer.contactNumber,
    vehicle_number: customer.vehicleNumber ?? null,
    ...serviceDates(customer, categoryKey),
    ...baseAmounts(customer),
    needs_reminder: Boolean(customer.needsReminder),
    notes: customer.notes ?? null,
  };
}

export function serializeFitnessPucCustomer(customer: CustomerLike) {
  return serializeSimple(customer, serviceDates(customer, 'fitness_puc'));
}

export function serializeFitnessCustomer(customer: CustomerLike) {
  return serializeSimple(customer, serviceDates(customer, 'fitness', ['fitness_puc']));
}

export function serializePucCustomer(customer: CustomerLike) {
  return serializeSimple(customer, serviceDates(customer, 'puc', ['fitness_puc']));
}

export function serializeTaxCustomer(customer: CustomerLike) {
  return {
    id: customer._id,
    name: customer.name,
    contact_number: customer.contactNumber,
    vehicle_number: customer.vehicleNumber ?? null,
    ...serviceDates(customer, 'tax', ['permit']),
    ...baseAmounts(customer),
    needs_reminder: Boolean(customer.needsReminder),
  };
}

export function serializeLicenseCustomer(customer: CustomerLike) {
  return serializeSimple(customer, serviceDates(customer, 'license'));
}

export type CategorySerializer = (
  customer: CustomerLike,
  categoryKey?: string,
) => Record<string, unknown>;

export const CATEGORY_SERIALIZERS: Record<string, CategorySerializer> = {
  insurance: serializeInsuranceCustomer,
  permit: serializeInsuranceCustomer,
  fitness: serializeFitnessCustomer,
  puc: serializePucCustomer,
  tax: serializeTaxCustomer,
  fitness_puc: serializeFitnessPucCustomer,
  license: serializeLicenseCustomer,
};

export function categoryLabel(category: string | null | undefined): string {
  if (!category) return '';
  return CATEGORY_LABELS[category as keyof typeof CATEGORY_LABELS] || category;
}
