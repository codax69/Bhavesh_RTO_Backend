import type { IAdmin } from '../models/Admin.js';

declare module 'express-session' {
  interface SessionData {
    adminId?: string;
    authVersion?: number;
    csrfToken?: string;
  }
}

declare global {
  namespace Express {
    interface Request {
      admin?: IAdmin;
    }
  }
}

export {};
