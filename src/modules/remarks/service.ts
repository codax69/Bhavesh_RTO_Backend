import { withCustomerLock } from '../../db/transaction.js';
import { Customer } from '../../models/Customer.js';
import { Remark } from '../../models/Remark.js';
import { ApiError } from '../../utils/errors.js';
import { isoDateTime } from '../../utils/dates.js';
import { isUuid } from '../../utils/uuid.js';

type AnyRecord = Record<string, any>;

function serializeRemark(remark: AnyRecord) {
  const customer = remark.customer;
  const populated = customer && typeof customer === 'object';
  return {
    id: remark._id,
    customer: populated ? customer._id : customer,
    customer_name: populated ? customer.name : null,
    vehicle_number: populated ? customer.vehicleNumber ?? null : null,
    text: remark.text,
    created_at: isoDateTime(remark.createdAt),
    updated_at: isoDateTime(remark.updatedAt),
  };
}

function hasActiveParentCustomer(remark: AnyRecord): boolean {
  return Boolean(
    remark.customer &&
      typeof remark.customer === 'object' &&
      (remark.customer.deletedAt === null || remark.customer.deletedAt === undefined),
  );
}

async function remarkOr404(id: string): Promise<AnyRecord> {
  if (!isUuid(id)) throw new ApiError(404, 'Remark not found.');
  const remark = await Remark.findOne({ _id: id, deletedAt: null })
    .populate('customer', 'name vehicleNumber deletedAt')
    .lean<AnyRecord>();
  if (!remark || !hasActiveParentCustomer(remark)) throw new ApiError(404, 'Remark not found.');
  return remark;
}

export async function listRemarks() {
  const remarks = await Remark.find({ deletedAt: null })
    .sort({ createdAt: -1 })
    .populate('customer', 'name vehicleNumber deletedAt')
    .lean<AnyRecord[]>();
  const data = remarks.filter(hasActiveParentCustomer).map(serializeRemark);
  return { success: true, total: data.length, data };
}

function withCustomerLocks<T>(customerIds: string[], work: () => Promise<T>): Promise<T> {
  const ordered = Array.from(new Set(customerIds)).sort();
  const run = (index: number): Promise<T> => {
    if (index >= ordered.length) return work();
    return withCustomerLock(ordered[index]!, () => run(index + 1));
  };
  return run(0);
}

export async function createRemark(input: { customer: string; text: string }) {
  return withCustomerLock(input.customer, async () => {
    if (!(await Customer.exists({ _id: input.customer, deletedAt: null }))) {
      throw new ApiError(400, 'customer: Customer not found.', {
        customer: ['Customer not found.'],
      });
    }

    const remark = await Remark.create({ customer: input.customer, text: input.text });
    await remark.populate('customer', 'name vehicleNumber');

    return { success: true, message: 'Remark added.', data: serializeRemark(remark.toObject()) };
  });
}

export async function getRemark(id: string) {
  const remark = await remarkOr404(id);
  return { success: true, data: serializeRemark(remark) };
}

export async function updateRemark(
  id: string,
  input: { customer?: string; text?: string },
) {
  if (!isUuid(id)) throw new ApiError(404, 'Remark not found.');

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await Remark.findOne({ _id: id, deletedAt: null }).lean<AnyRecord>();
    if (!existing) throw new ApiError(404, 'Remark not found.');

    const ownerCustomerId = String(existing.customer);
    const lockIds = input.customer ? [ownerCustomerId, input.customer] : [ownerCustomerId];

    const result = await withCustomerLocks(lockIds, async () => {
      const current = await Remark.findOne({ _id: id, deletedAt: null }).lean<AnyRecord>();
      if (!current) throw new ApiError(404, 'Remark not found.');
      if (String(current.customer) !== ownerCustomerId) {
        return null;
      }

      if (!(await Customer.exists({ _id: ownerCustomerId, deletedAt: null }))) {
        throw new ApiError(404, 'Remark not found.');
      }

      if (input.customer && !(await Customer.exists({ _id: input.customer, deletedAt: null }))) {
        throw new ApiError(400, 'customer: Customer not found.', {
          customer: ['Customer not found.'],
        });
      }

      const updates: AnyRecord = {};
      if (input.customer !== undefined) updates.customer = input.customer;
      if (input.text !== undefined) updates.text = input.text;

      const remark = await Remark.findOneAndUpdate({ _id: id, deletedAt: null }, { $set: updates }, { new: true })
        .populate('customer', 'name vehicleNumber')
        .lean<AnyRecord>();

      if (!remark) throw new ApiError(404, 'Remark not found.');

      return { success: true, message: 'Remark updated.', data: serializeRemark(remark) };
    });

    if (result) return result;
  }

  throw new ApiError(409, 'Remark owner changed concurrently. Please retry.');
}

export async function deleteRemark(id: string) {
  if (!isUuid(id)) throw new ApiError(404, 'Remark not found.');

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await Remark.findOne({ _id: id, deletedAt: null }).lean<AnyRecord>();
    if (!existing) throw new ApiError(404, 'Remark not found.');

    const ownerCustomerId = String(existing.customer);
    const deleted = await withCustomerLock(ownerCustomerId, async () => {
      const current = await Remark.findOne({ _id: id, deletedAt: null }).lean<AnyRecord>();
      if (!current) throw new ApiError(404, 'Remark not found.');
      if (String(current.customer) !== ownerCustomerId) {
        return false;
      }

      await Remark.deleteOne({ _id: id });
      return true;
    });

    if (deleted) {
      return { success: true, message: 'Remark deleted.' };
    }
  }

  throw new ApiError(409, 'Remark owner changed concurrently. Please retry.');
}
