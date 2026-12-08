import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { buildSessionMiddleware } from './config/session.js';
import { csrfProtection } from './middleware/csrf.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { globalLimiter } from './middleware/rateLimit.js';
import { requestLogger } from './middleware/requestLogger.js';
import authRoutes from './modules/auth/routes.js';
import customerRoutes from './modules/customers/routes.js';
import dashboardRoutes from './modules/dashboard/routes.js';
import { paymentsRouter, receiptsRouter } from './modules/payments/routes.js';
import remarkRoutes from './modules/remarks/routes.js';
import reminderRoutes from './modules/reminders/routes.js';

export function createApp() {
  const app = express();

  if (env.TRUST_PROXY) {
    app.set('trust proxy', 1);
  }

  app.disable('x-powered-by');
  app.use(
    helmet({
      // The API serves JSON and PDFs to a separate SPA origin, so the default
      // same-origin resource policy would break cross-origin downloads.
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  const allowedOrigins = [env.FRONTEND_ORIGIN, env.FRONTEND_URL].filter(Boolean);
  app.use(
    cors({
      origin: env.CORS_ALLOW_ALL ? true : allowedOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'X-CSRFToken', 'Authorization'],
      exposedHeaders: ['Content-Disposition', 'X-CSRFToken', 'X-CSRFToken-Rotated'],
    }),
  );

  app.use(requestLogger);
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use(buildSessionMiddleware());
  app.use(csrfProtection);
  app.use(globalLimiter());

  // Health check intentionally keeps Django's flat shape (no success envelope).
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/customers', customerRoutes);
  app.use('/api/remarks', remarkRoutes);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/receipts', receiptsRouter);
  app.use('/api/reminders', reminderRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
