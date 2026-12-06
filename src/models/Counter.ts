import mongoose, { type Model } from 'mongoose';
const { Schema, model, models } = mongoose;

export interface ICounter {
  _id: string;
  seq: number;
}

const counterSchema = new Schema<ICounter>(
  {
    _id: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { collection: 'counters', versionKey: false },
);

export const Counter: Model<ICounter> =
  (models.Counter as Model<ICounter>) || model<ICounter>('Counter', counterSchema);
