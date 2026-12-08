import { z } from 'zod';

export const updateWhatsAppTemplateSchema = z.object({
  body: z
    .string({ required_error: 'Template body is required.' })
    .max(4096, 'Template body must be at most 4096 characters.'),
});
