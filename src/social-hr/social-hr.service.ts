import { Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { check, inList, validate, regex, type Input, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { WorkInspectionsService } from '../inspections/work-inspections.service';
import { ymd } from '../master/master.casts';
import { asInput, normaliseIntegers } from '../master/master.rules';
import { dateYm, keyedArray } from '../ppe/ppe.rules';
import { PrismaService } from '../prisma/prisma.service';
import { TbmService } from '../tbm/tbm.service';
import { normalizeQuery } from '../training/normalize-query';
import { SAP_POSITIONS, SHR_GROUPS, TARGET_PER_PERSON } from './social-hr.constants';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;
type Tx = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

const PERIOD = () => [dateYm(), regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/)];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dMY = (value: string): string => `${value.slice(8, 10)}-${MONTHS[Number(value.slice(5, 7)) - 1]}-${value.slice(0, 4)}`;
/** Whole-number percent, rounded half up; null without a denominator. Integer maths, as in Laravel. */
export const percent = (part: number, whole: number): number | null => (whole > 0 ? Math.floor((200 * part + whole) / (2 * whole)) : null);

/**
 * Social & HR (Laravel `SocialHrService` + `SapService`, Phase 16). `contracts.manpower_plan` stays the TOTAL used by Monthly Statistics;
 * `manpower_plans` is its breakdown by level, per month (a mismatch is only a warning, a month without a row does not fall back).
 * Local hiring (BR-10) counts the workers who count as manpower in the month by position `shr_group` x domicile ring x gender.
 */
@Injectable()
export class SocialHrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
    private readonly tbm: TbmService,
    private readonly inspections: WorkInspectionsService,
  ) {}

  private notFound(model: string, id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [App\\Models\\${model}] ${String(id)}`);
  }

  /** The contract of an area the user may see (404 otherwise). */
  async contract(user: AreaUser, id: number | bigint) {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.contracts.findFirst({ where: await this.areas.scopedWhere(user, { id: key }), include: { areas: true } });
    if (!row) throw this.notFound('Contract', id);
    return row;
  }

  private month(period: string): { first: string; last: string } {
    return this.clock.monthBounds(period);
  }

  /** `Worker::scopeCountedAsManpower` */
  private counted(first: string, last: string) {
    return {
      join_date: { lte: new Date(`${last}T00:00:00Z`) },
      status: { not: 'Inactive' },
      OR: [{ end_date: { gte: new Date(`${first}T00:00:00Z`) } }, { end_date: null, status: 'Active' }],
    };
  }

  // ---------- query ----------

  /** `SocialHrFilters::read`: `contract_id` + `period`, flat or as `filter[...]`. */
  private async readFilters(raw: Row, periodRequired = false): Promise<{ contract_id: number; period: string }> {
    const query = normalizeQuery(raw) as Row;
    const own = query.filter !== null && typeof query.filter === 'object' && !Array.isArray(query.filter) ? (query.filter as Row) : {};
    const merged: Row = {
      ...query,
      filter: {
        ...(query.contract_id === undefined ? {} : { contract_id: query.contract_id }),
        ...(query.period === undefined ? {} : { period: query.period }),
        ...own,
      },
    };
    const spec: Spec = {
      filter: ['sometimes', keyedArray],
      'filter.contract_id': ['required', 'integer', 'min:1'],
      'filter.period': [periodRequired ? 'required' : 'nullable', ...PERIOD()],
    };
    await validate(merged, spec, { 'filter.contract_id.required': 'Choose a contract.', 'filter.period.required': 'Choose a month.' });
    const filter = merged.filter as Row;
    return { contract_id: Number(filter.contract_id), period: (filter.period as string | null | undefined) ?? this.clock.period() };
  }

  /** Contracts of the user's areas and, with a contract, the people who can be picked on the SAP sheet. */
  async options(user: AreaUser, rawQuery: Row): Promise<Json> {
    const query = normalizeQuery(rawQuery) as Row;
    await validate(query, { contract_id: ['nullable', 'integer', 'min:1'], period: ['nullable', ...PERIOD()] });
    const contracts = await this.prisma.db.contracts.findMany({
      where: await this.areas.visibleTo(user),
      include: { areas: { select: { code: true } } },
      orderBy: [{ number: 'asc' }, { id: 'asc' }],
    });
    const out: Json = {
      contracts: contracts.map((c) => ({
        id: Number(c.id),
        number: c.number,
        description: c.description,
        area_id: Number(c.area_id),
        area_code: c.areas.code,
        start_date: ymd(c.start_date),
        end_date: ymd(c.end_date),
        manpower_plan: c.manpower_plan,
      })),
    };
    if (query.contract_id !== undefined && query.contract_id !== null) {
      const contract = await this.contract(user, Number(query.contract_id));
      const period = query.period as string | undefined;
      let where: Row = { area_id: contract.area_id, status: 'Active' };
      if (period) {
        const { first, last } = this.month(period);
        where = { area_id: contract.area_id, OR: [{ status: 'Active' }, this.counted(first, last)] };
      }
      // @area-scope-exempt: `contract` was resolved through the user's areas (this.contract)
      const workers = await this.prisma.db.workers.findMany({
        where,
        include: { positions: { select: { name: true } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      out.workers = workers.map((w) => ({ id: Number(w.id), uid: w.uid, name: w.name, position: w.positions?.name ?? null }));
    }
    return out;
  }

  /** The whole page of one contract and month. */
  /** `periodRequired`: the exports demand the month (Laravel `SocialHrFilters::read($request, true)`). */
  async report(user: AreaUser, rawQuery: Row, periodRequired = false): Promise<Json> {
    const { contract_id: contractId, period } = await this.readFilters(rawQuery, periodRequired);
    const contract = await this.contract(user, contractId);
    const plan = await this.findPlan(user, contract.id, period);
    return {
      contract: {
        id: Number(contract.id),
        number: contract.number,
        description: contract.description,
        area: { id: Number(contract.area_id), code: contract.areas.code, name: contract.areas.name },
        start_date: ymd(contract.start_date),
        end_date: ymd(contract.end_date),
        scope_of_work: contract.scope_of_work,
        work_section: contract.work_section,
        sap_department: contract.sap_department,
        manpower_plan_total: contract.manpower_plan,
      },
      period,
      plan: plan === null ? null : this.planData(plan, contract.manpower_plan),
      local_hiring: await this.localHiring(contract.area_id, period, plan),
      sap: await this.sapBlock(user, contract, period),
    };
  }

  private async findPlan(user: AreaUser, contractId: bigint, period: string) {
    return this.prisma.db.manpower_plans.findFirst({
      where: await this.areas.scopedWhere(user, { contract_id: contractId, period }),
    });
  }

  private planData(
    plan: { id: bigint; contract_id: bigint; period: string; management_level: number; skilled_labor: number; helper: number },
    contractTotal: number,
  ): Json {
    const total = plan.management_level + plan.skilled_labor + plan.helper;
    const matches = total === contractTotal;
    return {
      id: Number(plan.id),
      contract_id: Number(plan.contract_id),
      period: plan.period,
      management_level: plan.management_level,
      skilled_labor: plan.skilled_labor,
      helper: plan.helper,
      total,
      contract_total: contractTotal,
      matches_contract_total: matches,
      warning: matches
        ? null
        : `The levels add up to ${total}, but the contract manpower plan is ${contractTotal} (Monthly Statistics keeps using ${contractTotal}).`,
    };
  }

  /** BR-10 (K87: whole numbers, half up). */
  private async localHiring(
    areaId: bigint,
    period: string,
    plan: { management_level: number; skilled_labor: number; helper: number } | null,
  ): Promise<Json> {
    const { first, last } = this.month(period);
    // @area-scope-exempt: `areaId` is the area of a contract already resolved through the user's areas
    const workers = await this.prisma.db.workers.findMany({
      where: { area_id: areaId, ...this.counted(first, last) },
      select: { domicile_ring: true, gender: true, positions: { select: { shr_group: true } } },
    });
    const planned: Record<string, number> = {
      'Management Level': plan?.management_level ?? 0,
      'Skilled Labor': plan?.skilled_labor ?? 0,
      Helper: plan?.helper ?? 0,
    };
    const groups = SHR_GROUPS.map((group) => {
      const members = workers.filter((w) => w.positions?.shr_group === group);
      const ring = (name: string) => members.filter((w) => w.domicile_ring === name).length;
      const total = members.length;
      return {
        group,
        plan: planned[group],
        ring_1: ring('Ring 1'),
        ring_2: ring('Ring 2'),
        ring_3: ring('Ring 3'),
        ring_4: ring('Ring 4'),
        expat: ring('Expat'),
        total,
        female: members.filter((w) => w.gender === 'F').length,
        male: members.filter((w) => w.gender === 'M').length,
        progress_pct: percent(total, planned[group]),
      };
    });
    const sum = (key: 'plan' | 'ring_1' | 'ring_2' | 'ring_3' | 'ring_4' | 'expat' | 'total' | 'female' | 'male') =>
      groups.reduce((t, g) => t + g[key], 0);
    const total = {
      group: 'Total',
      plan: sum('plan'),
      ring_1: sum('ring_1'),
      ring_2: sum('ring_2'),
      ring_3: sum('ring_3'),
      ring_4: sum('ring_4'),
      expat: sum('expat'),
      total: sum('total'),
      female: sum('female'),
      male: sum('male'),
      progress_pct: null as number | null,
    };
    total.progress_pct = percent(total.total, total.plan);
    const percentRow = {
      plan: total.progress_pct,
      ring_1: percent(total.ring_1, total.total),
      ring_2: percent(total.ring_2, total.total),
      ring_3: percent(total.ring_3, total.total),
      ring_4: percent(total.ring_4, total.total),
      expat: percent(total.expat, total.total),
      total: total.total > 0 ? 100 : null,
      female: percent(total.female, total.total),
      male: percent(total.male, total.total),
    };
    return { groups, total, percent_row: percentRow };
  }

  // ---------- manpower plan ----------

  /** Create or replace the plan of a contract month; a mismatch with the contract total is only a warning. */
  async savePlan(user: AreaUser, body: unknown): Promise<Json> {
    const input: Input = asInput(body);
    normaliseIntegers(input, ['contract_id', 'management_level', 'skilled_labor', 'helper']);
    const errors = await check(input, {
      contract_id: ['required', 'integer', 'min:1'],
      period: ['required', ...PERIOD()],
      management_level: ['required', 'integer', 'between:0,9999'],
      skilled_labor: ['required', 'integer', 'between:0,9999'],
      helper: ['required', 'integer', 'between:0,9999'],
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const period = input.period as string;
    return this.prisma.db.$transaction(
      async (tx) => {
        const contract = await this.contract(user, Number(input.contract_id));
        await this.lockContract(tx, contract.id);
        this.assertPeriodInContract(contract, period);
        // @area-scope-exempt: the contract above was resolved through the user's areas, and the plan is looked up by that contract
        const existing = await tx.manpower_plans.findFirst({ where: { contract_id: contract.id, period } });
        const data = {
          contract_id: contract.id,
          area_id: contract.area_id,
          period,
          management_level: Number(input.management_level),
          skilled_labor: Number(input.skilled_labor),
          helper: Number(input.helper),
        };
        const saved = existing ? await tx.manpower_plans.modify(existing.id, data) : await tx.manpower_plans.store(data);
        return this.planData(saved as Parameters<SocialHrService['planData']>[0], contract.manpower_plan);
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
  }

  /** One writer per contract at a time, so two parallel saves cannot both create the same month. */
  private async lockContract(tx: Tx, contractId: bigint): Promise<void> {
    // @area-scope-exempt: row lock of a contract the caller already resolved through the user's areas
    await tx.$executeRaw`SELECT id FROM contracts WHERE id = ${contractId} FOR UPDATE`;
  }

  /** Writes (plan and new SAP entries) are only allowed for months that overlap the contract dates. 422 on `period`. */
  private assertPeriodInContract(contract: { start_date: Date; end_date: Date }, period: string): void {
    const { first, last } = this.month(period);
    const start = ymd(contract.start_date) as string;
    const end = ymd(contract.end_date) as string;
    if (first > end || last < start) {
      throw validationException({ period: [`The period is outside the contract dates (${dMY(start)} to ${dMY(end)}).`] });
    }
  }

  async deletePlan(user: AreaUser, id: number): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound('ManpowerPlan', id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM manpower_plans WHERE id = ${key} FOR UPDATE`;
      const row = await tx.manpower_plans.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!row) throw this.notFound('ManpowerPlan', id);
      await tx.manpower_plans.trash(key);
    });
  }

  // ---------- SAP ----------

  private entryData(entry: {
    id: bigint;
    contract_id: bigint;
    period: string;
    worker_id: bigint;
    sap_position: string;
    frm_verification: number;
    hse_meetings: number;
    hse_inspections: number;
    hse_observations: number | null;
    workers: { uid: string; name: string } | null;
  }): Json {
    return {
      id: Number(entry.id),
      contract_id: Number(entry.contract_id),
      period: entry.period,
      worker: { id: Number(entry.worker_id), uid: entry.workers?.uid ?? null, name: entry.workers?.name ?? null },
      sap_position: entry.sap_position,
      frm_verification: entry.frm_verification,
      hse_meetings: entry.hse_meetings,
      hse_inspections: entry.hse_inspections,
      hse_observations: entry.hse_observations,
    };
  }

  private async sapBlock(user: AreaUser, contract: { id: bigint; area_id: bigint }, period: string): Promise<Json> {
    const entries = await this.prisma.db.sap_entries.findMany({
      where: await this.areas.scopedWhere(user, { contract_id: contract.id, period }),
      include: { workers: { select: { uid: true, name: true } } },
      orderBy: { id: 'asc' },
    });
    const { first, last } = this.month(period);
    const sum = (key: 'frm_verification' | 'hse_meetings' | 'hse_inspections') => entries.reduce((t, e) => t + e[key], 0);
    const area = String(contract.area_id);
    const tbm = (await this.tbm.summary(user, { area_id: area, from: first, to: last })) as { sessions: number };
    const inspections = (await this.inspections.stats(user, { area_id: area, period })) as { submitted: number };
    return {
      entries: entries.map((e) => this.entryData(e)),
      totals: {
        frm_verification: sum('frm_verification'),
        hse_meetings: sum('hse_meetings'),
        hse_inspections: sum('hse_inspections'),
        counted_persons: entries.length,
        target: TARGET_PER_PERSON * entries.length,
      },
      // Informational only: TBM sessions and submitted work inspections of the area in the month; never written into an entry.
      suggestion: { tbm_sessions: tbm.sessions, work_inspections: inspections.submitted },
    };
  }

  /** `SapEntryRequest` + `SapService::save`: one entry per worker, contract and month. */
  async saveSap(user: AreaUser, body: unknown, id: number | null): Promise<Json> {
    const input: Input = asInput(body);
    normaliseIntegers(input, ['contract_id', 'worker_id', 'frm_verification', 'hse_meetings', 'hse_inspections', 'hse_observations']);
    const create = id === null;
    const errors = await check(input, {
      contract_id: [create ? 'required' : 'sometimes', 'integer', 'min:1'],
      period: [create ? 'required' : 'sometimes', ...PERIOD()],
      worker_id: ['required', 'integer', 'min:1'],
      sap_position: ['required', inList(SAP_POSITIONS)],
      frm_verification: ['required', 'integer', 'between:0,9999'],
      hse_meetings: ['required', 'integer', 'between:0,9999'],
      hse_inspections: ['required', 'integer', 'between:0,9999'],
      hse_observations: ['nullable', 'integer', 'between:0,9999'],
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const savedId = await this.prisma.db.$transaction(
      async (tx) => {
        let entry: { id: bigint; contract_id: bigint; period: string; worker_id: bigint } | null = null;
        if (id !== null) {
          const key = toBigIntId(id);
          if (key === null) throw this.notFound('SapEntry', id);
          // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
          await tx.$queryRaw`SELECT id FROM sap_entries WHERE id = ${key} FOR UPDATE`;
          entry = await tx.sap_entries.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
          if (!entry) throw this.notFound('SapEntry', id);
        }
        const contract = await this.contract(user, entry ? entry.contract_id : Number(input.contract_id));
        // Serialise the saves of one contract so two parallel requests cannot both pass the duplicate check.
        await this.lockContract(tx, contract.id);

        if (
          entry &&
          ((input.contract_id !== undefined && BigInt(input.contract_id as number) !== entry.contract_id) ||
            (input.period !== undefined && input.period !== entry.period))
        ) {
          const field =
            input.contract_id !== undefined && BigInt(input.contract_id as number) !== entry.contract_id ? 'contract_id' : 'period';
          throw validationException({
            [field]: ['The contract and period of a saved entry cannot be changed. Delete it and add a new one.'],
          });
        }
        const period = entry ? entry.period : (input.period as string);
        if (!entry) this.assertPeriodInContract(contract, period);

        const workerId = BigInt(input.worker_id as number);
        // The worker must be in the contract's area and count as manpower in that month; an existing entry keeps its worker.
        const where: Row = { id: workerId, area_id: contract.area_id };
        if (!entry || entry.worker_id !== workerId) {
          const { first, last } = this.month(period);
          Object.assign(where, this.counted(first, last));
        }
        // @area-scope-exempt: the area is the one of the contract resolved through the user's areas
        if ((await tx.workers.count({ where })) === 0) {
          throw validationException({ worker_id: ['Choose a worker of the contract area who was employed in this month.'] });
        }
        // @area-scope-exempt: the contract above is the user's
        const duplicate = await tx.sap_entries.count({
          where: { contract_id: contract.id, period, worker_id: workerId, ...(entry ? { id: { not: entry.id } } : {}) },
        });
        if (duplicate > 0) throw validationException({ worker_id: ['This worker already has SAP data for this contract and month.'] });

        const data = {
          contract_id: contract.id,
          area_id: contract.area_id,
          period,
          worker_id: workerId,
          sap_position: input.sap_position as string,
          frm_verification: Number(input.frm_verification),
          hse_meetings: Number(input.hse_meetings),
          hse_inspections: Number(input.hse_inspections),
          hse_observations: input.hse_observations === undefined || input.hse_observations === null ? null : Number(input.hse_observations),
        };
        if (entry) {
          await tx.sap_entries.modify(entry.id, data);
          return entry.id;
        }
        return (await tx.sap_entries.store(data)).id as bigint;
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
    // @area-scope-exempt: just written by this request inside the user's area
    const row = await this.prisma.db.sap_entries.findFirstOrThrow({
      where: { id: savedId },
      include: { workers: { select: { uid: true, name: true } } },
    });
    return this.entryData(row);
  }

  async deleteSap(user: AreaUser, id: number): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound('SapEntry', id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM sap_entries WHERE id = ${key} FOR UPDATE`;
      const row = await tx.sap_entries.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!row) throw this.notFound('SapEntry', id);
      await tx.sap_entries.trash(key);
    });
  }
}
