/**
 * Base application error hierarchy for Express 5 centralized error handling.
 * Subclasses carry HTTP status codes, optional structured validation details,
 * optional response headers, and optional extra JSON fields (e.g. `activeRunId`).
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly details?: unknown;
  readonly headers?: Record<string, string>;
  readonly extra?: Record<string, unknown>;

  constructor(
    statusCode: number,
    message: string,
    options: {
      name?: string;
      details?: unknown;
      headers?: Record<string, string>;
      extra?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
    this.name = options.name ?? new.target.name;
    this.statusCode = statusCode;
    if (options.details !== undefined) {
      this.details = options.details;
    }
    if (options.headers !== undefined) {
      this.headers = options.headers;
    }
    if (options.extra !== undefined) {
      this.extra = options.extra;
    }
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', details?: unknown) {
    super(400, message, details !== undefined ? { details } : {});
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Permission denied') {
    super(403, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(404, message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflict', extra?: Record<string, unknown>) {
    super(409, message, extra !== undefined ? { extra } : {});
  }
}

export class UnprocessableEntityError extends AppError {
  constructor(message = 'Unprocessable entity', details?: unknown) {
    super(422, message, details !== undefined ? { details } : {});
  }
}

export class TooManyRequestsError extends AppError {
  constructor(message = 'Too many requests', retryAfterSeconds?: number) {
    super(
      429,
      message,
      retryAfterSeconds !== undefined
        ? { headers: { 'Retry-After': String(retryAfterSeconds) } }
        : {},
    );
  }
}

export class BadGatewayError extends AppError {
  constructor(message = 'Upstream service error') {
    super(502, message);
  }
}

/** Extracts a Prisma error code (e.g. "P2025", "P2002", "P2003") if present. */
export function getPrismaErrorCode(err: unknown): string | null {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return null;
  }
  const code = (err as { code: unknown }).code;
  return typeof code === 'string' && /^P\d{4}$/.test(code) ? code : null;
}

export function isPrismaErrorCode(err: unknown, code: string): boolean {
  return getPrismaErrorCode(err) === code;
}
