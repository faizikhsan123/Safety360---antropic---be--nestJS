import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import type { Response } from 'express';
import { IS_PUBLIC } from '../common/http/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import type { Auth } from './auth';
import { LOGIN_LIMITS } from './facade/login-throttle';
import type { AuthedRequest } from './session.guard';

/**
 * Laravel EnsureUserIsActive, global guard #2. A deactivated account loses access on its next request even with a
 * session that is still open: 401 `Unauthenticated.`, the browser's session is ended, and (defence in depth, the
 * deactivation itself already did it) every other session of the account is revoked too.
 */
@Injectable()
export class EnsureUserIsActiveGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService<Auth>,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<AuthedRequest>();
    const user = req.authUser;
    if (!user) throw new UnauthorizedException(); // SessionGuard always runs first; fail closed
    if (user.isActive) return true;

    try {
      const result = await this.auth.api.signOut({ headers: fromNodeHeaders(req.headers), returnHeaders: true });
      for (const cookie of result.headers.getSetCookie()) http.getResponse<Response>().append('Set-Cookie', cookie);
    } catch {
      /* the session may already be gone */
    }
    http.getResponse<Response>().clearCookie(LOGIN_LIMITS.deviceCookie, { path: '/' });
    await this.prisma.auth_session.deleteMany({ where: { userId: user.id } });
    throw new UnauthorizedException();
  }
}
