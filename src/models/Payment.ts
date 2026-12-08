import { randomUUID } from 'node:crypto';
import mongoose, { type Model, type Types } from 'mongoose';
const { Schema, model, models } = mongoose;
import { PAYMENT_METHODS } from '../config/constants.js';
import { todayDate } from '../utils/dates.js';

export interface IPayment {
  _id: string;
  customer: string;
  amount: Types.Decimal128;
  paymentDate: Date;
  method: string | null;
  receiptNumber: string;
  deletedAt: Date | null;
  createdAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    _id: { type: String, default: () => randomUUID() },
    customer: { type: String, ref: 'Customer', required: true, index: true },
    amount: { type: Schema.Types.Decimal128, required: true },
    paymentDate: { type: Date, required: true, default: todayDate },
    method: { type: String, enum: [...PAYMENT_METHODS], default: null },
    receiptNumber: { type: String, required: true, unique: true, maxlength: 30 },
    deletedAt: { type: Date, default: null, index: true },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: 'payments', versionKey: false },
);

paymentSchema.index({ paymentDate: -1, createdAt: -1 });
paymentSchema.index({ customer: 1, paymentDate: -1, createdAt: -1 });

export const Payment: Model<IPayment> =
  (models.Payment as Model<IPayment>) || model<IPayment>('Payment', paymentSchema);
