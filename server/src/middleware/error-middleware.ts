import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError, getPrismaErrorCode } from '../lib/errors.js';
import { flattenZodErrors } from '../lib/validation.js';

function isMalformedJsonError(err: unknown): boolean {
  return (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as { status: unknown }).status === 400 &&
    'body' in err
  );
}

function isPayloadTooLargeError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const record = err as { type?: unknown; name?: unknown; status?: unknown; statusCode?: unknown };
  return (
    record.type === 'entity.too.large' ||
    record.name === 'PayloadTooLargeError' ||
    record.status === 413 ||
    record.statusCode === 413
  );
}

function serializeSafeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) {
    return { value: String(err) };
  }
  return {
    name: err.name,
    message: err.message,
    stack: err.stack,
    ...('code' in err && err.code !== undefined ? { code: err.code } : {}),
    ...('status' in err && err.status !== undefined ? { status: err.status } : {}),
    ...('statusCode' in err && err.statusCode !== undefined ? { statusCode: err.statusCode } : {}),
    ...('type' in err && err.type !== undefined ? { type: err.type } : {}),
  };
}

/**
 * Centralized Express 5 error-handling middleware.
 * Maps typed `AppError`, `ZodError`, malformed JSON `SyntaxError`,
 * `PayloadTooLargeError`, and Prisma errors (`P2025`/`P2002`/`P2003`) to
 * consistent JSON payloads while keeping structured safe logging for 5xx errors.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    if (err.headers) {
      for (const [key, value] of Object.entries(err.headers)) {
        res.set(key, value);
      }
    }
    if (err.statusCode >= 500) {
      console.error(
        JSON.stringify({ level: 'error', message: err.message, err: serializeSafeError(err) }),
      );
    }
    res.status(err.statusCode).json({
      error: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
      ...(err.extra ?? {}),
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation failed',
      details: flattenZodErrors(err),
    });
    return;
  }

  if (isMalformedJsonError(err)) {
    res.status(400).json({ error: 'Invalid JSON payload' });
    return;
  }

  if (isPayloadTooLargeError(err)) {
    res.status(413).json({ error: 'Payload too large' });
    return;
  }

  const prismaCode = getPrismaErrorCode(err);
  if (prismaCode === 'P2025') {
    res.status(404).json({ error: 'Record not found' });
    return;
  }
  if (prismaCode === 'P2002') {
    res.status(409).json({ error: 'Resource already exists' });
    return;
  }
  if (prismaCode === 'P2003') {
    res.status(400).json({ error: 'Invalid reference' });
    return;
  }

  const message = err instanceof Error ? err.message : 'Internal server error';
  console.error(
    JSON.stringify({ level: 'error', message, err: serializeSafeError(err) }),
  );
  res.status(500).json({ error: 'Internal server error' });
}
