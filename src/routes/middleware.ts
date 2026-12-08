import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { env } from '../config/env.js';

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}

export function parsePositiveIntParam(raw: string | string[] | undefined, name: string): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    const err = new Error(`Invalid ${name}: must be a positive integer`) as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }
  return num;
}

export function requireAdminKey(req: Request, res: Response, next: NextFunction): void {
  const expected = env.API_ADMIN_KEY.trim();
  if (!expected) {
    next();
    return;
  }

  const provided = req.header('x-admin-key') ?? '';
  const expectedBuf = Buffer.from(expected);
  const providedBuf = Buffer.from(provided);

  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    res.status(401).json({ error: 'Unauthorized: invalid or missing x-admin-key' });
    return;
  }

  next();
}
