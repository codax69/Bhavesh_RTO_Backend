import bcrypt from 'bcryptjs';
import { createHash, pbkdf2, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const pbkdf2Async = promisify(pbkdf2);

const BCRYPT_ROUNDS = 12;

const COMMON_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty',
  'qwerty123',
  'abc123',
  'letmein',
  'admin',
  'admin123',
  'welcome',
  'welcome1',
  'iloveyou',
  'monkey',
  'dragon',
  'football',
  'baseball',
  'master',
  'sunshine',
  'princess',
  'passw0rd',
  'trustno1',
]);

export async function hashPassword(password: string): Promise<string> {
  // Pre-hash UTF-8 bytes with SHA-256 so bcrypt never truncates passwords
  // longer than 72 bytes while keeping bcrypt's work factor.
  const digest = createHash('sha256').update(password, 'utf8').digest('hex');
  const hash = await bcrypt.hash(digest, BCRYPT_ROUNDS);
  return `bcrypt_sha256$${hash}`;
}

/**
 * Verifies bcrypt_sha256 / bcrypt hashes created by this app as well as Django's
 * pbkdf2_sha256 / bcrypt hashes (useful when importing legacy data).
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored) return false;

  if (stored.startsWith('bcrypt_sha256$')) {
    const digest = createHash('sha256').update(password, 'utf8').digest('hex');
    return bcrypt.compare(digest, stored.slice('bcrypt_sha256$'.length));
  }

  if (stored.startsWith('bcrypt$')) {
    return bcrypt.compare(password, stored.slice('bcrypt$'.length));
  }

  if (stored.startsWith('$2a$') || stored.startsWith('$2b$') || stored.startsWith('$2y$')) {
    return bcrypt.compare(password, stored);
  }

  if (stored.startsWith('pbkdf2_sha256$')) {
    const [, iterationsRaw, salt, digest] = stored.split('$');
    const iterations = Number(iterationsRaw);
    if (!iterations || !salt || !digest) return false;
    const computed = await pbkdf2Async(password, salt, iterations, 32, 'sha256');
    const expected = Buffer.from(digest, 'base64');
    return computed.length === expected.length && timingSafeEqual(computed, expected);
  }

  // Unknown/legacy algorithm. A plain SHA-256 is never accepted.
  return false;
}

/** Mirrors Django's MinimumLength + CommonPassword validators. */
export function passwordErrors(password: string): string[] {
  const errors: string[] = [];
  if (password.length < 6) {
    errors.push('This password is too short. It must contain at least 6 characters.');
  }
  if (password.length > 128) {
    errors.push('This password is too long. It must contain at most 128 characters.');
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    errors.push('This password is too common.');
  }
  return errors;
}

export function passwordStateHash(passwordHash: string, lastLogin: Date | null): string {
  return createHash('sha256')
    .update(`${passwordHash}|${lastLogin ? lastLogin.toISOString() : ''}`)
    .digest('hex');
}
