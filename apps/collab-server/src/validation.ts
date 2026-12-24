import { z, type ZodType } from 'zod';
import { AppError } from './errors.js';

export const operationIdSchema = z.string().min(1).max(160);
export const stableIdSchema = z.string().min(1).max(160);
export const workspaceIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Invalid calendar date.');

function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function preservedText(maxCodePoints: number, allowEmpty = false) {
  return z.string()
    .refine((value) => !value.includes('\u0000'), 'NUL is not allowed.')
    .refine((value) => codePointLength(value) <= maxCodePoints, 'TEXT_TOO_LONG')
    .refine((value) => allowEmpty || value.trim().length > 0, 'Must not be blank.');
}

export const writeRequestFields = {
  operationId: operationIdSchema,
  epoch: z.number().int().nonnegative(),
  authzVersion: z.number().int().nonnegative()
};

export function parseWith<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    if (result.error.issues.some((issue) => issue.message === 'TEXT_TOO_LONG')) {
      throw new AppError(413, 'BODY_TOO_LARGE', 'A text field exceeds its Unicode code-point limit.');
    }
    throw new AppError(400, 'VALIDATION_ERROR', 'Request validation failed.', {
      issues: result.error.issues.map((issue) => ({
        path: issue.path,
        code: issue.code,
        message: issue.message
      }))
    });
  }
  return result.data;
}

export function requiredIdempotencyKey(value: string | string[] | undefined, operationId: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key is required for writes.');
  }
  if (value !== operationId) {
    throw new AppError(400, 'IDEMPOTENCY_OPERATION_MISMATCH', 'Idempotency-Key must equal body operationId.');
  }
  return value;
}

export function positiveIntegerString(value: string, field: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a positive integer.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new AppError(400, 'VALIDATION_ERROR', `${field} is too large.`);
  return parsed;
}
