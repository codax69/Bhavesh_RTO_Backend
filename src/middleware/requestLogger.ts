import type { NextFunction, Request, Response } from 'express';

/**
 * Concise access log with `X-Response-Time-ms`; never logs bodies or tokens.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const startedAt = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;

    if (!req.path.startsWith('/api/')) return;
    const line = `${req.method} ${req.originalUrl.split('?')[0]} -> ${res.statusCode} (${durationMs.toFixed(2)}ms)`;
    const stamp = new Date().toISOString();
    if (res.statusCode >= 500) console.error(`[${stamp}] ${line}`);
    else if (res.statusCode >= 400 || durationMs > 500) console.warn(`[${stamp}] ${line}`);
    else console.log(`[${stamp}] ${line}`);
  });

  next();
}
