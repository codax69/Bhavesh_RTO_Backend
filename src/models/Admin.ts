import { randomUUID } from 'node:crypto';
import mongoose, { type Model } from 'mongoose';
const { Schema, model, models } = mongoose;

export interface IAdmin {
  _id: string;
  singletonKey?: string;
  name: string;
  email: string;
  password: string;
  isVerified: boolean;
  isActive: boolean;
  isStaff: boolean;
  isSuperuser: boolean;
  authVersion: number;
  loginOtpHash: string;
  loginOtpCreatedAt: Date | null;
  lastLogin: Date | null;
  createdAt: Date;
}

const adminSchema = new Schema<IAdmin>(
  {
    _id: { type: String, default: () => randomUUID() },
    singletonKey: {
      type: String,
      required: true,
      enum: ['singleton'],
      default: 'singleton',
      unique: true,
      immutable: true,
      select: false,
    },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    // Hashed password. Supports bcrypt (new records) and Django's PBKDF2
    // format on read so data can be imported if needed.
    password: { type: String, required: true },
    isVerified: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    isStaff: { type: Boolean, default: true },
    isSuperuser: { type: Boolean, default: false },
    authVersion: { type: Number, default: 0 },
    loginOtpHash: { type: String, default: '' },
    loginOtpCreatedAt: { type: Date, default: null },
    lastLogin: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: 'admins', versionKey: false },
);

export const Admin: Model<IAdmin> =
  (models.Admin as Model<IAdmin>) || model<IAdmin>('Admin', adminSchema);
