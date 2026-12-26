import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { summarize } from '../validation/validation-factory';
import { allowedMethods } from '../http/allowed-methods';
import { uniqueViolationErrors } from './unique-violation';

/**
 * What a 5xx may write to the log. Prisma / pg messages quote the submitted values ("Unique constraint failed ... (value)",
 * the failing query with its arguments), so those are reduced to the error class, the code and the constraint, never the data.
 */
export const logLine = (err: Error): { text: string; stack?: string } => {
  const e = err as Error & { code?: unknown; clientVersion?: unknown; detail?: unknown; severity?: unknown };
  const driver = e.clientVersion !== undefined || err.name.startsWith('PrismaClient') || e.detail !== undefined || e.severity !== undefined;
  if (!driver) return { text: err.message, stack: err.stack };
  const code = typeof e.code === 'string' ? ` ${e.code}` : '';
  return { text: `${err.name}${code} (database error details withheld from the log)` };
};

/** Laravel's JSON error bodies. Everything the SPA sees goes through here. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const { status, body, allow } = this.render(exception, req);
    if (allow) res.setHeader('Allow', allow);
    if (status >= 500) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      const line = logLine(err);
      this.logger.error(`${req.method} ${req.path}: ${line.text}`, line.stack);
    }
    if (status === 429 && typeof body.retry_after === 'number') res.setHeader('Retry-After', String(body.retry_after));
    else if (status === 429 && typeof body.message === 'string' && body.message.includes('Idempotency-Key'))
      res.setHeader('Retry-After', '2');
    res.status(status).json(body);
  }

  private render(exception: unknown, req: Request): { status: number; body: Record<string, unknown>; allow?: string } {
    if (exception instanceof ThrottlerException) {
      return { status: 429, body: { message: 'Too Many Attempts.' } };
    }
    const unique = uniqueViolationErrors(exception);
    if (unique) return { status: 422, body: { message: summarize(unique), errors: unique } }; // P2002 / pg 23505
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();
      const payload = typeof response === 'object' ? (response as Record<string, unknown>) : { message: response };
      switch (status) {
        case 401:
          return { status, body: { message: 'Unauthenticated.' } };
        case 403:
          return { status, body: { message: this.unauthorizedText(payload.message) } };
        case 404: {
          const generic = typeof payload.message === 'string' && payload.message.startsWith('Cannot ');
          if (generic) {
            // Laravel answers 405 + Allow when the path exists for other methods only
            const allowed = allowedMethods(req);
            if (allowed.length > 0 && !allowed.includes(req.method.toUpperCase())) {
              const list = allowed.join(', ');
              const path = req.path.replace(/^\//, '');
              return {
                status: 405,
                allow: list,
                body: { message: `The ${req.method.toUpperCase()} method is not supported for route ${path}. Supported methods: ${list}.` },
              };
            }
          }
          const message =
            generic || !this.text(payload.message)
              ? `The route ${req.path.replace(/^\//, '')} could not be found.`
              : (payload.message as string);
          return { status, body: { message } };
        }
        case 419:
          return { status, body: { message: this.text(payload.message) ?? 'CSRF token mismatch.' } };
        case 422:
        case 429:
          return { status, body: payload }; // already Laravel-shaped (validation errors, lockout with retry_after)
        case 409:
          // a conflict may carry a machine code the SPA branches on (PPE Out: `possible_duplicate`)
          return {
            status,
            body: {
              message: this.text(payload.message) ?? exception.message,
              ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
            },
          };
        default:
          return { status, body: { message: this.text(payload.message) ?? exception.message } };
      }
    }
    if (this.isBodyParserError(exception)) {
      if (String((exception as { type: unknown }).type) === 'entity.too.large')
        return { status: 413, body: { message: 'Payload Too Large.' } };
      return { status: 400, body: { message: 'Malformed request body.' } };
    }
    return { status: 500, body: { message: 'Server Error' } };
  }

  /** Nest's default 403 text is "Forbidden"; Laravel's is "This action is unauthorized." (custom messages pass through). */
  private unauthorizedText(value: unknown): string {
    const text = this.text(value);
    return text === undefined || text === 'Forbidden' ? 'This action is unauthorized.' : text;
  }

  private text(value: unknown): string | undefined {
    if (typeof value === 'string' && value !== '') return value;
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
    return undefined;
  }

  private isBodyParserError(exception: unknown): boolean {
    return typeof exception === 'object' && exception !== null && 'type' in exception && String(exception.type).startsWith('entity.');
  }
}
