import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

const PURGE_EVERY_MS = 10 * 60 * 1000;

/**
 * Postgres-backed equivalent of Laravel's RateLimiter facade (hit / attempts / availableIn / clear), table nest_rate_limits.
 * Semantics copied from Laravel: the decay window starts at the FIRST hit and is not extended by later hits.
 *
 * Expired rows are ignored and overwritten on the next hit; a purge also deletes them at boot and every 10 minutes
 * (uses the expires_at index), so abandoned keys (one-off emails / IPs) cannot pile up.
 * Counters are per row, so this works with several API instances (unlike an in-memory Map).
 */
@Injectable()
export class RateLimiterService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RateLimiterService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    void this.purgeExpired();
    this.timer = setInterval(() => void this.purgeExpired(), PURGE_EVERY_MS);
    this.timer.unref(); // never keeps the process (or a test run) alive
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Deletes expired counters / locks. Returns how many rows went; errors are logged, never thrown (housekeeping only). */
  async purgeExpired(): Promise<number> {
    try {
      return await this.prisma.$executeRaw`DELETE FROM nest_rate_limits WHERE "expires_at" <= now()`;
    } catch (error) {
      this.logger.warn(`Rate-limit purge failed: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
  }

  /** Adds one hit. If the key is missing or expired a new window of `decaySeconds` starts. Returns the hit count. */
  async hit(key: string, decaySeconds: number): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ hits: number }[]>`
      INSERT INTO nest_rate_limits ("key", "hits", "expires_at")
      VALUES (${key}, 1, now() + make_interval(secs => ${decaySeconds}))
      ON CONFLICT ("key") DO UPDATE SET
        "hits" = CASE WHEN nest_rate_limits."expires_at" <= now() THEN 1 ELSE nest_rate_limits."hits" + 1 END,
        "expires_at" = CASE WHEN nest_rate_limits."expires_at" <= now()
                            THEN now() + make_interval(secs => ${decaySeconds})
                            ELSE nest_rate_limits."expires_at" END
      RETURNING "hits"`;
    return rows[0]?.hits ?? 1;
  }

  /** Gives one hit back (reserve-then-refund counting). Never goes below 0 and only touches a live window. */
  async refund(key: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE nest_rate_limits SET "hits" = GREATEST("hits" - 1, 0) WHERE "key" = ${key} AND "expires_at" > now()`;
  }

  async attempts(key: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ hits: number }[]>`
      SELECT "hits" FROM nest_rate_limits WHERE "key" = ${key} AND "expires_at" > now()`;
    return rows[0]?.hits ?? 0;
  }

  /** Seconds until the key expires (0 when it is not set). */
  async availableIn(key: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ seconds: number }[]>`
      SELECT CEIL(EXTRACT(EPOCH FROM ("expires_at" - now())))::int AS seconds
      FROM nest_rate_limits WHERE "key" = ${key} AND "expires_at" > now()`;
    return Math.max(0, rows[0]?.seconds ?? 0);
  }

  async tooManyAttempts(key: string, max: number): Promise<boolean> {
    return (await this.attempts(key)) >= max;
  }

  async clear(key: string): Promise<void> {
    await this.prisma.$executeRaw`DELETE FROM nest_rate_limits WHERE "key" = ${key}`;
  }
}
