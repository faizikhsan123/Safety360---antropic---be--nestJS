import { Injectable } from '@nestjs/common';
import { ClockService } from '../common/clock/clock.service';
import {
  attributeName,
  check,
  getPath,
  inList,
  validate,
  type Input,
  type Messages,
  type RuleFn,
  type Spec,
} from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { asInput, MasterRules } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeQuery } from '../training/normalize-query';
import { CELL_RESULTS } from './ppe.constants';
import { dateYm, isYm, keyedArray, onOrAfter, onOrBefore } from './ppe.rules';
import { dateYmd, present } from '../common/validation/rules';

/** `PpeInspectionRequest::filters` (validated, only the keys that were sent). */
export interface InspectionFilters {
  area_id?: string | null;
  worker_id?: string | null;
  ppe_check_type_id?: string | null;
  inspection_id?: string | null;
  search?: string | null;
  period?: string | null;
  month_from?: string | null;
  month_to?: string | null;
  result?: string | null;
  status?: string | null;
}
const FILTER_KEYS = [
  'area_id',
  'worker_id',
  'ppe_check_type_id',
  'inspection_id',
  'search',
  'period',
  'month_from',
  'month_to',
  'result',
  'status',
] as const;

export interface StartInput {
  area_id: number | string;
  period: string;
  date: string;
}
export interface CellInput {
  result: string | null;
  note: string | null;
  version: number;
}

/** `after_or_equal:filter.month_from` for two Y-m values. */
const monthAfterOrEqual =
  (other: string): RuleFn =>
  (value, ctx) => {
    const otherValue = getPath(ctx.input, other).value;
    return typeof value === 'string' && typeof otherValue === 'string' && isYm(value) && isYm(otherValue) && value < otherValue
      ? ctx.message('after_or_equal', `The ${attributeName(ctx.path)} field must be a date after or equal to ${attributeName(other)}.`)
      : null;
  };

/** The Form Requests of the PPE inspection matrix. */
@Injectable()
export class PpeInspectionRequests {
  private readonly rules: MasterRules;

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {
    this.rules = new MasterRules(prisma);
  }

  /** `PpeInspectionRequest::filters`: 422 on a bad filter or paging value. */
  async filters(
    raw: Record<string, unknown>,
  ): Promise<{ filters: InspectionFilters; page: number; perPage: number; query: Record<string, unknown> }> {
    const query = normalizeQuery(raw) as Record<string, unknown>;
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Record<string, unknown>;
    const filled = (key: string) => filter[key] !== undefined && filter[key] !== null;
    const id = (): Spec[string] => ['nullable', 'integer', 'min:1'];
    const spec: Spec = {
      filter: ['sometimes', keyedArray],
      'filter.area_id': id(),
      'filter.worker_id': id(),
      'filter.ppe_check_type_id': id(),
      'filter.inspection_id': id(),
      'filter.search': ['nullable', 'string', 'max:255'],
      'filter.period': ['nullable', dateYm()],
      'filter.month_from': ['nullable', dateYm()],
      'filter.month_to': ['nullable', dateYm(), ...(filled('month_from') ? [monthAfterOrEqual('filter.month_from')] : [])],
      'filter.result': ['nullable', inList(['OK', 'TL', 'X', 'NA', 'bad', 'empty'])],
      'filter.status': ['nullable', inList(['Draft', 'Completed'])],
      page: ['sometimes', 'integer', 'min:1'],
      per_page: ['sometimes', 'integer', 'between:1,100'],
    };
    await validate(query, spec);
    const filters: InspectionFilters = {};
    for (const key of FILTER_KEYS) if (Object.prototype.hasOwnProperty.call(filter, key)) filters[key] = filter[key] as string | null;
    return {
      filters,
      page: query.page === undefined ? 1 : Number(query.page),
      perPage: query.per_page === undefined ? 20 : Number(query.per_page),
      query,
    };
  }

  /** `PpeInspectionRequest::rules` + `after()` (L6: the inspection date belongs to its month). */
  async start(body: unknown): Promise<StartInput> {
    const input: Input = asInput(body);
    const spec: Spec = {
      area_id: ['required', 'integer', this.rules.exists('areas', { withoutTrashed: true, where: { is_active: true } })],
      period: ['required', dateYm(), onOrAfter('2000-01'), onOrBefore(this.clock.period())],
      date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
    };
    const errors = await check(input, spec);
    if (Object.keys(errors).length === 0 && String(input.date).slice(0, 7) !== input.period) {
      errors.date = ['The inspection date must fall within the selected month.'];
    }
    if (Object.keys(errors).length > 0) throw validationException(errors);
    return { area_id: input.area_id as number | string, period: input.period as string, date: input.date as string };
  }

  /** `PpeInspectionCellRequest`. F-03: Unfit / Needs follow-up saves without a note; the note is required at Complete only (K104). */
  async cell(body: unknown): Promise<CellInput> {
    const input = asInput(body);
    await validate(input, {
      result: [present(), 'nullable', inList(CELL_RESULTS)],
      note: ['nullable', 'string', 'max:2000'],
      version: ['required', 'integer', 'min:0'],
    });
    return {
      result: (input.result as string | null) ?? null,
      note: (input.note as string | null | undefined) ?? null,
      version: Number(input.version),
    };
  }

  /** `allGood`: `worker_id` and `ppe_check_type_id`, both ids. */
  async allGood(body: unknown): Promise<{ worker_id: bigint; ppe_check_type_id: bigint }> {
    const input = asInput(body);
    await validate(input, { worker_id: ['required', 'integer', 'min:1'], ppe_check_type_id: ['required', 'integer', 'min:1'] });
    return { worker_id: BigInt(input.worker_id as string | number), ppe_check_type_id: BigInt(input.ppe_check_type_id as string | number) };
  }

  async reopen(body: unknown): Promise<string> {
    const input = asInput(body);
    await validate(input, { reason: ['required', 'string', 'max:2000'] });
    return input.reason as string;
  }

  /** `show`: `compare` is a boolean (true / false / 1 / 0 / "1" / "0"). */
  async compare(raw: Record<string, unknown>): Promise<boolean> {
    const messages: Messages = {};
    await validate(raw, { compare: ['sometimes', 'boolean'] }, messages);
    return [true, 1, '1'].includes(raw.compare as never);
  }
}
