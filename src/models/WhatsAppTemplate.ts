import { randomUUID } from 'node:crypto';
import mongoose, { type Model } from 'mongoose';
const { Schema, model, models } = mongoose;

export const WHATSAPP_TEMPLATE_KEYS = [
  'header',
  'insurance',
  'permit',
  'fitness',
  'puc',
  'fitness_puc',
  'tax',
  'license',
  'transfer',
  'receipt_customer',
  'receipt_manual',
] as const;

export type WhatsAppTemplateKey = (typeof WHATSAPP_TEMPLATE_KEYS)[number];

export interface IWhatsAppTemplate {
  _id: string;
  key: WhatsAppTemplateKey;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}

const whatsAppTemplateSchema = new Schema<IWhatsAppTemplate>(
  {
    _id: { type: String, default: () => randomUUID() },
    key: {
      type: String,
      required: true,
      unique: true,
      enum: [...WHATSAPP_TEMPLATE_KEYS],
    },
    body: { type: String, default: '' },
  },
  {
    collection: 'whatsapp_templates',
    timestamps: true,
    versionKey: false,
  },
);

export const WhatsAppTemplate: Model<IWhatsAppTemplate> =
  (models.WhatsAppTemplate as Model<IWhatsAppTemplate>) ||
  model<IWhatsAppTemplate>('WhatsAppTemplate', whatsAppTemplateSchema);
