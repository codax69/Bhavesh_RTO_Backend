import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { describe, it } from 'node:test';
import { hashPassword, passwordErrors, verifyPassword } from '../src/modules/auth/password.js';

process.env.NODE_ENV ||= 'test';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/rto-unit-test';
process.env.SECRET_KEY ||= 'unit-test-secret-key-at-least-16-chars';
process.env.SESSION_SECRET ||= 'unit-test-session-secret-at-least-16-chars';

const tokens = await import('../src/modules/auth/tokens.js');
const { runWithAdminCapacityReservation } = await import('../src/modules/auth/adminCapacity.js');

describe('password hashing and validation', () => {
  it('hashes and verifies passwords including >72-byte passwords', async () => {
    const longPassword = 'a'.repeat(80) + '1';
    const hash = await hashPassword(longPassword);
    assert.ok(hash.startsWith('bcrypt_sha256$'));
    assert.equal(await verifyPassword(longPassword, hash), true);
    assert.equal(await verifyPassword('a'.repeat(80) + '2', hash), false);
  });

  it('verifies legacy Django pbkdf2_sha256 hashes and rejects unknown formats', async () => {
    const salt = 'testSalt123';
    const digest = pbkdf2Sync('MySecret!99', salt, 1000, 32, 'sha256').toString('base64');
    const djangoHash = `pbkdf2_sha256$1000$${salt}$${digest}`;
    assert.equal(await verifyPassword('MySecret!99', djangoHash), true);
    assert.equal(await verifyPassword('wrong', djangoHash), false);
    assert.equal(await verifyPassword('anything', 'sha256$plain'), false);
  });

  it('enforces length and common password rules', () => {
    assert.equal(passwordErrors('12345').length, 1);
    assert.equal(passwordErrors('Password123').length, 1);
    assert.equal(passwordErrors('x'.repeat(129)).length, 1);
    assert.deepEqual(passwordErrors('StrongPass#2026'), []);
  });
});

describe('auth tokens and OTP helpers', () => {
  const admin = {
    _id: '550e8400-e29b-41d4-a716-446655440000',
    email: 'admin@example.com',
    password: 'bcrypt_sha256$fakehash',
    isVerified: false,
    lastLogin: null,
    loginOtpHash: null,
    loginOtpCreatedAt: null,
  } as Parameters<typeof tokens.makeVerificationToken>[0];

  it('encodes and decodes UUID uids', () => {
    const uid = tokens.uidFor(admin._id);
    assert.equal(tokens.idFromUid(uid), admin._id);
    assert.equal(tokens.idFromUid('not-a-uuid'), null);
  });

  describe('admin capacity reservations', () => {
    it('releases capacity after a failed create and retains it after success', async () => {
      let reservations = 0;
      const reserve = async () => {
        if (reservations >= 1) return null;
        reservations += 1;
        return async () => {
          reservations -= 1;
        };
      };

      await assert.rejects(
        runWithAdminCapacityReservation(reserve, async () => {
          throw new Error('insert failed');
        }),
        /insert failed/,
      );
      assert.equal(reservations, 0);

      assert.equal(await runWithAdminCapacityReservation(reserve, async () => 'created'), 'created');
      assert.equal(reservations, 1);
      assert.equal(await runWithAdminCapacityReservation(reserve, async () => 'blocked'), null);
      assert.equal(reservations, 1);
    });
  });

  it('validates email verification and password reset tokens', () => {
    const verifyToken = tokens.makeVerificationToken(admin);
    assert.equal(tokens.checkVerificationToken(admin, verifyToken), true);
    assert.equal(tokens.checkVerificationToken({ ...admin, isVerified: true }, verifyToken), true);
    assert.equal(tokens.checkVerificationToken(admin, `${verifyToken}tamper`), false);

    const resetToken = tokens.makePasswordResetToken(admin);
    assert.equal(tokens.checkPasswordResetToken(admin, resetToken), true);
    assert.equal(
      tokens.checkPasswordResetToken({ ...admin, password: 'bcrypt_sha256$changed' }, resetToken),
      false,
    );
  });

  it('generates and verifies 6-digit login OTPs with expiry', () => {
    const otp = tokens.generateLoginOtp();
    assert.match(otp, /^\d{6}$/);
    const withOtp = {
      ...admin,
      loginOtpHash: tokens.hashLoginOtp(otp),
      loginOtpCreatedAt: new Date(),
    };
    assert.equal(tokens.loginOtpMatches(withOtp, otp), true);
    assert.equal(tokens.loginOtpMatches(withOtp, '000000' === otp ? '000001' : '000000'), false);
    const expired = { ...withOtp, loginOtpCreatedAt: new Date(Date.now() - 10 * 60 * 1000) };
    assert.equal(tokens.loginOtpMatches(expired, otp), false);
  });
});
