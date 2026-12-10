import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { CATEGORIES } from '../../config/constants.js';
import { isValidDateOnly } from '../../utils/dates.js';

const PHONE_REGEX = /^\+?[0-9][0-9\s-]*$/;
const PHONE_MESSAGE = 'Enter a valid phone number (7-19 digits, optionally starting with +).';

function nullableString(max: number) {
  return z
    .string()
    .trim()
    .max(max, `Ensure this field has no more than ${max} characters.`)
    .nullable()
    .optional();
}

const dateOnlyField = z
  .string()
  .refine((value) => value === '' || isValidDateOnly(value), {
    message: 'Date has wrong format. Use one of these formats instead: YYYY-MM-DD.',
  })
  .nullable()
  .optional()
  .transform((value) => (value === '' ? null : value));

const moneyField = z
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
    if (amount.isNegative()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Ensure this value is greater than or equal to 0.',
      });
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

const categoryField = z.enum(CATEGORIES, {
  errorMap: () => ({ message: 'Select a valid choice. That choice is not one of the available choices.' }),
});

const categoriesField = z
  .array(z.string())
  .superRefine((values, ctx) => {
    if (!values.length || values.some((value) => !CATEGORIES.includes(value as (typeof CATEGORIES)[number]))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Select at least one valid category.',
      });
    }
  })
  .transform((values) => [...new Set(values)]);

const booleanField = z.preprocess((value) => {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return value;
}, z.boolean());

const HPT_HPA_CHOICES = ['', 'none', 'hpt', 'hpa', 'both'] as const;

const transferServiceDetailSchema = z
  .object({
    buyer_name: nullableString(150),
    seller_name: nullableString(150),
    transfer_date: dateOnlyField,
    start_date: dateOnlyField,
    end_date: dateOnlyField,
    rto_office: nullableString(150),
    hpt_hpa: z
      .enum(HPT_HPA_CHOICES)
      .nullable()
      .optional()
      .transform((value) => (!value || value === 'none' ? null : value)),
  })
  .passthrough();

const serviceDetailsField = z
  .record(z.unknown())
  .nullable()
  .optional()
  .transform((value) => value || {})
  .superRefine((details, ctx) => {
    if (details.transfer === undefined || details.transfer === null) return;
    if (typeof details.transfer !== 'object' || Array.isArray(details.transfer)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['transfer'],
        message: 'Transfer details must be an object.',
      });
      return;
    }
    const parsed = transferServiceDetailSchema.safeParse(details.transfer);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['transfer', ...issue.path],
          message: issue.message,
        });
      }
    }
  })
  .transform((details) => {
    if (!details.transfer || typeof details.transfer !== 'object' || Array.isArray(details.transfer)) {
      return details;
    }
    const parsed = transferServiceDetailSchema.safeParse(details.transfer);
    return parsed.success ? { ...details, transfer: parsed.data } : details;
  });

const customerFields = z.object({
  name: z
    .string({ required_error: 'This field is required.' })
    .trim()
    .min(1, 'This field may not be blank.')
    .max(150, 'Ensure this field has no more than 150 characters.'),
  contact_number: z
    .string({ required_error: 'This field is required.' })
    .trim()
    .min(1, 'This field may not be blank.')
    .max(20, 'Ensure this field has no more than 20 characters.')
    .superRefine((value, ctx) => {
      if (!value) return;
      const digits = value.replace(/[\s-]/g, '').replace(/^\+/, '');
      if (!PHONE_REGEX.test(value) || digits.length < 7 || digits.length > 19) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: PHONE_MESSAGE });
      }
    }),
  category: categoryField.optional(),
  categories: categoriesField.optional(),
  service_details: serviceDetailsField,
  vehicle_number: nullableString(20),
  reference_name: nullableString(150),
  start_date: dateOnlyField,
  end_date: dateOnlyField,
  is_broker: booleanField.optional(),
  broker_name: nullableString(150),
  rto_name: nullableString(150),
  rto_agent_name: nullableString(150),
  application_number: nullableString(100),
  city: nullableString(100),
  case_type: nullableString(20),
  date_of_work: dateOnlyField,
  amount_total: moneyField,
  notes: z.string().nullable().optional(),
});

function requireCategory(value: { category?: string; categories?: string[] }, ctx: z.RefinementCtx) {
  if (!value.category && (!value.categories || value.categories.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['category'],
      message: 'This field is required.',
    });
  }
}

export const customerCreateSchema = customerFields.superRefine(requireCategory);
export const customerPutSchema = customerCreateSchema;

export const customerPatchSchema = customerFields
  .partial()
  .superRefine((value, ctx) => {
    // Only validate the pair when one of them was supplied; the service also
    // checks the effective start/end dates against the existing record.
    if (value.category === undefined && value.categories === undefined) return;
    requireCategory(value, ctx);
  });

export const customerListQuerySchema = z.object({
  category: categoryField.optional(),
  is_broker: booleanField.optional(),
  include_brokers: booleanField.optional(),
  broker_name: z.string().trim().optional(),
  rto_name: z.string().trim().optional(),
  rto_agent_name: z.string().trim().optional(),
  agent_name: z.string().trim().optional(),
  city: z.string().trim().optional(),
  application_number: z.string().trim().optional(),
  search: z.string().trim().optional(),
  month_from: z.string().optional(),
  month_to: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce
    .number()
    .int()
    .min(1)
    .default(20)
    .transform((value) => Math.min(value, 10000)),
});

export const trashListQuerySchema = z.object({
  search: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce
    .number()
    .int()
    .min(1)
    .default(20)
    .transform((value) => Math.min(value, 10000)),
});

export const expiringSoonQuerySchema = z.object({
  days: z
    .preprocess(
      (value) => (value === undefined || value === '' ? 30 : Number(value)),
      z
        .number({ invalid_type_error: 'days must be an integer.' })
        .int('days must be an integer.')
        .min(1, 'days must be between 1 and 3650.')
        .max(3650, 'days must be between 1 and 3650.'),
    )
    .default(30),
  category: z.string().trim().optional(),
});

export const reminderPreviewQuerySchema = z.object({
  category: categoryField.optional(),
});

export const sendReminderSchema = z
  .object({
    category: categoryField.optional(),
    message: z
      .string()
      .max(4096, 'Message must be at most 4096 characters.')
      .refine((message) => message.trim().length > 0, 'Message cannot be empty.')
      .optional(),
  })
  .optional()
  .transform((value) => value || {});
