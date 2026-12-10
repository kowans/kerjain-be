import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { ApiError } from './errors';

/** Bungkus handler async supaya error diteruskan ke error handler Express 4. */
export const ah = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res, next).catch(next); };

/** Validasi body dengan zod; error jadi VALIDATION_FAILED dengan details.fields. */
export function parseBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const issue of r.error.issues) fields[issue.path.join('.') || '_'] = issue.message;
    throw new ApiError('VALIDATION_FAILED', 'Ada isian yang belum benar.', { fields });
  }
  return r.data;
}

/** Hari ini dan Senin minggu ini dalam WIB, sebagai teks SQL siap pakai. */
export const SQL_TODAY_WIB = "(now() AT TIME ZONE 'Asia/Jakarta')::date";
export const SQL_WEEK_START = "(date_trunc('week', now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta')";
