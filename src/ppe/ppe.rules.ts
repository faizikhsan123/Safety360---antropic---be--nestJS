import { attributeName, getPath, type RuleFn } from '../common/validation/rules';

const YM = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const isYm = (value: unknown): value is string => typeof value === 'string' && YM.test(value);

/** `date_format:Y-m` */
export function dateYm(): RuleFn {
  return (value, ctx) =>
    isYm(value) ? null : ctx.message('date_format', `The ${attributeName(ctx.path)} field must match the format Y-m.`);
}

/** `after_or_equal:<literal>` for a Y-m-d / Y-m value (ISO strings compare like dates); a malformed value is left to date_format. */
export function onOrAfter(limit: string): RuleFn {
  return (value, ctx) =>
    typeof value !== 'string' || value >= limit
      ? null
      : ctx.message('after_or_equal', `The ${attributeName(ctx.path)} field must be a date after or equal to ${limit}.`);
}

/** `before_or_equal:<literal>` */
export function onOrBefore(limit: string): RuleFn {
  return (value, ctx) =>
    typeof value !== 'string' || value <= limit
      ? null
      : ctx.message('before_or_equal', `The ${attributeName(ctx.path)} field must be a date before or equal to ${limit}.`);
}

/** `list`: an array with keys 0..n-1 (a JSON array always is; an object never). */
export function list(): RuleFn {
  return (value, ctx) => (Array.isArray(value) ? null : ctx.message('list', `The ${attributeName(ctx.path)} field must be a list.`));
}

const blank = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0);

/** `required_without:<other>` (implicit): required when the other field is empty. */
export function requiredWithout(other: string): RuleFn {
  const rule: RuleFn = (value, ctx) =>
    blank(getPath(ctx.input, other).value) && blank(value)
      ? ctx.message('required', `The ${attributeName(ctx.path)} field is required when ${attributeName(other)} is not present.`)
      : null;
  rule.implicit = true;
  return rule;
}

/** Laravel `array` also accepts an associative array: `filter[x]=y` arrives as an object. */
export const keyedArray: RuleFn = (value, ctx) =>
  value !== null && typeof value === 'object' ? null : ctx.message('array', `The ${attributeName(ctx.path)} field must be an array.`);

/** A value that cannot be a positive id (used where Laravel's `integer|min:1` has already passed but the id exceeds bigint). */
export const NO_ID = -1n;
