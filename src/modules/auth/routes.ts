import { Router } from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { loginLimiter, otpLimiter, passwordResetLimiter, registerLimiter } from '../../middleware/rateLimit.js';
import { validate } from '../../middleware/validate.js';
import {
  changePassword,
  confirmPasswordReset,
  getAdminExists,
  getMe,
  login,
  logout,
  register,
  requestPasswordReset,
  resendVerification,
  signup,
  verifyEmail,
  verifyLoginOtp,
} from './controller.js';
import {
  changePasswordSchema,
  loginSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  registerSchema,
  resendVerificationSchema,
  signupSchema,
  verifyEmailSchema,
  verifyLoginOtpSchema,
} from './schemas.js';

const router = Router();

router.get('/admin-exists', getAdminExists);
router.post('/signup', registerLimiter(), validate({ body: signupSchema }), signup);
router.post('/register', registerLimiter(), validate({ body: registerSchema }), register);
router.post('/resend-verification', registerLimiter(), validate({ body: resendVerificationSchema }), resendVerification);
router.post('/verify-email', validate({ body: verifyEmailSchema }), verifyEmail);
router.post('/login', loginLimiter(), validate({ body: loginSchema }), login);
router.post('/login/verify-otp', otpLimiter(), validate({ body: verifyLoginOtpSchema }), verifyLoginOtp);
router.post('/logout', logout);
router.get('/me', requireAdmin, getMe);
router.post('/change-password', requireAdmin, validate({ body: changePasswordSchema }), changePassword);
router.post('/password-reset/request', passwordResetLimiter(), validate({ body: passwordResetRequestSchema }), requestPasswordReset);
router.post('/password-reset/confirm', validate({ body: passwordResetConfirmSchema }), confirmPasswordReset);

export default router;
