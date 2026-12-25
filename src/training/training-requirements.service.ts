import { Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { uniqueViolationErrors } from '../common/filters/unique-violation';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { parseListQuery } from '../common/query/list-query';
import { boolInput, validate, type Input, type Messages, type RuleFn, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { iso, num } from '../master/master.casts';
import { MasterRules, asInput, normaliseIntegers } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { catalogTrainings } from './catalog';
import { LEGEND, resolveRequired } from './training-requirement.logic';

export type Json = Record<string, unknown>;

const EXCEPTION_LIMIT = 1000;
const DUPLICATE = 'This worker already has an exception for this training.';
const WORKER_ID_INVALID = 'The selected worker is invalid.';

/** The worker a requirement is resolved for: only what the rule needs. */
export interface RequirementWorker {
  id: bigint;
  position_id: bigint;
}

/**
 * Training requirements (TRN-02): the position x training matrix plus per-worker exceptions (Laravel
 * `TrainingRequirementService` + `TrainingRequirementController`). A worker exception always beats the position rule.
 * Exceptions follow the worker's visibility: a viewer only sees (and can only name) workers of their own areas.
 */
@Injectable()
export class TrainingRequirementsService {
  private readonly rules: MasterRules;

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
  ) {
    this.rules = new MasterRules(prisma);
  }

  // ---------- resolution ----------

  /** Training ids the worker must have (position rules, then the worker's own exceptions). */
  async requiredTrainingIds(worker: RequirementWorker): Promise<number[]> {
    const positionRows = await this.prisma.db.training_requirements.findMany({
      where: { position_id: worker.position_id, is_required: true },
      orderBy: { training_id: 'asc' },
      select: { training_id: true },
    });
    const overrideRows = await this.prisma.db.training_requirements.findMany({
      where: { worker_id: worker.id },
      orderBy: { id: 'asc' },
      select: { training_id: true, is_required: true },
    });
    return resolveRequired(
      positionRows.map((r) => r.training_id),
      new Map(overrideRows.map((r) => [Number(r.training_id), r.is_required])),
    );
  }

  /** The resolved list with where each requirement comes from ("position" or "worker"). Deleted trainings are left out. */
  async requiredTrainings(worker: RequirementWorker): Promise<Json[]> {
    const ids = await this.requiredTrainingIds(worker);
    const rules = await this.prisma.db.training_requirements.findMany({
      where: { is_required: true, OR: [{ worker_id: worker.id }, { position_id: worker.position_id }] },
      select: { worker_id: true, position_id: true, training_id: true },
    });
    const fromWorker = new Set(rules.filter((r) => r.worker_id === worker.id).map((r) => Number(r.training_id)));
    const fromPosition = new Set(rules.filter((r) => r.position_id === worker.position_id).map((r) => Number(r.training_id)));
    return (await catalogTrainings(this.prisma, { ids })).map((t) => ({
      id: t.id,
      code: t.code,
      name: t.name,
      group: t.group,
      group_label: t.group,
      sort_order: t.sort_order,
      validity_months: t.validity_months,
      source: fromPosition.has(t.id) && !fromWorker.has(t.id) ? 'position' : 'worker',
    }));
  }

  /** `GET workers/{id}/required-trainings`: the worker through the area scope (another area is a 404). */
  async requiredForWorker(user: AreaUser, id: number): Promise<Json[]> {
    const key = toBigIntId(id);
    const worker =
      key === null
        ? null
        : await this.prisma.db.workers.findFirst({
            where: await this.areas.scopedWhere(user, { id: key }),
            select: { id: true, position_id: true },
          });
    if (!worker) throw new NotFoundException(`No query results for model [App\\Models\\Worker] ${String(id)}`);
    return this.requiredTrainings(worker);
  }

  // ---------- the matrix ----------

  /** Position x training matrix. `cells` lists only the required pairs (a missing pair = not required). */
  async matrix(): Promise<Json> {
    const positions = await this.prisma.db.positions.findMany({ orderBy: { id: 'asc' }, select: { id: true, name: true } });
    const trainings = await catalogTrainings(this.prisma);
    const cells = await this.prisma.db.training_requirements.findMany({
      where: {
        position_id: { in: positions.map((p) => p.id) },
        training_id: { in: trainings.map((t) => BigInt(t.id)) },
        is_required: true,
      },
      orderBy: [{ position_id: 'asc' }, { training_id: 'asc' }],
      select: { position_id: true, training_id: true },
    });
    return {
      // K135: the API keeps booleans; "M" is only the label shown for a required cell, "-" for a missing one.
      legend: LEGEND,
      positions: positions.map((p) => ({ id: num(p.id), name: p.name })),
      trainings: trainings.map((t) => ({
        id: t.id,
        code: t.code,
        name: t.name,
        group: t.group,
        group_label: t.group,
        sort_order: t.sort_order,
      })),
      cells: cells.map((c) => ({ position_id: Number(c.position_id), training_id: Number(c.training_id), is_required: true, label: 'M' })),
    };
  }

  /**
   * Matrix toggle (prototype req-toggle): required -> one active row; not required -> the row is soft-deleted. Idempotent:
   * setting the same value twice changes nothing. A parallel request that created the same row first is not an error.
   */
  async setPosition(body: unknown): Promise<Json> {
    const input = asInput(body);
    normaliseIntegers(input, ['position_id', 'training_id']);
    await validate(input, {
      position_id: ['required', 'integer', this.rules.exists('positions', { withoutTrashed: true })],
      training_id: ['required', 'integer', this.rules.exists('trainings', { withoutTrashed: true })],
      is_required: ['required', 'boolean'],
    });
    const positionId = BigInt(input.position_id as number);
    const trainingId = BigInt(input.training_id as number);
    const required = boolInput(input.is_required, false);

    try {
      await this.prisma.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM training_requirements WHERE position_id = ${positionId} AND training_id = ${trainingId}
          AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
        const rows = await tx.training_requirements.findMany({
          where: { position_id: positionId, training_id: trainingId },
          orderBy: { id: 'asc' },
        });
        if (!required) {
          for (const row of rows) await tx.training_requirements.trash(row.id);
          return;
        }
        const row = rows[0];
        if (!row) await tx.training_requirements.store({ position_id: positionId, training_id: trainingId, is_required: true });
        else if (!row.is_required) await tx.training_requirements.modify(row.id, { is_required: true });
      });
    } catch (error) {
      if (uniqueViolationErrors(error) === null) throw error; // a parallel request created the same row: the state is already there
    }
    return { position_id: Number(positionId), training_id: Number(trainingId), is_required: required };
  }

  // ---------- exceptions ----------

  /** Per-worker exceptions of the workers the user may see (a deleted worker's exception is not listed). */
  private async visibleExceptions(user: AreaUser) {
    return { worker_id: { not: null }, workers: { AND: [{ deleted_at: null }, await this.areas.visibleTo(user)] } };
  }

  private present(row: {
    id: bigint;
    worker_id: bigint | null;
    training_id: bigint;
    is_required: boolean;
    created_by: bigint | null;
    updated_by: bigint | null;
    created_at: Date | null;
    updated_at: Date | null;
    workers: { id: bigint; uid: string; name: string } | null;
    trainings: { id: bigint; code: string | null; name: string };
  }): Json {
    return {
      id: num(row.id),
      worker_id: num(row.worker_id),
      training_id: num(row.training_id),
      is_required: row.is_required,
      worker: row.workers ? { id: num(row.workers.id), uid: row.workers.uid, name: row.workers.name } : null,
      training: { id: num(row.trainings.id), code: row.trainings.code, name: row.trainings.name },
      created_by: num(row.created_by),
      updated_by: num(row.updated_by),
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    };
  }

  private static readonly SELECT = {
    workers: { select: { id: true, uid: true, name: true } },
    trainings: { select: { id: true, code: true, name: true } },
  } as const;

  private async findException(user: AreaUser, id: number | bigint) {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.training_requirements.findFirst({
            where: { id: key, ...(await this.visibleExceptions(user)) },
            include: TrainingRequirementsService.SELECT,
          });
    if (!row) throw new NotFoundException(`No query results for model [App\\Models\\TrainingRequirement] ${String(id)}`);
    return row;
  }

  /** The complete list `{data: [...]}` without pagination (only real exceptions, capped at 1000). */
  async listExceptions(user: AreaUser, query: Record<string, unknown>): Promise<Json[]> {
    const parsed = parseListQuery(query, {
      allowedFilters: ['worker_id', 'training_id'],
      allowedSorts: ['id', 'created_at', 'updated_at'],
    });
    const ids = (name: string): bigint[] | undefined => {
      const values = parsed.filters[name];
      if (!values || values.length === 0) return undefined;
      return values.filter((v) => /^\d{1,18}$/.test(v)).map(BigInt);
    };
    const worker = ids('worker_id');
    const training = ids('training_id');
    const sorts = parsed.sorts.length > 0 ? parsed.sorts : [{ field: 'id', direction: 'asc' as const }];
    const rows = await this.prisma.db.training_requirements.findMany({
      where: {
        ...(await this.visibleExceptions(user)),
        ...(worker ? { AND: [{ worker_id: { in: worker } }] } : {}),
        ...(training ? { training_id: { in: training } } : {}),
      },
      orderBy: sorts.map((s) => ({ [s.field]: s.direction })),
      take: EXCEPTION_LIMIT,
      include: TrainingRequirementsService.SELECT,
    });
    return rows.map((r) => this.present(r));
  }

  /** `TrainingExceptionRequest` (create): the worker must be visible to the user, the training not deleted, the pair new. */
  async storeException(user: AreaUser, body: unknown): Promise<Json> {
    const input: Input = asInput(body);
    normaliseIntegers(input, ['worker_id', 'training_id']);
    const workerVisible: RuleFn = async (value) => {
      // Only workers the signed-in account can see (same scoping as GET /workers).
      const key = typeof value === 'number' && Number.isInteger(value) ? toBigIntId(value) : null;
      const found = key === null ? 0 : await this.prisma.db.workers.count({ where: await this.areas.scopedWhere(user, { id: key }) });
      return found > 0 ? null : WORKER_ID_INVALID;
    };
    const noDuplicate: RuleFn = async (value) => {
      const worker = toBigIntId(input.worker_id);
      const training = typeof value === 'number' && Number.isInteger(value) ? toBigIntId(value) : null;
      if (!Number.isInteger(input.worker_id) || worker === null || training === null) return null;
      const existing = await this.prisma.db.training_requirements.count({ where: { worker_id: worker, training_id: training } });
      return existing > 0 ? DUPLICATE : null;
    };
    const spec: Spec = {
      worker_id: ['required', 'integer', workerVisible],
      training_id: ['required', 'integer', this.rules.exists('trainings', { withoutTrashed: true }), noDuplicate],
      is_required: ['required', 'boolean'],
    };
    const messages: Messages = {};
    await validate(input, spec, messages);

    const id = await this.saveNew({
      worker_id: BigInt(input.worker_id as number),
      training_id: BigInt(input.training_id as number),
      is_required: boolInput(input.is_required, false),
    });
    return this.present(await this.findException(user, id));
  }

  private async saveNew(data: { worker_id: bigint; training_id: bigint; is_required: boolean }): Promise<bigint> {
    try {
      return (await this.prisma.db.$transaction((tx) => tx.training_requirements.store(data))).id as bigint;
    } catch (error) {
      if (uniqueViolationErrors(error) !== null) throw validationException({ training_id: [DUPLICATE] });
      throw error;
    }
  }

  /** Change the rule of an exception (worker and training stay fixed). Body `{is_required}`. */
  async updateException(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const input = asInput(body);
    await validate(input, { is_required: ['required', 'boolean'] });
    const record = await this.findException(user, id);
    await this.prisma.db.$transaction((tx) =>
      tx.training_requirements.modify(record.id, { is_required: boolInput(input.is_required, false) }),
    );
    return this.present(await this.findException(user, id));
  }

  /** Remove an exception (soft delete); the position rule applies again. */
  async destroyException(user: AreaUser, id: number): Promise<void> {
    const record = await this.findException(user, id);
    await this.prisma.db.$transaction((tx) => tx.training_requirements.trash(record.id));
  }
}
