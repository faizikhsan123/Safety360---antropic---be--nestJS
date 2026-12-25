import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Request, Response } from 'express';

/** Laravel's JSON error bodies. Everything the SPA sees goes through here. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const { status, body } = this.render(exception, req);
    if (status >= 500) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(`${req.method} ${req.path}: ${err.message}`, err.stack);
    }
    if (status === 429 && typeof body.retry_after === 'number') res.setHeader('Retry-After', String(body.retry_after));
    res.status(status).json(body);
  }

  private render(exception: unknown, req: Request): { status: number; body: Record<string, unknown> } {
    if (exception instanceof ThrottlerException) {
      return { status: 429, body: { message: 'Too Many Attempts.' } };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();
      const payload = typeof response === 'object' ? (response as Record<string, unknown>) : { message: response };
      switch (status) {
        case 401:
          return { status, body: { message: 'Unauthenticated.' } };
        case 403:
          return { status, body: { message: this.text(payload.message) ?? 'This action is unauthorized.' } };
        case 404: {
          const generic = typeof payload.message === 'string' && payload.message.startsWith('Cannot ');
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
        default:
          return { status, body: { message: this.text(payload.message) ?? exception.message } };
      }
    }
    if (this.isBodyParserError(exception)) {
      return { status: 400, body: { message: 'Malformed request body.' } };
    }
    return { status: 500, body: { message: 'Server Error' } };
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
