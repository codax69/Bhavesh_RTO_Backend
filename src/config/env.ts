import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase());
  }
  return false;
}, z.boolean());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  TRUST_PROXY: booleanFromEnv.default(false),

  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required (MongoDB Atlas connection string).'),
  MONGODB_DB: z.string().optional(),

  SECRET_KEY: z.string().min(16).default('node-backend-dev-secret-key-change-me'),
  SESSION_SECRET: z.string().min(16).default('node-backend-dev-session-secret-change-me'),

  FRONTEND_ORIGIN: z.string().default('http://localhost:5173'),
  FRONTEND_URL: z.string().optional(),
  CORS_ALLOW_ALL: booleanFromEnv.default(false),
  MAX_ADMIN_ACCOUNTS: z.coerce.number().int().min(1).default(1),
  SEED_ADMIN_PASSWORD: z.string().min(1).optional(),

  EMAIL_HOST: z.string().default('smtp.gmail.com'),
  EMAIL_PORT: z.coerce.number().int().positive().default(587),
  EMAIL_USE_TLS: booleanFromEnv.default(true),
  EMAIL_HOST_USER: z.string().default(''),
  EMAIL_HOST_PASSWORD: z.string().default(''),
  DEFAULT_FROM_EMAIL: z.string().default('no-reply@bhaveshrto.local'),

  WHATSAPP_PROVIDER: z.enum(['auto', 'openwa', 'meta', 'stub']).default('auto'),
  WHATSAPP_API_TOKEN: z.string().default(''),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
  OPENWA_SERVER_URL: z.string().default(''),
  OPENWA_SESSION_ID: z.string().default('default'),
  OPENWA_API_KEY: z.string().default(''),

  LOGIN_THROTTLE_RATE: z.string().default('5/hour'),
  OTP_THROTTLE_RATE: z.string().default('10/hour'),
  REGISTER_THROTTLE_RATE: z.string().default('10/hour'),
  PASSWORD_RESET_THROTTLE_RATE: z.string().default('5/hour'),
  GLOBAL_THROTTLE_RATE: z.string().default('300/minute'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('\n');
  // Fail fast: a misconfigured database/security setting must not start silently.
  console.error(`Invalid environment configuration:\n${details}`);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  FRONTEND_URL: parsed.data.FRONTEND_URL || parsed.data.FRONTEND_ORIGIN,
  isProduction: parsed.data.NODE_ENV === 'production',
};

if (env.isProduction) {
  if (env.SECRET_KEY.includes('change-me') || env.SESSION_SECRET.includes('change-me')) {
    console.error('Refusing to start in production with placeholder SECRET_KEY / SESSION_SECRET values.');
    process.exit(1);
  }
  if (!env.EMAIL_HOST_USER || !env.EMAIL_HOST_PASSWORD) {
    console.error('Refusing to start in production without EMAIL_HOST_USER and EMAIL_HOST_PASSWORD configured.');
    process.exit(1);
  }
}
