import { ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerGuard, type ThrottlerLimitDetail, type ThrottlerOptions } from '@nestjs/throttler';
import { IS_PUBLIC } from './public.decorator';
import type { AuthedRequest } from '../../auth/session.guard';

/**
 * Laravel RateLimiter::for(...) buckets (AppServiceProvider). Buckets are shared by every route that names them, so the
 * budget of `account-update` covers PUT /me and PUT /me/password together, like Laravel's named limiters.
 *   api             every authenticated route, per signed-in user               120 / min  (THROTTLE_API_PER_MINUTE)
 *   login           POST /login, per IP                                          30 / min
 *   password-reset  POST /forgot-password and POST /reset-password, per IP        6 / min
 *   account-update  PUT /me and PUT /me/password, per signed-in user              6 / min
 * Counters are in memory (single API process, like M0); a second instance needs a shared store (see docs/PARITY.md).
 */
export type LimiterName = 'login' | 'password-reset' | 'account-update';

export const LIMITERS_KEY = 'limiters';
/** Opt a handler in to one of the named buckets (`api` is automatic for every non-public route). */
export const Limiter = (...names: LimiterName[]) => SetMetadata(LIMITERS_KEY, names);

const reflector = new Reflector();
const targets = (ctx: ExecutionContext) => [ctx.getHandler(), ctx.getClass()];
const usesLimiter = (ctx: ExecutionContext, name: LimiterName) =>
  (reflector.getAllAndOverride<LimiterName[] | undefined>(LIMITERS_KEY, targets(ctx)) ?? []).includes(name);

/** Per signed-in user, per IP when there is no session (Laravel `$request->user()?->id ?? $request->ip()`). */
const tracker = (req: Record<string, unknown>): string => {
  const user = (req as unknown as AuthedRequest).authUser;
  return user ? `user:${user.id}` : `ip:${(req as { ip?: string }).ip ?? 'unknown'}`;
};
const generateKey = (_ctx: ExecutionContext, trackerString: string, name: string): string => `${name}|${trackerString}`;

export function buildThrottlers(env: {
  apiPerMinute: number;
  loginPerIpPerMinute: number;
  accountUpdatesPerMinute: number;
  passwordResetPerMinute: number;
}): ThrottlerOptions[] {
  const named = (name: LimiterName, limit: number): ThrottlerOptions => ({
    name,
    ttl: 60_000,
    limit,
    getTracker: tracker,
    generateKey,
    skipIf: (ctx) => !usesLimiter(ctx, name),
  });
  return [
    {
      name: 'default', // = Laravel `throttle:api`
      ttl: 60_000,
      limit: env.apiPerMinute,
      getTracker: tracker,
      generateKey,
      skipIf: (ctx) => reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets(ctx)) === true,
    },
    named('login', env.loginPerIpPerMinute),
    named('password-reset', env.passwordResetPerMinute),
    named('account-update', env.accountUpdatesPerMinute),
  ];
}

/** ThrottlerGuard that also sends Laravel's plain `Retry-After` header (the stock one suffixes it with the limiter name). */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override async throwThrottlingException(context: ExecutionContext, detail: ThrottlerLimitDetail): Promise<void> {
    const seconds = Math.max(1, Math.ceil(detail.timeToBlockExpire || detail.timeToExpire));
    const { res } = this.getRequestResponse(context) as unknown as { res: { header(name: string, value: string): void } };
    res.header('Retry-After', String(seconds));
    return super.throwThrottlingException(context, detail);
  }
}
