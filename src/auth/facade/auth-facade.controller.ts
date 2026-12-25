import { Body, Controller, Get, HttpCode, HttpException, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags, ApiNoContentResponse } from '@nestjs/swagger';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request, Response } from 'express';
import { APP_ENV } from '../../config/tokens';
import type { AppEnv } from '../../config/env';
import { Limiter } from '../../common/http/limiters';
import { Public } from '../../common/http/public.decorator';
import { XSRF_COOKIE, issueCsrfToken } from '../../common/http/csrf';
import { validationException } from '../../common/validation/validation-factory';
import { PrismaService } from '../../prisma/prisma.service';
import { ACCOUNT_DEACTIVATED, SESSION_IDLE_SECONDS, type Auth } from '../auth';
import { MeService, type Me } from '../me.service';
import { LoginDto } from './dto';
import { LOGIN_LIMITS, accountKey, deviceToken, ipKey, isKnownDevice } from './login-throttle';
import { RateLimiterService } from './rate-limiter.service';

export const WRONG_CREDENTIALS = 'Incorrect email or password.';
export const DEACTIVATED = 'This account has been deactivated. Contact the Super Admin (Safety Officer).';

/**
 * Laravel-compatible auth routes at the root (same paths as Laravel web.php), on top of Better Auth.
 * Laravel sources: AuthController, LoginRequest::authenticate, LoginThrottle.
 */
@ApiTags('Auth')
@Controller()
export class AuthFacadeController {
  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly auth: AuthService<Auth>,
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiterService,
    private readonly me: MeService,
  ) {}

  /** Sets the readable XSRF-TOKEN cookie. Call before POST /login (and again after a 419). */
  @Public()
  @Get('sanctum/csrf-cookie')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'XSRF-TOKEN cookie set' })
  csrfCookie(@Res({ passthrough: true }) res: Response): void {
    this.setXsrfCookie(res);
  }

  /**
   * Sign in.
   *
   * 422 errors.email: "Incorrect email or password." or "This account has been deactivated...".
   * 429 after 5 failures for the same email + IP: { message, retry_after }.
   */
  @Public()
  @Limiter('login')
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in (Laravel-compatible)' })
  @ApiOkResponse({ description: '{ data: Me }' })
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ data: Me }> {
    const email = dto.email;
    const user = await this.prisma.auth_user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' }, deletedAt: null }, // a deleted account does not exist
      select: { id: true },
    });
    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    const knownDevice = user !== null && isKnownDevice(cookies[LOGIN_LIMITS.deviceCookie], user.id, this.env.authSecret);

    const key = ipKey(email, req.ip);
    const lockKey = `${key}|lock`;
    const acctKey = accountKey(user?.id ?? null, email);
    const acctLockKey = `${acctKey}|lock`;

    for (const lock of knownDevice ? [lockKey] : [lockKey, acctLockKey]) {
      if (await this.limiter.tooManyAttempts(lock, 1)) await this.lockedOut(lock);
    }

    let setCookies: string[];
    try {
      const result = await this.auth.api.signInEmail({
        body: { email, password: dto.password },
        headers: fromNodeHeaders(req.headers),
        returnHeaders: true,
      });
      setCookies = result.headers.getSetCookie();
    } catch (error) {
      if (this.isDeactivated(error)) {
        throw validationException({ email: [DEACTIVATED] });
      }
      if (!knownDevice) {
        await this.countFailure(
          acctKey,
          acctLockKey,
          LOGIN_LIMITS.accountMaxAttempts,
          LOGIN_LIMITS.accountWindowSeconds,
          LOGIN_LIMITS.accountLockSeconds,
        );
      }
      await this.countFailure(key, lockKey, LOGIN_LIMITS.maxAttempts, LOGIN_LIMITS.decaySeconds, LOGIN_LIMITS.decaySeconds);
      if (this.isCredentialError(error)) throw validationException({ email: [WRONG_CREDENTIALS] });
      throw error;
    }

    await this.limiter.clear(key);
    await this.limiter.clear(acctKey);

    const authedId = user?.id;
    if (authedId === undefined) throw new HttpException({ message: WRONG_CREDENTIALS }, 500); // unreachable: sign-in succeeded
    await this.prisma.auth_user.update({ where: { id: authedId }, data: { lastLoginAt: new Date() } });

    for (const cookie of setCookies) res.append('Set-Cookie', cookie);
    res.cookie(LOGIN_LIMITS.deviceCookie, deviceToken(authedId, this.env.authSecret), {
      maxAge: LOGIN_LIMITS.deviceCookieDays * 24 * 60 * 60 * 1000,
      httpOnly: true,
      sameSite: 'lax',
      secure: this.env.cookieSecure,
      path: '/',
    });
    this.setXsrfCookie(res); // Laravel regenerates the CSRF token with the session
    return { data: await this.me.build(authedId) };
  }

  /** Sign out (ends the session). Answers 204 even when nobody is signed in. */
  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiNoContentResponse()
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    try {
      const result = await this.auth.api.signOut({ headers: fromNodeHeaders(req.headers), returnHeaders: true });
      for (const cookie of result.headers.getSetCookie()) res.append('Set-Cookie', cookie);
    } catch {
      /* no session: nothing to end */
    }
    this.setXsrfCookie(res);
  }

  /** One failure on a counter; at `max` the counter becomes a lock of `lockSeconds` and the request answers 429. */
  private async countFailure(counter: string, lockKey: string, max: number, windowSeconds: number, lockSeconds: number): Promise<void> {
    await this.limiter.hit(counter, windowSeconds);
    if ((await this.limiter.attempts(counter)) >= max) {
      await this.limiter.clear(counter);
      await this.limiter.hit(lockKey, lockSeconds);
      await this.lockedOut(lockKey);
    }
  }

  private async lockedOut(lockKey: string): Promise<never> {
    const seconds = Math.max(1, await this.limiter.availableIn(lockKey));
    // The Retry-After header is added by AllExceptionsFilter from retry_after.
    throw new HttpException({ message: `Too many failed attempts. Try again in ${seconds} seconds.`, retry_after: seconds }, 429);
  }

  private setXsrfCookie(res: Response): void {
    res.cookie(XSRF_COOKIE, issueCsrfToken(this.env.authSecret), {
      maxAge: SESSION_IDLE_SECONDS * 1000,
      httpOnly: false,
      sameSite: 'lax',
      secure: this.env.cookieSecure,
      path: '/',
    });
  }

  private isDeactivated(error: unknown): boolean {
    const e = error as { message?: string; body?: { code?: string; message?: string } };
    return e?.body?.code === ACCOUNT_DEACTIVATED || e?.body?.message === ACCOUNT_DEACTIVATED || e?.message === ACCOUNT_DEACTIVATED;
  }

  private isCredentialError(error: unknown): boolean {
    const e = error as { status?: string | number; statusCode?: number };
    return e?.status === 'UNAUTHORIZED' || e?.statusCode === 401 || e?.status === 401;
  }
}
