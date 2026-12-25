import { toLaravelIso } from '../common/http/laravel-date';
import { parseYmd } from '../common/validation/rules';
import type { FieldType, Json, Row } from './master.types';

export const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
export const ymd = (value: unknown): string | null => (value instanceof Date ? value.toISOString().slice(0, 10) : null);
export const iso = (value: unknown): string | null => (value instanceof Date ? toLaravelIso(value) : null);
export const toBool = (value: unknown): boolean => value === true || value === 1 || value === '1';

/** Blameable + timestamp + soft-delete columns, in the order every Laravel master resource lists them. */
export const trail = (row: Row): Json => ({
  created_by: num(row.created_by),
  updated_by: num(row.updated_by),
  created_at: iso(row.created_at),
  updated_at: iso(row.updated_at),
  deleted_at: iso(row.deleted_at),
});

/** Request value -> column value of the declared type (the value already passed validation). */
export function castField(type: FieldType, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'string':
      return typeof value === 'string' ? value : JSON.stringify(value);
    case 'int':
      return Number(value);
    case 'id':
      return BigInt(typeof value === 'bigint' || typeof value === 'number' ? value : (value as string));
    case 'bool':
      return toBool(value);
    case 'date':
      return parseYmd(value);
    case 'strings':
      return (value as unknown[]).map(String);
  }
}

/**
 * Builds the column values of a write: ONLY declared fields that are present in the validated input
 * (Laravel `$request->validated()` + `$fillable`). Everything else in the body is ignored.
 */
export function pickFields(fields: Readonly<Record<string, FieldType>>, input: Record<string, unknown>): Row {
  const data: Row = {};
  for (const [name, type] of Object.entries(fields)) {
    if (Object.prototype.hasOwnProperty.call(input, name)) data[name] = castField(type, input[name]);
  }
  return data;
}
