import type { NextFunction, Request, RequestHandler, Response } from 'express';

export class HttpError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const forbidden = (msg = 'You do not have permission to perform this action') => new HttpError(403, msg);
export const notFound = (msg = 'Record not found') => new HttpError(404, msg);

/** Wrap async route handlers so rejected promises reach the error middleware. */
export function ah(fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown): RequestHandler {
  return (req, res, next) => {
    try {
      const p = fn(req, res, next);
      if (p && typeof (p as Promise<unknown>).catch === 'function') (p as Promise<unknown>).catch(next);
    } catch (err) {
      next(err);
    }
  };
}

export interface Paging {
  page: number;
  pageSize: number;
  offset: number;
  limit: number;
}

export function paging(req: Request, defaultPageSize = 25, maxPageSize = 500): Paging {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(maxPageSize, Math.max(1, Number(req.query.pageSize) || defaultPageSize));
  return { page, pageSize, offset: (page - 1) * pageSize, limit: pageSize };
}

export function str(v: unknown, max = 500): string {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, max);
}

export function optStr(v: unknown, max = 500): string | null {
  const s = str(v, max);
  return s === '' ? null : s;
}

export function num(v: unknown, fallback: number | null = null): number | null {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function int(v: unknown, fallback = 0): number {
  return Math.trunc(num(v, fallback) ?? fallback);
}

export function bool(v: unknown, fallback = false): boolean {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  return ['1', 'true', 'yes', 'y', 'on'].includes(String(v).toLowerCase());
}

export function requireFields(body: Record<string, unknown>, fields: string[]) {
  const missing = fields.filter((f) => body[f] === undefined || body[f] === null || String(body[f]).trim() === '');
  if (missing.length) throw badRequest(`Missing required field(s): ${missing.join(', ')}`);
}

export function downloadHeaders(res: Response, fileName: string, contentType: string) {
  const safe = fileName.replace(/[^\w.\-() ]+/g, '_');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.setHeader('Cache-Control', 'no-store');
}
