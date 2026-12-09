export const BUSINESS_TIMEZONE = 'Asia/Kolkata';

export const CATEGORIES = [
  'insurance',
  'permit',
  'fitness',
  'puc',
  'tax',
  'fitness_puc',
  'license',
  'broker',
  'transfer',
  'hpt',
  'hpa',
  'odit',
  'other',
] as const;

export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  insurance: 'Insurance',
  permit: 'Permit',
  fitness: 'Fitness',
  puc: 'PUC',
  tax: 'Tax',
  fitness_puc: 'Fitness / PUC',
  license: 'License',
  broker: 'Broker',
  transfer: 'Transfer',
  hpt: 'HPT',
  hpa: 'HPA',
  odit: 'Audit',
  other: 'Other',
};

export const DASHBOARD_CATEGORIES = [
  'insurance',
  'permit',
  'fitness',
  'puc',
  'tax',
  'license',
  'transfer',
] as const;

export const BROKER_CATEGORIES = [
  'transfer',
  'hpt',
  'hpa',
  'insurance',
  'permit',
  'fitness',
  'tax',
  'odit',
  'other',
] as const;

export const PAYMENT_METHODS = ['cash', 'online', 'upi', 'card', 'cheque', 'other', 'not_received'] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Cash',
  online: 'Online',
  upi: 'UPI',
  card: 'Card',
  cheque: 'Cheque',
  other: 'Other',
  not_received: 'Not Received',
};

export const OTP_VALIDITY_MS = 5 * 60 * 1000;
export const SESSION_MAX_AGE_MS = 30 * 60 * 1000;
export const EMAIL_TOKEN_VALIDITY_MS = 3 * 24 * 60 * 60 * 1000;
export const CSRF_COOKIE_NAME = 'csrftoken';
export const SESSION_COOKIE_NAME = 'sessionid';

export const SERVICE_LINE = 'RTO • Insurance • Fitness • PUC • Permit • License';
