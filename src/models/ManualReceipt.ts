import { randomUUID } from 'node:crypto';
import mongoose, { type Model, type Types } from 'mongoose';
const { Schema, model, models } = mongoose;
import { todayDate } from '../utils/dates.js';

export interface IManualReceipt {
  _id: string;
  receiptNumber: string;
  name: string;
  contactNumber: string;
  vehicleNumber: string;
  service: string;
  date: Date;
  amountTotal: Types.Decimal128;
  amountPaid: Types.Decimal128;
  amountPending: Types.Decimal128;
  method: string;
  createdAt: Date;
}

const manualReceiptSchema = new Schema<IManualReceipt>(
  {
    _id: { type: String, default: () => randomUUID() },
    receiptNumber: { type: String, required: true, unique: true, maxlength: 30 },
    name: { type: String, required: true, trim: true, maxlength: 255 },
    contactNumber: { type: String, default: '', trim: true, maxlength: 30 },
    vehicleNumber: { type: String, default: '', trim: true, maxlength: 30 },
    service: { type: String, default: '', trim: true, maxlength: 255 },
    date: { type: Date, required: true, default: todayDate },
    amountTotal: { type: Schema.Types.Decimal128, default: () => mongoose.Types.Decimal128.fromString('0.00') },
    amountPaid: { type: Schema.Types.Decimal128, default: () => mongoose.Types.Decimal128.fromString('0.00') },
    amountPending: { type: Schema.Types.Decimal128, default: () => mongoose.Types.Decimal128.fromString('0.00') },
    method: { type: String, default: '', trim: true, maxlength: 30 },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: 'manual_receipts', versionKey: false },
);

manualReceiptSchema.index({ createdAt: -1 });
manualReceiptSchema.index({ date: -1 });

export const ManualReceipt: Model<IManualReceipt> =
  (models.ManualReceipt as Model<IManualReceipt>) ||
  model<IManualReceipt>('ManualReceipt', manualReceiptSchema);
