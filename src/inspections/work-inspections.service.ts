import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { logUpdated } from '../activity-log/log-change';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import type { AttachableTx } from '../attachments/attachable.registry';
import { AttachmentsService } from '../attachments/attachments.service';
import { ROLE_OWNER } from '../auth/permissions';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { NumberService } from '../common/numbering/number.service';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { check, dateYmd, inList, present, regex, validate, type Input, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso, num as nullableNum, ymd } from '../master/master.casts';
import { MasterRules, asInput, conflict, normaliseIntegers } from '../master/master.rules';
import { dateYm, keyedArray, list, onOrAfter, onOrBefore } from '../ppe/ppe.rules';
import { escapeLike } from '../ppe/ppe-stock.logic';
import { HARD_DELETE_NOT_ALLOWED, STILL_REFERENCED } from '../ppe/ppe.constants';
import { WITH_TRASHED, trashedWhere } from '../prisma/extensions/model-extension';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeQuery } from '../training/normalize-query';
import {
  ANSWERS,
  INSPECTION_ANSWER_MORPH,
  INSPECTION_MORPH,
  INSPECTION_STATUSES,
  ONLY_DRAFTS,
  STILL_LINKED,
  TEMPLATE_PUBLISHED,
} from './inspections.constants';

type Row = Record<string, unknown>;
/** The signed-in user with the display name that inspections snapshot (the request guard supplies the full session user). */
export type NamedUser = AreaUser & { name: string };
export type Json = Record<string, unknown>;
const MODES = ['only', 'with'] as const;
const RESULTS = ['yes', 'no', 'na'] as const;

const INCLUDE = {
  areas: { select: { id: true, name: true } },
  checklist_templates: { select: { name: true } },
  inspection_equipment: { orderBy: [{ tag: 'asc' }, { equipment_id: 'asc' }] },
} satisfies Prisma.inspectionsInclude;
type InspectionRow = Prisma.inspectionsGetPayload<{ include: typeof INCLUDE }>;

/** `InspectionRequest::filters` (+ the Phase 18 dashboard range, passed by the dashboard itself). */
export interface InspectionFilters {
  area_id?: string | null;
  period?: string | null;
  status?: string | null;
  result?: string | null;
  search?: string | null;
  trashed?: string | null;
  date_from?: string | null;
  date_to?: string | null;
}

const isForeignKeyViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown; meta?: unknown };
  return e.code === 'P2003' || (typeof e.message === 'string' && /\b(23503|23001)\b/.test(e.message));
};

const monthBounds = (period: string): { start: Date; end: Date } => {
  const [y, m] = period.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 0)) };
};

/**
 * Daily Safety Inspection (Laravel `WorkInspectionController` + `WorkInspectionService`). Area scoped on every path: a record of
 * another area is a 404, a write for an area the user has not is a 403. Only the owner can see (or restore / permanently delete)
 * deleted inspections. A draft is edited under a row lock with optimistic `version` checks; Submit numbers it (INS).
 */
@Injectable()
export class WorkInspectionsService {
  private readonly logger = new Logger('WorkInspections');
  private readonly rules: MasterRules;

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
    private readonly numbers: NumberService,
    private readonly attachments: AttachmentsService,
  ) {
    this.rules = new MasterRules(prisma);
  }

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [${INSPECTION_MORPH}] ${String(id)}`);
  }

  // ---------- filters ----------

  async filters(raw: Row): Promise<{ filters: InspectionFilters; page: number; perPage: number; query: Row }> {
    const query = normalizeQuery(raw) as Row;
    const spec: Spec = {
      filter: ['sometimes', keyedArray],
      'filter.area_id': ['nullable', 'integer', 'min:1'],
      'filter.period': ['nullable', dateYm(), regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/)],
      'filter.status': ['nullable', inList(INSPECTION_STATUSES)],
      'filter.result': ['nullable', inList(RESULTS)],
      'filter.search': ['nullable', 'string', 'max:255'],
      'filter.inspection_id': ['nullable', 'integer', 'min:1'],
      'filter.trashed': ['nullable', inList(MODES)],
      per_page: ['sometimes', 'integer', 'between:1,100'],
      page: ['sometimes', 'integer', 'min:1'],
    };
    await validate(query, spec);
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Row;
    const pick = (key: keyof InspectionFilters): string | null | undefined => filter[key] as string | null | undefined;
    return {
      filters: {
        area_id: pick('area_id'),
        period: pick('period'),
        status: pick('status'),
        result: pick('result'),
        search: pick('search'),
        trashed: pick('trashed'),
      },
      page: query.page === undefined ? 1 : Number(query.page),
      perPage: query.per_page === undefined ? 20 : Number(query.per_page),
      query,
    };
  }

  /** `WorkInspectionService::scope`: the area scope, `trashed` (owner only), area, period and the dashboard date range. */
  async scope(user: AreaUser, filters: InspectionFilters, trashed?: string | null): Promise<Prisma.inspectionsWhereInput> {
    const mode = user.role === ROLE_OWNER ? (trashed === undefined ? filters.trashed : trashed) : null;
    const and: Prisma.inspectionsWhereInput[] = [await this.areas.visibleTo(user)];
    const area = filters.area_id == null ? undefined : toBigIntId(filters.area_id);
    if (area === null) and.push({ id: { in: [] } });
    else if (area !== undefined) and.push({ area_id: area });
    if (filters.period) {
      const { start, end } = monthBounds(filters.period);
      and.push({ date: { gte: start, lte: end } });
    }
    if (filters.date_from && filters.date_to) {
      and.push({ date: { gte: new Date(`${filters.date_from}T00:00:00Z`), lte: new Date(`${filters.date_to}T00:00:00Z`) } });
    }
    return { ...trashedWhere(mode), AND: and };
  }

  private async listWhere(user: AreaUser, filters: InspectionFilters, trashed?: string | null): Promise<Prisma.inspectionsWhereInput> {
    const where = await this.scope(user, filters, trashed);
    const and = where.AND as Prisma.inspectionsWhereInput[];
    if (filters.status) and.push({ status: filters.status });
    if (filters.result) and.push({ inspection_answers: { some: { answer: filters.result.toUpperCase() } } });
    if (filters.search) {
      const like = { contains: escapeLike(filters.search), mode: 'insensitive' as const };
      and.push({
        OR: [{ number: like }, { location: like }, { job_description: like }, { inspection_equipment: { some: { tag: like } } }],
      });
    }
    return where;
  }

  // ---------- presentation ----------

  private async counts(ids: bigint[]): Promise<Map<string, { yes: number; no: number; na: number; total: number }>> {
    const map = new Map<string, { yes: number; no: number; na: number; total: number }>();
    if (ids.length === 0) return map;
    // @area-scope-exempt: inspection_answers has no area_id; the ids come from area-scoped inspections
    const groups = await this.prisma.db.inspection_answers.groupBy({
      by: ['inspection_id', 'answer'],
      where: { inspection_id: { in: ids } },
      _count: { _all: true },
    });
    for (const g of groups) {
      const entry = map.get(String(g.inspection_id)) ?? { yes: 0, no: 0, na: 0, total: 0 };
      entry.total += g._count._all;
      if (g.answer === 'YES') entry.yes += g._count._all;
      else if (g.answer === 'NO') entry.no += g._count._all;
      else if (g.answer === 'NA') entry.na += g._count._all;
      map.set(String(g.inspection_id), entry);
    }
    return map;
  }

  /** `WorkInspectionResource::answer` for a set of answer rows (photos newest-last, one query). */
  private async presentAnswers(
    answers: {
      id: bigint;
      answer: string | null;
      note: string | null;
      version: number;
      updated_at: Date | null;
      checklist_items: { group_name: string; text: string };
    }[],
  ): Promise<Json[]> {
    const photos = new Map<string, Json[]>();
    if (answers.length > 0) {
      const rows = await this.prisma.db.attachments.findMany({
        where: { attachable_type: INSPECTION_ANSWER_MORPH, attachable_id: { in: answers.map((a) => a.id) }, kind: 'photo' },
        orderBy: { id: 'asc' },
      });
      const presented = await this.attachments.present(rows);
      rows.forEach((row, i) => photos.set(String(row.attachable_id), [...(photos.get(String(row.attachable_id)) ?? []), presented[i]]));
    }
    return answers.map((a) => ({
      id: Number(a.id),
      group: a.checklist_items.group_name,
      text: a.checklist_items.text,
      answer: a.answer,
      note: a.note,
      version: a.version,
      updated_at: iso(a.updated_at),
      photos: photos.get(String(a.id)) ?? [],
    }));
  }

  private async present(rows: InspectionRow[], withAnswers: boolean): Promise<Json[]> {
    const counts = await this.counts(rows.map((r) => r.id));
    const answers = new Map<string, Json[]>();
    if (withAnswers && rows.length > 0) {
      const found = await this.prisma.db.inspection_answers.findMany({
        // @area-scope-exempt: inspection_answers has no area_id; the ids come from area-scoped inspections
        where: { inspection_id: { in: rows.map((r) => r.id) } },
        include: { checklist_items: { select: { group_name: true, text: true, sort_order: true, id: true } } },
        orderBy: { id: 'asc' },
      });
      for (const row of rows) {
        const own = found
          .filter((a) => a.inspection_id === row.id)
          .sort((a, b) => a.checklist_items.sort_order - b.checklist_items.sort_order || Number(a.id - b.id));
        answers.set(String(row.id), await this.presentAnswers(own));
      }
    }
    return rows.map((r) => {
      const c = counts.get(String(r.id)) ?? { yes: 0, no: 0, na: 0, total: 0 };
      return {
        id: Number(r.id),
        number: r.number,
        date: ymd(r.date),
        area_id: Number(r.area_id),
        area: r.areas.name,
        location: r.location,
        plant_area_id: nullableNum(r.plant_area_id),
        job_description: r.job_description,
        worker_count: r.worker_count,
        inspector: r.inspector_name,
        template: r.checklist_templates.name,
        template_version: r.template_version,
        status: r.status,
        wizard_step: r.wizard_step,
        version: r.version,
        deleted_at: iso(r.deleted_at),
        deletion_reason: r.deletion_reason,
        acknowledger: r.acknowledger_name,
        acknowledged_at: iso(r.acknowledged_at),
        updated_at: iso(r.updated_at),
        equipment: r.inspection_equipment.map((e) => ({ id: Number(e.equipment_id), tag: e.tag })),
        counts: { yes: c.yes, no: c.no, na: c.na, blank: c.total - c.yes - c.no - c.na },
        ...(withAnswers ? { answers: answers.get(String(r.id)) ?? [] } : {}),
      };
    });
  }

  // ---------- reading ----------

  async list(user: AreaUser, rawQuery: Row, path: string): Promise<Paginated<Json>> {
    const { filters, page, perPage, query } = await this.filters(rawQuery);
    const where = await this.listWhere(user, filters);
    // @area-scope-exempt: `where` comes from listWhere(), which ANDs the area scope into every list
    const total = await this.prisma.db.inspections.count({ where });
    const rows = await this.prisma.db.inspections.findMany({
      where,
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
      include: INCLUDE,
    });
    return paginate({ items: await this.present(rows, false), total, page, perPage, path, query });
  }

  private async findRecord(user: AreaUser, id: number | bigint, withTrashed: boolean): Promise<InspectionRow> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.inspections.findFirst({
            where: { ...(withTrashed ? WITH_TRASHED : {}), AND: [{ id: key }, await this.areas.visibleTo(user)] },
            include: INCLUDE,
          });
    if (!row) throw this.notFound(id);
    return row;
  }

  /** The owner can open a deleted inspection (trashed view); a viewer gets 404. */
  async detail(user: AreaUser, id: number): Promise<Json> {
    return (await this.present([await this.findRecord(user, id, user.role === ROLE_OWNER)], true))[0];
  }

  // ---------- statistics ----------

  /** `WorkInspectionService::stats`: coverage of the weekdays of the period (or the dashboard range), up to today. */
  async stats(user: AreaUser, filters: InspectionFilters): Promise<Json> {
    const today = this.clock.today();
    let first: string;
    let last: string;
    const scopeFilters: InspectionFilters = { area_id: filters.area_id ?? null };
    if (filters.date_from && filters.date_to) {
      first = filters.date_from;
      last = filters.date_to < today ? filters.date_to : today;
      scopeFilters.date_from = filters.date_from;
      scopeFilters.date_to = filters.date_to;
    } else {
      const period = filters.period ?? this.clock.period();
      const bounds = this.clock.monthBounds(period);
      first = bounds.first;
      last = bounds.last < today ? bounds.last : today;
      scopeFilters.period = period;
    }
    const base = await this.scope(user, scopeFilters, null);
    const live = { ...base, deleted_at: null };
    const submittedStatuses = { in: ['Submitted', 'Acknowledged'] };
    // @area-scope-exempt: `base` carries the area scope (scope() -> visibleTo)
    const submitted = await this.prisma.db.inspections.count({ where: { AND: [base, { status: submittedStatuses }] } });
    // @area-scope-exempt: `base` carries the area scope
    const drafts = await this.prisma.db.inspections.count({ where: { AND: [base, { status: 'Draft' }] } });
    // @area-scope-exempt: inspection_answers has no area_id; the inspections come from the scoped `live` filter
    const noAnswers = await this.prisma.db.inspection_answers.count({
      where: { answer: 'NO', inspections: { AND: [live, { status: submittedStatuses }] } },
    });
    let workdays = 0;
    for (let day = new Date(`${first}T00:00:00Z`); day <= new Date(`${last}T00:00:00Z`); day = new Date(day.getTime() + 86_400_000)) {
      const dow = day.getUTCDay();
      if (dow >= 1 && dow <= 5) workdays += 1;
    }
    // @area-scope-exempt: `base` carries the area scope
    const dates = await this.prisma.db.inspections.findMany({
      where: {
        AND: [base, { status: submittedStatuses }, { date: { gte: new Date(`${first}T00:00:00Z`), lte: new Date(`${last}T00:00:00Z`) } }],
      },
      select: { date: true },
      distinct: ['date'],
    });
    const covered = dates.filter((d) => d.date.getUTCDay() >= 1 && d.date.getUTCDay() <= 5).length;
    return {
      submitted,
      drafts,
      no_answers: noAnswers,
      workdays,
      covered,
      coverage_pct: workdays > 0 ? Math.round((1000 * covered) / workdays) / 10 : null,
    };
  }

  // ---------- dashboard helpers (M9) ----------

  /**
   * `WorkInspectionService::awaitingAcknowledgement` (dashboard): Submitted inspections with at least one NO answer that nobody
   * acknowledged yet (the same rule as `acknowledge()`), all months, oldest first, area scoped.
   */
  async awaitingAcknowledgement(
    user: AreaUser,
    areaId: number | null,
    examples = 3,
  ): Promise<{ count: number; examples: { id: number; number: string | null; date: string }[] }> {
    const and: Prisma.inspectionsWhereInput[] = [
      await this.areas.visibleTo(user),
      { deleted_at: null, status: 'Submitted', inspection_answers: { some: { answer: 'NO', deleted_at: null } } },
    ];
    if (areaId !== null) and.push({ area_id: BigInt(areaId) });
    // @area-scope-exempt: `and` carries the area scope (visibleTo)
    const count = await this.prisma.db.inspections.count({ where: { AND: and } });
    if (count === 0) return { count, examples: [] };
    // @area-scope-exempt: `and` carries the area scope (visibleTo)
    const rows = await this.prisma.db.inspections.findMany({
      where: { AND: and },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: examples,
      select: { id: true, number: true, date: true },
    });
    return { count, examples: rows.map((r) => ({ id: Number(r.id), number: r.number, date: r.date.toISOString().slice(0, 10) })) };
  }

  /**
   * `WorkInspectionService::areasWithoutInspectionOn` (dashboard): of the given areas (already scoped by the caller), those with a
   * Published checklist template and no Submitted / Acknowledged inspection dated `date`.
   */
  async areasWithoutInspectionOn(areaIds: bigint[], date: string): Promise<bigint[]> {
    if (areaIds.length === 0) return [];
    // @area-scope-exempt: the caller passes area ids it already scoped to the user
    const templates = await this.prisma.db.checklist_templates.findMany({
      where: { area_id: { in: areaIds }, status: TEMPLATE_PUBLISHED },
      select: { area_id: true },
      distinct: ['area_id'],
    });
    const withTemplate = templates.map((t) => t.area_id);
    if (withTemplate.length === 0) return [];
    // @area-scope-exempt: only the areas that passed the caller's scope
    const done = await this.prisma.db.inspections.findMany({
      where: { area_id: { in: withTemplate }, date: new Date(`${date}T00:00:00Z`), status: { in: ['Submitted', 'Acknowledged'] } },
      select: { area_id: true },
      distinct: ['area_id'],
    });
    const doneIds = new Set(done.map((d) => String(d.area_id)));
    return withTemplate.filter((id) => !doneIds.has(String(id)));
  }

  // ---------- writing ----------

  /** `WorkInspectionService::start`: a Draft from the area's latest Published template, one blank answer per item. */
  async start(user: NamedUser, body: unknown): Promise<Json> {
    const input = asInput(body);
    normaliseIntegers(input, ['area_id']);
    await validate(input, { area_id: ['required', 'integer', 'min:1'] });
    const areaId = toBigIntId(input.area_id);
    await this.areas.authorize(user, areaId); // 403
    if (areaId === null) throw new Error('unreachable'); // authorize() refused a malformed area id
    const id = await this.prisma.db.$transaction(
      async (tx) => {
        // @area-scope-exempt: the area was authorised above; the row lock keeps a parallel deactivation out
        const active = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM areas WHERE id = ${areaId} AND is_active = true FOR UPDATE`;
        if (active.length === 0) throw validationException({ area_id: ['Choose an active area.'] });
        // @area-scope-exempt: the area was authorised above
        const template = await tx.checklist_templates.findFirst({
          where: { area_id: areaId, status: 'Published' },
          orderBy: { version: 'desc' },
          include: { checklist_items: { where: { deleted_at: null }, orderBy: [{ sort_order: 'asc' }, { id: 'asc' }] } },
        });
        if (!template || template.checklist_items.length === 0) {
          throw validationException({ area_id: ['Publish a checklist template for this area first.'] });
        }
        const inspection = await tx.inspections.store({
          area_id: areaId,
          date: new Date(`${this.clock.today()}T00:00:00Z`),
          status: 'Draft',
          checklist_template_id: template.id,
          template_version: template.version,
          inspector_id: BigInt(user.id),
          inspector_name: user.name,
        });
        for (const item of template.checklist_items) {
          await tx.inspection_answers.store({ inspection_id: inspection.id, checklist_item_id: item.id });
        }
        return inspection.id as bigint;
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
    return this.detail(user, Number(id));
  }

  /** The inspection (non-deleted, visible) under a row lock, as a Draft; 404 / 409 `Only drafts can be edited.` Also used by the answer photo writes. */
  async lockDraft(tx: AttachableTx, user: AreaUser, id: number | bigint): Promise<Prisma.inspectionsGetPayload<object>> {
    const key = toBigIntId(id);
    if (key === null) throw this.notFound(id);
    // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
    await tx.$queryRaw`SELECT id FROM inspections WHERE id = ${key} FOR UPDATE`;
    const row = await tx.inspections.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
    if (!row) throw this.notFound(id);
    if (row.status !== 'Draft') throw conflict(ONLY_DRAFTS);
    return row;
  }

  private editDraft<T>(
    user: AreaUser,
    id: number,
    work: (tx: AttachableTx, inspection: Prisma.inspectionsGetPayload<object>) => Promise<T>,
  ): Promise<T> {
    return this.prisma.db.$transaction(async (tx) => work(tx, await this.lockDraft(tx, user, id)), { timeout: 60_000, maxWait: 15_000 });
  }

  /** `InspectionRequest` rules for the draft header (`ResolvesPlantArea::validated` included). */
  private async header(body: unknown): Promise<{
    version: number;
    date: string;
    location: string | null;
    plant_area_id: bigint | null;
    job_description: string | null;
    worker_count: number | null;
    equipment_ids: bigint[];
    wizard_step: number;
  }> {
    const input: Input = asInput(body);
    const errors = await check(input, {
      version: ['required', 'integer', 'min:0'],
      date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
      plant_area_id: ['nullable', 'integer', this.rules.exists('plant_areas', { withoutTrashed: true })],
      location: ['nullable', 'nullable', 'string', 'max:255'],
      job_description: ['nullable', 'string', 'max:2000'],
      worker_count: ['nullable', 'integer', 'between:1,10000'],
      equipment_ids: [present(), 'array', list(), 'max:50'],
      'equipment_ids.*': ['required', 'integer', 'min:1', 'distinct'],
      wizard_step: ['required', 'integer', 'between:1,3'],
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    let location = (input.location as string | null | undefined) ?? null;
    const plantKey = toBigIntId(input.plant_area_id);
    let plantAreaId: bigint | null = null;
    if (plantKey !== null) {
      // @area-scope-exempt: plant areas are a global master
      const plant = await this.prisma.db.plant_areas.findFirst({ where: { id: plantKey }, select: { name: true } });
      plantAreaId = plantKey;
      if (plant) location = plant.name;
    }
    return {
      version: Number(input.version),
      date: input.date as string,
      location,
      plant_area_id: plantAreaId,
      job_description: (input.job_description as string | null | undefined) ?? null,
      worker_count: input.worker_count === null || input.worker_count === undefined ? null : Number(input.worker_count),
      equipment_ids: (input.equipment_ids as (string | number)[]).map((v) => BigInt(v)),
      wizard_step: Number(input.wizard_step),
    };
  }

  async saveHeader(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const data = await this.header(body); // the FormRequest answers first (422), then the scoped lookup (404)
    await this.editDraft(user, id, async (tx, inspection) => {
      if (inspection.version !== data.version) throw conflict('The draft header has changed. Reload before saving.');
      const original = await tx.inspection_equipment.findMany({ where: { inspection_id: inspection.id } });
      const originalTags = new Map(original.map((e) => [String(e.equipment_id), e.tag]));
      const missing = data.equipment_ids.filter((e) => !originalTags.has(String(e)));
      // @area-scope-exempt: only equipment of the inspection's own (already authorised) area can be added
      const fresh = await tx.equipment.findMany({
        where: { area_id: inspection.area_id, id: { in: missing } },
        select: { id: true, tag: true },
      });
      const freshTags = new Map(fresh.map((e) => [String(e.id), e.tag]));
      const tags = new Map<string, string>();
      for (const equipmentId of data.equipment_ids) {
        const tag = originalTags.get(String(equipmentId)) ?? freshTags.get(String(equipmentId));
        if (tag === undefined) throw validationException({ equipment_ids: ['Choose tags from this inspection area.'] });
        tags.set(String(equipmentId), tag);
      }
      await tx.inspections.modify(inspection.id, {
        date: new Date(`${data.date}T00:00:00Z`),
        location: data.location,
        plant_area_id: data.plant_area_id,
        job_description: data.job_description,
        worker_count: data.worker_count,
        wizard_step: data.wizard_step,
        version: inspection.version + 1,
      });
      const wanted = new Set(tags.keys());
      const drop = original.filter((e) => !wanted.has(String(e.equipment_id))).map((e) => e.equipment_id);
      if (drop.length > 0)
        await tx.inspection_equipment.deleteMany({ where: { inspection_id: inspection.id, equipment_id: { in: drop } } });
      const add = [...tags.entries()].filter(([equipmentId]) => !originalTags.has(equipmentId));
      if (add.length > 0) {
        await tx.inspection_equipment.createMany({
          data: add.map(([equipmentId, tag]) => ({ inspection_id: inspection.id, equipment_id: BigInt(equipmentId), tag })),
        });
      }
      const before = [...originalTags.values()].sort();
      const after = [...tags.values()].sort();
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        await logUpdated(tx, this.clock, INSPECTION_MORPH, inspection.id, { equipment: before }, { equipment: after });
      }
    });
    return this.detail(user, id);
  }

  /** `$i->touch()`: updated_at / updated_by of the inspection (no audit row: only timestamps change). */
  private async touch(tx: AttachableTx, inspectionId: bigint, userId: number): Promise<void> {
    const now = this.clock.nowSeconds();
    // @area-scope-exempt: the inspection was locked through the area scope in lockDraft()
    await tx.$executeRaw`UPDATE inspections SET updated_at = ${now}::timestamp, updated_by = ${BigInt(userId)} WHERE id = ${inspectionId}`;
  }

  async saveAnswer(user: AreaUser, id: number, answerId: number, body: unknown): Promise<Json> {
    const input = asInput(body);
    await validate(input, {
      answer: [present(), 'nullable', inList(ANSWERS)],
      note: ['nullable', 'string', 'max:2000'],
      version: ['required', 'integer', 'min:0'],
    });
    return this.editDraft(user, id, async (tx, inspection) => {
      const key = toBigIntId(answerId);
      const answer = key === null ? null : await tx.inspection_answers.findFirst({ where: { id: key, inspection_id: inspection.id } });
      if (!answer) throw new NotFoundException(`No query results for model [${INSPECTION_ANSWER_MORPH}] ${String(answerId)}`);
      if (answer.version !== Number(input.version)) throw conflict('This answer has changed. Reload before saving.');
      await tx.inspection_answers.modify(answer.id, {
        answer: (input.answer as string | null) ?? null,
        note: (input.note as string | null | undefined) ?? null,
        version: answer.version + 1,
      });
      await this.touch(tx, inspection.id, user.id);
      const fresh = await tx.inspection_answers.findFirstOrThrow({
        where: { id: answer.id },
        include: { checklist_items: { select: { group_name: true, text: true } } },
      });
      return (await this.presentAnswers([fresh]))[0];
    });
  }

  async submit(user: AreaUser, id: number): Promise<Json> {
    await this.prisma.db.$transaction(
      async (tx) => {
        const key = toBigIntId(id);
        if (key === null) throw this.notFound(id);
        // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
        await tx.$queryRaw`SELECT id FROM inspections WHERE id = ${key} FOR UPDATE`;
        const inspection = await tx.inspections.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
        if (!inspection) throw this.notFound(id);
        if (inspection.status !== 'Draft') return; // an interrupted response can be retried without consuming another number

        const errors: Record<string, string[]> = {};
        const equipment = await tx.inspection_equipment.count({ where: { inspection_id: inspection.id } });
        if (
          (inspection.location ?? '').trim() === '' ||
          (inspection.job_description ?? '').trim() === '' ||
          !inspection.worker_count ||
          equipment === 0
        ) {
          errors.header = ['Enter location, job, equipment and worker count.'];
        }
        const answers = await tx.inspection_answers.findMany({ where: { inspection_id: inspection.id }, orderBy: { id: 'asc' } });
        const photoGroups =
          answers.length === 0
            ? []
            : await tx.attachments.groupBy({
                by: ['attachable_id'],
                where: { attachable_type: INSPECTION_ANSWER_MORPH, attachable_id: { in: answers.map((a) => a.id) }, kind: 'photo' },
                _count: { _all: true },
              });
        const photos = new Map(photoGroups.map((g) => [String(g.attachable_id), g._count._all]));
        for (const answer of answers) {
          if (answer.answer === null) errors[`answers.${answer.id}`] = ['Select YES, NO or N/A.'];
          else if (answer.answer === 'NO' && ((answer.note ?? '').trim() === '' || !photos.get(String(answer.id)))) {
            errors[`answers.${answer.id}`] = ['Enter the condition and action taken and attach a photo.'];
          }
        }
        if (answers.length === 0) errors.header = ['The checklist has no items.'];
        if (Object.keys(errors).length > 0) throw validationException(errors);

        const number = await this.numbers.next('INS', inspection.date.getUTCFullYear(), tx as unknown as Prisma.TransactionClient);
        await tx.inspections.modify(inspection.id, { number, status: 'Submitted', wizard_step: 3 });
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
    return this.detail(user, id);
  }

  async acknowledge(user: NamedUser, id: number): Promise<Json> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM inspections WHERE id = ${key} FOR UPDATE`;
      const inspection = await tx.inspections.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!inspection) throw this.notFound(id);
      if (inspection.status === 'Acknowledged') return;
      const hasNo = (await tx.inspection_answers.count({ where: { inspection_id: inspection.id, answer: 'NO' } })) > 0;
      if (inspection.status !== 'Submitted' || !hasNo) throw conflict('Only submitted inspections with a NO answer need acknowledgment.');
      await tx.inspections.modify(inspection.id, {
        status: 'Acknowledged',
        acknowledged_by: BigInt(user.id),
        acknowledger_name: user.name,
        acknowledged_at: this.clock.nowSeconds(),
      });
    });
    return this.detail(user, id);
  }

  private async reason(body: unknown): Promise<string> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Row) : {};
    await validate(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    return input.reason as string;
  }

  async destroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const reason = await this.reason(body);
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM inspections WHERE id = ${key} FOR UPDATE`;
      const row = await tx.inspections.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!row) throw this.notFound(id);
      await tx.inspections.modify(key, { deletion_reason: reason });
      await tx.inspections.trash(key);
    });
  }

  /** F-02: bring a soft-deleted inspection back (number, answers, photos and activity links are unchanged). */
  async restore(user: AreaUser, id: number): Promise<Json> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM inspections WHERE id = ${key} FOR UPDATE`;
      const row = await tx.inspections.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
      if (!row) throw this.notFound(id);
      if (row.deleted_at !== null) {
        await tx.inspections.modify(key, { deletion_reason: null }, { trashed: true });
        await tx.inspections.restore(key);
      }
    });
    return this.detail(user, id);
  }

  /** F-02: permanent delete of an already soft-deleted inspection: 409 when not deleted yet or still linked to an activity. */
  async forceDestroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const reason = await this.reason(body);
    const row = await this.findRecord(user, id, true);
    if (row.deleted_at !== null) {
      // @area-scope-exempt: the inspection was resolved through the user's areas (findRecord)
      const linked = await this.prisma.db.tech_activities.count({ where: { ...WITH_TRASHED, inspection_id: row.id } });
      if (linked > 0) throw conflict(STILL_LINKED);
    }
    // @area-scope-exempt: inspection_answers has no area_id; the inspection was resolved through the user's areas
    const answerIds = (
      await this.prisma.db.inspection_answers.findMany({ where: { ...WITH_TRASHED, inspection_id: row.id }, select: { id: true } })
    ).map((a) => a.id);
    if (row.deleted_at === null) throw new HttpException({ message: HARD_DELETE_NOT_ALLOWED }, 409);
    try {
      // @area-scope-exempt: `row` was resolved through findRecord(), i.e. the user's areas
      await this.prisma.db.$transaction((tx) => tx.inspections.forceDelete(row.id, reason));
    } catch (error) {
      if (isForeignKeyViolation(error)) throw conflict(STILL_REFERENCED);
      throw error;
    }
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: 'inspections', id, reason }));
    for (const answerId of answerIds) await this.attachments.purgeFor(INSPECTION_ANSWER_MORPH, answerId);
  }
}
