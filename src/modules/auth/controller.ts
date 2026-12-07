import type { Request, Response } from 'express';
import { SESSION_COOKIE_NAME } from '../../config/constants.js';
import { env } from '../../config/env.js';
import { rotateCsrfToken } from '../../middleware/csrf.js';
import { Admin, type IAdmin } from '../../models/Admin.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/errors.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  adminCount,
  adminExists,
  createAdmin,
  findAdminByIdentifier,
  issueLoginOtp,
  sendPasswordResetEmail,
  sendVerificationEmail,
  serializeAdmin,
} from './service.js';
import {
  checkPasswordResetToken,
  checkVerificationToken,
  idFromUid,
  loginOtpMatches,
} from './tokens.js';

const GENERIC_RESET_MESSAGE =
  'If that email is registered, you will receive a password-reset link shortly.';

function regenerateSession(req: Request, adminId: string, authVersion: number): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) {
        reject(error);
        return;
      }
      req.session.adminId = adminId;
      req.session.authVersion = authVersion;
      req.session.save((saveError) => (saveError ? reject(saveError) : resolve()));
    });
  });
}

function destroySession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.destroy((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function saveSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });
}

async function retryPendingVerificationIfMatching(
  existing: IAdmin,
  email: string,
  password: string,
): Promise<boolean> {
  if (
    existing.isVerified ||
    existing.email !== email.toLowerCase() ||
    !(await verifyPassword(password, existing.password))
  ) {
    return false;
  }
  try {
    await sendVerificationEmail(existing);
  } catch (error) {
    console.error('[auth] failed to resend verification email', error);
    throw new ApiError(
      502,
      'Account exists, but the verification email could not be sent. Please try resending later.',
    );
  }
  return true;
}

export const getAdminExists = asyncHandler(async (_req: Request, res: Response) => {
  const count = await adminCount();
  res.json({
    success: true,
    exists: count >= env.MAX_ADMIN_ACCOUNTS,
    count,
    max: env.MAX_ADMIN_ACCOUNTS,
  });
});

async function handleSignupAvailability(
  email: string,
  password: string,
  alreadyExistsMessage: string,
): Promise<IAdmin | null> {
  const existingByEmail = await findAdminByIdentifier(email);
  if (existingByEmail) {
    if (await retryPendingVerificationIfMatching(existingByEmail, email, password)) {
      return existingByEmail;
    }
    if (await adminExists()) {
      throw new ApiError(403, alreadyExistsMessage);
    }
    throw new ApiError(409, 'An admin account with this email already exists.');
  }
  if (await adminExists()) {
    throw new ApiError(403, alreadyExistsMessage);
  }
  return null;
}

export const signup = asyncHandler(async (req: Request, res: Response) => {
  const alreadyExistsMessage =
    env.MAX_ADMIN_ACCOUNTS === 1
      ? 'An admin account already exists. Signup is permanently disabled.'
      : `Maximum admin accounts (${env.MAX_ADMIN_ACCOUNTS}) reached. Signup is disabled.`;
  const retriedAdmin = await handleSignupAvailability(
    req.body.email,
    req.body.password,
    alreadyExistsMessage,
  );
  if (retriedAdmin) {
    res.status(200).json({
      success: true,
      message: 'Verification email sent. Please verify your email before logging in.',
      adminId: retriedAdmin._id,
    });
    return;
  }

  const admin = await createAdmin(
    {
      name: req.body.name,
      email: req.body.email,
      password: req.body.password,
      isVerified: false,
      isStaff: true,
    },
    alreadyExistsMessage,
  );

  try {
    await sendVerificationEmail(admin);
  } catch (error) {
    console.error('[auth] failed to send verification email', error);
    throw new ApiError(
      502,
      'Admin account created, but the verification email could not be sent. Please use resend verification.',
    );
  }

  res.status(201).json({
    success: true,
    message:
      'Admin account created. A verification email has been sent. ' +
      'Please verify your email before logging in.',
    adminId: admin._id,
  });
});

export const register = asyncHandler(async (req: Request, res: Response) => {
  const alreadyExistsMessage =
    env.MAX_ADMIN_ACCOUNTS === 1
      ? 'An admin account already exists. This system supports a single admin only. ' +
        'Use the login page or contact your administrator.'
      : `Maximum admin accounts (${env.MAX_ADMIN_ACCOUNTS}) reached. ` +
        'Use the login page or contact your administrator.';
  const retriedAdmin = await handleSignupAvailability(
    req.body.email,
    req.body.password,
    alreadyExistsMessage,
  );
  if (retriedAdmin) {
    res.status(200).json({
      success: true,
      message: 'Verification email sent. Please verify your email before logging in.',
    });
    return;
  }

  const admin = await createAdmin(
    {
      name: req.body.name,
      email: req.body.email,
      password: req.body.password,
      isVerified: false,
      isStaff: false,
    },
    alreadyExistsMessage,
  );

  try {
    await sendVerificationEmail(admin);
  } catch (error) {
    console.error('[auth] failed to send verification email', error);
    throw new ApiError(
      502,
      'Account created, but the verification email could not be sent. Please try resending the verification email.',
    );
  }

  res.status(201).json({
    success: true,
    message:
      'Account created. A verification email has been sent. ' +
      'Please verify your email before logging in.',
  });
});

export const resendVerification = asyncHandler(async (req: Request, res: Response) => {
  const admin = await findAdminByIdentifier(req.body.email);

  if (!admin) {
    res.json({
      success: true,
      message: 'If that account is pending verification, a verification email has been sent.',
    });
    return;
  }

  if (admin.isVerified) {
    res.json({ success: true, message: 'Email is already verified. You can log in.' });
    return;
  }

  try {
    await sendVerificationEmail(admin);
  } catch (error) {
    console.error('[auth] failed to resend verification email', error);
    throw new ApiError(502, 'Could not send verification email. Please try again later.');
  }

  res.json({
    success: true,
    message: 'Verification email sent. Please verify your email before logging in.',
  });
});

export const verifyEmail = asyncHandler(async (req: Request, res: Response) => {
  const adminId = idFromUid(req.body.uid);
  const admin = adminId ? await Admin.findById(adminId).lean() : null;

  if (!admin || !checkVerificationToken(admin, req.body.token)) {
    throw new ApiError(400, 'Invalid or expired verification link.');
  }

  if (admin.isVerified) {
    res.json({ success: true, message: 'Email is already verified. You can log in.' });
    return;
  }

  await Admin.updateOne({ _id: admin._id }, { isVerified: true });
  console.log(`[auth] email verified for user pk=${admin._id}`);
  res.json({ success: true, message: 'Email verified successfully. You can now log in.' });
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const { identifier, password } = req.body as { identifier: string; password: string };
  const admin = await findAdminByIdentifier(identifier);

  if (!admin || !(await verifyPassword(password, admin.password))) {
    throw new ApiError(401, 'Invalid email or password.');
  }

  if (!admin.isActive) {
    throw new ApiError(403, 'This account has been deactivated.');
  }

  if (!admin.isVerified) {
    throw new ApiError(
      403,
      'Your email address has not been verified. Please check your inbox for the verification email.',
    );
  }

  if (admin.authVersion === undefined || admin.authVersion === null) {
    await Admin.updateOne(
      {
        _id: admin._id,
        $or: [{ authVersion: { $exists: false } }, { authVersion: null }],
      },
      { $set: { authVersion: 0 } },
    );
    admin.authVersion = 0;
  }

  try {
    await issueLoginOtp(admin);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error('[auth] failed to send login OTP', error);
    throw new ApiError(502, 'Could not send the OTP email. Please try again in a moment.');
  }

  console.log(`[auth] credentials OK, OTP challenge issued for user pk=${admin._id}`);
  res.json({
    success: true,
    otp_required: true,
    message: 'Login code sent to your email. Enter the 6-digit code to continue.',
  });
});

export const verifyLoginOtp = asyncHandler(async (req: Request, res: Response) => {
  const { email, otp } = req.body as { email: string; otp: string };
  const admin = await findAdminByIdentifier(email);

  if (!admin || !admin.isActive || !loginOtpMatches(admin, otp)) {
    throw new ApiError(400, 'Invalid or expired code.');
  }

  const updated = await Admin.findOneAndUpdate(
    {
      _id: admin._id,
      isActive: true,
      loginOtpHash: admin.loginOtpHash,
      loginOtpCreatedAt: admin.loginOtpCreatedAt,
    },
    { $set: { loginOtpHash: '', loginOtpCreatedAt: null, lastLogin: new Date() } },
    { new: true },
  ).lean();

  if (!updated) {
    throw new ApiError(400, 'Invalid or expired code.');
  }

  await regenerateSession(req, admin._id, updated.authVersion ?? 0);
  rotateCsrfToken(req, res);
  await saveSession(req);

  console.log(`[auth] login completed via OTP for user pk=${admin._id}`);
  res.json({
    success: true,
    message: 'Login successful.',
    user: serializeAdmin(updated),
  });
});

export const logout = asyncHandler(async (req: Request, res: Response) => {
  try {
    await destroySession(req);
  } catch (error) {
    console.error('[auth] failed to destroy session during logout', error);
    throw new ApiError(503, 'Could not complete logout. Please try again.');
  }
  res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  res.json({ success: true, message: 'Logged out successfully.' });
});

export const getMe = asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, admin: serializeAdmin(req.admin!) });
});

export const changePassword = asyncHandler(async (req: Request, res: Response) => {
  const admin = req.admin!;
  const { old_password, new_password } = req.body as {
    old_password: string;
    new_password: string;
  };

  if (!(await verifyPassword(old_password, admin.password))) {
    throw new ApiError(400, 'Current password is incorrect.');
  }

  const result = await Admin.updateOne(
    { _id: admin._id, password: admin.password },
    {
      $set: {
        password: await hashPassword(new_password),
        loginOtpHash: '',
        loginOtpCreatedAt: null,
      },
      $inc: { authVersion: 1 },
    },
  );
  if (result.matchedCount === 0) {
    throw new ApiError(409, 'Password changed while this request was in progress. Please log in again.');
  }

  req.session.authVersion = (admin.authVersion ?? 0) + 1;
  rotateCsrfToken(req, res);
  await saveSession(req);
  console.log(`[auth] password changed for user pk=${admin._id}`);
  res.json({ success: true, message: 'Password changed successfully.' });
});

export const requestPasswordReset = asyncHandler(async (req: Request, res: Response) => {
  const admin = await findAdminByIdentifier(req.body.email);

  if (admin) {
    try {
      await sendPasswordResetEmail(admin);
    } catch (error) {
      console.error('[auth] failed to send password-reset email', error);
    }
  }

  res.json({ success: true, message: GENERIC_RESET_MESSAGE });
});

export const confirmPasswordReset = asyncHandler(async (req: Request, res: Response) => {
  const { uid, token, new_password } = req.body as {
    uid: string;
    token: string;
    new_password: string;
  };

  const adminId = idFromUid(uid);
  const admin = adminId ? await Admin.findById(adminId).lean() : null;

  if (!admin || !checkPasswordResetToken(admin, token)) {
    throw new ApiError(400, 'Invalid or expired password-reset link.');
  }

  const result = await Admin.updateOne(
    {
      _id: admin._id,
      password: admin.password,
      lastLogin: admin.lastLogin,
    },
    {
      $set: {
        password: await hashPassword(new_password),
        loginOtpHash: '',
        loginOtpCreatedAt: null,
      },
      $inc: { authVersion: 1 },
    },
  );

  if (result.matchedCount === 0) {
    throw new ApiError(400, 'Invalid or expired password-reset link.');
  }

  console.log(`[auth] password reset completed for user pk=${admin._id}`);
  res.json({ success: true, message: 'Password has been reset. You can now log in.' });
});
