import { HttpException, NotFoundException } from '@nestjs/common';
import type { ClockService } from '../common/clock/clock.service';
import { check, type Messages, type RuleFn, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { normalizeQuery } from '../training/normalize-query';
import { FIRST_PERIOD } from './tools.constants';

export type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;
/** A scalar (id, bigint, number, string) as text; anything else is empty. */
export const text = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' ? String(value) : '';
export const n = (value: unknown): number => Number(value);
export const nOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

/** `Model::findOrFail` message. */
export const modelNotFound = (model: string, id?: unknown): NotFoundException =>
  new NotFoundException(`No query results for model [App\\Models\\${model}]${id === undefined ? '' : ` ${text(id)}`}`);

export const isForeignKeyViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown; meta?: unknown };
  return (
    e.code === 'P2003' ||
    (typeof e.message === 'string' && /\b(23503|23001)\b/.test(e.message)) ||
    JSON.stringify(e.meta ?? {}, (_k, v: unknown) => (typeof v === 'bigint' ? Number(v) : v)).includes('23503')
  );
};

/** Laravel `abort(code, message)`. */
export const abort = (status: number, message: string): HttpException => new HttpException({ message }, status);

/** `YYYY-MM` -> "Sep 2026" (Carbon `M Y`). */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const periodLabel = (period: string): string => {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};

export const PERIOD_PATTERN = /^20[0-9]{2}-(0[1-9]|1[0-2])$/;
export const PERIOD_MESSAGE = 'The period must look like 2026-08.';

/** `SharedEquipmentCheckRequest::periodBounds`: 2000-01 up to the current Jakarta month (YYYY-MM strings compare as text). */
export function periodBounds(clock: ClockService): RuleFn {
  return (value) => {
    if (typeof value !== 'string') return null;
    if (value < FIRST_PERIOD) return 'The period cannot be before 2000-01.';
    if (value > clock.period()) return 'The period cannot be in the future.';
    return null;
  };
}

/**
 * `Rule::unique`-style "Already exists" (UniqueCaseInsensitive) with extra exact matches, e.g. `area_id`. The table / column
 * names come from code, never from a request. Deleted rows are excluded when `liveOnly` (the partial unique indexes).
 */
export function uniqueCiScoped(
  prisma: PrismaService,
  table: 'shared_equipment' | 'tool_templates',
  column: 'code' | 'name',
  ignoreId: number | null,
  scope: { area_id?: number } = {},
): RuleFn {
  const t = Prisma.raw(`"${table}"`);
  const c = Prisma.raw(`"${column}"`);
  return async (value, ctx) => {
    if (typeof value !== 'string' || value === '') return null;
    // @area-scope-exempt: uniqueness probe on the code / name (the scope is the explicit area_id of the request)
    const rows = await prisma.$queryRaw<unknown[]>`SELECT 1 FROM ${t} WHERE lower(${c}) = lower(${value}) AND "deleted_at" IS NULL
      ${scope.area_id === undefined ? Prisma.empty : Prisma.sql`AND "area_id" = ${BigInt(scope.area_id)}`}
      ${ignoreId === null ? Prisma.empty : Prisma.sql`AND "id" <> ${BigInt(ignoreId)}`} LIMIT 1`;
    return rows.length > 0 ? ctx.message('unique', 'Already exists') : null;
  };
}

/** `required|integer|min:1`-style list query: normalised (trim, empty -> null), validated (422), paged like Laravel. */
export interface ListInput {
  filter: Record<string, unknown>;
  sort: string;
  page: number;
  perPage: number;
  /** `withQueryString()`: the query exactly as it came. */
  query: Record<string, unknown>;
}

export async function listInput(raw: Record<string, unknown>, spec: Spec, messages: Messages = {}): Promise<ListInput> {
  const query = normalizeQuery(raw) as Record<string, unknown>;
  const errors = await check(query, spec, messages);
  if (Object.keys(errors).length > 0) throw validationException(errors);
  const filter =
    query.filter !== null && typeof query.filter === 'object' && !Array.isArray(query.filter)
      ? (query.filter as Record<string, unknown>)
      : {};
  const perPage = query.per_page === undefined || query.per_page === null ? 25 : Number(query.per_page);
  return {
    filter,
    sort: typeof query.sort === 'string' ? query.sort : '',
    page: query.page === undefined || query.page === null ? 1 : Number(query.page),
    perPage: perPage > 0 ? Math.min(perPage, 100) : 25,
    query: raw,
  };
}

/** `after_or_equal:<literal date>` on a `Y-m-d` string (run `dateYmd()` first). */
export const sameOrAfter =
  (limit: string): RuleFn =>
  (value, ctx) =>
    typeof value !== 'string' || value >= limit
      ? null
      : ctx.message('after_or_equal', `The ${ctx.path.replace(/_/g, ' ')} field must be a date after or equal to ${limit}.`);
/** `before_or_equal:<literal date>` on a `Y-m-d` string. */
export const sameOrBefore =
  (limit: string): RuleFn =>
  (value, ctx) =>
    typeof value !== 'string' || value <= limit
      ? null
      : ctx.message('before_or_equal', `The ${ctx.path.replace(/_/g, ' ')} field must be a date before or equal to ${limit}.`);
