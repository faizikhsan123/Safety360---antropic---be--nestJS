import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { APP_ENV } from '../config/tokens';
import { AppEnv, assertNotLaravelDevDb } from '../config/env';

/** Prisma 7 client over the pg driver adapter. Pool size is kept small: one API process, no PgBouncer yet. */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(@Inject(APP_ENV) env: AppEnv) {
    assertNotLaravelDevDb(env.databaseUrl);
    super({ adapter: new PrismaPg({ connectionString: env.databaseUrl, max: 10 }) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
