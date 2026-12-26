import { Global, Injectable, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

const SWEEP_EVERY_MS = 10 * 60_000;

/** Periodically removes expired answers and abandoned claims (a crashed process never released its row), like CacheService.sweep. */
@Injectable()
export class IdempotencySweeper implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<number> {
    return this.prisma.$executeRaw`DELETE FROM nest_idempotency_keys
      WHERE expires_at < now() OR (state = 'processing' AND locked_until < now())`;
  }
}

@Global()
@Module({ providers: [IdempotencySweeper], exports: [IdempotencySweeper] })
export class IdempotencyModule {}
