import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { PermissionsService } from '../auth/permissions.service';
import { ROLE_OWNER } from '../auth/permissions';
import { toLaravelIso } from '../common/http/laravel-date';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { validate, getPath, type RuleFn } from '../common/validation/rules';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { columnsOf } from '../prisma/extensions/model-extension';
import { MORPH_PREFIX } from '../prisma/extensions/audit-registry';
import { AUDIT_RELATIONS, AUDIT_SUBJECTS, HIDDEN_BY_SUBJECT, HIDDEN_FIELDS, type AuditSubject } from './audit-subjects';

export interface ActivityChange {
  field: string;
  old: unknown;
  new: unknown;
}
export interface ActivityResource {
  id: number;
  event: string | null;
  causer: { id: number; name: string } | null;
  created_at: string | null;
  changes: ActivityChange[];
}

interface RawChange {
  field: string;
  old: unknown;
  new: unknown;
}
type Json = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumeric = (v: unknown): boolean =>
  (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^[+-]?\d+(\.\d+)?$/.test(v));
const blank = (v: unknown): boolean => v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Change history of one record (PLT-04), read from the shared activity_log table. */
@Injectable()
export class ActivityLogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly permissions: PermissionsService,
  ) {}

  /** ActivityLogRequest. Returns the validated subject alias, id and paging. */
  async validateQuery(query: Record<string, unknown>): Promise<{ alias: string; id: number; perPage: number; page: number }> {
    const isArray: RuleFn = (value, ctx) =>
      isPlainObject(value) || Array.isArray(value) ? null : ctx.message('array', 'The filter field must be an array.');
    const subjectType: RuleFn = (value, ctx) =>
      typeof value === 'string' && Object.prototype.hasOwnProperty.call(AUDIT_SUBJECTS, value)
        ? null
        : ctx.message('in', `The selected ${ctx.path.replace(/_/g, ' ')} is invalid.`);
    await validate(
      query,
      {
        filter: ['required', isArray],
        'filter.subject_type': ['required', 'string', subjectType],
        'filter.subject_id': ['required', 'integer', 'min:1'],
        per_page: ['sometimes', 'integer', 'min:1', 'max:100'],
        page: ['sometimes', 'integer', 'min:1'],
      },
      { 'filter.subject_type.in': 'Unknown subject type.' },
    );
    return {
      alias: getPath(query, 'filter.subject_type').value as string,
      id: Number(getPath(query, 'filter.subject_id').value),
      perPage: query.per_page === undefined ? 25 : Number(query.per_page),
      page: query.page === undefined ? 1 : Number(query.page),
    };
  }

  /**
   * Newest first. 403 without the subject's view permission; 404 when the record is outside the user's areas. Only the
   * owner may read the history of a soft-deleted or permanently deleted record (a viewer gets 404).
   */
  async history(user: AreaUser, query: Record<string, unknown>, path: string): Promise<Paginated<ActivityResource>> {
    const { alias, id, perPage, page } = await this.validateQuery(query);
    const subject = AUDIT_SUBJECTS[alias];
    const isOwner = user.role === ROLE_OWNER;
    if (!(await this.permissions.can(user.role, subject.permission))) throw new ForbiddenException();

    const key = toBigIntId(id); // beyond bigint: no such record (404 for a viewer, an empty history for the owner)
    const exists = key !== null && (await this.visibleSubject(subject, user, id, key, isOwner));
    if (!exists && !isOwner) throw new NotFoundException();

    const morph = `${MORPH_PREFIX}${subject.subject}`;
    const or: Prisma.activity_logWhereInput[] = [{ subject_type: morph, subject_id: key ?? -1n }];
    const prefixes = new Map<string, string>();
    for (const [table, childSubject, foreignKey, prefix] of subject.children ?? []) {
      const childMorph = `${MORPH_PREFIX}${childSubject}`;
      prefixes.set(childMorph, prefix);
      let childIds = key === null ? [] : await this.childIds(table, foreignKey, key);
      // L1: a child row tied to a worker (training requirement exception) is shown to a viewer only when that worker is in one of the viewer's areas
      if (!isOwner && columnsOf(table).includes('worker_id')) childIds = await this.visibleWorkerChildren(table, childIds, user);
      or.push({ subject_type: childMorph, subject_id: { in: childIds } });
    }
    const where: Prisma.activity_logWhereInput = { OR: or };
    const total = await this.prisma.activity_log.count({ where });
    const rows = await this.prisma.activity_log.findMany({
      where,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
    });

    const raw = new Map<number, RawChange[]>(rows.map((r) => [Number(r.id), this.rawChanges(r)]));
    const names = await this.relationNames([...raw.values()].flat(), user);
    const causers = await this.causers(rows.map((r) => r.causer_id).filter((v): v is bigint => v !== null));
    const items: ActivityResource[] = rows.map((r) => {
      const prefix = r.subject_type ? prefixes.get(r.subject_type) : undefined;
      return {
        id: Number(r.id),
        event: r.event,
        causer: r.causer_id === null ? null : (causers.get(Number(r.causer_id)) ?? null),
        created_at: toLaravelIso(r.created_at),
        changes: (raw.get(Number(r.id)) ?? []).map((row) => {
          const relation = Object.prototype.hasOwnProperty.call(AUDIT_RELATIONS, row.field);
          const map = relation ? (names.get(row.field) ?? new Map<number, string>()) : null;
          return { field: prefix ? `${prefix}.${row.field}` : row.field, old: this.value(row.old, map), new: this.value(row.new, map) };
        }),
      };
    });
    return paginate({ items, total, page, perPage, path, query });
  }

  // ---------- visibility ----------

  /** `Visibility::query($model, $user, $user->isOwner())->whereKey($id)->exists()` */
  private async visibleSubject(subject: AuditSubject, user: AreaUser, id: number, key: bigint, withTrashed: boolean): Promise<boolean> {
    if (subject.table === 'auth_user') {
      if (id > 2_147_483_647) return false; // auth_user.id is an int4
      return (await this.prisma.auth_user.count({ where: { id, ...(withTrashed ? {} : { deletedAt: null }) } })) > 0;
    }
    const scoped = columnsOf(subject.table).includes('area_id') && subject.table !== 'areas';
    const delegate = (this.prisma.db as unknown as Record<string, { count(a: unknown): Promise<number> }>)[subject.table];
    // a training record has no area of its own: it follows its worker (TrainingRecord::scopeVisibleTo; deleted workers included)
    const viaWorker = subject.table === 'training_records' && user.role !== ROLE_OWNER ? { workers: await this.areas.visibleTo(user) } : {};
    // M6: a cell follows its (not deleted) inspection's area, a not-applicable mark its worker (deleted workers included)
    const viaInspection =
      subject.table === 'ppe_inspection_results' && user.role !== ROLE_OWNER
        ? { ppe_inspections: { ...(await this.areas.visibleTo(user)), deleted_at: null } }
        : {};
    const viaNaWorker =
      subject.table === 'ppe_not_applicable' && user.role !== ROLE_OWNER ? { workers: await this.areas.visibleTo(user) } : {};
    const where = { id: key, ...(withTrashed ? { deleted_at: undefined } : {}), ...viaWorker, ...viaInspection, ...viaNaWorker };
    return (await delegate.count({ where: scoped ? await this.areas.scopedWhere(user, where) : where })) > 0;
  }

  private async childIds(table: string, foreignKey: string, id: bigint): Promise<bigint[]> {
    const delegate = (this.prisma.db as unknown as Record<string, { findMany(a: unknown): Promise<{ id: bigint }[]> }>)[table];
    return (await delegate.findMany({ where: { [foreignKey]: id, deleted_at: undefined }, select: { id: true } })).map((r) => r.id);
  }

  private async visibleWorkerChildren(table: string, ids: bigint[], user: AreaUser): Promise<bigint[]> {
    if (ids.length === 0) return ids;
    const delegate = (
      this.prisma.db as unknown as Record<string, { findMany(a: unknown): Promise<{ id: bigint; worker_id: bigint | null }[]> }>
    )[table];
    const rows = await delegate.findMany({ where: { id: { in: ids }, deleted_at: undefined }, select: { id: true, worker_id: true } });
    const workerIds = rows.map((r) => r.worker_id).filter((v): v is bigint => v !== null);
    const visible = new Set(
      workerIds.length === 0
        ? []
        : (
            await this.prisma.db.workers.findMany({
              where: await this.areas.scopedWhere(user, { id: { in: workerIds }, deleted_at: undefined }),
              select: { id: true },
            })
          ).map((w) => String(w.id)),
    );
    return rows.filter((r) => r.worker_id === null || visible.has(String(r.worker_id))).map((r) => r.id);
  }

  // ---------- formatting ----------

  private rawChanges(activity: { event: string | null; subject_type: string | null; attribute_changes: Prisma.JsonValue }): RawChange[] {
    const changes = isPlainObject(activity.attribute_changes) ? activity.attribute_changes : {};
    const now = isPlainObject(changes.attributes) ? changes.attributes : {};
    const old = isPlainObject(changes.old) ? changes.old : {};
    const subject = activity.subject_type?.replace(MORPH_PREFIX, '') ?? '';
    const hidden = new Set<string>([...HIDDEN_FIELDS, ...(HIDDEN_BY_SUBJECT[subject] ?? [])]);
    const rows: RawChange[] = [];
    if (activity.event === 'created') {
      for (const [field, value] of Object.entries(now)) {
        if (!blank(value) && !hidden.has(field)) rows.push({ field, old: null, new: value });
      }
    } else if (activity.event === 'updated') {
      for (const [field, value] of Object.entries(now)) {
        if (!hidden.has(field)) rows.push({ field, old: old[field] ?? null, new: value });
      }
    }
    return rows; // deleted / restored / force_deleted: the event says it all
  }

  /** Relation ids -> names: one query per relation; a worker the user cannot see gives name null (L3). */
  private async relationNames(rows: RawChange[], user: AreaUser): Promise<Map<string, Map<number, string>>> {
    const ids = new Map<string, Set<number>>();
    for (const row of rows) {
      if (!Object.prototype.hasOwnProperty.call(AUDIT_RELATIONS, row.field)) continue;
      for (const value of [row.old, row.new]) {
        if (isNumeric(value)) (ids.get(row.field) ?? ids.set(row.field, new Set()).get(row.field)!).add(Number(value));
      }
    }
    const out = new Map<string, Map<number, string>>();
    for (const [field, set] of ids) {
      const table = AUDIT_RELATIONS[field];
      const list = [...set];
      let found: { id: number | bigint; name: string }[] = [];
      if (table === 'auth_user') {
        found = await this.prisma.auth_user.findMany({
          where: { id: { in: list.filter((v) => Number.isInteger(v) && v >= 1 && v <= 2_147_483_647) } },
          select: { id: true, name: true },
        });
      } else if (columnsOf(table).includes('name')) {
        const scoped = columnsOf(table).includes('area_id') && table !== 'areas';
        const delegate = (this.prisma.db as unknown as Record<string, { findMany(a: unknown): Promise<{ id: bigint; name: string }[]> }>)[
          table
        ];
        const base = { id: { in: list.flatMap((v) => toBigIntId(v) ?? []) }, deleted_at: undefined }; // logged values may be anything
        found = await delegate.findMany({
          where: scoped ? await this.areas.scopedWhere(user, base) : base,
          select: { id: true, name: true },
        });
      }
      out.set(field, new Map(found.map((r) => [Number(r.id), r.name])));
    }
    return out;
  }

  private async causers(ids: bigint[]): Promise<Map<number, { id: number; name: string }>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.auth_user.findMany({
      where: { id: { in: [...new Set(ids.map(Number))] } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name }]));
  }

  /** Relation ids -> {id, name}; arrays -> "a, b"; scalars as they are. */
  private value(value: unknown, names: Map<number, string> | null): unknown {
    if (value === null || value === undefined) return null;
    if (names !== null && isNumeric(value)) return { id: Number(value), name: names.get(Number(value)) ?? null };
    if (Array.isArray(value)) return value.map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ');
    return value;
  }
}
