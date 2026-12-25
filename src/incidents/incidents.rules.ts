import { attributeName, getPath, parseYmd, type RuleFn } from '../common/validation/rules';

const blank = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

/** `required_with:<other>` (implicit): required when the other field is filled. */
export function requiredWith(other: string): RuleFn {
  const rule: RuleFn = (value, ctx) =>
    !blank(getPath(ctx.input, other).value) && blank(value)
      ? ctx.message('required_with', `The ${attributeName(ctx.path)} field is required when ${attributeName(other)} is present.`)
      : null;
  rule.implicit = true;
  return rule;
}

/** `date_format:H:i` */
export function timeHi(): RuleFn {
  return (value, ctx) =>
    typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
      ? null
      : ctx.message('date_format', `The ${attributeName(ctx.path)} field must match the format H:i.`);
}

/** `decimal:0,2` (the value is already `numeric`): at most two decimals. */
export function decimalUpTo2(): RuleFn {
  return (value, ctx) =>
    /^[+-]?\d+(\.\d{1,2})?$/.test(String(value))
      ? null
      : ctx.message('decimal', `The ${attributeName(ctx.path)} field must have 0-2 decimal places.`);
}

/** The Laravel `Y-m-d` string of a Date at UTC midnight (null when it is not a date). */
export const ymdOf = (value: unknown): string | null => (value instanceof Date ? value.toISOString().slice(0, 10) : null);

export { parseYmd };
