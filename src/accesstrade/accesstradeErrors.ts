export class AccesstradeApiError extends Error {
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly responseBody?: unknown;

  constructor(
    message: string,
    options: {
      statusCode: number;
      retryable: boolean;
      retryAfterMs?: number;
      responseBody?: unknown;
    }
  ) {
    super(message);
    this.name = 'AccesstradeApiError';
    this.statusCode = options.statusCode;
    this.retryable = options.retryable;
    this.retryAfterMs = options.retryAfterMs;
    this.responseBody = options.responseBody;
  }
}

export function isUnrecoverableAccesstradeError(err: unknown): boolean {
  if (err instanceof AccesstradeApiError) {
    return !err.retryable;
  }
  return false;
}
