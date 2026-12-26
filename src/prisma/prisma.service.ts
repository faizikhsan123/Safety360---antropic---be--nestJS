import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { ClockService } from '../common/clock/clock.service';
import { APP_ENV } from '../config/tokens';
import { AppEnv, assertNotLaravelDevDb } from '../config/env';
import { modelExtension } from './extensions/model-extension';

/**
 * Prisma 7 client over the pg driver adapter. Pool size is kept small: one API process, no PgBouncer yet.
 *
 * The service itself is the raw client (M0/M1 code, scripts, test set-up). `db` is the same connection pool with the
 * Eloquent behaviours of the master models: soft deletes, Blameable and the activity log (see model-extension.ts).
 * Domain code uses `db`.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  readonly db: ReturnType<PrismaService['extend']>;

  constructor(@Inject(APP_ENV) env: AppEnv, clock: ClockService) {
    assertNotLaravelDevDb(env.databaseUrl);
    super({ adapter: new PrismaPg({ connectionString: env.databaseUrl, max: env.dbPoolMax }), log: [{ emit: 'event', level: 'query' }] });
    this.db = this.extend(clock);
  }

  private extend(clock: ClockService) {
    return this.$extends(modelExtension(clock));
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
