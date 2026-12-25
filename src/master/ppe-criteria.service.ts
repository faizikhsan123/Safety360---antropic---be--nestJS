import { Injectable, NotFoundException } from '@nestjs/common';
import { ClockService } from '../common/clock/clock.service';
import { validate } from '../common/validation/rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { num } from './master.casts';
import type { Delegate, Json, Row } from './master.types';

/**
 * PPE suitability criteria per check type (port of PpeCriteriaService + PpeCheckTypeController::criteria / replaceCriteria).
 * Saving replaces the list: the old criteria are soft-deleted (past inspections keep pointing at them), new rows are
 * created. Sending the same list again changes nothing (safe to retry).
 */
@Injectable()
export class PpeCriteriaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  private notFound(id: number): NotFoundException {
    return new NotFoundException(`No query results for model [App\\Models\\PpeCheckType] ${id}`);
  }

  private present(rows: Row[]): Json[] {
    return rows.map((r) => ({ id: num(r.id), text: r.text, sort_order: r.sort_order }));
  }

  private current(db: unknown, typeId: number): Promise<Row[]> {
    return (db as Record<string, Delegate>).ppe_criteria.findMany({
      where: { ppe_check_type_id: BigInt(typeId) },
      orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
    });
  }

  /** Current criteria in order (a deleted check type too, for history). */
  async list(id: number): Promise<{ data: Json[] }> {
    const type = await this.prisma.db.ppe_check_types.findFirst({ where: { id: BigInt(id), ...WITH_TRASHED } });
    if (!type) throw this.notFound(id);
    return { data: this.present(await this.current(this.prisma.db, id)) };
  }

  /** PpeCriteriaRequest: trim every line, drop empty ones, then 1..100 lines of at most 500 characters. */
  async replace(id: number, body: unknown): Promise<{ data: Json[] }> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? { ...(body as Record<string, unknown>) } : {};
    if (Array.isArray(input.lines)) {
      input.lines = (input.lines as unknown[])
        .map((line) => (typeof line === 'string' ? line.trim() : line))
        .filter((line) => line !== '' && line !== null);
    }
    await validate(
      input,
      { lines: ['required', 'array', 'min:1', 'max:100'], 'lines.*': ['string', 'max:500'] },
      { 'lines.required': 'Enter at least one criterion.', 'lines.min': 'Enter at least one criterion.' },
    );
    const lines = (input.lines as string[]).map(String);

    const type = await this.prisma.db.ppe_check_types.findFirst({ where: { id: BigInt(id) } });
    if (!type) throw this.notFound(id);

    const rows = await this.prisma.db.$transaction(async (tx) => {
      const tables = tx as unknown as Record<string, Delegate>;
      await tx.$queryRaw`SELECT id FROM ppe_check_types WHERE id = ${BigInt(id)} FOR UPDATE`;
      const existing = await this.current(tx, id);
      if (existing.length === lines.length && existing.every((r, i) => r.text === lines[i])) return existing;
      for (const criterion of existing) await tables.ppe_criteria.trash(criterion.id as bigint);
      for (const [i, text] of lines.entries()) {
        await tables.ppe_criteria.store({ ppe_check_type_id: BigInt(id), text, sort_order: i + 1 });
      }
      await tables.ppe_check_types.modify(id, { updated_at: this.clock.nowSeconds() }); // $type->touch()
      return this.current(tx, id);
    });
    return { data: this.present(rows) };
  }
}
