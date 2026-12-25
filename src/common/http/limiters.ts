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
 *   create          POST that creates rows / uploads files, per user AND route   30 / min  (THROTTLE_CREATE_PER_MINUTE)
 *   uploads         Tech Docs uploads (M10), per signed-in user                  10 / min  (THROTTLE_UPLOAD_PER_MINUTE)
 *   exports         GET /exports/:entity, per signed-in user (M10b)               5 / min   (THROTTLE_EXPORT_PER_MINUTE)
 *   heavy-read     analytics / statistics / dashboard reads, per user AND route  60 / min  (THROTTLE_HEAVY_PER_MINUTE)
 *   file            GET attachment file stream, per user; REPLACES `api`        300 / min  (Laravel `throttle:300,1` on the web group)
 * Counters are in memory (single API process, like M0); a second instance needs a shared store (see docs/PARITY.md).
 */
export type LimiterName = 'login' | 'password-reset' | 'account-update' | 'create' | 'uploads' | 'file' | 'heavy-read' | 'exports';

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
  createPerMinute?: number;
  uploadPerMinute?: number;
  filePerMinute?: number;
  heavyPerMinute?: number;
  exportPerMinute?: number;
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
      // the file stream has its own (looser) bucket, like Laravel's web-group route
      skipIf: (ctx) => reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets(ctx)) === true || usesLimiter(ctx, 'file'),
    },
    named('login', env.loginPerIpPerMinute),
    named('password-reset', env.passwordResetPerMinute),
    named('account-update', env.accountUpdatesPerMinute),
    // Laravel keys `create` by user + route uri; Nest's route path is the same granularity.
    {
      ...named('create', env.createPerMinute ?? 30),
      generateKey: (ctx: ExecutionContext, trackerString: string, name: string) =>
        `${name}|${trackerString}|${ctx.switchToHttp().getRequest<{ route?: { path?: string } }>().route?.path ?? ''}`,
    },
    // Laravel keys `heavy-read` by user + route uri as well.
    {
      ...named('heavy-read', env.heavyPerMinute ?? 60),
      generateKey: (ctx: ExecutionContext, trackerString: string, name: string) =>
        `${name}|${trackerString}|${ctx.switchToHttp().getRequest<{ route?: { path?: string } }>().route?.path ?? ''}`,
    },
    named('uploads', env.uploadPerMinute ?? 10),
    named('exports', env.exportPerMinute ?? 5), // Laravel `exports`: per signed-in user
    named('file', env.filePerMinute ?? 300),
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
