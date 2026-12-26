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

/** One throttle counter of a sign-in attempt: `used` is the count right after this attempt reserved its hit. */
interface Counter {
  key: string;
  lock: string;
  max: number;
  window: number;
  lockSeconds: number;
  used: number;
}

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
      select: { id: true, passwordChangedAt: true },
    });
    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    const knownDevice = user !== null && isKnownDevice(cookies[LOGIN_LIMITS.deviceCookie], user, this.env.authSecret);

    const key = ipKey(email, req.ip);
    const lockKey = `${key}|lock`;
    const acctKey = accountKey(user?.id ?? null, email);
    const acctLockKey = `${acctKey}|lock`;

    for (const lock of knownDevice ? [lockKey] : [lockKey, acctLockKey]) {
      if (await this.limiter.tooManyAttempts(lock, 1)) await this.lockedOut(lock);
    }

    // Reserve-then-refund: every attempt takes its slot on the counters BEFORE the (slow) password check, so a parallel burst
    // cannot all pass a check-then-act gap; at most `max` checks ever run per window. Counters: account (skipped for a known
    // device), then email + IP.
    const counters: Counter[] = [
      ...(knownDevice
        ? []
        : [
            {
              key: acctKey,
              lock: acctLockKey,
              max: LOGIN_LIMITS.accountMaxAttempts,
              window: LOGIN_LIMITS.accountWindowSeconds,
              lockSeconds: LOGIN_LIMITS.accountLockSeconds,
              used: 0,
            },
          ]),
      {
        key,
        lock: lockKey,
        max: LOGIN_LIMITS.maxAttempts,
        window: LOGIN_LIMITS.decaySeconds,
        lockSeconds: LOGIN_LIMITS.decaySeconds,
        used: 0,
      },
    ];
    const reserved: Counter[] = [];
    for (const counter of counters) {
      counter.used = await this.limiter.hit(counter.key, counter.window);
      reserved.push(counter);
      if (counter.used > counter.max) {
        // the budget was spent by attempts still in flight: no password check for this one
        await this.refundAll(reserved.filter((c) => c !== counter));
        await this.limiter.hit(counter.lock, counter.lockSeconds);
        await this.lockedOut(counter.lock);
      }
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
      if (!this.isCredentialError(error)) {
        await this.refundAll(reserved); // deactivated account / internal error: not a failed guess
        if (this.isDeactivated(error)) {
          res.clearCookie(LOGIN_LIMITS.deviceCookie, this.deviceCookieOptions()); // a deactivated account's device cookie is dead weight
          throw validationException({ email: [DEACTIVATED] });
        }
        throw error;
      }
      // a real failed guess: the reserved hit stays; a counter that just reached its budget turns into a lock
      const locked: string[] = [];
      for (const counter of reserved) {
        if (counter.used >= counter.max) {
          await this.limiter.clear(counter.key);
          await this.limiter.hit(counter.lock, counter.lockSeconds);
          locked.push(counter.lock);
        }
      }
      if (locked.length > 0) await this.lockedOut(locked[0]);
      throw validationException({ email: [WRONG_CREDENTIALS] });
    }

    await this.limiter.clear(key);
    await this.limiter.clear(acctKey);

    const authedId = user?.id;
    if (authedId === undefined) throw new HttpException({ message: WRONG_CREDENTIALS }, 500); // unreachable: sign-in succeeded
    // whole seconds, like Laravel's timestamp(0) column
    await this.prisma.auth_user.update({ where: { id: authedId }, data: { lastLoginAt: new Date(Math.floor(Date.now() / 1000) * 1000) } });

    for (const cookie of setCookies) res.append('Set-Cookie', cookie);
    res.cookie(
      LOGIN_LIMITS.deviceCookie,
      deviceToken({ id: authedId, passwordChangedAt: user?.passwordChangedAt ?? null }, this.env.authSecret),
      {
        ...this.deviceCookieOptions(),
        maxAge: LOGIN_LIMITS.deviceCookieDays * 24 * 60 * 60 * 1000,
      },
    );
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

  private async refundAll(counters: Counter[]): Promise<void> {
    for (const counter of counters) await this.limiter.refund(counter.key);
  }

  private async lockedOut(lockKey: string): Promise<never> {
    const seconds = Math.max(1, await this.limiter.availableIn(lockKey));
    // The Retry-After header is added by AllExceptionsFilter from retry_after.
    throw new HttpException({ message: `Too many failed attempts. Try again in ${seconds} seconds.`, retry_after: seconds }, 429);
  }

  private deviceCookieOptions() {
    return { httpOnly: true, sameSite: 'lax', secure: this.env.cookieSecure, path: '/' } as const;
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
