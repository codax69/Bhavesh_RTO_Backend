import { env } from '../../config/env.js';
import { Admin, ensureAdminCollectionReady, type IAdmin } from '../../models/Admin.js';
import { ApiError } from '../../utils/errors.js';
import { isoDateTime } from '../../utils/dates.js';
import { hashLoginOtp, generateLoginOtp, makePasswordResetToken, makeVerificationToken, uidFor } from './tokens.js';
import { sendMail } from './mailer.js';

export function serializeAdmin(admin: IAdmin) {
  return {
    id: admin._id,
    name: admin.name,
    email: admin.email,
    is_verified: Boolean(admin.isVerified),
    created_at: isoDateTime(admin.createdAt),
  };
}

export async function adminCount(): Promise<number> {
  return Admin.countDocuments({});
}

export async function adminExists(): Promise<boolean> {
  return (await adminCount()) >= env.MAX_ADMIN_ACCOUNTS;
}

export async function findAdminByIdentifier(identifier: string): Promise<IAdmin | null> {
  return Admin.findOne({ email: identifier.trim().toLowerCase() }).lean<IAdmin>();
}

export async function findAdminById(id: string): Promise<IAdmin | null> {
  return Admin.findById(id).lean<IAdmin>();
}

interface CreateAdminInput {
  name: string;
  email: string;
  password: string;
  isVerified: boolean;
  isStaff: boolean;
}

export async function createAdmin(
  input: CreateAdminInput,
  alreadyExistsMessage = 'Maximum number of admin accounts reached.',
): Promise<IAdmin> {
  const { hashPassword } = await import('./password.js');
  const password = await hashPassword(input.password);
  await ensureAdminCollectionReady();
  if ((await adminCount()) >= env.MAX_ADMIN_ACCOUNTS) {
    throw new ApiError(403, alreadyExistsMessage);
  }
  try {
    const created = await Admin.create({
      name: input.name,
      email: input.email.toLowerCase(),
      password,
      isVerified: input.isVerified,
      isStaff: input.isStaff,
      isActive: true,
      isSuperuser: false,
    });
    const allowed = await Admin.find({}, { _id: 1 })
      .sort({ createdAt: 1, _id: 1 })
      .limit(env.MAX_ADMIN_ACCOUNTS)
      .lean<Array<{ _id: string }>>();
    if (!allowed.some((doc) => doc._id === created._id)) {
      await Admin.deleteOne({ _id: created._id });
      throw new ApiError(403, alreadyExistsMessage);
    }
    return created.toObject() as IAdmin;
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) {
      throw new ApiError(409, 'An admin account with this email already exists.');
    }
    throw error;
  }
}

export async function sendVerificationEmail(admin: IAdmin): Promise<void> {
  const token = makeVerificationToken(admin);
  const params = new URLSearchParams({ uid: uidFor(admin._id), token });
  const verifyUrl = `${env.FRONTEND_URL}/auth/verify-email?${params.toString()}`;

  await sendMail({
    to: admin.email,
    subject: 'Verify your email — Bhavesh RTO CRM',
    text: [
      `Hi ${admin.name},`,
      '',
      'Please verify your email address by clicking the link below:',
      '',
      verifyUrl,
      '',
      'This link expires in 3 days. If you did not create this account, you can safely ignore this email.',
      '',
      '— Bhavesh RTO & Insurance Advisor',
    ].join('\n'),
  });

  console.log(`[auth] verification email queued for user pk=${admin._id}`);
}

export async function sendPasswordResetEmail(admin: IAdmin): Promise<void> {
  const token = makePasswordResetToken(admin);
  const params = new URLSearchParams({ uid: uidFor(admin._id), token });
  const resetUrl = `${env.FRONTEND_URL}/auth/reset-password?${params.toString()}`;

  await sendMail({
    to: admin.email,
    subject: 'Reset your password — Bhavesh RTO CRM',
    text: [
      `Hi ${admin.name},`,
      '',
      'Click the link below to reset your password:',
      '',
      resetUrl,
      '',
      'This link expires in 3 days and can only be used once.',
      'If you did not request a password reset, you can safely ignore this email.',
      '',
      '— Bhavesh RTO & Insurance Advisor',
    ].join('\n'),
  });

  console.log(`[auth] password-reset email queued for user pk=${admin._id}`);
}

/** Generates a 6-digit OTP, stores only its hash, and emails the code. */
export async function issueLoginOtp(admin: IAdmin): Promise<string> {
  const otp = generateLoginOtp();
  const result = await Admin.updateOne(
    {
      _id: admin._id,
      password: admin.password,
      authVersion: admin.authVersion ?? 0,
      isActive: true,
      isVerified: true,
    },
    { $set: { loginOtpHash: hashLoginOtp(otp), loginOtpCreatedAt: new Date() } },
  );

  if (result.matchedCount === 0) {
    throw new ApiError(409, 'Credentials changed while logging in. Please try again.');
  }

  await sendMail({
    to: admin.email,
    subject: 'Your login code — Bhavesh RTO CRM',
    text: [
      `Hi ${admin.name},`,
      '',
      'Your one-time login code is:',
      '',
      `    ${otp}`,
      '',
      'It expires in 5 minutes and can be used only once.',
      'If you did not try to log in, please ignore this email and consider changing your password.',
      '',
      '— Bhavesh RTO & Insurance Advisor',
    ].join('\n'),
  });

  console.log(`[auth] login OTP emailed to user pk=${admin._id}`);
  return otp;
}

export async function ensureNoAdmin(): Promise<void> {
  if (await adminExists()) {
    throw new ApiError(403, 'An admin account already exists. Signup is permanently disabled.');
  }
}
