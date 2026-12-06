import type { NextFunction, Request, Response } from 'express';
import { Admin, type IAdmin } from '../models/Admin.js';

const AUTH_MESSAGE = 'Authentication credentials were not provided or are invalid.';

/**
 * Loads the session's admin on every protected request. Mirrors
 * common.permissions.IsTheOneAdmin: authenticated AND verified.
 */
export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const adminId = req.session?.adminId;
    if (!adminId) {
      res.status(401).json({ success: false, message: AUTH_MESSAGE });
      return;
    }

    const admin = await Admin.findById(adminId).lean<IAdmin>();
    if (
      !admin ||
      !admin.isActive ||
      !admin.isVerified ||
      req.session.authVersion !== (admin.authVersion ?? 0)
    ) {
      req.session?.destroy(() => undefined);
      res.status(401).json({ success: false, message: AUTH_MESSAGE });
      return;
    }

    req.admin = admin;
    next();
  } catch (error) {
    next(error);
  }
}

export function currentAdmin(req: Request): IAdmin {
  if (!req.admin) {
    throw new Error('requireAdmin must run before currentAdmin');
  }
  return req.admin;
}
