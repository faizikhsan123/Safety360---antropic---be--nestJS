import { HttpException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { existsIn, type Input, type RuleFn } from '../common/validation/rules';
import { PrismaService } from '../prisma/prisma.service';
import type { Row } from './master.types';

const IDENT = /^[a-z_][a-z0-9_]*$/;
/** A table / column name that is safe to put inside double quotes. Every raw-SQL identifier in the master module goes through this. */
export const assertIdent = (name: string): string => {
  if (!IDENT.test(name)) throw new Error(`Unsafe SQL identifier "${name}"`); // names come from code, never from requests
  return name;
};
const quote = (name: string): Prisma.Sql => Prisma.raw(`"${assertIdent(name)}"`);
/** An ORDER BY fragment built by a MasterDef (`customOrder`): refuses statement separators and comments before it reaches raw SQL. */
export const assertOrderSql = (sql: string): string => {
  if (/;|--|\/\*/.test(sql)) throw new Error('Unsafe ORDER BY fragment');
  return sql;
};

const same = (a: unknown, b: unknown): boolean => typeof a !== 'object' && typeof b !== 'object' && `${a as string}` === `${b as string}`;

export const asInput = (body: unknown): Input =>
  body !== null && typeof body === 'object' && !Array.isArray(body) ? { ...(body as Input) } : {};

/** MasterRequest::normaliseIntegers: integer-like strings ("12") become numbers; anything else is left for `integer`. */
export function normaliseIntegers(input: Input, fields: readonly string[]): void {
  for (const field of fields) {
    const value = input[field];
    if (typeof value === 'string' && /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value))) input[field] = Number(value);
  }
}

/** Rule builders that need the database. */
export class MasterRules {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * App\Rules\UniqueCaseInsensitive: "Already exists" when another row has the same value ignoring case. Soft-deleted
   * rows count too (like the lower(...) unique index) unless `liveOnly` (a partial index `WHERE deleted_at IS NULL`).
   */
  uniqueCi(table: string, column: string, ignoreId: number | null, options: { liveOnly?: boolean } = {}): RuleFn {
    return async (value, ctx) => {
      if (typeof value !== 'string' || value === '') return null;
      const rows = await this.prisma.$queryRaw<unknown[]>`SELECT 1 FROM ${quote(table)}
        WHERE lower(${quote(column)}) = lower(${value})
        ${options.liveOnly ? Prisma.sql`AND "deleted_at" IS NULL` : Prisma.empty}
        ${ignoreId === null ? Prisma.empty : Prisma.sql`AND "id" <> ${BigInt(ignoreId)}`} LIMIT 1`;
      return rows.length > 0 ? ctx.message('unique', 'Already exists') : null;
    };
  }

  /** `Rule::exists($table, 'id')` with optional `->withoutTrashed()` and extra column conditions. */
  exists(table: string, options: { withoutTrashed?: boolean; where?: Row } = {}): RuleFn {
    const delegate = (this.prisma as unknown as Record<string, { findFirst(a: { where: Row }): Promise<Row | null> }>)[table];
    return existsIn(async (id) => {
      const row = await delegate.findFirst({ where: { id, ...(options.withoutTrashed ? { deleted_at: null } : {}), ...options.where } });
      return row !== null;
    });
  }

  /**
   * MasterRequest::reference: keep an unchanged historical relation (the record already points at it, even if that row
   * is deleted now); a new assignment must point to an undeleted row.
   */
  reference(table: string, field: string, existing: Row | null, input: Input, extra: Row = {}): RuleFn {
    const current = existing?.[field];
    const unchanged = existing !== null && current !== null && current !== undefined && same(current, input[field]);
    return this.exists(table, { withoutTrashed: !unchanged, where: extra });
  }
}

/** Laravel `abort(409, ...)`. */
export const conflict = (message: string): HttpException => new HttpException({ message }, 409);
