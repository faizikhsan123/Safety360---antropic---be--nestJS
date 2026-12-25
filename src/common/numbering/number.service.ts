import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ClockService } from '../clock/clock.service';

/** config('safety360.number_prefixes') */
export const NUMBER_PREFIXES = ['ACT', 'INS', 'INC', 'TBM'] as const;

/**
 * Document numbers per prefix and year: `next('ACT', 2026)` -> "ACT-2026-00001" (port of App\Services\NumberService).
 * The counter row is locked (`SELECT ... FOR UPDATE`) inside a transaction, so parallel requests wait for each other and
 * never get the same number. Pass the caller's transaction client and the lock is held until that transaction commits
 * (a rollback gives the number back); without one the service runs its own short transaction.
 */
@Injectable()
export class NumberService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  async next(prefix: string, year: number, client?: Prisma.TransactionClient): Promise<string> {
    const upper = prefix.toUpperCase();
    if (!(NUMBER_PREFIXES as readonly string[]).includes(upper)) throw new Error(`Unknown document number prefix [${upper}].`);
    if (!Number.isInteger(year) || year < 2000 || year > 2999) throw new Error(`Invalid document number year [${year}].`);

    const run = async (tx: Prisma.TransactionClient): Promise<number> => {
      const now = this.clock.nowSeconds();
      // make sure the row exists (a parallel first insert is ignored by the unique index), then lock it
      await tx.$executeRaw`INSERT INTO document_counters (prefix, year, last_number, created_at, updated_at)
        VALUES (${upper}, ${year}, 0, ${now}, ${now}) ON CONFLICT (prefix, year) DO NOTHING`;
      const rows = await tx.$queryRaw<{ id: bigint; last_number: number }[]>`
        SELECT id, last_number FROM document_counters WHERE prefix = ${upper} AND year = ${year} FOR UPDATE`;
      const next = rows[0].last_number + 1;
      await tx.$executeRaw`UPDATE document_counters SET last_number = ${next}, updated_at = ${now} WHERE id = ${rows[0].id}`;
      return next;
    };
    const number = client ? await run(client) : await this.prisma.$transaction(run);
    return `${upper}-${year}-${String(number).padStart(5, '0')}`;
  }
}
