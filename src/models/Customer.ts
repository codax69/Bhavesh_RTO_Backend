import { randomUUID } from 'node:crypto';
import mongoose, { type Model, type Types } from 'mongoose';
const { Schema, model, models } = mongoose;
import { CATEGORIES } from '../config/constants.js';

export interface ICustomer {
  _id: string;
  name: string;
  contactNumber: string;
  category: string;
  categories: string[];
  serviceDetails: Record<string, unknown>;
  vehicleNumber: string | null;
  referenceName: string | null;
  startDate: Date | null;
  endDate: Date | null;
  isBroker: boolean;
  brokerName: string | null;
  rtoName: string | null;
  rtoAgentName: string | null;
  applicationNumber: string | null;
  city: string | null;
  caseType: string | null;
  dateOfWork: Date | null;
  amountTotal: Types.Decimal128;
  amountPaid: Types.Decimal128;
  notes: string | null;
  needsReminder: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const customerSchema = new Schema<ICustomer>(
  {
    _id: { type: String, default: () => randomUUID() },
    name: { type: String, required: true, trim: true, maxlength: 150 },
    contactNumber: { type: String, required: true, trim: true, maxlength: 20, index: true },
    category: { type: String, required: true, enum: [...CATEGORIES], index: true },
    categories: { type: [String], default: [] },
    serviceDetails: { type: Schema.Types.Mixed, default: {} },
    vehicleNumber: { type: String, default: null, trim: true, maxlength: 20 },
    referenceName: { type: String, default: null, trim: true, maxlength: 150 },
    startDate: { type: Date, default: null },
    endDate: { type: Date, default: null, index: true },
    isBroker: { type: Boolean, default: false, index: true },
    brokerName: { type: String, default: null, trim: true, maxlength: 150, index: true },
    rtoName: { type: String, default: null, trim: true, maxlength: 150 },
    rtoAgentName: { type: String, default: null, trim: true, maxlength: 150 },
    applicationNumber: { type: String, default: null, trim: true, maxlength: 100 },
    city: { type: String, default: null, trim: true, maxlength: 100 },
    caseType: { type: String, default: null, trim: true, maxlength: 20 },
    dateOfWork: { type: Date, default: null },
    amountTotal: {
      type: Schema.Types.Decimal128,
      required: true,
      default: () => mongoose.Types.Decimal128.fromString('0.00'),
    },
    // Cached/derived. Always recomputed from Payment rows; never writable
    // through a customer endpoint.
    amountPaid: {
      type: Schema.Types.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0.00'),
    },
    notes: { type: String, default: null },
    needsReminder: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null, index: true },
  },
  {
    collection: 'customers',
    timestamps: true,
    versionKey: false,
  },
);

customerSchema.index({ createdAt: -1 });
customerSchema.index({ deletedAt: 1, createdAt: -1 });
customerSchema.index({ category: 1, isBroker: 1 });
customerSchema.index({ endDate: 1, isBroker: 1 });

export const Customer: Model<ICustomer> =
  (models.Customer as Model<ICustomer>) || model<ICustomer>('Customer', customerSchema);
