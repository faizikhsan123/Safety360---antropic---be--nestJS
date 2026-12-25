import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request, Response } from 'express';
import { IS_PUBLIC } from '../common/http/public.decorator';
import type { Auth } from './auth';

export interface SessionUser {
  id: number;
  name: string;
  email: string;
  role: string | null | undefined;
  isActive: boolean;
  /** auth_session.id of the request's own session (kept when other sessions are revoked). */
  sessionId: number;
}

export type AuthedRequest = Request & { authUser?: SessionUser };

/**
 * Global guard #1: every route needs a valid session unless @Public() (Laravel `auth:sanctum`), 401 `Unauthenticated.`.
 * Loads the user fresh from the database on every request (no cookie cache), so role / active changes apply at once.
 * The sliding-session cookie refresh is forwarded to the browser. The "active" check is the next guard.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService<Auth>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<AuthedRequest>();
    const res = http.getResponse<Response>();

    const result = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers), returnHeaders: true });
    const session = result.response;
    if (!session?.user) throw new UnauthorizedException();

    const user = session.user as typeof session.user & { isActive?: boolean };
    for (const cookie of result.headers.getSetCookie()) res.append('Set-Cookie', cookie);
    req.authUser = {
      id: Number(user.id),
      name: user.name,
      email: user.email,
      role: user.role,
      isActive: user.isActive !== false,
      sessionId: Number(session.session.id),
    };
    return true;
  }
}
