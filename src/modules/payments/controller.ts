import type { Request, Response } from 'express';
import { currentAdmin } from '../../middleware/auth.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { previewReceiptWhatsApp, sendReceiptViaWhatsApp } from '../reminders/service.js';
import {
  customerPdf,
  customerReceipt,
  manualPdf,
  manualReceiptPdfFromInput,
  overallReceipts,
  recordPayment,
  saveManualReceipt,
  updateCustomerReceiptAmount,
  updateManualReceipt,
} from './service.js';

function sendPdf(res: Response, pdf: Buffer, filename: string): void {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.send(pdf);
}

function adminName(req: Request): string {
  return currentAdmin(req).name || 'Bhavesh Solanki';
}

export const postRecordPayment = asyncHandler(async (req: Request, res: Response) => {
  const payload = await recordPayment(req.body);
  res.status(201).json(payload);
});

export const getOverallReceipts = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await overallReceipts());
});

export const postSaveManualReceipt = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await saveManualReceipt(req.body));
});

export const postManualReceiptPdf = asyncHandler(async (req: Request, res: Response) => {
  const { pdf, filename } = await manualReceiptPdfFromInput(req.body, adminName(req));
  sendPdf(res, pdf, filename);
});

export const putManualReceipt = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updateManualReceipt(req.params.receiptId, req.body));
});

export const getManualReceiptPdf = asyncHandler(async (req: Request, res: Response) => {
  const { pdf, filename } = await manualPdf(req.params.receiptId, adminName(req));
  sendPdf(res, pdf, filename);
});

export const getManualReceiptWhatsAppPreview = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.json({
    success: true,
    data: await previewReceiptWhatsApp('manual', req.params.receiptId),
  });
});

export const postSendManualReceiptWhatsApp = asyncHandler(async (req: Request, res: Response) => {
  const [success, message] = await sendReceiptViaWhatsApp(
    'manual',
    req.params.receiptId,
    req.body?.message,
  );
  res.status(success ? 200 : 400).json({ success, message });
});

export const putCustomerReceiptAmount = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updateCustomerReceiptAmount(req.params.customerId, req.body));
});

export const getCustomerReceipt = asyncHandler(async (req: Request, res: Response) => {
  res.json(await customerReceipt(req.params.customerId));
});

export const getCustomerReceiptPdf = asyncHandler(async (req: Request, res: Response) => {
  const { pdf, filename } = await customerPdf(req.params.customerId, adminName(req));
  sendPdf(res, pdf, filename);
});

export const getCustomerReceiptWhatsAppPreview = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.json({
    success: true,
    data: await previewReceiptWhatsApp('customer', req.params.customerId),
  });
});

export const postSendCustomerReceiptWhatsApp = asyncHandler(async (req: Request, res: Response) => {
  const [success, message] = await sendReceiptViaWhatsApp(
    'customer',
    req.params.customerId,
    req.body?.message,
  );
  res.status(success ? 200 : 400).json({ success, message });
});
