import { isIPv4, isIPv6 } from 'node:net';
import rateLimit, { type Options } from 'express-rate-limit';
import type { Request } from 'express';
import { env } from '../config/env.js';

const UNIT_MS: Record<string, number> = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
};

/** Parse DRF-style rates such as `5/hour` into express-rate-limit options. */
export function parseRate(rate: string): { windowMs: number; max: number } {
  const match = /^(\d+)\s*\/\s*(second|minute|hour|day)s?$/i.exec(rate.trim());
  if (!match) return { windowMs: 60_000, max: 60 };
  return { windowMs: UNIT_MS[match[2].toLowerCase()], max: Number(match[1]) };
}

const baseOptions: Partial<Options> = {
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: false,
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      message: 'Request was throttled. Please try again later.',
    });
  },
};

function normalizeIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  const ip = rawIp.split('%')[0]!.trim();
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return ip;

  // Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:192.0.2.1) so they share
  // the same bucket as plain IPv4 requests.
  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4Mapped && isIPv4(v4Mapped[1]!)) return v4Mapped[1]!;

  // Expand IPv6 (handling embedded IPv4 suffix and :: compression) to 8 hextets
  // and mask to /64 so clients rotating addresses within a /64 share one quota.
  let normalized = ip;
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.includes('.')) {
    const v4Part = normalized.slice(lastColon + 1);
    if (isIPv4(v4Part)) {
      const octets = v4Part.split('.').map(Number);
      const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
      const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
      normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
    }
  }

  const parts = normalized.split('::');
  if (parts.length > 2) return ip;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0) return ip;

  const hextets = [...left, ...Array<string>(missing).fill('0'), ...right];
  const prefix = hextets.slice(0, 4).map((group) => Number.parseInt(group || '0', 16).toString(16));
  return `${prefix.join(':')}::/64`;
}

function ipKey(req: Request): string {
  return normalizeIp(req.ip);
}

function emailKey(prefix: string) {
  return (req: Request): string => {
    const email = String(req.body?.email || req.body?.username || '').trim().toLowerCase();
    return email ? `${prefix}:${email}` : `${prefix}:ip:${ipKey(req)}`;
  };
}

export function globalLimiter() {
  return rateLimit({ ...baseOptions, ...parseRate(env.GLOBAL_THROTTLE_RATE), keyGenerator: (req) => `global:${ipKey(req)}` });
}

export function loginLimiter() {
  return rateLimit({ ...baseOptions, ...parseRate(env.LOGIN_THROTTLE_RATE), keyGenerator: emailKey('login') });
}

export function otpLimiter() {
  return rateLimit({ ...baseOptions, ...parseRate(env.OTP_THROTTLE_RATE), keyGenerator: emailKey('otp') });
}

export function registerLimiter() {
  return rateLimit({ ...baseOptions, ...parseRate(env.REGISTER_THROTTLE_RATE), keyGenerator: (req) => `register:${ipKey(req)}` });
}

export function passwordResetLimiter() {
  return rateLimit({ ...baseOptions, ...parseRate(env.PASSWORD_RESET_THROTTLE_RATE), keyGenerator: (req) => `reset:${ipKey(req)}` });
}
