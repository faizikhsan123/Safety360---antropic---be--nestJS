import { HttpException, Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { check, inList, regex, type RuleFn } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso, ymd } from '../master/master.casts';
import { SHARED_EQUIPMENT_SUBMISSION_STATUSES } from '../master/master-options';
import { asInput, conflict } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { keyedArray } from '../ppe/ppe.rules';
import { normalizeQuery } from '../training/normalize-query';
import { DRAFT, MAX_PENDING, SUBMITTED } from '../tools/tools.constants';
import {
  modelNotFound,
  n,
  text,
  periodBounds,
  periodLabel,
  PERIOD_MESSAGE,
  PERIOD_PATTERN,
  type Json,
  type Row,
} from '../tools/tools.support';
import { resultLabel, SharedEquipmentService } from './shared-equipment.service';

type Counts = { available: number; not_available: number; broken: number; total: number; not_checked: number };
const SORTS = ['period', 'submitted_at', 'status', 'updated_at'];
const COUNT_KEYS = ['available', 'not_available', 'broken', 'total', 'not_checked'] as const;

/**
 * Monthly submission of the shared equipment check, one per area and month, and its history (Laravel
 * `SharedEquipmentSubmissionService`). Submit and reopen share one lock with every check write (`lockMonth`), so a check can never
 * land in a month while it is being submitted. Area scoped: a submission outside the user's areas is 404.
 */
@Injectable()
export class SharedEquipmentSubmissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly units: SharedEquipmentService,
    private readonly clock: ClockService,
  ) {}

  private async findRow(user: AreaUser, id: number | bigint): Promise<Row & { id: bigint }> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.shared_equipment_submissions.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
    if (!row) throw modelNotFound('SharedEquipmentSubmission', id);
    return row;
  }

  /**
   * `SharedEquipmentSubmissionService::areasNotSubmitted` (dashboard): of the given areas (already scoped by the caller), those with
   * checkable units (Active, in an Active category) and no submitted check for the month.
   */
  async areasNotSubmitted(areaIds: bigint[], period: string): Promise<bigint[]> {
    if (areaIds.length === 0) return [];
    // @area-scope-exempt: the caller passes area ids it already scoped to the user
    const units = await this.prisma.$queryRaw<{ area_id: bigint }[]>`SELECT DISTINCT e.area_id FROM shared_equipment e
      WHERE e.deleted_at IS NULL AND e.status = 'Active' AND e.area_id IN (${Prisma.join(areaIds)})
      AND e.category_id IN (SELECT id FROM shared_equipment_categories WHERE status = 'Active' AND deleted_at IS NULL)`;
    const withUnits = units.map((u) => u.area_id);
    if (withUnits.length === 0) return [];
    // @area-scope-exempt: only the areas that passed the caller's scope
    const done = await this.prisma.db.shared_equipment_submissions.findMany({
      where: { area_id: { in: withUnits }, period, status: SUBMITTED },
      select: { area_id: true },
    });
    const doneIds = new Set(done.map((d) => String(d.area_id)));
    return withUnits.filter((id) => !doneIds.has(String(id)));
  }

  /** Live counts of the DRAFT submissions (Active units of the area and their checks of that month). */
  private async liveCounts(rows: Row[]): Promise<Map<string, Counts>> {
    const drafts = rows.filter((r) => r.status !== SUBMITTED);
    const result = new Map<string, Counts>();
    if (drafts.length === 0) return result;
    const areaIds = [...new Set(drafts.map((d) => d.area_id as bigint))];
    const periods = [...new Set(drafts.map((d) => d.period as string))];
    // @area-scope-exempt: the areas come from submissions already read through the area scope
    const totals = await this.prisma.$queryRaw<{ area_id: bigint; n: bigint }[]>`SELECT e.area_id, count(*) AS n FROM shared_equipment e
      WHERE e.deleted_at IS NULL AND e.status = 'Active' AND e.area_id IN (${Prisma.join(areaIds)})
      AND e.category_id IN (SELECT id FROM shared_equipment_categories WHERE status = 'Active' AND deleted_at IS NULL) GROUP BY e.area_id`;
    // @area-scope-exempt: the areas come from submissions already read through the area scope
    const results = await this.prisma.$queryRaw<{ area_id: bigint; period: string; result: string; n: bigint }[]>`
      SELECT k.area_id, k.period, k.result, count(*) AS n FROM shared_equipment_checks k JOIN shared_equipment e ON e.id = k.shared_equipment_id
      WHERE k.deleted_at IS NULL AND e.deleted_at IS NULL AND e.status = 'Active'
      AND e.category_id IN (SELECT id FROM shared_equipment_categories WHERE status = 'Active' AND deleted_at IS NULL)
      AND k.area_id IN (${Prisma.join(areaIds)}) AND k.period IN (${Prisma.join(periods)})
      GROUP BY k.area_id, k.period, k.result`;
    const totalBy = new Map(totals.map((t) => [String(t.area_id), n(t.n)]));
    for (const s of drafts) {
      const counts = { available: 0, not_available: 0, broken: 0 };
      for (const r of results) {
        if (String(r.area_id) === String(s.area_id) && r.period === s.period) counts[r.result as keyof typeof counts] = n(r.n);
      }
      const total = totalBy.get(String(s.area_id)) ?? 0;
      result.set(String(s.id), {
        ...counts,
        total,
        not_checked: Math.max(0, total - (counts.available + counts.not_available + counts.broken)),
      });
    }
    return result;
  }

  private async present(rows: Row[]): Promise<Json[]> {
    const live = await this.liveCounts(rows);
    const areas = await this.prisma.db.areas.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.area_id as bigint))] }, deleted_at: undefined },
      select: { id: true, code: true, name: true },
    });
    const submitters = await this.prisma.auth_user.findMany({
      where: {
        id: {
          in: rows
            .map((r) => r.submitted_by)
            .filter((v) => v !== null && v !== undefined)
            .map(Number),
        },
      },
      select: { id: true, name: true },
    });
    const areaBy = new Map(areas.map((a) => [String(a.id), a]));
    const userBy = new Map(submitters.map((u) => [String(u.id), u]));
    return rows.map((s) => {
      const area = areaBy.get(String(s.area_id));
      const submitter = s.submitted_by ? userBy.get(text(s.submitted_by)) : undefined;
      const source = (s.status === SUBMITTED ? (s.counts as Record<string, unknown> | null) : live.get(String(s.id))) ?? {};
      return {
        id: n(s.id),
        area: area ? { id: n(area.id), code: area.code, name: area.name } : null,
        period: s.period,
        period_label: periodLabel(s.period as string),
        status: s.status,
        status_label: (SHARED_EQUIPMENT_SUBMISSION_STATUSES as Record<string, string>)[s.status as string] ?? s.status,
        submitted_at: iso(s.submitted_at),
        submitted_by: submitter ? { id: n(submitter.id), name: submitter.name } : null,
        note: s.note ?? null,
        counts: Object.fromEntries(COUNT_KEYS.map((k) => [k, Number((source as Record<string, unknown>)[k] ?? 0)])),
        reopened_at: iso(s.reopened_at),
        reopen_reason: s.reopen_reason ?? null,
        created_at: iso(s.created_at),
        updated_at: iso(s.updated_at),
      };
    });
  }

  async index(user: AreaUser, raw: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const query = normalizeQuery(raw) as Row;
    const errors = await check(
      query,
      {
        filter: ['sometimes', keyedArray],
        'filter.area_id': ['nullable', 'integer', 'min:1'],
        'filter.year': ['nullable', regex(/^20[0-9]{2}$/)],
        'filter.status': ['nullable', inList(Object.keys(SHARED_EQUIPMENT_SUBMISSION_STATUSES))],
        sort: ['nullable', 'string', 'max:30'],
      },
      { 'filter.year.regex': 'The year must look like 2026.' },
    );
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Row;
    const given = (v: unknown) => v !== undefined && v !== null && v !== '';
    const and: Prisma.shared_equipment_submissionsWhereInput[] = [await this.areas.visibleTo(user)];
    if (given(filter.area_id)) and.push({ area_id: toBigIntId(filter.area_id) ?? -1n });
    if (given(filter.year)) and.push({ period: { gte: `${String(filter.year)}-01`, lte: `${String(filter.year)}-12` } });
    if (given(filter.status)) and.push({ status: String(filter.status) });
    const sort = typeof query.sort === 'string' ? query.sort : '';
    const column = sort.replace(/^-/, '');
    const first: Prisma.shared_equipment_submissionsOrderByWithRelationInput =
      sort !== '' && SORTS.includes(column) ? { [column]: sort.startsWith('-') ? 'desc' : 'asc' } : { period: 'desc' };
    const perPageRaw = Number.parseInt(text(query.per_page), 10);
    const perPage = perPageRaw > 0 ? Math.min(perPageRaw, 100) : 25;
    const pageRaw = Number.parseInt(text(query.page), 10);
    const page = pageRaw >= 1 ? pageRaw : 1;
    const where = { AND: and };
    // @area-scope-exempt: `where` ANDs the area scope (areas.visibleTo)
    const total = await this.prisma.db.shared_equipment_submissions.count({ where });
    // @area-scope-exempt: `where` ANDs the area scope (areas.visibleTo)
    const rows = await this.prisma.db.shared_equipment_submissions.findMany({
      where,
      orderBy: [first, { area_id: 'asc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
    });
    return paginate({ items: await this.present(rows), total, page, perPage, path, query: raw });
  }

  async show(user: AreaUser, id: number | bigint): Promise<Json> {
    return (await this.present([await this.findRow(user, id)]))[0];
  }

  /** The submission and its rows: the snapshot of a submitted month, the live rows of a draft. */
  async detail(user: AreaUser, id: number | bigint): Promise<Json> {
    const submission = await this.findRow(user, id);
    const [resource] = await this.present([submission]);
    const row = (
      unitId: number,
      category: Json,
      name: string,
      code: string,
      result: string | null,
      note: unknown,
      checkedOn: unknown,
    ): Json => ({
      shared_equipment_id: unitId,
      category: { id: category.id, name: category.name },
      name,
      code,
      result,
      result_label: resultLabel(result),
      note: note ?? null,
      checked_on: checkedOn ?? null,
    });
    let rows: Json[];
    if (submission.status === SUBMITTED) {
      rows = ((Array.isArray(submission.snapshot) ? submission.snapshot : []) as Record<string, unknown>[]).map((s) =>
        row(
          Number(s.shared_equipment_id),
          { id: Number(s.category_id ?? 0), name: text(s.category) },
          s.name as string,
          s.code as string,
          (s.result as string | null) ?? null,
          s.note,
          s.checked_on,
        ),
      );
    } else {
      const live = (await this.units.checks(user, { area_id: String(submission.area_id), period: submission.period as string })).data;
      rows = live.map((r) => {
        const c = r.check as Json | null;
        return row(
          r.id as number,
          r.category as Json,
          r.name as string,
          r.code as string,
          (c?.result as string | undefined) ?? null,
          c?.note,
          c?.checked_on,
        );
      });
    }
    return { ...resource, rows };
  }

  /** `SharedEquipmentSubmitRequest` + submit (idempotent: an already submitted month is returned unchanged). */
  async submit(user: AreaUser, body: unknown): Promise<Json> {
    const input = asInput(body);
    const areaExists: RuleFn = async (value, ctx) => {
      if (!/^[+-]?\d{1,18}$/.test(String(value))) return null;
      return (await this.prisma.db.areas.count({ where: { id: BigInt(String(value)) } })) > 0
        ? null
        : ctx.message('exists', 'The selected area id is invalid.');
    };
    const errors = await check(
      input,
      {
        area_id: ['required', 'integer', areaExists],
        period: ['required', 'string', regex(PERIOD_PATTERN), periodBounds(this.clock)],
        note: ['nullable', 'string', 'max:500'],
      },
      { 'period.regex': PERIOD_MESSAGE },
    );
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const areaKey = toBigIntId(input.area_id) as bigint;
    const period = input.period as string;
    const note = (input.note as string | null | undefined) ?? null;

    const id = await this.prisma.db.$transaction(async (tx) => {
      const visible = await this.areas.areaIds(user);
      const area = await tx.areas.findFirst({ where: { id: areaKey } });
      if (!area || (user.role !== ROLE_OWNER && !visible.includes(areaKey))) throw modelNotFound('Area', input.area_id);
      const submission = await this.units.lockMonth(tx, area.id, period);
      if (submission?.status === SUBMITTED) return submission.id;

      const unitIds = await this.units.checkableIds([area.id]);
      if (unitIds.length === 0) throw validationException({ units: ['This area has no Active units to submit.'] });
      // @area-scope-exempt: the area above was resolved through the area scope
      const unitRows = await tx.shared_equipment.findMany({ where: { id: { in: unitIds } } });
      const unitBy = new Map(unitRows.map((u) => [String(u.id), u]));
      const units = unitIds.map((uid) => unitBy.get(String(uid))).filter((u): u is NonNullable<typeof u> => u !== undefined);
      // @area-scope-exempt: the units of the area above
      const checks = await tx.shared_equipment_checks.findMany({ where: { shared_equipment_id: { in: unitIds }, period } });
      const checkBy = new Map(checks.map((c) => [String(c.shared_equipment_id), c]));
      const categories = await tx.shared_equipment_categories.findMany({
        where: { id: { in: [...new Set(units.map((u) => u.category_id as bigint))] } },
      });
      const categoryBy = new Map(categories.map((c) => [String(c.id), c]));

      const pending = units.filter((u) => !checkBy.has(String(u.id)));
      if (pending.length > 0) {
        const label = (u: (typeof units)[number]) => `${u.code} (${u.name})`;
        const text = `${pending.length} of ${units.length} Active ${units.length === 1 ? 'unit has' : 'units have'} no check for ${periodLabel(period)}: ${pending
          .slice(0, 10)
          .map(label)
          .join('; ')}${pending.length > 10 ? `; and ${pending.length - 10} more` : ''}.`;
        throw new HttpException(
          {
            message: `The month cannot be submitted yet. ${text}`,
            errors: { units: [text] },
            pending_units: pending.slice(0, MAX_PENDING).map((u) => {
              const c = categoryBy.get(String(u.category_id));
              return { id: n(u.id), code: u.code, name: u.name, category: { id: c ? n(c.id) : null, name: c?.name ?? '' } };
            }),
          },
          422,
        );
      }
      const counts = { available: 0, not_available: 0, broken: 0, total: units.length };
      const snapshot = units.map((u) => {
        const c = checkBy.get(String(u.id)) as NonNullable<ReturnType<typeof checkBy.get>>;
        counts[c.result as 'available' | 'not_available' | 'broken'] += 1;
        return {
          shared_equipment_id: n(u.id),
          category_id: n(u.category_id),
          category: categoryBy.get(String(u.category_id))?.name ?? '',
          name: u.name,
          code: u.code,
          result: c.result,
          note: c.note,
          checked_on: ymd(c.checked_on),
          check_id: n(c.id),
          check_updated_at: iso(c.updated_at),
        };
      });
      const values = { status: SUBMITTED, submitted_at: this.clock.nowSeconds(), submitted_by: BigInt(user.id), note, counts, snapshot };
      if (!submission) return (await tx.shared_equipment_submissions.store({ area_id: area.id, period, ...values })).id as bigint;
      await tx.shared_equipment_submissions.modify(submission.id, values);
      return submission.id;
    });
    return this.show(user, id);
  }

  async reopen(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const input = asInput(body);
    const errors = await check(input, { reason: ['required', 'string', 'min:5', 'max:500'] });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    await this.prisma.db.$transaction(async (tx) => {
      const seen = await this.findRow(user, id);
      const submission = await this.units.lockMonth(tx, seen.area_id as bigint, seen.period as string);
      if (submission?.status !== SUBMITTED) throw conflict('Only a submitted month can be reopened.');
      await tx.shared_equipment_submissions.modify(submission.id, {
        status: DRAFT,
        reopened_at: this.clock.nowSeconds(),
        reopen_reason: input.reason,
        submitted_at: null,
        submitted_by: null,
        counts: Prisma.DbNull,
        snapshot: Prisma.DbNull,
      });
    });
    return this.show(user, id);
  }
}
