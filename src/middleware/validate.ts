import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodTypeAny } from 'zod';
import { ApiError } from '../utils/errors.js';

function collectZodErrors(error: ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.join('.') : 'non_field_errors';
    if (!errors[key]) errors[key] = [];
    errors[key].push(issue.message);
  }
  return errors;
}

export function flattenErrors(errors: Record<string, string[]>): string {
  return Object.entries(errors)
    .map(([key, messages]) => {
      const joined = messages.join('; ');
      return key === 'non_field_errors' ? joined : `${key}: ${joined}`;
    })
    .join('; ');
}

interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

/**
 * Parses and replaces request input with the Zod-validated value, then throws
 * an ApiError carrying Django/DRF-shaped `errors` on failure.
 */
export function validate(schemas: ValidationSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (schemas.params) req.params = schemas.params.parse(req.params);
      if (schemas.query) req.query = schemas.query.parse(req.query);
      if (schemas.body) req.body = schemas.body.parse(req.body);
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const errors = collectZodErrors(error);
        next(new ApiError(400, flattenErrors(errors), errors));
        return;
      }
      next(error);
    }
  };
}

export { collectZodErrors };
