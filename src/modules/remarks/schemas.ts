import { z } from 'zod';

const customerField = z.string().uuid('Must be a valid UUID.');
const textField = z
  .string({ required_error: 'This field is required.' })
  .trim()
  .min(1, 'This field may not be blank.');

export const remarkCreateSchema = z.object({
  customer: customerField,
  text: textField,
});

export const remarkPutSchema = z.object({
  customer: customerField,
  text: textField,
});

export const remarkPatchSchema = z.object({
  customer: customerField.optional(),
  text: textField.optional(),
});
