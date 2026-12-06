import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';
import { EMAIL_TOKEN_VALIDITY_MS, OTP_VALIDITY_MS } from '../../config/constants.js';
import type { IAdmin } from '../../models/Admin.js';
import { passwordStateHash } from './password.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type TokenPurpose = 'verify-email' | 'password-reset';

interface TokenPayload {
  uid: string;
  purpose: TokenPurpose;
  state: string;
  exp: number;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function sign(body: string): string {
  return createHmac('sha256', env.SECRET_KEY).update(body).digest('base64url');
}

function createToken(payload: TokenPayload): string {
  const body = base64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

function readToken(token: string): TokenPayload | null {
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;

  const expected = sign(body);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
    if (!payload?.uid || !payload?.purpose || !payload?.exp) return null;
    if (payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Django-compatible urlsafe base64 of the UUID primary key. */
export function uidFor(adminId: string): string {
  return base64url(adminId);
}

export function idFromUid(uid: string): string | null {
  try {
    const padded = uid.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(padded, 'base64').toString('utf8').trim();
    return UUID_RE.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function verificationState(admin: IAdmin): string {
  return createHash('sha256').update(`${admin.isVerified}|${admin.email}`).digest('hex');
}

export function makeVerificationToken(admin: IAdmin): string {
  return createToken({
    uid: admin._id,
    purpose: 'verify-email',
    state: verificationState(admin),
    exp: Date.now() + EMAIL_TOKEN_VALIDITY_MS,
  });
}

export function checkVerificationToken(admin: IAdmin, token: string): boolean {
  const payload = readToken(token);
  if (!payload || payload.purpose !== 'verify-email' || payload.uid !== admin._id) {
    return false;
  }
  if (payload.state === verificationState(admin)) return true;
  // Allow replaying a valid pre-verification link once isVerified becomes true
  // so verifyEmail can return the "already verified" response.
  return admin.isVerified && payload.state === verificationState({ ...admin, isVerified: false });
}

export function makePasswordResetToken(admin: IAdmin): string {
  return createToken({
    uid: admin._id,
    purpose: 'password-reset',
    state: passwordStateHash(admin.password, admin.lastLogin),
    exp: Date.now() + EMAIL_TOKEN_VALIDITY_MS,
  });
}

export function checkPasswordResetToken(admin: IAdmin, token: string): boolean {
  const payload = readToken(token);
  return (
    payload !== null &&
    payload.purpose === 'password-reset' &&
    payload.uid === admin._id &&
    payload.state === passwordStateHash(admin.password, admin.lastLogin)
  );
}

// ─── Login OTP ─────────────────────────────────────────────────────────────

export function generateLoginOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function hashLoginOtp(otp: string): string {
  return createHash('sha256').update(otp, 'utf8').digest('hex');
}

export function loginOtpIsExpired(admin: IAdmin): boolean {
  if (!admin.loginOtpCreatedAt) return true;
  return Date.now() - new Date(admin.loginOtpCreatedAt).getTime() > OTP_VALIDITY_MS;
}

export function loginOtpMatches(admin: IAdmin, otp: string): boolean {
  if (!admin.loginOtpHash || loginOtpIsExpired(admin)) return false;
  const expected = Buffer.from(admin.loginOtpHash);
  const actual = Buffer.from(hashLoginOtp(otp));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
