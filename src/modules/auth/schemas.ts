import { z } from 'zod';
import { passwordErrors } from './password.js';

const emailField = z
  .string({ required_error: 'This field is required.' })
  .trim()
  .min(1, 'This field may not be blank.')
  .max(254, 'Ensure this field has no more than 254 characters.')
  .email('Enter a valid email address.')
  .transform((value) => value.toLowerCase());

const nameField = z
  .string({ required_error: 'This field is required.' })
  .trim()
  .min(1, 'This field may not be blank.')
  .max(100, 'Ensure this field has no more than 100 characters.');

const newPasswordField = z
  .string({ required_error: 'This field is required.' })
  .min(6, 'This password is too short. It must contain at least 6 characters.')
  .max(128, 'This password is too long. It must contain at most 128 characters.')
  .superRefine((value, ctx) => {
    for (const message of passwordErrors(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }
  });

export const registerSchema = z.object({
  name: nameField,
  email: emailField,
  password: newPasswordField,
});

export const signupSchema = registerSchema;

export const loginSchema = z
  .object({
    email: z.string().trim().min(1).optional(),
    username: z.string().trim().min(1).optional(),
    password: z.string({ required_error: 'This field is required.' }).min(1, 'This field may not be blank.'),
  })
  .superRefine((value, ctx) => {
    if (value.email && value.username) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['username'],
        message: 'Provide either email or username, not both.',
      });
    }
    if (!value.email && !value.username) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['email'],
        message: 'Email or username is required.',
      });
    }
  })
  .transform((value) => ({
    identifier: (value.email || value.username || '').trim().toLowerCase(),
    password: value.password,
  }));

export const verifyEmailSchema = z.object({
  uid: z.string().trim().min(1, 'This field may not be blank.'),
  token: z.string().trim().min(1, 'This field may not be blank.'),
});

export const resendVerificationSchema = z.object({
  email: emailField,
});

export const verifyLoginOtpSchema = z.object({
  email: emailField,
  otp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});

export const changePasswordSchema = z.object({
  old_password: z.string({ required_error: 'This field is required.' }).min(1, 'This field may not be blank.'),
  new_password: newPasswordField,
});

export const passwordResetRequestSchema = z.object({
  email: emailField,
});

export const passwordResetConfirmSchema = z.object({
  uid: z.string().trim().min(1, 'This field may not be blank.'),
  token: z.string().trim().min(1, 'This field may not be blank.'),
  new_password: newPasswordField,
});
