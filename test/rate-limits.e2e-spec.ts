import { RateLimiterService } from '../src/auth/facade/rate-limiter.service';
import { createTestApp, resetAuthState, type TestContext } from './helpers/app';

describe('nest_rate_limits housekeeping', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await ctx.app.close();
  });

  it('purgeExpired deletes only expired counters and locks', async () => {
    await resetAuthState(ctx.prisma);
    const limiter = ctx.app.get(RateLimiterService);
    await limiter.hit('live|1', 60);
    await limiter.hit('old|1', 60);
    await limiter.hit('old|2', 60);
    await ctx.prisma.$executeRaw`UPDATE nest_rate_limits SET "expires_at" = now() - interval '1 minute' WHERE "key" LIKE 'old|%'`;

    expect(await limiter.purgeExpired()).toBe(2);
    expect((await ctx.prisma.nest_rate_limits.findMany()).map((r) => r.key)).toEqual(['live|1']);
    expect(await limiter.purgeExpired()).toBe(0);
  });

  it('keeps Laravel RateLimiter semantics: the window starts at the first hit; an expired key restarts', async () => {
    await resetAuthState(ctx.prisma);
    const limiter = ctx.app.get(RateLimiterService);
    expect(await limiter.hit('k', 60)).toBe(1);
    expect(await limiter.hit('k', 60)).toBe(2);
    expect(await limiter.availableIn('k')).toBeGreaterThan(55);
    await ctx.prisma.$executeRaw`UPDATE nest_rate_limits SET "expires_at" = now() - interval '1 second'`;
    expect(await limiter.attempts('k')).toBe(0);
    expect(await limiter.hit('k', 60)).toBe(1);
    await limiter.clear('k');
    expect(await limiter.tooManyAttempts('k', 1)).toBe(false);
  });
});
