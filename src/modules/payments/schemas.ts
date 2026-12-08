import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { PAYMENT_METHODS } from '../../config/constants.js';
import { isValidDateOnly } from '../../utils/dates.js';

function amountField(min: string, message: string) {
  return z
    .union([z.string(), z.number()])
    .superRefine((value, ctx) => {
      let amount: Decimal;
      try {
        amount = new Decimal(String(value));
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a valid amount.' });
        return;
      }
      if (!amount.isFinite()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a valid amount.' });
        return;
      }
      if (amount.lessThan(min)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      }
      if (amount.decimalPlaces() > 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Ensure that there are no more than 2 decimal places.',
        });
      }
      if (amount.greaterThan(new Decimal('9999999999.99'))) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Ensure that there are no more than 12 digits in total.',
        });
      }
    })
    .transform((value) => new Decimal(String(value)).toFixed(2));
}

const optionalDateField = z
  .string()
  .refine((value) => value === '' || isValidDateOnly(value), {
    message: 'Date has wrong format. Use one of these formats instead: YYYY-MM-DD.',
  })
  .optional()
  .transform((value) => (value === '' ? undefined : value));

const methodField = z.enum(PAYMENT_METHODS).nullable().optional();

export const recordPaymentSchema = z.object({
  customer_id: z.string().uuid('Must be a valid UUID.'),
  amount: amountField('0.01', 'Ensure this value is greater than or equal to 0.01.'),
  payment_date: optionalDateField,
  method: methodField,
});

export const updateReceiptAmountSchema = z.object({
  amount_total: amountField('0', 'Ensure this value is greater than or equal to 0.').optional(),
  amount_paid: amountField('0', 'Ensure this value is greater than or equal to 0.').optional(),
});

const manualString = (max: number) =>
  z
    .union([z.string(), z.number()])
    .transform((value) => String(value).trim())
    .pipe(z.string().max(max, `Ensure this field has no more than ${max} characters.`))
    .optional();

export const manualReceiptSchema = z.object({
  name: z
    .string({ required_error: 'This field is required.' })
    .trim()
    .min(1, 'Customer name is required.')
    .max(255, 'Ensure this field has no more than 255 characters.'),
  contact_number: manualString(30),
  vehicle_number: manualString(30),
  service: manualString(255),
  date: optionalDateField,
  amount_total: amountField('0', 'Ensure this value is greater than or equal to 0.').optional(),
  amount_paid: amountField('0', 'Ensure this value is greater than or equal to 0.').optional(),
  amount_pending: amountField('0', 'Ensure this value is greater than or equal to 0.').optional(),
  method: manualString(30),
});

export const manualReceiptUpdateSchema = manualReceiptSchema;

export const sendReceiptWhatsAppSchema = z
  .object({
    message: z
      .string()
      .max(1024, 'WhatsApp caption must be at most 1024 characters.')
      .refine((message) => message.trim().length > 0, 'Caption cannot be empty.')
      .optional(),
  })
  .optional()
  .transform((value) => value || {});

export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;
export type ManualReceiptInput = z.infer<typeof manualReceiptSchema>;
