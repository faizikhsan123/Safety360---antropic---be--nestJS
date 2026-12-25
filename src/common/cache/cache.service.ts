import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ClockService } from '../clock/clock.service';
import { PrismaService } from '../../prisma/prisma.service';

/** Largest value of the `cache.expiration` integer column (year 2038): what "forever" means here. */
const FOREVER = 2_147_483_647;
/** Every Nest key starts with this, so Laravel's own rows in the shared `cache` table (PHP-serialised values) are never read or overwritten. */
const PREFIX = 'nest:';
const SWEEP_EVERY_MS = 10 * 60_000;

/**
 * The Laravel `Cache` facade on the Postgres `cache` table (the `database` store; no Redis in v1): `get`, `put`, `forever`,
 * `remember`. Values are JSON. Expiry uses the ClockService, so a test can move time. Keys must be built by the caller from
 * everything that changes the value (revision, user, area ids ...): this class does not know about users.
 */
@Injectable()
export class CacheService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private now(): number {
    return Math.floor(this.clock.now().getTime() / 1000);
  }

  async get<T>(key: string): Promise<T | undefined> {
    const rows = await this.prisma.$queryRaw<{ value: string }[]>`
      SELECT "value" FROM "cache" WHERE "key" = ${PREFIX + key} AND "expiration" > ${this.now()}`;
    if (rows.length === 0) return undefined;
    try {
      return JSON.parse(rows[0].value) as T;
    } catch {
      return undefined; // a corrupt row is a miss
    }
  }

  async put(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.store(key, value, Math.min(this.now() + Math.max(Math.floor(ttlSeconds), 1), FOREVER));
  }

  async forever(key: string, value: unknown): Promise<void> {
    await this.store(key, value, FOREVER);
  }

  /** Cached value, or the callback's result stored for `ttlSeconds` (Laravel `Cache::remember`; no lock, like Laravel's database store). */
  async remember<T>(key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<T> {
    const hit = await this.get<T>(key);
    if (hit !== undefined) return hit;
    const value = await compute();
    await this.put(key, value, ttlSeconds);
    return value;
  }

  async forget(key: string): Promise<void> {
    await this.prisma.$executeRaw`DELETE FROM "cache" WHERE "key" = ${PREFIX + key}`;
  }

  private async store(key: string, value: unknown, expiration: number): Promise<void> {
    const json = JSON.stringify(value);
    await this.prisma.$executeRaw`
      INSERT INTO "cache" ("key", "value", "expiration") VALUES (${PREFIX + key}, ${json}, ${expiration})
      ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "expiration" = EXCLUDED."expiration"`;
  }

  /** Removes expired Nest rows (Laravel's own rows are left to Laravel). */
  async sweep(): Promise<void> {
    await this.prisma.$executeRaw`DELETE FROM "cache" WHERE "key" LIKE ${PREFIX + '%'} AND "expiration" <= ${this.now()}`;
  }
}
