import type { Input, Messages, Spec } from '../common/validation/rules';
import type { AreaUser } from '../areas/area-access.service';

export type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;

/**
 * How a validated request value becomes a column value. A def lists EVERY writable column here: this is the
 * mass-assignment allow-list (Eloquent `$fillable`); request keys that are not listed never reach the database.
 */
export type FieldType = 'string' | 'int' | 'id' | 'bool' | 'date' | 'strings';

/** `AllowedFilter::exact(column)`: how the comma-separated query values are compared. */
export type ExactType = 'id' | 'string' | 'bool';

export interface SortSpec {
  field: string;
  dir: 'asc' | 'desc';
}

/** What a Laravel FormRequest does: prepareForValidation (input), rules (spec), messages. */
export interface RequestSpec {
  input: Input;
  spec: Spec;
  messages?: Messages;
}

export interface RequestContext {
  /** `$this->route('id')`, null on create. */
  id: number | null;
  /** The stored record when updating (`Model::find($id)`, not soft deleted), else null. */
  existing: Row | null;
}

export interface MasterDef extends MasterHooks {
  slug: string;
  /** Prisma delegate name (= table). */
  model: string;
  /** Eloquent class name, used in the ModelNotFound message. */
  subject: string;
  /** Field that gets "Already exists" if a unique index fires (informational; the registry maps the index). */
  uniqueField: string;
  fields: Readonly<Record<string, FieldType>>;
  searchable: readonly string[];
  /** Allowed `sort=` values besides id / created_at / updated_at / deleted_at. */
  sortable: readonly string[];
  /** Allowed sorts that come after id / created_at / ... in spatie's list (`additionalSorts`). */
  extraSorts?: readonly string[];
  defaultSort: readonly SortSpec[];
  exactFilters: Readonly<Record<string, ExactType>>;
  /** Extra filters handled by `extraWhere` (allow-listed names). */
  extraFilters?: readonly string[];
  /** Names accepted by `?include=` (they change nothing: the relations are always loaded). */
  includes: readonly string[];
  /** Rows are scoped through `area_id` with AreaAccessService.visibleTo (contracts, workers, equipment). */
  areaScoped?: boolean;
  /** Validates + normalises one write. */
  request(body: unknown, ctx: RequestContext): Promise<RequestSpec> | RequestSpec;
  /** Row -> JSON of the Laravel Resource (relations and counts are loaded here, in batches). */
  present(rows: Row[]): Promise<Json[]>;
  /** Extra list validation (contracts: period filter). */
  validateList?(query: Record<string, unknown>): Promise<void> | void;
  /** Extra list conditions from `extraFilters`. */
  extraWhere?(filters: Record<string, string[]>): Row;
  /** SQL ORDER BY for sorts Prisma cannot express; null = use the plain orderBy. */
  customOrder?(sorts: readonly SortSpec[]): string | null;
}

export type UserForScope = AreaUser;

/** The model helpers every table of the extended Prisma client has (see prisma/extensions/model-extension.ts). */
export interface Delegate {
  findFirst(args?: { where?: Row; select?: Row; orderBy?: unknown }): Promise<Row | null>;
  findMany(args?: { where?: Row; select?: Row; orderBy?: unknown; skip?: number; take?: number }): Promise<Row[]>;
  count(args?: { where?: Row }): Promise<number>;
  aggregate(args: { where?: Row; _max?: Row }): Promise<{ _max: Row }>;
  store(data: Row): Promise<Row>;
  modify(id: number | bigint, data: Row, options?: { trashed?: boolean }): Promise<Row | null>;
  trash(id: number | bigint): Promise<Row | null>;
  restore(id: number | bigint): Promise<Row | null>;
  forceDelete(id: number | bigint, reason: string): Promise<void>;
}

/** A client (or transaction) of the extended Prisma client, tables by name. */
export interface Tables {
  table(name: string): Delegate;
  /** The pre-extension client, for raw SQL (FOR UPDATE, counts). */
  raw: import('../generated/prisma/client').Prisma.TransactionClient;
}

export interface MasterHooks {
  /** Before a create (inside the transaction): fill defaults (trainings: sort_order). */
  beforeCreate?(data: Row, tables: Tables): Promise<void>;
  /** After an update, same transaction (trainings: recompute expiry dates). */
  afterUpdate?(before: Row, after: Row, tables: Tables): Promise<void>;
  /** Before a restore: throw a 422 when it would collide (trainings: code). */
  beforeRestore?(row: Row): Promise<void>;
}
