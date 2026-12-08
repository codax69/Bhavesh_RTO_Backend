import type { Request, Response } from 'express';
import { withCustomerLock } from '../../db/transaction.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/errors.js';
import { isUuid } from '../../utils/uuid.js';
import { previewReminder, sendReminder, serializeMessageLog } from '../reminders/service.js';
import {
  createCustomer,
  deleteCustomer,
  expiringSoon,
  getCustomerOr404,
  listCustomers,
  listTrashedCustomers,
  permanentlyDeleteCustomer,
  restoreCustomer,
  retrieveCustomer,
  retryCustomerDeletionRecovery,
  updateCustomer,
} from './service.js';

export const getCustomers = asyncHandler(async (req: Request, res: Response) => {
  // Customer data must never be cached; the register is edited frequently.
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.json(await listCustomers(req, req.query as never));
});

export const getTrashedCustomers = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.json(await listTrashedCustomers(req, req.query as never));
});

export const postCustomer = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await createCustomer(req.body));
});

export const getExpiringSoon = asyncHandler(async (req: Request, res: Response) => {
  const { days, category } = req.query as unknown as { days: number; category?: string };
  res.json(await expiringSoon(days, category));
});

export const getCustomer = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.json(await retrieveCustomer(req.params.id));
});

export const putCustomer = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updateCustomer(req.params.id, req.body, false));
});

export const patchCustomer = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updateCustomer(req.params.id, req.body, true));
});

export const removeCustomer = asyncHandler(async (req: Request, res: Response) => {
  await deleteCustomer(req.params.id);
  res.json({ success: true, message: 'Customer moved to trash.' });
});

export const postRestoreCustomer = asyncHandler(async (req: Request, res: Response) => {
  res.json(await restoreCustomer(req.params.id));
});

export const removeCustomerPermanently = asyncHandler(async (req: Request, res: Response) => {
  await permanentlyDeleteCustomer(req.params.id);
  res.json({ success: true, message: 'Customer permanently deleted.' });
});

export const postRecoverCustomer = asyncHandler(async (req: Request, res: Response) => {
  if (!isUuid(req.params.id)) throw new ApiError(404, 'Not found.');
  const recovered = await retryCustomerDeletionRecovery(req.params.id);
  if (!recovered) {
    throw new ApiError(404, 'No pending recovery state found for this customer.');
  }
  res.json({ success: true, recovered: true, message: 'Customer recovery completed.' });
});

export const getReminderPreview = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  const customer = await getCustomerOr404(req.params.id);
  const category = (req.query as { category?: string })?.category;
  res.json({
    success: true,
    data: await previewReminder(customer, category),
  });
});

export const postSendReminder = asyncHandler(async (req: Request, res: Response) => {
  if (!isUuid(req.params.id)) throw new ApiError(404, 'Not found.');
  const { customer, log, success, logPersisted } = await withCustomerLock(
    req.params.id,
    async () => {
      const cust = await getCustomerOr404(req.params.id);
      const result = await sendReminder(cust, req.body?.category, req.body?.message);
      return { customer: cust, ...result };
    },
  );

  res.status(success ? 200 : 502).json({
    success,
    message: !logPersisted
      ? `Reminder was sent to ${customer.contactNumber}, but its activity log could not be saved.`
      : success
        ? `Reminder sent to ${customer.contactNumber}.`
        : 'WhatsApp message failed to send.',
    log_persisted: logPersisted,
    data: log ? serializeMessageLog(log) : null,
  });
});
