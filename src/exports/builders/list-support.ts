import type { Type } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { WITH_TRASHED } from '../../prisma/extensions/model-extension';
import type { Cell, ExportContext, ExportSource, Json } from '../export-types';

/** Page size used to read a list: the largest every list endpoint accepts (`per_page` max 100). */
export const PAGE_SIZE = 100;

export interface PageResult {
  data: Json[];
  meta: { total: number; last_page: number };
}

/** The request's query without what only belongs to the screen (`format`, paging): an export is the whole filtered list. */
export function listQuery(query: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...query };
  delete rest.format;
  delete rest.page;
  delete rest.per_page;
  return rest;
}

/** `get(row, 'area.code')` */
export function at(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return null;
    current = (current as Record<string, unknown>)[key];
  }
  return current ?? null;
}

/** A JSON value as a spreadsheet cell: text and numbers pass, anything else is blank. */
export function cell(value: unknown): Cell {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null;
}

export const col =
  (path: string) =>
  (row: Json): Cell =>
    cell(at(row, path));

export function service<T>(ctx: ExportContext, token: Type<T>): T {
  return ctx.moduleRef.get(token, { strict: false });
}

/** id -> area code of every area (deleted ones too), one query per export. */
export async function areaCodes(ctx: ExportContext): Promise<Map<string, string>> {
  const rows = await service(ctx, PrismaService).db.areas.findMany({ where: { ...WITH_TRASHED }, select: { id: true, code: true } });
  return new Map(rows.map((r) => [String(r.id), r.code]));
}

/**
 * A list as an export: reads the list endpoint page by page (the same service, filters, sort and area scope as the screen), maps
 * every JSON row to its columns and yields them lazily. The first page tells the total, so the row cap answers before any byte
 * of the file is written.
 */
export async function listSource(
  ctx: ExportContext,
  fetch: (query: Record<string, unknown>) => Promise<PageResult>,
  headings: string[],
  map: (row: Json) => Cell[],
): Promise<ExportSource> {
  const base = listQuery(ctx.query);
  const first = await fetch({ ...base, page: '1', per_page: String(PAGE_SIZE) });
  const total = first.meta.total;
  async function* rows(): AsyncGenerator<Cell[]> {
    for (const row of first.data) yield map(row);
    for (let page = 2; page <= first.meta.last_page && total <= ctx.max; page++) {
      const next = await fetch({ ...base, page: String(page), per_page: String(PAGE_SIZE) });
      if (next.data.length === 0) break;
      for (const row of next.data) yield map(row);
    }
  }
  return { headings, count: total, rows: rows() };
}
