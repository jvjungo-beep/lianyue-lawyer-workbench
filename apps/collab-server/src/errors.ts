import type { FastifyError, FastifyReply } from 'fastify';

export type CollabErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_JSON'
  | 'UNAUTHORIZED'
  | 'TOKEN_EXPIRED'
  | 'FORBIDDEN'
  | 'CASE_SCOPE_VIOLATION'
  | 'NOT_FOUND'
  | 'OPERATION_NOT_VISIBLE'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'IDEMPOTENCY_OPERATION_MISMATCH'
  | 'IDEMPOTENCY_MISMATCH'
  | 'OPERATION_IN_PROGRESS'
  | 'OPERATION_UNKNOWN'
  | 'OPERATION_REJECTED'
  | 'EPOCH_MISMATCH'
  | 'AUTHZ_VERSION_MISMATCH'
  | 'REVISION_CONFLICT'
  | 'STATUS_CONFLICT'
  | 'ALREADY_EXISTS'
  | 'SOURCE_ALREADY_USED'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_STALE'
  | 'CONFIRMATION_CONSUMED'
  | 'DELETED'
  | 'SNAPSHOT_EXPIRED'
  | 'SNAPSHOT_INTEGRITY_ERROR'
  | 'CURSOR_EXPIRED'
  | 'CURSOR_INVALID'
  | 'CURSOR_REQUIRED'
  | 'EXPORT_SCOPE_INVALID'
  | 'BODY_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'DURABILITY_NOT_READY'
  | 'NOT_READY'
  | 'CASE_SHARE_KEY_REQUIRED'
  | 'ACCESS_MODE_CONFLICT'
  | 'CASE_INACTIVE'
  | 'CASE_KEY_MISMATCH'
  | 'CASE_KEY_REVOKED'
  | 'CASE_KEY_VERSION_OUTDATED'
  | 'CLIENT_UPGRADE_REQUIRED'
  | 'FEATURE_DISABLED'
  | 'SESSION_INVALID'
  | 'SCOPE_REQUIRED'
  | 'AUDIT_UNAVAILABLE'
  | 'IDENTITY_UNAVAILABLE'
  | 'DEVICE_REVOKED'
  | 'PROTOCOL_NOT_ENABLED'
  | 'NOT_ACCEPTED'
  | 'INTERNAL_ERROR';

export interface ErrorEnvelope {
  error: {
    code: CollabErrorCode;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: CollabErrorCode,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function sendError(reply: FastifyReply, error: AppError, requestId: string): FastifyReply {
  const body: ErrorEnvelope = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
      requestId
    }
  };
  return reply.code(error.statusCode).send(body);
}

export function normalizeUnknownError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const fastifyError = error as Partial<FastifyError>;
  if (fastifyError.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || fastifyError.statusCode === 413) {
    return new AppError(413, 'BODY_TOO_LARGE', 'Request body exceeds the 10 MiB limit.');
  }
  if (fastifyError.statusCode === 415 || fastifyError.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
    return new AppError(400, 'VALIDATION_ERROR', 'Content-Type must be application/json.');
  }
  if (fastifyError.code === 'FST_ERR_CTP_INVALID_JSON' || fastifyError instanceof SyntaxError) {
    return new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON.');
  }
  const databaseCode = (error as { code?: string }).code;
  if (databaseCode === '23505') {
    return new AppError(409, 'ALREADY_EXISTS', 'A unique identity or source binding already exists.');
  }
  if (databaseCode === '23503' || databaseCode === '23514' || databaseCode === '22P02') {
    return new AppError(400, 'VALIDATION_ERROR', 'A referenced identity or database constraint is invalid.');
  }
  if (typeof fastifyError.statusCode === 'number' && fastifyError.statusCode === 400) {
    return new AppError(400, 'VALIDATION_ERROR', 'Malformed request.');
  }
  return new AppError(500, 'INTERNAL_ERROR', 'The collaboration service could not complete the request.');
}
