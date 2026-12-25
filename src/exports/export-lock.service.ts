import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ClockService } from '../common/clock/clock.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Laravel `Cache::lock('export:'.$user->id, 60)->block(0, ...)`: one export at a time per user. The lock is a row of the
 * `cache_locks` table (a Nest-only key prefix; Laravel's own rows are never touched), so a second API process sees it too.
 * It expires on its own (`lock_seconds`) if the process dies mid-export.
 */
@Injectable()
export class ExportLockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  /** The owner token when the lock was free (or expired), null when another export holds it. */
  async acquire(userId: number, seconds: number): Promise<string | null> {
    const key = `nest:export:${userId}`;
    const owner = randomUUID();
    const now = Math.floor(this.clock.now().getTime() / 1000);
    const changed = await this.prisma.$executeRaw`
      INSERT INTO "cache_locks" ("key", "owner", "expiration") VALUES (${key}, ${owner}, ${now + seconds})
      ON CONFLICT ("key") DO UPDATE SET "owner" = EXCLUDED."owner", "expiration" = EXCLUDED."expiration"
      WHERE "cache_locks"."expiration" <= ${now}`;
    return changed === 1 ? owner : null;
  }

  async release(userId: number, owner: string): Promise<void> {
    await this.prisma.$executeRaw`DELETE FROM "cache_locks" WHERE "key" = ${`nest:export:${userId}`} AND "owner" = ${owner}`;
  }
}
