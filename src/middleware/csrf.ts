import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { CSRF_COOKIE_NAME } from '../config/constants.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

function newToken(): string {
  return randomBytes(16).toString('hex');
}

function tokensMatch(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookieOptions() {
  return {
    httpOnly: false,
    sameSite: env.isProduction ? ('none' as const) : ('lax' as const),
    secure: env.isProduction,
    path: '/',
    maxAge: COOKIE_MAX_AGE_MS,
  };
}

/** Rotates the readable CSRF cookie and binds it to the authenticated session. */
export function rotateCsrfToken(req: Request, res: Response): string {
  const token = newToken();
  if (req.session) {
    req.session.csrfToken = token;
  }
  res.cookie(CSRF_COOKIE_NAME, token, cookieOptions());
  res.setHeader('X-CSRFToken', token);
  res.setHeader('X-CSRFToken-Rotated', '1');
  return token;
}

/**
 * Session-bound double-submit-cookie CSRF protection compatible with the React
 * client: validates both cookie/submission equality and session token binding.
 */
export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
  const rawExisting: unknown = req.cookies?.[CSRF_COOKIE_NAME];
  const existing = typeof rawExisting === 'string' && rawExisting.length > 0 ? rawExisting : undefined;
  const isAuthenticated = Boolean(req.session?.adminId);

  let token: string;
  if (isAuthenticated) {
    if (typeof req.session.csrfToken !== 'string' || !req.session.csrfToken) {
      req.session.csrfToken = newToken();
    }
    token = req.session.csrfToken;
    if (existing !== token) {
      res.cookie(CSRF_COOKIE_NAME, token, cookieOptions());
    }
  } else {
    token = existing || newToken();
    if (!existing) {
      res.cookie(CSRF_COOKIE_NAME, token, cookieOptions());
    }
  }

  res.setHeader('X-CSRFToken', token);

  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }

  // DRF's SessionAuthentication only enforces CSRF once a session user is
  // authenticated. Anonymous login/signup/password-reset calls are exempt in
  // Django, so keep the same behaviour here.
  if (!isAuthenticated) {
    next();
    return;
  }

  const submitted: unknown = req.get('x-csrftoken') || req.body?._csrf;
  if (
    typeof submitted !== 'string' ||
    !submitted ||
    !existing ||
    !tokensMatch(existing, token) ||
    !tokensMatch(submitted, token)
  ) {
    res.status(403).json({
      success: false,
      message: 'CSRF verification failed. Request aborted.',
    });
    return;
  }

  next();
}
