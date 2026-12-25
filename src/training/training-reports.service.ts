import { Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { inList, validate, type RuleFn, type Spec } from '../common/validation/rules';
import { Prisma } from '../generated/prisma/client';
import { iso, num } from '../master/master.casts';
import { TRAINING_GROUP } from '../master/master-options';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { catalogTrainings, trainingInfo, type CatalogTraining } from './catalog';
import { normalizeQuery } from './normalize-query';
import { resolveRequired } from './training-requirement.logic';
import { workerSummary as presentWorker, TrainingRecordsService, type Json } from './training-records.service';
import * as S from './training-status';
import { STATUS_DONE, STATUS_SCHEDULED, STATUS_WAITING, WORKER_ACTIVE } from './training.constants';

/** The options of the report pages (Laravel `TrainingReportRequest::options()`). */
export interface ReportOptions {
  area_id: bigint | null;
  group: string | null;
  include_inactive: boolean;
  required_only: boolean;
  status: string | null;
  training_id: number | null;
}

/** Row statuses of the per-training page (`filter[status]`). */
export const ROW_STATUSES = ['fulfilled', 'expired', 'expiring', 'scheduled', 'not_trained'] as const;

interface ReportWorker {
  id: number;
  uid: string;
  name: string;
  area_id: bigint;
  position_id: bigint;
  induction_date: Date | null;
  areas: { id: bigint; code: string; name: string };
  positions: { id: bigint; name: string };
}
interface LatestPass {
  id: number;
  date: string;
  expiry_date: string | null;
}
interface Maps {
  /** worker id -> the required training ids (limited to the listed trainings) */
  required: Map<number, number[]>;
  /** worker id -> training id -> the latest done + pass record */
  latest: Map<number, Map<number, LatestPass>>;
  /** worker id -> training id -> the earliest open scheduled record */
  scheduled: Map<number, Map<number, { id: number; scheduled_date: string }>>;
}

const keyedArray: RuleFn = (value, ctx) =>
  value !== null && typeof value === 'object' ? null : ctx.message('array', `The ${ctx.path} field must be an array.`);
const FLAG: Spec[string] = ['sometimes', 'nullable', inList(['0', '1', 'true', 'false'])];
const FILTER_SPEC: Spec = {
  filter: ['sometimes', keyedArray],
  'filter.area_id': ['sometimes', 'nullable', 'integer'],
  'filter.group': ['sometimes', 'nullable', 'string', inList(TRAINING_GROUP)],
  'filter.include_inactive': FLAG,
  'filter.required_only': FLAG,
  'filter.status': ['sometimes', 'nullable', 'string', inList(ROW_STATUSES)],
  'filter.training_id': ['sometimes', 'nullable', 'integer'],
};
/** PHP `filter_var($v, FILTER_VALIDATE_BOOLEAN)` of a validated flag (`0|1|true|false`). */
const flag = (value: unknown): boolean => value === '1' || value === 'true' || value === true || value === 1;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Training pages (K55, K56): status matrix, compliance per area, per training and per worker (Laravel `TrainingReportService`).
 * Loads workers / trainings / requirements / records in a few bulk queries, then applies the pure rules of `training-status.ts`.
 *
 * Workers: visible to the user (area scoping, the user's own `filter[area_id]` can only narrow it), Active only unless
 * `include_inactive`, ordered by area code, position name, name. Trainings: not deleted, in the catalog order (K134).
 * Required trainings per worker = `resolveRequired(position rules, worker exceptions)`, limited to the listed trainings.
 * Nothing here is cached (Laravel does not cache these pages either); "today" is Asia/Jakarta from the ClockService.
 */
@Injectable()
export class TrainingReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
    private readonly records: TrainingRecordsService,
  ) {}

  /** `TrainingReportRequest`: 422 on a bad value, unknown filter keys are ignored (not a 400, unlike the list endpoints). */
  async options(rawQuery: Record<string, unknown>): Promise<ReportOptions> {
    const query = normalizeQuery(rawQuery) as Record<string, unknown>;
    await validate(query, FILTER_SPEC);
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Record<string, unknown>;
    const area = filter.area_id;
    const training = filter.training_id;
    const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
    return {
      area_id: typeof area === 'string' || typeof area === 'number' ? BigInt(area) : null,
      group: text(filter.group),
      include_inactive: flag(filter.include_inactive),
      required_only: flag(filter.required_only),
      status: text(filter.status),
      training_id: typeof training === 'string' || typeof training === 'number' ? Number(training) : null,
    };
  }

  // ---------- pages ----------

  /** Training Status matrix. Cells only for trainings with a done + pass record (the latest one). */
  async statusMatrix(user: AreaUser, options: ReportOptions): Promise<Json> {
    const today = this.clock.today();
    const trainings = await catalogTrainings(this.prisma, { group: options.group });
    const workers = await this.workers(user, options);
    const maps = await this.maps(workers, trainings);

    const rows = workers.map((worker) => {
      const cells: Record<string, Json> = {};
      for (const training of trainings) {
        const latest = maps.latest.get(worker.id)?.get(training.id);
        if (latest) {
          cells[String(training.id)] = {
            record_id: latest.id,
            date: latest.date,
            expiry_date: latest.expiry_date,
            validity: S.validity(latest.expiry_date, today),
          };
        }
      }
      return { worker: presentWorker(worker), cells };
    });
    return { groups: this.groups(trainings), rows, meta: await this.lastChange(workers) };
  }

  /**
   * Training Compliance: per worker Required / Fulfilled / % and codes 0|1|2, area totals, overall. With a group filter only
   * that group's trainings count. required_only hides the trainings no listed worker needs.
   */
  async compliance(user: AreaUser, options: ReportOptions): Promise<Json> {
    const today = this.clock.today();
    let trainings = await catalogTrainings(this.prisma, { group: options.group });
    const workers = await this.workers(user, options);
    const maps = await this.maps(workers, trainings);

    if (options.required_only) {
      const needed = new Set([...maps.required.values()].flat());
      trainings = trainings.filter((t) => needed.has(t.id));
    }

    const rows: (Json & S.Stats)[] = [];
    const byArea = new Map<string, { area: ReportWorker['areas']; stats: S.Stats[] }>();
    for (const worker of workers) {
      const codes: Record<string, S.Code> = {};
      for (const training of trainings) {
        const c = S.code(
          maps.required.get(worker.id)?.includes(training.id) ?? false,
          maps.latest.get(worker.id)?.get(training.id) ?? null,
          today,
        );
        if (c !== null) codes[String(training.id)] = c;
      }
      const stats = S.workerStats(codes);
      rows.push({ worker: presentWorker(worker), ...stats, cells: codes });
      const key = String(worker.area_id);
      const area = byArea.get(key) ?? { area: worker.areas, stats: [] };
      area.stats.push(stats);
      byArea.set(key, area);
    }

    const totals = [...byArea.values()].map(({ area, stats }) => ({
      area: { id: num(area.id), code: area.code, name: area.name },
      ...S.totals(stats),
    }));
    return { groups: this.groups(trainings), rows, totals, overall: S.totals(rows) };
  }

  /**
   * What needs attention (the dashboard, M9), from ONE maps() call. Only REQUIRED trainings of the listed (Active, visible) workers
   * count: expired = latest done + pass past its expiry; expiring = within 30 days; not_trained = no done + pass record at all.
   * `overall` is the same sum / sum as compliance() (same filters, same "today"), so a dashboard tile equals the page.
   */
  async attention(user: AreaUser, options: ReportOptions, examples = 3): Promise<Json> {
    const today = this.clock.today();
    const trainings = await catalogTrainings(this.prisma, { group: options.group });
    const workers = await this.workers(user, options);
    const maps = await this.maps(workers, trainings);

    const found: Record<'expired' | 'expiring' | 'not_trained', { label: string; expiry: string }[]> = {
      expired: [],
      expiring: [],
      not_trained: [],
    };
    const stats: S.Stats[] = [];
    for (const worker of workers) {
      const codes = new Map<number, S.Code | null>();
      for (const training of trainings) {
        if (!(maps.required.get(worker.id) ?? []).includes(training.id)) continue;
        const latest = maps.latest.get(worker.id)?.get(training.id) ?? null;
        codes.set(training.id, S.code(true, latest, today));
        const item = { label: `${worker.name} - ${training.name}`, expiry: latest?.expiry_date ?? '' };
        if (latest === null) {
          found.not_trained.push(item);
          continue;
        }
        const validity = S.validity(latest.expiry_date, today);
        if (validity === S.EXPIRED || validity === S.EXPIRING) found[validity].push(item);
      }
      stats.push(S.workerStats(codes));
    }

    const out: Json = { overall: S.totals(stats) };
    for (const key of ['expired', 'expiring', 'not_trained'] as const) {
      const items = [...found[key]];
      if (key !== 'not_trained') items.sort((a, b) => cmp(a.expiry, b.expiry));
      out[key] = { count: items.length, examples: items.slice(0, examples).map((i) => i.label) };
    }
    return out;
  }

  /**
   * One training: every listed worker with its status for it, plus counts. Status filter: fulfilled (code 2) | expired | expiring
   * (latest done + pass) | scheduled (has a scheduled record) | not_trained (no done + pass record). The counts use the same
   * tests (a worker can be in more than one). A deleted training is a 404.
   */
  async byTraining(user: AreaUser, id: number, options: ReportOptions): Promise<Json> {
    const key = toBigIntId(id);
    const found = key === null ? [] : await catalogTrainings(this.prisma, { ids: [Number(key)] });
    if (found.length === 0) throw new NotFoundException(`No query results for model [App\\Models\\Training] ${String(id)}`);
    const training = found[0];

    const today = this.clock.today();
    const workers = await this.workers(user, options);
    const maps = await this.maps(workers, [training]);
    let rows = workers.map((worker) => this.trainingRow(worker, training, maps, today));

    const test = (row: ReturnType<TrainingReportsService['trainingRow']>, status: string): boolean => {
      switch (status) {
        case 'fulfilled':
          return row.code === 2;
        case 'expired':
          return row.validity === S.EXPIRED;
        case 'expiring':
          return row.validity === S.EXPIRING;
        case 'scheduled':
          return row.scheduled_date !== null;
        default:
          return row.last_date === null; // not_trained
      }
    };
    const summary: Record<string, number> = { workers: rows.length, required: rows.filter((r) => r.required).length };
    for (const status of ROW_STATUSES) summary[status] = rows.filter((r) => test(r, status)).length;
    if (options.status !== null) rows = rows.filter((r) => test(r, options.status as string));

    return {
      training: trainingInfo(training),
      summary,
      rows: rows.map(({ worker, ...rest }) => ({ worker: presentWorker(worker), ...rest })),
    };
  }

  /** Per worker: required / fulfilled / %, required trainings (+ trained but not required), planned and history. */
  async workerSummary(user: AreaUser, id: number): Promise<Json> {
    const key = toBigIntId(id);
    const worker =
      key === null
        ? null
        : await this.prisma.db.workers.findFirst({
            where: await this.areas.scopedWhere(user, { id: key }),
            include: { areas: { select: { id: true, code: true, name: true } }, positions: { select: { id: true, name: true } } },
          });
    if (!worker) throw new NotFoundException(`No query results for model [App\\Models\\Worker] ${String(id)}`);

    const today = this.clock.today();
    const me: ReportWorker = { ...worker, id: Number(worker.id) };
    const trainings = await catalogTrainings(this.prisma);
    const maps = await this.maps([me], trainings);

    const items: Json[] = [];
    const codes = new Map<number, S.Code | null>();
    for (const training of trainings) {
      const row = this.trainingRow(me, training, maps, today);
      if (row.code === null && row.scheduled_date === null) continue;
      if (row.code !== null) codes.set(training.id, row.code);
      items.push({
        training: { id: training.id, code: training.code, name: training.name, group: training.group, group_label: training.group },
        required: row.required,
        code: row.code,
        last_date: row.last_date,
        expiry_date: row.expiry_date,
        validity: row.validity,
        scheduled_date: row.scheduled_date,
      });
    }

    const fetch = (where: Prisma.training_recordsWhereInput, orderBy: Prisma.training_recordsOrderByWithRelationInput[]) =>
      this.records.fetchRows({ worker_id: worker.id, ...where }, orderBy);
    const planned = await fetch({ status: { in: [STATUS_SCHEDULED, STATUS_WAITING] } }, [
      { scheduled_date: { sort: 'asc', nulls: 'last' } },
      { id: 'asc' },
    ]);
    const history = await fetch({ status: STATUS_DONE }, [{ date: 'desc' }, { id: 'desc' }]);

    return { ...S.workerStats(codes), items, planned: await this.records.present(planned), history: await this.records.present(history) };
  }

  // ---------- building blocks ----------

  private trainingRow(worker: ReportWorker, training: CatalogTraining, maps: Maps, today: string) {
    const required = maps.required.get(worker.id)?.includes(training.id) ?? false;
    const latest = maps.latest.get(worker.id)?.get(training.id) ?? null;
    const scheduled = maps.scheduled.get(worker.id)?.get(training.id) ?? null;
    return {
      worker,
      required,
      code: S.code(required, latest, today),
      last_date: latest?.date ?? null,
      expiry_date: latest?.expiry_date ?? null,
      validity: latest ? S.validity(latest.expiry_date, today) : null,
      scheduled_date: scheduled?.scheduled_date ?? null,
      record_id: latest?.id ?? null,
    };
  }

  /** The groups above the training columns, in first-appearance order of the catalog. */
  private groups(trainings: CatalogTraining[]): Json[] {
    const byGroup = new Map<string, CatalogTraining[]>();
    for (const t of trainings) byGroup.set(t.group, [...(byGroup.get(t.group) ?? []), t]);
    return [...byGroup].map(([name, items]) => ({ name, trainings: items.map(trainingInfo) }));
  }

  /** Visible (area scope), Active unless include_inactive, optionally one area; ordered by area code, position, name, id. */
  private async workers(user: AreaUser, options: ReportOptions): Promise<ReportWorker[]> {
    const rows = await this.prisma.db.workers.findMany({
      where: await this.areas.scopedWhere(user, {
        ...(options.include_inactive ? {} : { status: WORKER_ACTIVE }),
        ...(options.area_id !== null ? { area_id: options.area_id } : {}),
      }),
      include: { areas: { select: { id: true, code: true, name: true } }, positions: { select: { id: true, name: true } } },
    });
    return rows
      .map((r) => ({ ...r, id: Number(r.id) }))
      .sort(
        (a, b) =>
          cmp(a.areas.code, b.areas.code) ||
          cmp(a.positions.name, b.positions.name) ||
          cmp(a.name.toLowerCase(), b.name.toLowerCase()) ||
          a.id - b.id,
      );
  }

  /** Required trainings, latest done + pass record and earliest open scheduled record per worker x training. */
  private async maps(workers: ReportWorker[], trainings: CatalogTraining[]): Promise<Maps> {
    const required = new Map<number, number[]>();
    const latest = new Map<number, Map<number, LatestPass>>();
    const scheduled = new Map<number, Map<number, { id: number; scheduled_date: string }>>();
    if (workers.length === 0) return { required, latest, scheduled };

    const workerIds = workers.map((w) => BigInt(w.id));
    const trainingIds = trainings.map((t) => t.id);

    const positionRules = new Map<string, bigint[]>();
    const rules = await this.prisma.db.training_requirements.findMany({
      where: { position_id: { in: [...new Set(workers.map((w) => w.position_id))] }, is_required: true },
      orderBy: { training_id: 'asc' },
      select: { position_id: true, training_id: true },
    });
    for (const r of rules) positionRules.set(String(r.position_id), [...(positionRules.get(String(r.position_id)) ?? []), r.training_id]);

    const overrides = new Map<number, Map<number, boolean>>();
    const exceptions = await this.prisma.db.training_requirements.findMany({
      where: { worker_id: { in: workerIds } },
      orderBy: { id: 'asc' },
      select: { worker_id: true, training_id: true, is_required: true },
    });
    for (const e of exceptions) {
      const w = Number(e.worker_id);
      const mine = overrides.get(w) ?? new Map<number, boolean>();
      mine.set(Number(e.training_id), e.is_required);
      overrides.set(w, mine);
    }

    const listed = new Set(trainingIds);
    for (const worker of workers) {
      const ids = resolveRequired(positionRules.get(String(worker.position_id)) ?? [], overrides.get(worker.id) ?? new Map());
      required.set(
        worker.id,
        ids.filter((id) => listed.has(id)),
      );
    }
    if (trainingIds.length === 0) return { required, latest, scheduled };

    const inWorkers = Prisma.join(workerIds);
    const inTrainings = Prisma.join(trainingIds.map((id) => BigInt(id)));
    const passes = await this.prisma.$queryRaw<
      { id: bigint; worker_id: bigint; training_id: bigint; d: string | null; e: string | null }[]
    >`
      SELECT DISTINCT ON (worker_id, training_id) id, worker_id, training_id, to_char("date", 'YYYY-MM-DD') AS d, to_char(expiry_date, 'YYYY-MM-DD') AS e
      FROM training_records
      WHERE status = ${STATUS_DONE} AND result = 'pass' AND deleted_at IS NULL AND worker_id IN (${inWorkers}) AND training_id IN (${inTrainings})
      ORDER BY worker_id, training_id, "date" DESC, id DESC`;
    for (const r of passes) {
      const w = Number(r.worker_id);
      (latest.get(w) ?? latest.set(w, new Map()).get(w)!).set(Number(r.training_id), {
        id: Number(r.id),
        date: r.d as string,
        expiry_date: r.e,
      });
    }

    const open = await this.prisma.$queryRaw<{ id: bigint; worker_id: bigint; training_id: bigint; s: string }[]>`
      SELECT DISTINCT ON (worker_id, training_id) id, worker_id, training_id, to_char(scheduled_date, 'YYYY-MM-DD') AS s
      FROM training_records
      WHERE status = ${STATUS_SCHEDULED} AND deleted_at IS NULL AND worker_id IN (${inWorkers}) AND training_id IN (${inTrainings})
      ORDER BY worker_id, training_id, scheduled_date, id`;
    for (const r of open) {
      const w = Number(r.worker_id);
      (scheduled.get(w) ?? scheduled.set(w, new Map()).get(w)!).set(Number(r.training_id), { id: Number(r.id), scheduled_date: r.s });
    }
    return { required, latest, scheduled };
  }

  /**
   * "Updated date / Updated by" of the matrix: the latest change of a training record of the listed workers (deleted records
   * included, a delete is a change too).
   */
  private async lastChange(
    workers: ReportWorker[],
  ): Promise<{ updated_at: string | null; updated_by: { id: number; name: string } | null }> {
    const record = await this.prisma.db.training_records.findFirst({
      where: { ...WITH_TRASHED, worker_id: { in: workers.map((w) => BigInt(w.id)) } },
      orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
    });
    const by = record?.updated_by === null || record?.updated_by === undefined ? null : Number(record.updated_by);
    const user =
      by !== null && by <= 2_147_483_647
        ? await this.prisma.auth_user.findFirst({ where: { id: by }, select: { id: true, name: true } })
        : null;
    return { updated_at: iso(record?.updated_at ?? null), updated_by: user ? { id: user.id, name: user.name } : null };
  }
}
