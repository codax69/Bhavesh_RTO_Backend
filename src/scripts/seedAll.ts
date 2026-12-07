import { randomUUID } from 'node:crypto';
import os from 'node:os';
import mongoose from 'mongoose';
import {
  BROKER_CATEGORIES,
  DASHBOARD_CATEGORIES,
  PAYMENT_METHODS,
} from '../config/constants.js';
import { connectDatabase, disconnectDatabase } from '../db/connect.js';
import { env } from '../config/env.js';
import { withOptionalTransaction } from '../db/transaction.js';
import { Admin } from '../models/Admin.js';
import { Customer } from '../models/Customer.js';
import { ManualReceipt } from '../models/ManualReceipt.js';
import { MessageLog } from '../models/MessageLog.js';
import { Payment } from '../models/Payment.js';
import { Remark } from '../models/Remark.js';
import { withAdminCapacityReservation } from '../modules/auth/adminCapacity.js';
import { hashPassword } from '../modules/auth/password.js';
import { recomputeAmountPaid } from '../modules/customers/service.js';
import { nextManualReceiptNumber, nextPaymentReceiptNumber } from '../modules/payments/ids.js';
import { toDecimal128 } from '../utils/money.js';

const SEED_STATE_ID = 'seed_all';
const SEED_LEASE_MS = 5 * 60 * 1000;

interface SeedStateDoc {
  _id: string;
  status: 'in_progress' | 'completed';
  ownerId?: string;
  pid?: number;
  hostname?: string;
  leaseExpiresAt?: Date;
  customerIds?: string[];
  paymentIds?: string[];
  manualIds?: string[];
  remarkIds?: string[];
  logIds?: string[];
  updatedAt?: Date;
  completedAt?: Date;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === 'EPERM';
  }
}

const CITIES = ['Ahmedabad', 'Surat', 'Vadodara', 'Rajkot', 'Gandhinagar'];
const FIRST_NAMES = ['Ramesh', 'Suresh', 'Mahesh', 'Kiran', 'Amit', 'Vijay', 'Nilesh', 'Hitesh', 'Rajesh', 'Prakash'];
const LAST_NAMES = ['Patel', 'Shah', 'Desai', 'Mehta', 'Joshi', 'Solanki', 'Parmar', 'Rathod', 'Modi', 'Trivedi'];
const MANUAL_SERVICES = ['PUC', 'Fitness', 'Transfer', 'License', 'Insurance', 'Tax'];
const MANUAL_METHODS = ['Cash', 'UPI', 'Card', 'Bank Transfer'];

function addDays(base: Date, days: number): Date {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function pick<T>(arr: readonly T[], index: number): T {
  return arr[index % arr.length]!;
}

async function seedAdmin(): Promise<void> {
  const existing = await Admin.findOne({ email: 'admin@bhaveshrto.local' });
  if (existing) {
    console.log(`[seed] Admin already exists: ${existing.email}`);
    return;
  }
  if (!env.SEED_ADMIN_PASSWORD) {
    throw new Error('Set SEED_ADMIN_PASSWORD before seeding a verified admin.');
  }
  const seedPassword = env.SEED_ADMIN_PASSWORD;
  try {
    const admin = await withAdminCapacityReservation(async () =>
      Admin.create({
        name: 'Bhavesh Solanki',
        email: 'admin@bhaveshrto.local',
        password: await hashPassword(seedPassword),
        isVerified: true,
        isActive: true,
        isStaff: true,
        isSuperuser: true,
      }),
    );
    if (!admin) {
      const count = await Admin.countDocuments({});
      console.log(`[seed] Admin limit reached (${count}/${env.MAX_ADMIN_ACCOUNTS}); skipping default admin.`);
      return;
    }
    console.log(`[seed] Created verified admin: ${admin.email}`);
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) {
      const winner = await Admin.findOne({});
      console.log(`[seed] Admin already exists: ${winner?.email || 'existing admin'}`);
      return;
    }
    throw error;
  }
}

async function rollbackCreatedRecords(ids: {
  customerIds: string[];
  paymentIds: string[];
  manualIds: string[];
  remarkIds: string[];
  logIds: string[];
}): Promise<void> {
  if (ids.logIds.length) await MessageLog.deleteMany({ _id: { $in: ids.logIds } });
  if (ids.remarkIds.length) await Remark.deleteMany({ _id: { $in: ids.remarkIds } });
  if (ids.manualIds.length) await ManualReceipt.deleteMany({ _id: { $in: ids.manualIds } });
  if (ids.paymentIds.length) await Payment.deleteMany({ _id: { $in: ids.paymentIds } });
  if (ids.customerIds.length) await Customer.deleteMany({ _id: { $in: ids.customerIds } });
}

async function acquireSeedClaim(
  stateCol: mongoose.mongo.Collection<SeedStateDoc>,
  runId: string,
): Promise<{ status: 'claimed' | 'completed'; staleDoc?: SeedStateDoc }> {
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + SEED_LEASE_MS);
  const host = os.hostname();

  try {
    await stateCol.insertOne({
      _id: SEED_STATE_ID,
      status: 'in_progress',
      ownerId: runId,
      pid: process.pid,
      hostname: host,
      leaseExpiresAt,
      customerIds: [],
      paymentIds: [],
      manualIds: [],
      remarkIds: [],
      logIds: [],
      updatedAt: now,
    });
    return { status: 'claimed' };
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
  }

  const current = await stateCol.findOne({ _id: SEED_STATE_ID });
  if (!current) {
    return acquireSeedClaim(stateCol, runId);
  }
  if (current.status === 'completed') {
    return { status: 'completed' };
  }

  const isExpired = !current.leaseExpiresAt || new Date(current.leaseExpiresAt) <= now;
  const isDeadSameHost =
    current.hostname === host && typeof current.pid === 'number' && !isPidAlive(current.pid);

  if (!isExpired && !isDeadSameHost) {
    throw new Error(
      `Another seedAll run (${current.ownerId || 'unknown'}) is currently active on ${current.hostname || 'unknown'}.`,
    );
  }

  const claimed = await stateCol.findOneAndUpdate(
    {
      _id: SEED_STATE_ID,
      status: 'in_progress',
      ownerId: current.ownerId,
      ...(current.leaseExpiresAt !== undefined
        ? { leaseExpiresAt: current.leaseExpiresAt }
        : { leaseExpiresAt: { $exists: false } }),
    },
    {
      $set: {
        ownerId: runId,
        pid: process.pid,
        hostname: host,
        leaseExpiresAt,
        updatedAt: now,
      },
    },
    { returnDocument: 'before' },
  );

  if (!claimed) {
    throw new Error('Another seedAll process claimed recovery concurrently.');
  }

  return { status: 'claimed', staleDoc: claimed };
}

async function main(): Promise<void> {
  await connectDatabase();

  const stateCol = mongoose.connection.collection<SeedStateDoc>('seed_state');
  const runId = randomUUID();
  const claim = await acquireSeedClaim(stateCol, runId);
  if (claim.status === 'completed') {
    console.log('[seed] Seed already completed. Skipping duplicate seed.');
    await disconnectDatabase();
    return;
  }

  if (claim.staleDoc) {
    console.log('[seed] Found stale incomplete seed run. Cleaning up partial seed records before retrying.');
    await rollbackCreatedRecords({
      customerIds: claim.staleDoc.customerIds || [],
      paymentIds: claim.staleDoc.paymentIds || [],
      manualIds: claim.staleDoc.manualIds || [],
      remarkIds: claim.staleDoc.remarkIds || [],
      logIds: claim.staleDoc.logIds || [],
    });
  }

  await seedAdmin();

  const trackedIds = {
    customerIds: [] as string[],
    paymentIds: [] as string[],
    manualIds: [] as string[],
    remarkIds: [] as string[],
    logIds: [] as string[],
  };

  const syncState = async () => {
    const now = new Date();
    const res = await stateCol.updateOne(
      { _id: SEED_STATE_ID, ownerId: runId },
      {
        $set: {
          status: 'in_progress',
          ...trackedIds,
          leaseExpiresAt: new Date(now.getTime() + SEED_LEASE_MS),
          updatedAt: now,
        },
      },
    );
    if (res.matchedCount === 0) {
      throw new Error('Lost exclusive seedAll run claim.');
    }
  };

  await syncState();

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  const createdCustomers: { id: string; name: string; category: string; total: number }[] = [];

  try {
    // 1. Seed 60 standard customers + 15 brokers = 75 Customer records
    for (let i = 0; i < 75; i += 1) {
      const customerId = randomUUID();
      trackedIds.customerIds.push(customerId);
      await syncState();
      const isBroker = i >= 60;
      const catPool = isBroker ? BROKER_CATEGORIES : DASHBOARD_CATEGORIES;
      const primaryCat = pick(catPool, i);
      const categories =
        !isBroker && i % 3 === 0
          ? Array.from(new Set([primaryCat, pick(catPool, i + 1)]))
          : [primaryCat];

      const startDate = addDays(today, -((i * 7) % 240) - 1);
      // Spread end dates so ~20 customers expire within the next 30 days
      const offsetDays = i % 3 === 0 ? (i % 28) + 1 : 45 + (i % 180);
      const endDate = addDays(today, offsetDays);
      const needsReminder = !isBroker && offsetDays >= 0 && offsetDays <= 30;
      const total = [1500, 2500, 4000, 5500, 8000, 12000][i % 6]!;
      const fullName = `${pick(FIRST_NAMES, i)} ${pick(LAST_NAMES, i * 3)}`;

      const doc = await Customer.create({
        _id: customerId,
        name: isBroker ? `${fullName} (Broker)` : fullName,
        contactNumber: `+9198${String(10000000 + i * 12345).slice(0, 8)}`,
        category: primaryCat,
        categories,
        serviceDetails: {
          [primaryCat]: {
            start_date: startDate.toISOString().slice(0, 10),
            end_date: endDate.toISOString().slice(0, 10),
          },
        },
        vehicleNumber: `GJ01AB${1000 + i}`,
        referenceName: i % 4 === 0 ? `Ref ${pick(LAST_NAMES, i + 2)}` : null,
        startDate,
        endDate,
        isBroker,
        brokerName: isBroker ? `Solanki Motors ${(i % 5) + 1}` : null,
        rtoName: isBroker ? `RTO ${pick(CITIES, i)}` : null,
        rtoAgentName: isBroker ? `Agent ${pick(FIRST_NAMES, i + 1)}` : null,
        applicationNumber: isBroker ? `APP-2026-${100 + i}` : null,
        city: pick(CITIES, i),
        caseType: isBroker ? (i % 2 === 0 ? 'mobile_otp' : 'aadhar_otp') : null,
        dateOfWork: isBroker ? startDate : null,
        amountTotal: toDecimal128(total),
        amountPaid: toDecimal128(0),
        notes: i % 2 === 0 ? 'Seeded RTO advisory record' : null,
        needsReminder,
      });

      createdCustomers.push({ id: doc._id, name: doc.name, category: doc.category, total });
    }
    await syncState();

    // 2. Seed 45 Payments & update cached Customer.amountPaid atomically per payment
    let paymentCount = 0;
    for (let i = 0; i < 45; i += 1) {
      const cust = createdCustomers[i]!;
      const paid = i % 2 === 0 ? cust.total : Math.round(cust.total / 2);
      const paymentId = randomUUID();
      trackedIds.paymentIds.push(paymentId);
      await syncState();
      const receiptNumber = await nextPaymentReceiptNumber();
      await withOptionalTransaction(async (session) => {
        const [payment] = await Payment.create(
          [
            {
              _id: paymentId,
              customer: cust.id,
              amount: toDecimal128(paid),
              paymentDate: addDays(today, -(i % 45)),
              method: pick(PAYMENT_METHODS, i),
              receiptNumber,
            },
          ],
          session ? { session } : undefined,
        );
        try {
          await Customer.updateOne(
            { _id: cust.id },
            { amountPaid: toDecimal128(paid) },
            { session: session ?? undefined },
          );
        } catch (err) {
          if (!session) {
            await Payment.deleteOne({ _id: payment!._id }).catch(() => undefined);
            await recomputeAmountPaid(cust.id).catch(() => undefined);
          }
          throw err;
        }
        return payment!._id;
      });
      paymentCount += 1;
    }
    await syncState();

    // 3. Seed 20 ManualReceipts
    let manualCount = 0;
    for (let i = 0; i < 20; i += 1) {
      const total = [800, 1200, 2000, 3500][i % 4]!;
      const paid = i % 3 === 0 ? Math.round(total / 2) : total;
      const manualId = randomUUID();
      trackedIds.manualIds.push(manualId);
      await syncState();
      const receiptNumber = await nextManualReceiptNumber();
      const manual = await ManualReceipt.create({
        _id: manualId,
        receiptNumber,
        name: `Walkin ${pick(FIRST_NAMES, i + 2)} ${pick(LAST_NAMES, i)}`,
        contactNumber: `+9197${String(20000000 + i * 54321).slice(0, 8)}`,
        vehicleNumber: `GJ05XY${2000 + i}`,
        service: pick(MANUAL_SERVICES, i),
        date: addDays(today, -(i % 60)),
        amountTotal: toDecimal128(total),
        amountPaid: toDecimal128(paid),
        amountPending: toDecimal128(Math.max(total - paid, 0)),
        method: pick(MANUAL_METHODS, i),
      });
      manualCount += 1;
    }
    await syncState();

    // 4. Seed 30 Remarks
    let remarkCount = 0;
    for (let i = 0; i < 30; i += 1) {
      const cust = createdCustomers[i]!;
      const remarkId = randomUUID();
      trackedIds.remarkIds.push(remarkId);
      await syncState();
      const remark = await Remark.create({
        _id: remarkId,
        customer: cust.id,
        text: `Follow-up note #${i + 1}: document verification & renewal check.`,
      });
      remarkCount += 1;
    }
    await syncState();

    // 5. Seed 15 MessageLogs
    let logCount = 0;
    for (let i = 0; i < 15; i += 1) {
      const cust = createdCustomers[i]!;
      const logId = randomUUID();
      trackedIds.logIds.push(logId);
      await syncState();
      const log = await MessageLog.create({
        _id: logId,
        customer: cust.id,
        category: cust.category,
        messageBody: `Reminder: Your ${cust.category} is expiring soon. Please contact Bhavesh Solanki.`,
        sentAt: addDays(today, -(i % 10)),
        status: i % 7 === 0 ? 'failed' : 'sent',
        providerResponse: i % 7 === 0 ? 'Stub simulated failure' : 'Stub delivered',
      });
      logCount += 1;
    }

    const completion = await stateCol.updateOne(
      { _id: SEED_STATE_ID, ownerId: runId },
      {
        $set: { status: 'completed', completedAt: new Date(), updatedAt: new Date() },
        $unset: {
          pid: '',
          hostname: '',
          leaseExpiresAt: '',
          customerIds: '',
          paymentIds: '',
          manualIds: '',
          remarkIds: '',
          logIds: '',
        },
      },
    );
    if (completion.matchedCount === 0) {
      throw new Error('Lost exclusive seedAll run claim before marking completion.');
    }

    console.log(
      `[seed] Complete -> customers=${createdCustomers.length}, payments=${paymentCount}, ` +
        `manualReceipts=${manualCount}, remarks=${remarkCount}, messageLogs=${logCount}`,
    );
  } catch (error) {
    try {
      const checkpoint = await stateCol.findOne({ _id: SEED_STATE_ID });
      if (checkpoint?.status === 'completed' && checkpoint.ownerId === runId) {
        console.warn('[seed] Seed completion was already committed; retaining seeded records.');
      } else {
        await rollbackCreatedRecords(trackedIds);
        await stateCol.deleteOne({ _id: SEED_STATE_ID, ownerId: runId });
      }
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Seeding failed and cleanup was incomplete; the checkpoint was retained for retry.',
      );
    }
    throw error;
  }

  await disconnectDatabase();
}

main().catch(async (error) => {
  console.error('[seed] failed:', error);
  await disconnectDatabase().catch(() => undefined);
  process.exit(1);
});
