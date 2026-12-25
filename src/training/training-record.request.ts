import { Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';
import { ClockService } from '../common/clock/clock.service';
import {
  attributeName,
  dateYmd,
  getPath,
  inList,
  parseYmd,
  validate,
  type Input,
  type Messages,
  type RuleFn,
  type Spec,
} from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { MasterRules, asInput, normaliseIntegers } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { RESULTS, STATUSES, STATUS_DONE, STATUS_SCHEDULED } from './training.constants';

type Row = Record<string, unknown>;

/** The validated body of POST / PUT /training-records (Laravel `$request->validated()`: only keys that were sent). */
export interface RecordInput {
  worker_id: number;
  training_id: number;
  status: string;
  date?: string | null;
  result?: string | null;
  scheduled_date?: string | null;
  provider?: string | null;
  note?: string | null;
}

const WRITABLE = ['worker_id', 'training_id', 'status', 'date', 'result', 'scheduled_date', 'provider', 'note'] as const;

const blank = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0);

/** `required_if:status,<value>`: implicit; a body without a `status` key never requires it (Laravel: `Arr::has` is false). */
function requiredIfStatus(status: string): RuleFn {
  const rule: RuleFn = (value, ctx) => {
    const other = getPath(ctx.input, 'status');
    if (!other.present || other.value !== status || !blank(value)) return null;
    return ctx.message('required_if', `The ${attributeName(ctx.path)} field is required when status is ${status}.`);
  };
  rule.implicit = true;
  return rule;
}

/** `prohibited_unless:status,<value>`: not implicit (a null / absent value is skipped), a missing `status` counts as null. */
function prohibitedUnlessStatus(status: string): RuleFn {
  return (value, ctx) => {
    const other = getPath(ctx.input, 'status').value;
    if (other === status || blank(value)) return null;
    return ctx.message('prohibited_unless', `The ${attributeName(ctx.path)} field is prohibited unless status is in ${status}.`);
  };
}

/** `after_or_equal:<literal date>` / `before_or_equal:<literal date>` for a Y-m-d value that already passed `date_format`. */
function dateBound(kind: 'after_or_equal' | 'before_or_equal', bound: string): RuleFn {
  return (value, ctx) => {
    const day = typeof value === 'string' ? parseYmd(value) : null;
    if (!day) return null; // `date_format` reports the shape
    const limit = parseYmd(bound) as Date;
    const ok = kind === 'after_or_equal' ? day.getTime() >= limit.getTime() : day.getTime() <= limit.getTime();
    return ok
      ? null
      : ctx.message(
          kind,
          `The ${attributeName(ctx.path)} field must be a date ${kind === 'after_or_equal' ? 'after' : 'before'} or equal to ${bound}.`,
        );
  };
}

/** PHP `Carbon::addYears(n)` (overflow allowed: 29-Feb + 5 years is 1-Mar). */
const addYears = (day: string, years: number): string => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y + years, m - 1, d)).toISOString().slice(0, 10);
};

/**
 * `TrainingRecordRequest`: normalisation, the rules with Laravel's messages, then the date checks against today (Asia/Jakarta).
 *  - done: date (not in the future) + result pass|fail, no scheduled_date;
 *  - scheduled: scheduled_date today or later (an unchanged past date of a scheduled record may be kept), no date / result;
 *  - waiting: none of the three. The worker must be visible to the user (area scoping through the worker).
 */
@Injectable()
export class TrainingRecordRequests {
  private readonly rules: MasterRules;

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
  ) {
    this.rules = new MasterRules(prisma);
  }

  /** `existing` = the stored, non-deleted record when updating (Laravel `TrainingRecord::query()->find($id)`), else null. */
  async validated(body: unknown, existing: Row | null, user: AreaUser): Promise<RecordInput> {
    const input = asInput(body);
    normaliseIntegers(input, ['worker_id', 'training_id']);

    const worker: Row = user.role === ROLE_OWNER ? {} : await this.areas.visibleTo(user);
    const today = this.clock.today();
    const spec: Spec = {
      worker_id: ['required', 'integer', this.rules.reference('workers', 'worker_id', existing, input, worker)],
      training_id: ['required', 'integer', this.rules.reference('trainings', 'training_id', existing, input)],
      status: ['required', 'string', inList(STATUSES)],
      date: [
        'nullable',
        requiredIfStatus(STATUS_DONE),
        prohibitedUnlessStatus(STATUS_DONE),
        dateYmd(),
        dateBound('after_or_equal', '2000-01-01'),
      ],
      result: ['nullable', requiredIfStatus(STATUS_DONE), prohibitedUnlessStatus(STATUS_DONE), inList(RESULTS)],
      scheduled_date: [
        'nullable',
        requiredIfStatus(STATUS_SCHEDULED),
        prohibitedUnlessStatus(STATUS_SCHEDULED),
        dateYmd(),
        dateBound('before_or_equal', addYears(today, 5)), // L5: at most 5 years ahead
      ],
      provider: ['nullable', 'string', 'max:255'],
      note: ['nullable', 'string', 'max:2000'],
    };
    const messages: Messages = {
      'date.required_if': 'Enter the training date.',
      'date.prohibited_unless': 'Only a done training has a training date.',
      'result.required_if': 'Choose the result (pass or fail).',
      'result.prohibited_unless': 'Only a done training has a result.',
      'scheduled_date.required_if': 'Enter the scheduled date.',
      'scheduled_date.prohibited_unless': 'Only a scheduled training has a scheduled date.',
      'date.after_or_equal': 'The training date must be in 2000 or later.',
      'scheduled_date.before_or_equal': 'The scheduled date can be at most 5 years ahead.',
    };
    await validate(input, spec, messages);

    // after(): date rules against today; plain string compare on Y-m-d
    const errors: Record<string, string[]> = {};
    const date = input.date;
    if (input.status === STATUS_DONE && typeof date === 'string' && date > today)
      errors.date = ['The training date cannot be in the future.'];
    const scheduled = input.scheduled_date;
    const unchanged =
      existing !== null &&
      existing.status === STATUS_SCHEDULED &&
      existing.scheduled_date instanceof Date &&
      existing.scheduled_date.toISOString().slice(0, 10) === scheduled;
    if (input.status === STATUS_SCHEDULED && typeof scheduled === 'string' && scheduled < today && !unchanged) {
      errors.scheduled_date = ['The scheduled date must be today or later.'];
    }
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const out: Row = {};
    for (const key of WRITABLE) if (Object.prototype.hasOwnProperty.call(input, key)) out[key] = input[key];
    return out as unknown as RecordInput;
  }
}

export type { Input };
