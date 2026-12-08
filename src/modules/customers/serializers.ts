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

/** Matches the category serializer's effective start_date selection (including legacy fallbacks). */
export function effectiveStartDate(customer: CustomerLike, category?: string): string | null {
  if (!category) return dateOnly(customer.startDate);
  return serviceDates(customer, category, LEGACY_DATE_KEYS[category] || []).start_date;
}

/** Matches the category serializer's effective end_date selection (including legacy fallbacks). */
export function effectiveEndDate(customer: CustomerLike, category?: string): string | null {
  if (!category) return dateOnly(customer.endDate);
  return serviceDates(customer, category, LEGACY_DATE_KEYS[category] || []).end_date;
}

export interface CustomerServiceEntry {
  key: string;
  label: string;
  start_date: string | null;
  end_date: string | null;
  details: string | null;
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function formatServiceDetails(key: string, detailObj: Record<string, any>): string | null {
  const parts: string[] = [];
  if (key === 'insurance') {
    const company = cleanText(detailObj.company_name);
    const policyType = cleanText(detailObj.policy_type);
    const policyNo = cleanText(detailObj.policy_number);
    if (company) parts.push(company);
    if (policyType) parts.push(policyType);
    if (policyNo) parts.push(`Policy: ${policyNo}`);
  } else if (key === 'license') {
    const licenseType = cleanText(detailObj.license_type);
    const licenseNo = cleanText(detailObj.license_number);
    if (licenseType) parts.push(licenseType);
    if (licenseNo) parts.push(`License: ${licenseNo}`);
  }
  return parts.length ? parts.join(' • ') : null;
}

/** Builds a normalized list of every service associated with a customer or broker record. */
export function extractCustomerServices(customer: CustomerLike): CustomerServiceEntry[] {
  const detailsRoot =
    customer.serviceDetails && typeof customer.serviceDetails === 'object' ? customer.serviceDetails : {};

  if (customer.isBroker) {
    const broker =
      detailsRoot.broker && typeof detailsRoot.broker === 'object' ? detailsRoot.broker : {};
    const rawKeys: string[] =
      Array.isArray(broker.services) && broker.services.length
        ? broker.services
        : Array.isArray(customer.categories) && customer.categories.length
          ? customer.categories
          : [customer.category || 'broker'];
    const uniqueKeys = [...new Set(rawKeys.filter((item): item is string => Boolean(item)))];
    const workDate =
      dateOnly(broker.date_of_work ?? customer.dateOfWork ?? customer.startDate) || null;
    const otherText = cleanText(broker.other_service);
    const rtoName = cleanText(broker.rto_name ?? customer.rtoName);
    const agentName = cleanText(broker.rto_agent_name ?? customer.rtoAgentName);
    const appNo = cleanText(broker.application_number ?? customer.applicationNumber);
    const city = cleanText(broker.city ?? customer.city);

    const metaParts: string[] = [];
    if (rtoName) metaParts.push(`RTO: ${rtoName}`);
    if (agentName) metaParts.push(`Agent: ${agentName}`);
    if (appNo) metaParts.push(`App: ${appNo}`);
    if (city) metaParts.push(city);
    const sharedDetails = metaParts.length ? metaParts.join(' • ') : null;

    return uniqueKeys.map((key, index) => {
      const baseLabel = categoryLabel(key) || key;
      const label = key === 'other' && otherText ? `Other (${otherText})` : baseLabel;
      return {
        key,
        label,
        start_date: workDate,
        end_date: null,
        details: index === 0 ? sharedDetails : null,
      };
    });
  }

  const rawCategories: string[] =
    Array.isArray(customer.categories) && customer.categories.length
      ? customer.categories
      : customer.category
        ? [customer.category]
        : [];
  const uniqueCategories = [...new Set(rawCategories.filter(Boolean))];

  return uniqueCategories.map((key) => {
    const legacyKeys = LEGACY_DATE_KEYS[key] || [];
    let detailObj: Record<string, any> =
      detailsRoot[key] && typeof detailsRoot[key] === 'object' ? detailsRoot[key] : {};
    if (!Object.keys(detailObj).length) {
      for (const legacyKey of legacyKeys) {
        if (detailsRoot[legacyKey] && typeof detailsRoot[legacyKey] === 'object') {
          detailObj = detailsRoot[legacyKey];
          break;
        }
      }
    }
    const dates = serviceDates(customer, key, legacyKeys);
    return {
      key,
      label: categoryLabel(key) || key,
      start_date: dates.start_date,
      end_date: dates.end_date,
      details: formatServiceDetails(key, detailObj),
    };
  });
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
    deleted_at: customer.deletedAt ? isoDateTime(customer.deletedAt) : null,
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
