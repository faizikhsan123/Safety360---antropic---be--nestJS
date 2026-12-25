import { Prisma } from '../../generated/prisma/client';
import { RequestContext } from '../../common/context/request-context';
import type { ClockService } from '../../common/clock/clock.service';
import { toLaravelIso } from '../../common/http/laravel-date';
import { AUDITED_MODELS, AUDIT_ALWAYS_EXCLUDED, MORPH_PREFIX, NOT_SOFT_DELETED, type AuditedModel } from './audit-registry';

export type Row = Record<string, unknown>;

/** Reads pick `deleted_at IS NULL` unless the caller names `deleted_at` itself (see WITH_TRASHED / ONLY_TRASHED). */
export const WITH_TRASHED = { deleted_at: undefined } as const;
export const ONLY_TRASHED = { deleted_at: { not: null } } as const;
/** Laravel `filter[trashed]`: `with` | `only` | anything else = default. */
export const trashedWhere = (mode: unknown): Record<string, unknown> =>
  mode === 'with' ? { ...WITH_TRASHED } : mode === 'only' ? { ...ONLY_TRASHED } : {};

interface RawDelegate {
  findFirst(args: { where: Row }): Promise<Row | null>;
  create(args: { data: Row }): Promise<Row>;
  update(args: { where: Row; data: Row }): Promise<Row>;
  delete(args: { where: Row }): Promise<Row>;
}
interface ParentClient {
  activity_log: { create(args: { data: Row }): Promise<unknown> };
}
interface ModelContext {
  $name: string;
  $parent: ParentClient & Record<string, unknown>;
}

const READ_OPS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy']);
const WRITE_OPS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);

const columnCache = new Map<string, readonly string[]>();
/** Column names of a model in table order, from the generated `<Model>ScalarFieldEnum`. */
export function columnsOf(model: string): readonly string[] {
  let columns = columnCache.get(model);
  if (!columns) {
    const key = `${model[0].toUpperCase()}${model.slice(1)}ScalarFieldEnum`;
    const found = (Prisma as unknown as Record<string, unknown>)[key];
    columns = found && typeof found === 'object' ? Object.keys(found) : [];
    columnCache.set(model, columns);
  }
  return columns;
}

export const isSoftDeleted = (model: string): boolean => !NOT_SOFT_DELETED.has(model) && columnsOf(model).includes('deleted_at');

const norm = (value: unknown): unknown => {
  if (value === undefined || value === null) return null;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return value.getTime();
  if (value instanceof Prisma.Decimal) return Number(value); // 2.0 (Decimal) equals 2 (number)
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
};
const sameValue = (a: unknown, b: unknown): boolean => norm(a) === norm(b);

/** Value as Eloquent's `getAttribute` + spatie's formatting would put it in activity_log.attribute_changes. */
function logValue(value: unknown, column: string, cfg: AuditedModel): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return Number(value);
  const scale = cfg.decimals?.[column];
  if (scale !== undefined && (value instanceof Prisma.Decimal || typeof value === 'number'))
    return (value as Prisma.Decimal).toFixed(scale);
  if (value instanceof Date) {
    if (cfg.times?.includes(column)) return value.toISOString().slice(11, 19); // a `time` column: "09:30:00"
    return cfg.dates?.includes(column) ? value.toISOString().slice(0, 10) : toLaravelIso(value);
  }
  return value;
}

/** `logAll()->logExcept(...)`: every column except the excluded ones, in table order. */
function loggable(model: string, cfg: AuditedModel): string[] {
  const skip = new Set<string>([...AUDIT_ALWAYS_EXCLUDED, ...(cfg.except ?? [])]);
  return columnsOf(model).filter((c) => !skip.has(c));
}
const extract = (model: string, cfg: AuditedModel, row: Row): Row =>
  Object.fromEntries(loggable(model, cfg).map((c) => [c, logValue(row[c], c, cfg)]));

const idOf = (row: Row): bigint => BigInt(row.id as bigint | number);

type LogEvent = 'created' | 'updated' | 'deleted' | 'restored' | 'force_deleted';

async function writeLog(ctx: ModelContext, cfg: AuditedModel, event: LogEvent, subjectId: bigint, changes: Row, now: Date): Promise<void> {
  const userId = RequestContext.userId();
  await ctx.$parent.activity_log.create({
    data: {
      log_name: 'default',
      description: event,
      subject_type: `${MORPH_PREFIX}${cfg.subject}`,
      subject_id: subjectId,
      event,
      causer_type: userId === null ? null : `${MORPH_PREFIX}User`,
      causer_id: userId === null ? null : BigInt(userId),
      attribute_changes: changes,
      properties: [],
      created_at: now,
      updated_at: now,
    },
  });
}

/**
 * The Eloquent behaviours the Laravel models get from `SoftDeletes`, `Blameable` and `Audited`, as a Prisma client extension.
 *
 *  - query hooks: soft-deleted rows are invisible to reads by default (a `where` that names `deleted_at` opts out);
 *    raw writes to soft-deleted / audited models are refused, so nothing can skip blame or the audit log;
 *  - model helpers `store`, `modify`, `trash`, `restore`, `forceDelete`: blame columns, whole-second timestamps, dirty-only
 *    updates, the activity log rows. They use `$parent` (the pre-extension client, bound to the surrounding transaction).
 */
export function modelExtension(clock: ClockService) {
  const raw = (ctx: ModelContext): RawDelegate => ctx.$parent[ctx.$name] as RawDelegate;
  const cfgOf = (model: string): AuditedModel | undefined => AUDITED_MODELS[model];
  const has = (model: string, column: string): boolean => columnsOf(model).includes(column);

  return Prisma.defineExtension({
    name: 'safety360-model-behaviours',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          const soft = isSoftDeleted(model);
          if ((soft || cfgOf(model)) && WRITE_OPS.has(operation)) {
            throw new Error(
              `Direct ${operation} on "${model}" is not allowed on the extended client: use store / modify / trash / restore / forceDelete.`,
            );
          }
          if (soft && READ_OPS.has(operation)) {
            const a = args as { where?: Row };
            const where = a.where ?? {};
            if (!Object.prototype.hasOwnProperty.call(where, 'deleted_at')) a.where = { ...where, deleted_at: null };
          }
          return query(args);
        },
      },
    },
    model: {
      $allModels: {
        /** Eloquent `create` (+ refresh): created_by / updated_by from the signed-in user, `created` log. */
        async store<T>(this: T, data: Row): Promise<Row> {
          const ctx = Prisma.getExtensionContext(this) as unknown as ModelContext;
          const model = ctx.$name;
          const now = clock.nowSeconds();
          const userId = RequestContext.userId();
          const values: Row = { ...data };
          if (has(model, 'created_at')) values.created_at = now;
          if (has(model, 'updated_at')) values.updated_at = now;
          if (userId !== null && has(model, 'created_by')) {
            values.created_by ??= BigInt(userId);
            values.updated_by = BigInt(userId);
          }
          const row = await raw(ctx).create({ data: values });
          const cfg = cfgOf(model);
          if (cfg) await writeLog(ctx, cfg, 'created', idOf(row), { attributes: extract(model, cfg, row) }, now);
          return row;
        },

        /**
         * Eloquent `update`: only changed columns are written (nothing changed = no write, no timestamp bump, no log);
         * updated_by follows the signed-in user. `null` when the row does not exist (or is soft deleted and `trashed` is false).
         */
        async modify<T>(this: T, id: number | bigint, data: Row, options: { trashed?: boolean } = {}): Promise<Row | null> {
          const ctx = Prisma.getExtensionContext(this) as unknown as ModelContext;
          const model = ctx.$name;
          const where: Row = { id: BigInt(id), ...(options.trashed || !isSoftDeleted(model) ? {} : { deleted_at: null }) };
          const old = await raw(ctx).findFirst({ where });
          if (!old) return null;

          const dirty: Row = {};
          for (const [key, value] of Object.entries(data)) {
            if (value !== undefined && !sameValue(old[key], value)) dirty[key] = value;
          }
          const userId = RequestContext.userId();
          if (userId !== null && has(model, 'updated_by') && !sameValue(old.updated_by, userId)) {
            dirty.updated_by = BigInt(userId); // Eloquent: the updating event makes updated_by dirty even for a no-op save
          }
          if (Object.keys(dirty).length === 0) return old;

          const now = clock.nowSeconds();
          if (has(model, 'updated_at')) dirty.updated_at = now;
          const fresh = await raw(ctx).update({ where: { id: BigInt(id) }, data: dirty });

          const cfg = cfgOf(model);
          if (cfg) {
            const keep = new Set(loggable(model, cfg));
            const attributes: Row = {};
            const before: Row = {};
            for (const key of Object.keys(dirty)) {
              if (!keep.has(key)) continue;
              attributes[key] = logValue(fresh[key], key, cfg);
              before[key] = logValue(old[key], key, cfg);
            }
            if (Object.keys(attributes).length > 0) await writeLog(ctx, cfg, 'updated', BigInt(id), { attributes, old: before }, now);
          }
          return fresh;
        },

        /** Eloquent `delete()` on a SoftDeletes model: sets deleted_at + updated_at, logs `deleted`. `null` when missing / already deleted. */
        async trash<T>(this: T, id: number | bigint): Promise<Row | null> {
          const ctx = Prisma.getExtensionContext(this) as unknown as ModelContext;
          const model = ctx.$name;
          const old = await raw(ctx).findFirst({ where: { id: BigInt(id), deleted_at: null } });
          if (!old) return null;
          const now = clock.nowSeconds();
          const fresh = await raw(ctx).update({
            where: { id: BigInt(id) },
            data: { deleted_at: now, ...(has(model, 'updated_at') ? { updated_at: now } : {}) },
          });
          const cfg = cfgOf(model);
          if (cfg) await writeLog(ctx, cfg, 'deleted', BigInt(id), { old: extract(model, cfg, fresh) }, now);
          return fresh;
        },

        /** Eloquent `restore()`: deleted_at back to null, updated_by / updated_at, logs `restored`. `null` when the row is not deleted. */
        async restore<T>(this: T, id: number | bigint): Promise<Row | null> {
          const ctx = Prisma.getExtensionContext(this) as unknown as ModelContext;
          const model = ctx.$name;
          const old = await raw(ctx).findFirst({ where: { id: BigInt(id), deleted_at: { not: null } } });
          if (!old) return null;
          const now = clock.nowSeconds();
          const userId = RequestContext.userId();
          const fresh = await raw(ctx).update({
            where: { id: BigInt(id) },
            data: {
              deleted_at: null,
              ...(has(model, 'updated_at') ? { updated_at: now } : {}),
              ...(userId !== null && has(model, 'updated_by') ? { updated_by: BigInt(userId) } : {}),
            },
          });
          const cfg = cfgOf(model);
          if (cfg) await writeLog(ctx, cfg, 'restored', BigInt(id), { attributes: extract(model, cfg, fresh) }, now);
          return fresh;
        },

        /**
         * Permanent delete of a row that is already soft deleted (the caller checked): writes `deletion_reason` first
         * when a reason is given (a normal logged update; omit it for rows Eloquent deletes without a reason, e.g. purged attachments), deletes the row, logs `force_deleted`. A foreign key violation propagates (code 23503).
         */
        async forceDelete<T>(this: T, id: number | bigint, reason?: string): Promise<void> {
          const ctx = Prisma.getExtensionContext(this) as unknown as ModelContext;
          const model = ctx.$name;
          const self = this as unknown as { modify(id: number | bigint, data: Row, o: { trashed: boolean }): Promise<Row | null> };
          const row =
            reason !== undefined && has(model, 'deletion_reason')
              ? await self.modify(id, { deletion_reason: reason }, { trashed: true })
              : null;
          const last = row ?? (await raw(ctx).findFirst({ where: { id: BigInt(id) } }));
          if (!last) return;
          await raw(ctx).delete({ where: { id: BigInt(id) } });
          const cfg = cfgOf(model);
          if (cfg) await writeLog(ctx, cfg, 'force_deleted', BigInt(id), { old: extract(model, cfg, last) }, clock.nowSeconds());
        },
      },
    },
  });
}
