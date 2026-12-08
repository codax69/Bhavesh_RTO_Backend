import { Router } from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import {
  getCustomerReceipt,
  getCustomerReceiptPdf,
  getCustomerReceiptWhatsAppPreview,
  getManualReceiptPdf,
  getManualReceiptWhatsAppPreview,
  getOverallReceipts,
  postManualReceiptPdf,
  postRecordPayment,
  postSaveManualReceipt,
  postSendCustomerReceiptWhatsApp,
  postSendManualReceiptWhatsApp,
  putCustomerReceiptAmount,
  putManualReceipt,
} from './controller.js';
import {
  manualReceiptSchema,
  manualReceiptUpdateSchema,
  recordPaymentSchema,
  sendReceiptWhatsAppSchema,
  updateReceiptAmountSchema,
} from './schemas.js';

// ─── /api/payments ─────────────────────────────────────────────────────────

export const paymentsRouter = Router();

paymentsRouter.post('/', requireAdmin, validate({ body: recordPaymentSchema }), postRecordPayment);

// ─── /api/receipts ─────────────────────────────────────────────────────────

export const receiptsRouter = Router();
receiptsRouter.use(requireAdmin);

receiptsRouter.get('/', getOverallReceipts);
receiptsRouter.post('/manual', validate({ body: manualReceiptSchema }), postSaveManualReceipt);
receiptsRouter.post('/manual-pdf', validate({ body: manualReceiptSchema }), postManualReceiptPdf);
receiptsRouter.put('/manual/:receiptId', validate({ body: manualReceiptUpdateSchema }), putManualReceipt);
receiptsRouter.get('/manual/:receiptId/pdf', getManualReceiptPdf);
receiptsRouter.get('/manual/:receiptId/whatsapp-preview', getManualReceiptWhatsAppPreview);
receiptsRouter.post(
  '/manual/:receiptId/send-whatsapp',
  validate({ body: sendReceiptWhatsAppSchema }),
  postSendManualReceiptWhatsApp,
);
receiptsRouter.put('/:customerId/amount', validate({ body: updateReceiptAmountSchema }), putCustomerReceiptAmount);
receiptsRouter.get('/:customerId/whatsapp-preview', getCustomerReceiptWhatsAppPreview);
receiptsRouter.get('/:customerId/pdf', getCustomerReceiptPdf);
receiptsRouter.get('/:customerId', getCustomerReceipt);
receiptsRouter.post(
  '/:customerId/send-whatsapp',
  validate({ body: sendReceiptWhatsAppSchema }),
  postSendCustomerReceiptWhatsApp,
);
