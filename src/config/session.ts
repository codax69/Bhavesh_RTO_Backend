import MongoStore from 'connect-mongo';
import session from 'express-session';
import { env } from '../config/env.js';
import { SESSION_COOKIE_NAME, SESSION_MAX_AGE_MS } from '../config/constants.js';

export function buildSessionMiddleware() {
  const store = MongoStore.create({
    mongoUrl: env.MONGODB_URI,
    dbName: env.MONGODB_DB || undefined,
    collectionName: 'sessions',
    ttl: Math.floor(SESSION_MAX_AGE_MS / 1000),
    autoRemove: 'native',
    touchAfter: 0,
  });

  store.on('error', (error) => {
    console.error('[session-store]', error);
  });

  return session({
    name: SESSION_COOKIE_NAME,
    secret: env.SESSION_SECRET,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    proxy: env.TRUST_PROXY,
    cookie: {
      httpOnly: true,
      sameSite: env.isProduction ? 'none' : 'lax',
      secure: env.isProduction,
      maxAge: SESSION_MAX_AGE_MS,
      path: '/',
    },
  });
}
