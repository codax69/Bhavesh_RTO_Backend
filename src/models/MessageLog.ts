import { randomUUID } from 'node:crypto';
import mongoose, { type Model } from 'mongoose';
const { Schema, model, models } = mongoose;

export interface IMessageLog {
  _id: string;
  customer: string;
  category: string;
  messageBody: string;
  sentAt: Date;
  status: 'sent' | 'failed';
  providerResponse: string | null;
  deletedAt: Date | null;
}

const messageLogSchema = new Schema<IMessageLog>(
  {
    _id: { type: String, default: () => randomUUID() },
    customer: { type: String, ref: 'Customer', required: true, index: true },
    category: { type: String, required: true },
    messageBody: { type: String, required: true },
    sentAt: { type: Date, default: Date.now },
    status: { type: String, required: true, enum: ['sent', 'failed'] },
    providerResponse: { type: String, default: null },
    deletedAt: { type: Date, default: null, index: true },
  },
  { collection: 'message_logs', versionKey: false },
);

messageLogSchema.index({ sentAt: -1 });

export const MessageLog: Model<IMessageLog> =
  (models.MessageLog as Model<IMessageLog>) ||
  model<IMessageLog>('MessageLog', messageLogSchema);
