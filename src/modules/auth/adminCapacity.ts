import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { Admin, ensureAdminCollectionReady } from '../../models/Admin.js';

interface AdminCapacityDocument {
  _id: string;
  count: number;
}

const CAPACITY_ID = 'admin_accounts';
const CAPACITY_COLLECTION = 'admin_capacity';

export async function runWithAdminCapacityReservation<T>(
  reserve: () => Promise<(() => Promise<void>) | null>,
  create: () => Promise<T>,
): Promise<T | null> {
  const release = await reserve();
  if (!release) {
    return null;
  }

  try {
    return await create();
  } catch (error) {
    try {
      await release();
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        'Admin creation failed and its capacity reservation could not be released.',
      );
    }
    throw error;
  }
}

/**
 * Reserves an admin slot in `admin_capacity` (`_id: "admin_accounts"`) before
 * creating an admin, releasing the slot if creation fails. No in-app admin
 * deletion or collection-reset paths exist; if you restore a backup or manually
 * delete documents from `admins`, reset or delete the `admin_capacity` counter
 * document so it matches the live collection count.
 */
export async function withAdminCapacityReservation<T>(
  create: () => Promise<T>,
  maxAccounts = env.MAX_ADMIN_ACCOUNTS,
): Promise<T | null> {
  await ensureAdminCollectionReady();

  const capacity = mongoose.connection.collection<AdminCapacityDocument>(CAPACITY_COLLECTION);
  if (!(await capacity.findOne({ _id: CAPACITY_ID }))) {
    const count = await Admin.countDocuments({});
    try {
      await capacity.updateOne(
        { _id: CAPACITY_ID },
        { $setOnInsert: { count } },
        { upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) {
        throw error;
      }
    }
  }

  const reservation = await capacity.updateOne(
    { _id: CAPACITY_ID, count: { $lt: maxAccounts } },
    { $inc: { count: 1 } },
  );
  if (reservation.matchedCount === 0) {
    return null;
  }

  const release = async () => {
    const released = await capacity.updateOne(
      { _id: CAPACITY_ID, count: { $gt: 0 } },
      { $inc: { count: -1 } },
    );
    if (released.matchedCount === 0) {
      throw new Error('Admin capacity reservation could not be released.');
    }
  };
  return runWithAdminCapacityReservation(async () => release, create);
}
