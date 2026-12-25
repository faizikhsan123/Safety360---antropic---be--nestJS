import { Injectable } from '@nestjs/common';
import { ClockService } from '../common/clock/clock.service';
import { daysBetween, startOfMonthOf } from './dashboard.dates';
import { attributeName, check, dateYmd, existsIn, getPath, parseYmd, regex, type Messages, type RuleFn } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { keyedArray, onOrBefore } from '../ppe/ppe.rules';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeQuery } from '../training/normalize-query';

/** `DashboardRequest::MAX_DAYS` */
export const MAX_DAYS = 366;

export interface DashboardOptions {
  start: string;
  end: string;
  area_id: number | null;
}

const MESSAGES: Messages = {
  'start.required_with': 'Send both start and end, or neither.',
  'end.required_with': 'Send both start and end, or neither.',
  'start.before_or_equal': 'The start date must be on or before the end date.',
  'end.after_or_equal': 'The end date must be on or after the start date.',
  'end.before_or_equal': 'The end date cannot be in the future.',
};

const blank = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

/** `required_with:<other>` (implicit): required when the other field is filled. */
const requiredWith = (other: string): RuleFn => {
  const rule: RuleFn = (value, ctx) =>
    !blank(getPath(ctx.input, other).value) && blank(value)
      ? ctx.message('required_with', `The ${attributeName(ctx.path)} field is required when ${attributeName(other)} is present.`)
      : null;
  rule.implicit = true;
  return rule;
};

/** `before_or_equal:<field>` for two Y-m-d fields (a missing other field passes, like `afterOrEqual`). */
const beforeOrEqualField =
  (other: string): RuleFn =>
  (value, ctx) => {
    const otherValue = getPath(ctx.input, other).value;
    if (blank(otherValue)) return null;
    const first = parseYmd(value);
    const second = parseYmd(otherValue);
    return first && second && first.getTime() <= second.getTime()
      ? null
      : ctx.message('before_or_equal', `The ${attributeName(ctx.path)} field must be a date before or equal to ${attributeName(other)}.`);
  };

const afterOrEqualField =
  (other: string): RuleFn =>
  (value, ctx) => {
    const otherValue = getPath(ctx.input, other).value;
    if (blank(otherValue)) return null;
    const first = parseYmd(value);
    const second = parseYmd(otherValue);
    return first && second && first.getTime() >= second.getTime()
      ? null
      : ctx.message('after_or_equal', `The ${attributeName(ctx.path)} field must be a date after or equal to ${attributeName(other)}.`);
  };

/**
 * `DashboardRequest`: `start` and `end` (Y-m-d, inclusive; both or neither; default first day of this month to today in Asia/Jakarta;
 * end >= start, end not in the future, at most 366 days) and `filter[area_id]` (must exist; whether the user may see it is the
 * service's 403). Unknown query keys are ignored.
 */
@Injectable()
export class DashboardRequest {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  async options(raw: Record<string, unknown>): Promise<DashboardOptions> {
    const query = normalizeQuery(raw) as Record<string, unknown>;
    const today = this.clock.today();
    const date = [dateYmd(), regex(/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/)];
    const errors = await check(
      query,
      {
        start: ['nullable', requiredWith('end'), ...date, beforeOrEqualField('end')],
        end: ['nullable', requiredWith('start'), ...date, afterOrEqualField('start'), onOrBefore(today)],
        filter: ['sometimes', keyedArray],
        // an unknown id would only spray cache keys; a soft-deleted area still "exists" (Laravel `exists:areas,id`)
        'filter.area_id': [
          'sometimes',
          'nullable',
          'integer',
          'min:1',
          existsIn(async (id) => (await this.prisma.areas.findFirst({ where: { id }, select: { id: true } })) !== null),
        ],
      },
      MESSAGES,
    );
    const start = typeof query.start === 'string' ? query.start : '';
    const end = typeof query.end === 'string' ? query.end : '';
    if (Object.keys(errors).length === 0 && start !== '' && end !== '' && daysBetween(start, end) + 1 > MAX_DAYS) {
      errors.end = [`The date range can be at most ${MAX_DAYS} days.`];
    }
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Record<string, unknown>;
    const area = filter.area_id;
    return {
      start: start !== '' ? start : startOfMonthOf(today),
      end: end !== '' ? end : today,
      area_id: area === null || area === undefined || area === '' ? null : Number(area),
    };
  }
}
