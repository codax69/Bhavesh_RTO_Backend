import { randomUUID } from 'node:crypto';
import mongoose, { type Model } from 'mongoose';
const { Schema, model, models } = mongoose;

export interface IRemark {
  _id: string;
  customer: string;
  text: string;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const remarkSchema = new Schema<IRemark>(
  {
    _id: { type: String, default: () => randomUUID() },
    customer: { type: String, ref: 'Customer', required: true, index: true },
    text: { type: String, required: true, trim: true },
    deletedAt: { type: Date, default: null, index: true },
  },
  {
    collection: 'remarks',
    timestamps: true,
    versionKey: false,
  },
);

remarkSchema.index({ customer: 1, createdAt: -1 });
remarkSchema.index({ createdAt: -1 });

export const Remark: Model<IRemark> =
  (models.Remark as Model<IRemark>) || model<IRemark>('Remark', remarkSchema);
