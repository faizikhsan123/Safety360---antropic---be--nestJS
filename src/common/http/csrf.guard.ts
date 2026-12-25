import { CanActivate, ExecutionContext, HttpException, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { APP_ENV } from '../../config/tokens';
import type { AppEnv } from '../../config/env';
import { CSRF_MISMATCH_MESSAGE, XSRF_COOKIE, XSRF_HEADER, csrfTokenMatches } from './csrf';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Laravel ValidateCsrfToken equivalent: every non-GET request must echo the XSRF-TOKEN cookie in X-XSRF-TOKEN, else 419. */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;
    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    if (csrfTokenMatches(cookies[XSRF_COOKIE], req.headers[XSRF_HEADER], this.env.authSecret)) return true;
    throw new HttpException({ message: CSRF_MISMATCH_MESSAGE }, 419);
  }
}
