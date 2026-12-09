import { withCustomerLock } from '../../db/transaction.js';
import { Customer } from '../../models/Customer.js';
import { ManualReceipt } from '../../models/ManualReceipt.js';
import { MessageLog } from '../../models/MessageLog.js';
import { Payment } from '../../models/Payment.js';
import { dec, money } from '../../utils/money.js';
import { ApiError } from '../../utils/errors.js';
import { dateOnly } from '../../utils/dates.js';
import { slugifyFilename } from '../../utils/strings.js';
import { isUuid } from '../../utils/uuid.js';
import {
  renderCustomerReminder,
  renderReceiptCaption,
  WHATSAPP_CAPTION_MAX_LENGTH,
  WHATSAPP_TEXT_MAX_LENGTH,
} from './templates.js';
import { getWhatsAppProvider, StubWhatsAppProvider } from './whatsapp.js';

type CustomerLike = Record<string, any>;

export function serializeMessageLog(log: Record<string, any>) {
  return {
    id: log._id,
    customer: log.customer,
    category: log.category,
    message_body: log.messageBody,
    sent_at: log.sentAt instanceof Date ? log.sentAt.toISOString() : log.sentAt,
    status: log.status,
    provider_response: log.providerResponse ?? null,
  };
}

function resolveCategoryForCustomer(customer: CustomerLike, categoryOverride?: string): string {
  const effectiveCategory = categoryOverride || customer.category;
  const brokerServices = customer.serviceDetails?.broker?.services;
  const hasCategory =
    customer.category === categoryOverride ||
    (Array.isArray(customer.categories) && customer.categories.includes(categoryOverride)) ||
    (customer.isBroker && Array.isArray(brokerServices) && brokerServices.includes(categoryOverride));
  if (categoryOverride && !hasCategory) {
    throw new ApiError(400, 'Customer is not assigned to the requested category.');
  }
  return effectiveCategory;
}

async function latestReceiptNumber(customerId: string): Promise<string | null> {
  const latest = await Payment.findOne({ customer: customerId, deletedAt: null })
    .sort({ paymentDate: -1, createdAt: -1 })
    .select('receiptNumber')
    .lean<{ receiptNumber?: string }>();
  return latest?.receiptNumber || null;
}

export async function previewReminder(
  customer: CustomerLike,
  categoryOverride?: string,
) {
  const effectiveCategory = resolveCategoryForCustomer(customer, categoryOverride);
  const receiptNumber = await latestReceiptNumber(String(customer._id));
  const { message } = await renderCustomerReminder(customer, effectiveCategory, receiptNumber);
  return {
    category: effectiveCategory,
    message,
    contact_number: customer.contactNumber || '',
    customer_name: customer.name || '',
  };
}

/**
 * Builds the category-specific message (or uses an admin-edited message), sends
 * it, and ALWAYS writes a MessageLog row (sent or failed).
 */
export async function sendReminder(
  customer: CustomerLike,
  categoryOverride?: string,
  customMessage?: string,
): Promise<{
  log: Record<string, any> | null;
  success: boolean;
  logPersisted: boolean;
}> {
  return withCustomerLock(String(customer._id), async () => {
    const effectiveCategory = resolveCategoryForCustomer(customer, categoryOverride);

    if (!(await Customer.exists({ _id: customer._id, deletedAt: null }))) {
      throw new ApiError(404, 'Not found.');
    }

    const provider = getWhatsAppProvider();
    let message: string;
    if (customMessage && customMessage.trim()) {
      message = customMessage;
      if (message.length > WHATSAPP_TEXT_MAX_LENGTH) {
        throw new ApiError(
          400,
          `Reminder message exceeds WhatsApp's ${WHATSAPP_TEXT_MAX_LENGTH}-character limit.`,
        );
      }
    } else {
      const receiptNumber = await latestReceiptNumber(String(customer._id));
      ({ message } = await renderCustomerReminder(customer, effectiveCategory, receiptNumber));
    }

    if (provider instanceof StubWhatsAppProvider) {
      const log = await MessageLog.create({
        customer: customer._id,
        category: effectiveCategory,
        messageBody: message,
        status: 'failed',
        providerResponse: 'WhatsApp provider is in stub mode; no message was sent.',
      });
      return { log: log.toObject() as Record<string, any>, success: false, logPersisted: true };
    }

    let response: Record<string, unknown>;
    try {
      response = await provider.sendMessage(customer.contactNumber, message);
    } catch (error) {
      const log = await MessageLog.create({
        customer: customer._id,
        category: effectiveCategory,
        messageBody: message,
        status: 'failed',
        providerResponse: error instanceof Error ? error.message : String(error),
      });
      return { log: log.toObject() as Record<string, any>, success: false, logPersisted: true };
    }

    const logPayload = {
      customer: customer._id,
      category: effectiveCategory,
      messageBody: message,
      status: 'sent' as const,
      providerResponse: JSON.stringify(response),
    };

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const log = await MessageLog.create(logPayload);
        return { log: log.toObject() as Record<string, any>, success: true, logPersisted: true };
      } catch (logError) {
        console.error(`[reminders] MessageLog.create failed (attempt ${attempt + 1}/3)`, logError);
      }
    }

    return { log: null, success: true, logPersisted: false };
  });
}

export async function previewReceiptWhatsApp(
  receiptType: 'customer' | 'manual',
  receiptId: string,
) {
  if (!isUuid(receiptId)) {
    throw new ApiError(404, receiptType === 'customer' ? 'Customer not found.' : 'Manual receipt not found.');
  }

  if (receiptType === 'customer') {
    const customer = await Customer.findOne({ _id: receiptId, deletedAt: null }).lean<CustomerLike>();
    if (!customer) throw new ApiError(404, 'Customer not found.');
    const receiptNumber = await latestReceiptNumber(receiptId);
    const message = await renderReceiptCaption('customer', customer, receiptNumber);
    return {
      message,
      contact_number: customer.contactNumber || '',
      name: customer.name || '',
      receipt_number: receiptNumber,
    };
  }

  const manual = await ManualReceipt.findById(receiptId).lean<Record<string, any>>();
  if (!manual) throw new ApiError(404, 'Manual receipt not found.');
  const message = await renderReceiptCaption('manual', manual);
  return {
    message,
    contact_number: manual.contactNumber || '',
    name: manual.name || '',
    receipt_number: manual.receiptNumber || null,
  };
}

function validatePdfBytes(pdf: Buffer): string | null {
  if (!pdf || pdf.length === 0) return 'PDF buffer is empty';
  if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    return 'buffer does not start with a %PDF- header';
  }
  if (!pdf.subarray(Math.max(0, pdf.length - 2048)).includes(Buffer.from('%%EOF'))) {
    return 'PDF trailer (%%EOF) not found';
  }
  return null;
}

/**
 * Generates a receipt PDF, uploads it to WhatsApp, and sends it as a document
 * message. Returns [success, human-readable message].
 */
export async function sendReceiptViaWhatsApp(
  receiptType: 'customer' | 'manual',
  receiptId: string,
  customCaption?: string,
): Promise<[boolean, string]> {
  const provider = getWhatsAppProvider();

  if (provider instanceof StubWhatsAppProvider) {
    return [
      false,
      'WhatsApp is not configured. Configure OpenWA (OPENWA_SERVER_URL) or Meta Cloud API ' +
        '(WHATSAPP_API_TOKEN) in node_backend/.env then restart the server.',
    ];
  }

  const { generatePdfReceipt, generateManualPdfReceipt } = await import('../payments/pdf.js');

  let pdf: Buffer;
  let phone: string;
  let filename: string;
  let caption: string;

  if (receiptType === 'customer') {
    const customer = await Customer.findOne({ _id: receiptId, deletedAt: null }).lean<CustomerLike>();
    if (!customer) return [false, 'Customer not found.'];

    phone = customer.contactNumber || '';
    if (!phone) return [false, 'No contact number on file for this customer.'];

    const payments = await Payment.find({ customer: receiptId, deletedAt: null })
      .sort({ paymentDate: -1, createdAt: -1 })
      .lean<Record<string, any>[]>();
    const totalPaid = payments.reduce<ReturnType<typeof dec>>(
      (sum, payment) => sum.plus(dec(payment.amount)),
      dec(0),
    );
    const totalPending = dec(customer.amountTotal).minus(totalPaid);

    pdf = await generatePdfReceipt(
      customer,
      payments,
      totalPaid.toNumber(),
      totalPending.toNumber(),
      'Bhavesh Solanki',
    );
    filename = `receipt_${slugifyFilename(customer.name)}.pdf`;
    try {
      caption =
        customCaption && customCaption.trim()
          ? customCaption
          : await renderReceiptCaption('customer', customer, payments[0]?.receiptNumber || null);
    } catch (error) {
      return [false, error instanceof Error ? error.message : String(error)];
    }
    if (caption.length > WHATSAPP_CAPTION_MAX_LENGTH) {
      return [false, `Receipt caption exceeds WhatsApp's ${WHATSAPP_CAPTION_MAX_LENGTH}-character limit.`];
    }
  } else if (receiptType === 'manual') {
    const manual = await ManualReceipt.findById(receiptId).lean<Record<string, any>>();
    if (!manual) return [false, 'Manual receipt not found.'];

    phone = manual.contactNumber || '';
    if (!phone) return [false, 'No contact number on file for this receipt.'];

    pdf = await generateManualPdfReceipt(
      {
        name: manual.name,
        contact_number: manual.contactNumber,
        vehicle_number: manual.vehicleNumber,
        service: manual.service,
        date: dateOnly(manual.date),
        amount_total: money(manual.amountTotal),
        amount_paid: money(manual.amountPaid),
        amount_pending: money(manual.amountPending),
        method: manual.method,
        receipt_number: manual.receiptNumber,
      },
      'Bhavesh Solanki',
    );
    filename = `manual_receipt_${slugifyFilename(manual.name)}.pdf`;
    try {
      caption =
        customCaption && customCaption.trim()
          ? customCaption
          : await renderReceiptCaption('manual', manual);
    } catch (error) {
      return [false, error instanceof Error ? error.message : String(error)];
    }
    if (caption.length > WHATSAPP_CAPTION_MAX_LENGTH) {
      return [false, `Receipt caption exceeds WhatsApp's ${WHATSAPP_CAPTION_MAX_LENGTH}-character limit.`];
    }
  } else {
    return [false, 'Invalid receipt type.'];
  }

  const invalid = validatePdfBytes(pdf);
  if (invalid) {
    console.error(`[reminders] refusing to send ${receiptType} receipt ${receiptId}: ${invalid}`);
    return [false, `Receipt PDF could not be generated (${invalid}).`];
  }

  try {
    const mediaId = await provider.uploadMedia(pdf, filename, 'application/pdf');
    await provider.sendDocument(phone, mediaId, caption, filename);
    console.log(`[reminders] ${receiptType} receipt ${receiptId} sent to ${phone} as a document`);
    return [true, `Receipt sent to ${phone} successfully.`];
  } catch (error) {
    console.error(`[reminders] failed to send ${receiptType} receipt ${receiptId}`, error);
    return [false, `Failed to send receipt via WhatsApp: ${error instanceof Error ? error.message : error}`];
  }
}
