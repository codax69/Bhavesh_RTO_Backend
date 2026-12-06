import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Admin } from '../models/Admin.js';

export async function connectDatabase(): Promise<void> {
  mongoose.set('strictQuery', true);

  await mongoose.connect(env.MONGODB_URI, {
    dbName: env.MONGODB_DB || undefined,
    serverSelectionTimeoutMS: 15_000,
    maxPoolSize: 20,
  });

  // Backfill imported/legacy admin docs with missing or null authVersion so
  // conditional login OTP writes matching authVersion succeed.
  await Admin.updateMany(
    { $or: [{ authVersion: { $exists: false } }, { authVersion: null }] },
    { $set: { authVersion: 0 } },
  );

  const connection = mongoose.connection;
  console.log(`[db] connected to MongoDB ${connection.host}/${connection.name}`);
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
  console.log('[db] disconnected');
}
