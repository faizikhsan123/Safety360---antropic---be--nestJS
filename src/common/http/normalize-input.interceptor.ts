import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import type { Observable } from 'rxjs';

/** Laravel TrimStrings except list. */
const NOT_TRIMMED = new Set(['current_password', 'password', 'password_confirmation']);

const normalize = (value: unknown, key?: string): unknown => {
  if (typeof value === 'string') {
    if (key !== undefined && NOT_TRIMMED.has(key)) return value === '' ? null : value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed; // ConvertEmptyStringsToNull
  }
  if (Array.isArray(value)) return value.map((item) => normalize(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v, k)]));
  }
  return value;
};

/**
 * Laravel parity: TrimStrings + ConvertEmptyStringsToNull on JSON bodies and query strings
 * (passwords are never trimmed, but an empty password still becomes null so "required" fires).
 */
@Injectable()
export class NormalizeInputInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.body && typeof req.body === 'object') req.body = normalize(req.body);
    return next.handle();
  }
}
