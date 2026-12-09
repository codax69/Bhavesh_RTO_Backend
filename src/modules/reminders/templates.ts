import { CATEGORY_LABELS } from '../../config/constants.js';
import {
  WHATSAPP_TEMPLATE_KEYS,
  WhatsAppTemplate,
  type WhatsAppTemplateKey,
} from '../../models/WhatsAppTemplate.js';
import { ApiError } from '../../utils/errors.js';
import { dateOnly } from '../../utils/dates.js';
import { dec } from '../../utils/money.js';
import {
  effectiveEndDate,
  effectiveStartDate,
  extractCustomerServices,
} from '../customers/serializers.js';

export const WHATSAPP_TEXT_MAX_LENGTH = 4096;
export const WHATSAPP_CAPTION_MAX_LENGTH = 1024;

export const MSG_HEADER =
  '🏢 *BHAVESH SOLANKI*\n' +
  '   *RTO & Insurance Advisor*\n' +
  '   📍 Trusted. Reliable. Fast.\n' +
  '━━━━━━━━━━━━━━━━━━━━━━\n\n';

export const CATEGORY_TEMPLATES: Record<string, string> = {
  insurance:
    '🚗 *Vehicle Insurance Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'We would like to inform you that your *Vehicle Insurance Policy* is due to expire on *{end_date}*.\n\n' +
    '⚠️ Driving without valid insurance is illegal and puts you at financial risk. ' +
    'Please renew it before the due date to stay protected and legally compliant.\n\n' +
    '📞 Contact us today to renew your policy quickly and hassle-free.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  permit:
    '📋 *Vehicle Permit Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Vehicle Permit* is expiring on *{end_date}*.\n\n' +
    '⚠️ Operating a commercial vehicle without a valid permit can result in heavy fines ' +
    'and legal penalties. Please ensure timely renewal to avoid any disruption to your business.\n\n' +
    '📞 Reach out to us and we will handle the renewal process for you smoothly.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  fitness:
    '🔧 *Vehicle Fitness Certificate Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Vehicle Fitness Certificate* is due to expire on *{end_date}*.\n\n' +
    '⚠️ A valid fitness certificate is mandatory for your vehicle to operate legally on the road. ' +
    'Please renew it on time to avoid fines and vehicle detention.\n\n' +
    '📞 Contact us to schedule your fitness renewal without any stress.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  puc:
    '🌿 *PUC Certificate Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Pollution Under Control (PUC) Certificate* is expiring on *{end_date}*.\n\n' +
    '⚠️ A valid PUC certificate is legally required for every vehicle. ' +
    'Driving without it can attract on-the-spot fines. Please renew it promptly.\n\n' +
    '📞 We can assist you with a quick and easy PUC renewal. Get in touch today!\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  fitness_puc:
    '🔧 *Fitness & PUC Certificate Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Vehicle Fitness & PUC Certificate* is due to expire on *{end_date}*.\n\n' +
    '⚠️ Both fitness and PUC certifications are mandatory for your vehicle to remain road-legal. ' +
    'Timely renewal ensures you avoid fines and legal complications.\n\n' +
    '📞 Contact us today — we will handle both renewals together for your convenience.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  tax:
    '💰 *Road Tax Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Road Tax* is due for renewal by *{end_date}*.\n\n' +
    '⚠️ Non-payment of road tax can lead to penalties and your vehicle registration may be suspended. ' +
    'Please ensure timely payment to keep your vehicle documents valid.\n\n' +
    '📞 We are here to assist you with the tax renewal process. Contact us now!\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  license:
    '🪪 *Driving License Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Driving License* is expiring on *{end_date}*.\n\n' +
    '⚠️ Driving with an expired license is a traffic offence and may lead to fines or legal action. ' +
    'Please renew your license well before the expiry date.\n\n' +
    '📞 Contact us and we will guide you through the renewal process quickly and easily.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  transfer:
    '🔄 *Vehicle Transfer Update*\n\n' +
    'Dear *{name}*,\n\n' +
    'Here is an update regarding your *Vehicle Transfer* ({services}) for vehicle *{vehicle_number}* dated *{start_date}*.\n\n' +
    '💰 Total: *{amount_total}* | Paid: *{amount_paid}* | Pending: *{amount_pending}*\n\n' +
    '📞 Please contact us if you need any further assistance with your transfer process.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
};

export const RECEIPT_TEMPLATES: Record<'receipt_customer' | 'receipt_manual', string> = {
  receipt_customer:
    'Payment receipt for {name} — Bhavesh Solanki RTO & Insurance Advisor',
  receipt_manual:
    'Manual receipt {receipt_number} — Bhavesh Solanki RTO & Insurance Advisor',
};

export const DEFAULT_TEMPLATES: Record<WhatsAppTemplateKey, string> = {
  header: MSG_HEADER.trimEnd(),
  insurance: CATEGORY_TEMPLATES.insurance,
  permit: CATEGORY_TEMPLATES.permit,
  fitness: CATEGORY_TEMPLATES.fitness,
  puc: CATEGORY_TEMPLATES.puc,
  fitness_puc: CATEGORY_TEMPLATES.fitness_puc,
  tax: CATEGORY_TEMPLATES.tax,
  license: CATEGORY_TEMPLATES.license,
  transfer: CATEGORY_TEMPLATES.transfer,
  receipt_customer: RECEIPT_TEMPLATES.receipt_customer,
  receipt_manual: RECEIPT_TEMPLATES.receipt_manual,
};

export const TEMPLATE_PLACEHOLDERS = [
  'name',
  'end_date',
  'start_date',
  'vehicle_number',
  'category',
  'services',
  'contact_number',
  'amount_total',
  'amount_paid',
  'amount_pending',
  'receipt_number',
] as const;

export type TemplateKind = 'header' | 'reminder' | 'receipt';

export const TEMPLATE_METADATA: Record<
  WhatsAppTemplateKey,
  { label: string; description: string; kind: TemplateKind }
> = {
  header: {
    label: 'Shared Message Header',
    description: 'Prepended automatically to every category renewal reminder message.',
    kind: 'header',
  },
  insurance: {
    label: 'Insurance Reminder',
    description: 'Renewal reminder sent from the Insurance page.',
    kind: 'reminder',
  },
  permit: {
    label: 'Permit Reminder',
    description: 'Renewal reminder sent from the Permit page.',
    kind: 'reminder',
  },
  fitness: {
    label: 'Fitness Reminder',
    description: 'Renewal reminder sent from the Fitness page.',
    kind: 'reminder',
  },
  puc: {
    label: 'PUC Reminder',
    description: 'Renewal reminder sent from the PUC page.',
    kind: 'reminder',
  },
  fitness_puc: {
    label: 'Fitness & PUC Reminder',
    description: 'Combined Fitness & PUC reminder template (legacy records).',
    kind: 'reminder',
  },
  tax: {
    label: 'Tax Reminder',
    description: 'Renewal reminder sent from the Tax page.',
    kind: 'reminder',
  },
  license: {
    label: 'License Reminder',
    description: 'Renewal reminder sent from the License page.',
    kind: 'reminder',
  },
  transfer: {
    label: 'Transfer Update',
    description: 'WhatsApp update sent from the Transfer page.',
    kind: 'reminder',
  },
  receipt_customer: {
    label: 'Customer / Broker Receipt Caption',
    description: 'WhatsApp caption sent with customer & broker receipt PDFs.',
    kind: 'receipt',
  },
  receipt_manual: {
    label: 'Manual Receipt Caption',
    description: 'WhatsApp caption sent with manual receipt PDFs.',
    kind: 'receipt',
  },
};

function formatDisplayDate(value: Date | string | null | undefined): string {
  if (!value) return 'N/A';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'N/A';
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatInr(value: unknown): string {
  const amount = dec((value ?? 0) as any).toFixed(2);
  const [rupeesRaw, paise] = amount.split('.');
  const negative = rupeesRaw.startsWith('-');
  const rupees = negative ? rupeesRaw.slice(1) : rupeesRaw;
  let grouped = rupees;
  if (rupees.length > 3) {
    const last3 = rupees.slice(-3);
    let body = rupees.slice(0, -3);
    const groups: string[] = [];
    while (body.length) {
      groups.unshift(body.slice(-2));
      body = body.slice(0, -2);
    }
    grouped = `${groups.join(',')},${last3}`;
  }
  return `${negative ? '-' : ''}₹${grouped}.${paise}`;
}

export function applyTemplatePlaceholders(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replace(/\{([a-z_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : match,
  );
}

export async function getEffectiveTemplateMap(): Promise<Record<WhatsAppTemplateKey, string>> {
  const map: Record<WhatsAppTemplateKey, string> = { ...DEFAULT_TEMPLATES };
  const overrides = await WhatsAppTemplate.find({}).lean();
  for (const row of overrides) {
    if (row.key in map) {
      map[row.key as WhatsAppTemplateKey] = row.body;
    }
  }
  return map;
}

function serializeTemplateEntry(
  key: WhatsAppTemplateKey,
  override: { body: string; updatedAt?: Date } | undefined,
) {
  const meta = TEMPLATE_METADATA[key];
  const defaultBody = DEFAULT_TEMPLATES[key];
  return {
    key,
    label: meta.label,
    description: meta.description,
    kind: meta.kind,
    body: override ? override.body : defaultBody,
    default_body: defaultBody,
    is_customized: Boolean(override),
    updated_at: override?.updatedAt ? override.updatedAt.toISOString() : null,
  };
}

function assertValidTemplateKey(key: string): WhatsAppTemplateKey {
  if (!(WHATSAPP_TEMPLATE_KEYS as readonly string[]).includes(key)) {
    throw new ApiError(404, 'WhatsApp template not found.');
  }
  return key as WhatsAppTemplateKey;
}

export async function listWhatsAppTemplates() {
  const rows = await WhatsAppTemplate.find({}).lean();
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return {
    success: true,
    data: {
      placeholders: [...TEMPLATE_PLACEHOLDERS],
      templates: WHATSAPP_TEMPLATE_KEYS.map((key) => serializeTemplateEntry(key, byKey.get(key))),
    },
  };
}

export async function updateWhatsAppTemplate(rawKey: string, body: string) {
  const key = assertValidTemplateKey(rawKey);
  if (key !== 'header' && !body.trim()) {
    throw new ApiError(400, 'Template body cannot be empty.');
  }
  const normalized = key === 'header' ? body.trimEnd() : body;

  if (key === 'receipt_customer' || key === 'receipt_manual') {
    if (normalized.length > WHATSAPP_CAPTION_MAX_LENGTH) {
      throw new ApiError(
        400,
        `Receipt caption template must be at most ${WHATSAPP_CAPTION_MAX_LENGTH} characters.`,
      );
    }
  } else {
    const effective = await getEffectiveTemplateMap();
    const reminderKeys = Object.keys(CATEGORY_TEMPLATES) as WhatsAppTemplateKey[];
    if (key === 'header') {
      for (const reminderKey of reminderKeys) {
        const reminderBody = effective[reminderKey] || DEFAULT_TEMPLATES[reminderKey];
        const combinedLen = normalized ? normalized.length + 2 + reminderBody.length : reminderBody.length;
        if (combinedLen > WHATSAPP_TEXT_MAX_LENGTH) {
          throw new ApiError(
            400,
            `Header combined with "${TEMPLATE_METADATA[reminderKey].label}" exceeds WhatsApp's ${WHATSAPP_TEXT_MAX_LENGTH}-character limit.`,
          );
        }
      }
    } else {
      const header = (effective.header ?? DEFAULT_TEMPLATES.header).trimEnd();
      const combinedLen = header ? header.length + 2 + normalized.length : normalized.length;
      if (combinedLen > WHATSAPP_TEXT_MAX_LENGTH) {
        throw new ApiError(
          400,
          `Template combined with header exceeds WhatsApp's ${WHATSAPP_TEXT_MAX_LENGTH}-character limit.`,
        );
      }
    }
  }

  const saved = await WhatsAppTemplate.findOneAndUpdate(
    { key },
    { key, body: normalized },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();

  return {
    success: true,
    message: `${TEMPLATE_METADATA[key].label} saved.`,
    data: serializeTemplateEntry(key, saved || { body: normalized }),
  };
}

export async function resetWhatsAppTemplate(rawKey: string) {
  const key = assertValidTemplateKey(rawKey);
  await WhatsAppTemplate.deleteOne({ key });
  return {
    success: true,
    message: `${TEMPLATE_METADATA[key].label} reset to default.`,
    data: serializeTemplateEntry(key, undefined),
  };
}

export function buildCustomerVariables(
  customer: Record<string, any>,
  effectiveCategory: string,
  receiptNumber?: string | null,
): Record<string, string> {
  const total = dec(customer.amountTotal);
  const paid = dec(customer.amountPaid);
  const pending = total.minus(paid);
  const services = extractCustomerServices(customer).map((item) => item.label);
  const catLabel =
    CATEGORY_LABELS[effectiveCategory as keyof typeof CATEGORY_LABELS] || effectiveCategory;
  const rawStartDate =
    effectiveStartDate(customer, effectiveCategory) ??
    (customer.isBroker
      ? dateOnly(customer.serviceDetails?.broker?.date_of_work ?? customer.dateOfWork ?? customer.startDate)
      : null);

  return {
    name: customer.name || 'Customer',
    start_date: formatDisplayDate(rawStartDate),
    end_date: formatDisplayDate(effectiveEndDate(customer, effectiveCategory)),
    vehicle_number: customer.vehicleNumber || 'N/A',
    category: catLabel,
    services: services.length ? services.join(', ') : catLabel,
    contact_number: customer.contactNumber || 'N/A',
    amount_total: formatInr(total),
    amount_paid: formatInr(paid),
    amount_pending: formatInr(pending),
    receipt_number: receiptNumber || '—',
  };
}

export function buildManualReceiptVariables(manual: Record<string, any>): Record<string, string> {
  const servicesText = (manual.service || '')
    .split('; ')
    .map((s: string) => s.trim())
    .filter(Boolean)
    .join(', ');
  const payDate = formatDisplayDate(manual.date);
  return {
    name: manual.name || 'Customer',
    start_date: payDate,
    end_date: payDate,
    vehicle_number: manual.vehicleNumber || 'N/A',
    category: servicesText || 'Manual Receipt',
    services: servicesText || 'Manual Receipt',
    contact_number: manual.contactNumber || 'N/A',
    amount_total: formatInr(manual.amountTotal),
    amount_paid: formatInr(manual.amountPaid),
    amount_pending: formatInr(manual.amountPending),
    receipt_number: manual.receiptNumber || '—',
  };
}

export function formatReminderFromTemplates(
  templates: Record<WhatsAppTemplateKey, string>,
  category: string,
  variables: Record<string, string>,
): string {
  const bodyKey = (
    Object.prototype.hasOwnProperty.call(CATEGORY_TEMPLATES, category) ? category : 'insurance'
  ) as WhatsAppTemplateKey;
  const header = templates.header.trimEnd();
  const body = templates[bodyKey] || DEFAULT_TEMPLATES[bodyKey];
  const combined = header ? `${header}\n\n${body}` : body;
  return applyTemplatePlaceholders(combined, variables);
}

export async function renderCustomerReminder(
  customer: Record<string, any>,
  categoryOverride?: string,
  receiptNumber?: string | null,
): Promise<{ category: string; message: string }> {
  const effectiveCategory = categoryOverride || customer.category;
  const templates = await getEffectiveTemplateMap();
  const variables = buildCustomerVariables(customer, effectiveCategory, receiptNumber);
  const message = formatReminderFromTemplates(templates, effectiveCategory, variables);
  if (message.length > WHATSAPP_TEXT_MAX_LENGTH) {
    throw new ApiError(
      400,
      `Rendered reminder message (${message.length} chars) exceeds WhatsApp's ${WHATSAPP_TEXT_MAX_LENGTH}-character limit.`,
    );
  }
  return {
    category: effectiveCategory,
    message,
  };
}

export async function renderReceiptCaption(
  receiptType: 'customer' | 'manual',
  record: Record<string, any>,
  receiptNumber?: string | null,
): Promise<string> {
  const templates = await getEffectiveTemplateMap();
  const caption =
    receiptType === 'customer'
      ? applyTemplatePlaceholders(
          templates.receipt_customer,
          buildCustomerVariables(record, record.category, receiptNumber),
        )
      : applyTemplatePlaceholders(templates.receipt_manual, buildManualReceiptVariables(record));
  if (caption.length > WHATSAPP_CAPTION_MAX_LENGTH) {
    throw new ApiError(
      400,
      `Rendered receipt caption (${caption.length} chars) exceeds WhatsApp's ${WHATSAPP_CAPTION_MAX_LENGTH}-character limit.`,
    );
  }
  return caption;
}

/** Backward-compatible synchronous helper using default templates. */
export function buildMessage(customer: {
  category: string;
  name: string;
  endDate: Date | string | null;
}): string {
  const template = CATEGORY_TEMPLATES[customer.category] || CATEGORY_TEMPLATES.insurance;
  return applyTemplatePlaceholders(MSG_HEADER + template, {
    name: customer.name,
    end_date: formatDisplayDate(customer.endDate),
  });
}
