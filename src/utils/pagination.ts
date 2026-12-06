import type { Request } from 'express';

export interface PageParams {
  page: number;
  pageSize: number;
  skip: number;
  limit: number;
}

export function pageParams(page: number, pageSize: number): PageParams {
  return {
    page,
    pageSize,
    skip: (page - 1) * pageSize,
    limit: pageSize,
  };
}

/** Build the absolute `next` / `previous` links DRF's paginator returns. */
export function pageUrl(req: Request, page: number): string {
  const base = `${req.protocol}://${req.get('host') || 'localhost'}${req.originalUrl}`;
  const url = new URL(base);
  url.searchParams.set('page', String(page));
  return url.toString();
}
