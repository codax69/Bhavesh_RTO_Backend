import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { ApiError } from '../utils/errors.js';
import { collectZodErrors, flattenErrors } from './validate.js';

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ success: false, message: 'Not found.' });
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof ApiError) {
    res.status(error.status).json({
      success: false,
      message: error.message,
      ...(error.errors ? { errors: error.errors } : {}),
    });
    return;
  }

  if (error instanceof ZodError) {
    const errors = collectZodErrors(error);
    res.status(400).json({ success: false, message: flattenErrors(errors), errors });
    return;
  }

  const anyError = error as { type?: string; name?: string; message?: string; errors?: Record<string, { message?: string }> };

  if (anyError?.type === 'entity.too.large') {
    res.status(413).json({ success: false, message: 'Request body exceeds maximum allowed size.' });
    return;
  }

  if (error instanceof SyntaxError && 'body' in (error as object)) {
    res.status(400).json({ success: false, message: 'Invalid JSON body.' });
    return;
  }

  const validation = error as {
    name?: string;
    errors?: Record<string, { message?: string }>;
  };
  if (validation?.name === 'ValidationError' && validation.errors) {
    const errors: Record<string, string[]> = {};
    for (const [field, detail] of Object.entries(validation.errors)) {
      errors[field] = [detail.message || 'Invalid value.'];
    }
    res.status(400).json({ success: false, message: flattenErrors(errors), errors });
    return;
  }

  if (anyError?.name === 'CastError') {
    res.status(400).json({ success: false, message: 'Invalid value.' });
    return;
  }

  if ((error as { code?: number })?.code === 11000) {
    res.status(400).json({ success: false, message: 'A record with that value already exists.' });
    return;
  }

  console.error('[unhandled]', error);
  res.status(500).json({
    success: false,
    message: env.isProduction ? 'Something went wrong.' : anyError?.message || 'Something went wrong.',
  });
}
