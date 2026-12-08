import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import {
  listWhatsAppTemplates,
  resetWhatsAppTemplate,
  updateWhatsAppTemplate,
} from './templates.js';

export const getTemplates = asyncHandler(async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.json(await listWhatsAppTemplates());
});

export const putTemplate = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updateWhatsAppTemplate(req.params.key, req.body.body));
});

export const deleteTemplate = asyncHandler(async (req: Request, res: Response) => {
  res.json(await resetWhatsAppTemplate(req.params.key));
});
