import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import mongoose, { type ClientSession } from 'mongoose';
import { ApiError } from '../utils/errors.js';

const customerQueues = new Map<string, Promise<void>>();
const heldCustomerLocks = new AsyncLocalStorage<Set<string>>();

const LOCK_COLLECTION = 'customer_locks';
const CUSTOMER_LOCK_LEASE_MS = 30_000;
const CUSTOMER_LOCK_HEARTBEAT_MS = 10_000;
const CUSTOMER_LOCK_WAIT_TIMEOUT_MS = 30_000;
const CUSTOMER_LOCK_POLL_MS = 35;

interface CustomerLockDoc {
  _id: string;
  ownerId: string;
  leaseExpiresAt: Date;
  updatedAt: Date;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireDistributedCustomerLock(
  customerId: string,
): Promise<(() => Promise<void>) | null> {
  if (mongoose.connection.readyState !== 1) {
    return null;
  }

  const col = mongoose.connection.collection<CustomerLockDoc>(LOCK_COLLECTION);
  const ownerId = randomUUID();
  const deadline = Date.now() + CUSTOMER_LOCK_WAIT_TIMEOUT_MS;

  while (true) {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + CUSTOMER_LOCK_LEASE_MS);
    try {
      const doc = await col.findOneAndUpdate(
        {
          _id: customerId,
          $or: [{ leaseExpiresAt: { $lte: now } }, { leaseExpiresAt: { $exists: false } }],
        },
        { $set: { ownerId, leaseExpiresAt, updatedAt: now } },
        { upsert: true, returnDocument: 'after' },
      );
      if (doc?.ownerId === ownerId) {
        break;
      }
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) {
        throw error;
      }
    }

    if (Date.now() >= deadline) {
      throw new ApiError(503, 'Customer operation timed out waiting for lock. Please retry.');
    }
    await sleep(CUSTOMER_LOCK_POLL_MS + Math.floor(Math.random() * 15));
  }

  let released = false;
  let inFlightHeartbeat: Promise<unknown> | null = null;
  const heartbeat = setInterval(() => {
    if (released || inFlightHeartbeat) return;
    const refreshedNow = new Date();
    inFlightHeartbeat = col
      .updateOne(
        { _id: customerId, ownerId },
        {
          $set: {
            leaseExpiresAt: new Date(refreshedNow.getTime() + CUSTOMER_LOCK_LEASE_MS),
            updatedAt: refreshedNow,
          },
        },
      )
      .catch(() => undefined)
      .finally(() => {
        inFlightHeartbeat = null;
      });
  }, CUSTOMER_LOCK_HEARTBEAT_MS);
  heartbeat.unref();

  return async () => {
    released = true;
    clearInterval(heartbeat);
    if (inFlightHeartbeat) {
      await inFlightHeartbeat;
    }
    await col.deleteOne({ _id: customerId, ownerId }).catch(() => undefined);
  };
}

/**
 * Serializes concurrent in-process and cross-process operations targeting the
 * same customer. Reentrant within the same async execution context so helpers
 * like `recomputeAmountPaid` can safely acquire the lock standalone or inside
 * `recordPayment` / `updateCustomerReceiptAmount`.
 */
export async function withCustomerLock<T>(customerId: string, work: () => Promise<T>): Promise<T> {
  const held = heldCustomerLocks.getStore();
  if (held?.has(customerId)) {
    return work();
  }

  const prev = customerQueues.get(customerId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  customerQueues.set(customerId, tail);

  await prev;
  const nextHeld = new Set(held);
  nextHeld.add(customerId);
  let releaseDistributed: (() => Promise<void>) | null = null;
  try {
    releaseDistributed = await acquireDistributedCustomerLock(customerId);
    return await heldCustomerLocks.run(nextHeld, work);
  } finally {
    if (releaseDistributed) {
      await releaseDistributed();
    }
    release();
    if (customerQueues.get(customerId) === tail) {
      customerQueues.delete(customerId);
    }
  }
}

function isTransactionUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: number; codeName?: string; message?: string };
  if (err.code === 20 || err.codeName === 'IllegalOperation') return true;
  return typeof err.message === 'string' && /transaction numbers are only allowed|replica set/i.test(err.message);
}

/**
 * Executes `work` inside a MongoDB transaction when the deployment supports
 * multi-document transactions (e.g. Atlas / replica set), and falls back to
 * non-transactional execution (`session = null`) on standalone deployments.
 */
export async function withOptionalTransaction<T>(
  work: (session: ClientSession | null) => Promise<T>,
): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (error) {
    if (isTransactionUnsupportedError(error)) {
      return work(null);
    }
    throw error;
  } finally {
    await session.endSession().catch(() => undefined);
  }
}
