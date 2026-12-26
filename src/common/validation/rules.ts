import { isEmail } from 'class-validator';
import { HttpException } from '@nestjs/common';
import { summarize } from './validation-factory';

/**
 * A small port of Laravel's validator for the FormRequests that class-validator cannot express faithfully
 * (confirmed, different, requiredIf, unique / exists, wildcard `field.*`, Password::defaults()).
 * Semantics kept from Laravel:
 *  - rules run in the order given and ALL failures are reported, except that a failed `required` stops the field;
 *  - a missing key skips every non-implicit rule (`sometimes` semantics for absent keys);
 *  - `nullable` + null skips the field; null without `nullable` is still validated (`string` fails on null);
 *  - messages are looked up as `<path>.<rule>` then `<rule key with *>.<rule>`, else Laravel's English text;
 *  - the same message is never listed twice for a field (MessageBag::add dedupe).
 */
export type Input = Record<string, unknown>;
export type Errors = Record<string, string[]>;
export type Messages = Record<string, string>;

export interface RuleContext {
  /** Concrete dotted path being validated, e.g. `area_ids.0`. */
  path: string;
  input: Input;
  /** The field carries `integer` / `numeric`, so `min` / `max` compare the value, not its length (Laravel's size rules). */
  numeric: boolean;
  /** Looks up a custom message for a rule of this field. */
  message(rule: string, fallback: string): string;
}

/** Returns the failure message(s) or null/undefined when the value passes. */
export type RuleFn = ((
  value: unknown,
  ctx: RuleContext,
) => string | string[] | null | undefined | Promise<string | string[] | null | undefined>) & {
  implicit?: boolean;
};
export type Rule = string | RuleFn;
export type Spec = Record<string, Rule[]>;

export const attributeName = (path: string): string => path.replace(/_/g, ' ');

const isBlank = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0);

export const getPath = (input: unknown, path: string): { present: boolean; value: unknown } => {
  let current: unknown = input;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return { present: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return { present: true, value: current };
};

/** Expands `a.*.b` against the input into concrete paths. */
function expand(input: Input, pattern: string): string[] {
  const parts = pattern.split('.');
  let paths = [''];
  for (const part of parts) {
    const next: string[] = [];
    for (const base of paths) {
      if (part !== '*') {
        next.push(base === '' ? part : `${base}.${part}`);
        continue;
      }
      const { value } = getPath(input, base);
      if (Array.isArray(value)) value.forEach((_, i) => next.push(`${base}.${i}`));
    }
    paths = next;
  }
  return paths;
}

export function requiredIf(condition: (input: Input) => boolean): RuleFn {
  const rule: RuleFn = (value, ctx) =>
    condition(ctx.input) && isBlank(value) ? ctx.message('required', `The ${attributeName(ctx.path)} field is required.`) : null;
  rule.implicit = true;
  return rule;
}

const looseEqual = (a: unknown, b: unknown): boolean => String(a) === String(b);
const isNumeric = (value: unknown): boolean =>
  (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && /^[+-]?\d+(\.\d+)?$/.test(value));
const length = (value: unknown): number | null =>
  typeof value === 'string' ? [...value].length : Array.isArray(value) ? value.length : null;

function builtIn(name: string, arg: string | undefined, value: unknown, ctx: RuleContext, spec: string): string | null {
  const attr = attributeName(ctx.path);
  const msg = (rule: string, fallback: string) => ctx.message(rule, fallback);
  switch (name) {
    case 'string':
      return typeof value === 'string' ? null : msg('string', `The ${attr} field must be a string.`);
    case 'email':
      return typeof value === 'string' && isEmail(value) ? null : msg('email', `The ${attr} field must be a valid email address.`);
    case 'array':
      return Array.isArray(value) ? null : msg('array', `The ${attr} field must be an array.`);
    case 'integer':
      return (typeof value === 'number' && Number.isInteger(value)) || (typeof value === 'string' && /^[+-]?(0|[1-9]\d*)$/.test(value))
        ? null
        : msg('integer', `The ${attr} field must be an integer.`);
    case 'boolean':
      return [true, false, 0, 1, '0', '1'].includes(value as never) ? null : msg('boolean', `The ${attr} field must be true or false.`);
    case 'numeric':
      return isNumeric(value) ? null : msg('numeric', `The ${attr} field must be a number.`);
    case 'multiple_of': {
      // Laravel validateMultipleOf: both sides must be numeric; 0 is a multiple of everything
      const step = Number(arg);
      const ratio = isNumeric(value) && step !== 0 ? Number(value) / step : Number.NaN;
      return Math.abs(ratio - Math.round(ratio)) < 1e-9 ? null : msg('multiple_of', `The ${attr} field must be a multiple of ${arg}.`);
    }
    case 'between': {
      const [low, high] = (arg ?? '').split(',').map(Number);
      if (ctx.numeric && isNumeric(value)) {
        return Number(value) >= low && Number(value) <= high
          ? null
          : msg('between', `The ${attr} field must be between ${low} and ${high}.`);
      }
      const len = length(value);
      if (len === null || (len >= low && len <= high)) return null;
      // Laravel names the type by the rule set: with `integer` / `numeric` present the text has no "characters"
      return msg(
        'between',
        ctx.numeric
          ? `The ${attr} field must be between ${low} and ${high}.`
          : `The ${attr} field must be between ${low} and ${high} characters.`,
      );
    }
    case 'prohibited':
      return isBlank(value) ? null : msg('prohibited', `The ${attr} field is prohibited.`);
    case 'max': {
      const n = Number(arg);
      if (ctx.numeric && isNumeric(value)) {
        return Number(value) <= n ? null : msg('max', `The ${attr} field must not be greater than ${n}.`);
      }
      const len = length(value);
      if (len === null || len <= n) return null;
      return msg(
        'max',
        ctx.numeric
          ? `The ${attr} field must not be greater than ${n}.`
          : Array.isArray(value)
            ? `The ${attr} field must not have more than ${n} items.`
            : `The ${attr} field must not be greater than ${n} characters.`,
      );
    }
    case 'min': {
      const n = Number(arg);
      if (ctx.numeric && isNumeric(value)) {
        return Number(value) >= n ? null : msg('min', `The ${attr} field must be at least ${n}.`);
      }
      const len = length(value);
      if (len === null || len >= n) return null;
      return msg(
        'min',
        ctx.numeric
          ? `The ${attr} field must be at least ${n}.`
          : Array.isArray(value)
            ? `The ${attr} field must have at least ${n} items.`
            : `The ${attr} field must be at least ${n} characters.`,
      );
    }
    case 'confirmed': {
      const other = getPath(ctx.input, `${ctx.path}_confirmation`).value;
      return other !== undefined && other !== null && other === value
        ? null
        : msg('confirmed', `The ${attr} field confirmation does not match.`);
    }
    case 'different': {
      const { present, value: other } = getPath(ctx.input, arg ?? '');
      // Laravel: an absent other field also fails `different`
      return !present || other === value ? msg('different', `The ${attr} field and ${attributeName(arg ?? '')} must be different.`) : null;
    }
    case 'distinct': {
      const siblingPath = ctx.path.replace(/\.\d+$/, '');
      const index = Number(ctx.path.slice(siblingPath.length + 1));
      const siblings = getPath(ctx.input, siblingPath).value;
      if (!Array.isArray(siblings) || Number.isNaN(index)) return null;
      const same = (other: unknown) =>
        arg === 'ignore_case' ? String(other).toLowerCase() === String(value).toLowerCase() : looseEqual(other, value);
      return siblings.some((other, i) => i !== index && same(other)) ? msg('distinct', `The ${attr} field has a duplicate value.`) : null;
    }
    default:
      throw new Error(`Unknown validation rule "${spec}"`);
  }
}

/** Runs the spec against the input and returns Laravel-shaped errors (empty object when valid). */
export async function check(input: Input, spec: Spec, messages: Messages = {}): Promise<Errors> {
  const errors: Errors = {};
  const add = (path: string, message: string | string[]) => {
    for (const text of Array.isArray(message) ? message : [message]) {
      const list = (errors[path] ??= []);
      if (!list.includes(text)) list.push(text);
    }
  };

  for (const [pattern, rules] of Object.entries(spec)) {
    for (const path of expand(input, pattern)) {
      const { present, value } = getPath(input, path);
      const names = rules.filter((r): r is string => typeof r === 'string');
      const ctx: RuleContext = {
        path,
        input,
        numeric: names.some((n) => n === 'integer' || n === 'numeric'),
        message: (rule, fallback) => messages[`${path}.${rule}`] ?? messages[`${pattern}.${rule}`] ?? fallback,
      };
      if (names.includes('sometimes') && !present) continue;
      // Laravel: `nullable` + null skips every rule except the implicit ones (required, required_unless, present, ...)
      const nullSkipped = names.includes('nullable') && present && value === null;

      for (const rule of rules) {
        const implicit = typeof rule === 'string' ? rule === 'required' : rule.implicit === true;
        if (!implicit && !present) continue;
        if (!implicit && nullSkipped) continue;

        let result: string | string[] | null | undefined;
        if (typeof rule === 'function') result = await rule(value, ctx);
        else {
          const [name, arg] = [rule.split(':')[0], rule.includes(':') ? rule.slice(rule.indexOf(':') + 1) : undefined];
          if (name === 'sometimes' || name === 'nullable') continue;
          result =
            name === 'required'
              ? isBlank(value)
                ? ctx.message('required', `The ${attributeName(path)} field is required.`)
                : null
              : builtIn(name, arg, value, ctx, rule);
        }
        if (result && (!Array.isArray(result) || result.length > 0)) {
          add(path, result);
          if (implicit) break; // a failed implicit rule (required) stops the field
        }
      }
    }
  }
  return errors;
}

/** `check`, throwing the 422 `{message, errors}` exception on failure. */
export async function validate(input: unknown, spec: Spec, messages: Messages = {}): Promise<void> {
  const body = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Input) : {};
  const errors = await check(body, spec, messages);
  if (Object.keys(errors).length > 0) throw new HttpException({ message: summarize(errors), errors }, 422);
}

/** bcrypt only uses the first 72 BYTES of a password; a longer one would silently ignore its tail. */
export const BCRYPT_MAX_BYTES = 72;

/** Password::min(8)->letters()->numbers() (K17) with the prototype wording of PasswordMessages, plus bcrypt's 72 byte limit. */
export function passwordDefaults(): RuleFn {
  return (value, ctx) => {
    if (typeof value !== 'string') return null; // `string` reports the type error
    const out: string[] = [];
    if (Buffer.byteLength(value, 'utf8') > BCRYPT_MAX_BYTES)
      out.push(ctx.message('password.bytes', `The ${attributeName(ctx.path)} field must not be longer than ${BCRYPT_MAX_BYTES} bytes.`));
    if ([...value].length < 8) out.push(ctx.message('min', `The ${attributeName(ctx.path)} field must be at least 8 characters.`));
    if (!/\p{L}/u.test(value))
      out.push(ctx.message('password.letters', `The ${attributeName(ctx.path)} field must contain at least one letter.`));
    if (!/\p{N}/u.test(value))
      out.push(ctx.message('password.numbers', `The ${attributeName(ctx.path)} field must contain at least one number.`));
    return out;
  };
}

/** The wording of Laravel's PasswordMessages::all() for a `password` field. */
export const PASSWORD_MESSAGES: Messages = {
  'password.min': 'At least 8 characters',
  'password.password.bytes': `At most ${BCRYPT_MAX_BYTES} bytes (long passphrases and emoji count by bytes)`,
  'password.password.letters': 'Combine letters and numbers',
  'password.password.numbers': 'Combine letters and numbers',
  'password.confirmed': 'Does not match the new password',
};

/** Laravel `$request->boolean($key, $default)` after validation. */
export function boolInput(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  return [true, 1, '1', 'true', 'on', 'yes'].includes(value as never);
}

// ---------- rule factories used by the master-data requests ----------

/** `Rule::in([...])`: "The selected stat group is invalid." Non-scalar values never match. */
export function inList(values: readonly string[]): RuleFn {
  return (value, ctx) =>
    (typeof value === 'string' || typeof value === 'number') && values.includes(String(value))
      ? null
      : ctx.message('in', `The selected ${attributeName(ctx.path)} is invalid.`);
}

/** `regex:/.../` */
export function regex(pattern: RegExp): RuleFn {
  return (value, ctx) =>
    (typeof value === 'string' || typeof value === 'number') && pattern.test(String(value))
      ? null
      : ctx.message('regex', `The ${attributeName(ctx.path)} field format is invalid.`);
}

/** Parses a strict `Y-m-d` string; null when the shape or the calendar date is wrong (PHP createFromFormat overflow check). */
export function parseYmd(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

/** `date_format:Y-m-d` */
export function dateYmd(): RuleFn {
  return (value, ctx) =>
    parseYmd(value) ? null : ctx.message('date_format', `The ${attributeName(ctx.path)} field must match the format Y-m-d.`);
}

/** `after_or_equal:<field>` for two Y-m-d fields (Laravel checkDateTimeOrder: a missing other field passes). */
export function afterOrEqual(other: string): RuleFn {
  return (value, ctx) => {
    const first = parseYmd(value);
    const otherValue = getPath(ctx.input, other).value;
    if (otherValue === null || otherValue === undefined) return first ? null : fail();
    const second = parseYmd(otherValue);
    if (first && second && first.getTime() >= second.getTime()) return null;
    return fail();
    function fail(): string {
      return ctx.message(
        'after_or_equal',
        `The ${attributeName(ctx.path)} field must be a date after or equal to ${attributeName(other)}.`,
      );
    }
  };
}

/** `required_unless:<field>,<values>` (implicit). */
export function requiredUnless(other: string, values: readonly string[]): RuleFn {
  const rule: RuleFn = (value, ctx) => {
    const current = getPath(ctx.input, other).value;
    if (typeof current === 'string' && values.includes(current)) return null;
    return isBlank(value)
      ? ctx.message(
          'required_unless',
          `The ${attributeName(ctx.path)} field is required unless ${attributeName(other)} is in ${values.join(', ')}.`,
        )
      : null;
  };
  rule.implicit = true;
  return rule;
}

/** `prohibited_if:<field>,<values>`. */
export function prohibitedIf(other: string, values: readonly string[]): RuleFn {
  return (value, ctx) => {
    const current = getPath(ctx.input, other).value;
    if (typeof current === 'string' && values.includes(current) && !isBlank(value)) {
      return ctx.message('prohibited_if', `The ${attributeName(ctx.path)} field is prohibited when ${attributeName(other)} is ${current}.`);
    }
    return null;
  };
}

/** `present` (implicit): the key must exist, even when empty. */
export function present(): RuleFn {
  const rule: RuleFn = (_value, ctx) =>
    getPath(ctx.input, ctx.path).present ? null : ctx.message('present', `The ${attributeName(ctx.path)} field must be present.`);
  rule.implicit = true;
  return rule;
}

/**
 * `Rule::exists($table, 'id')` (+ `->withoutTrashed()`, + extra column equality). The lookup is injected so this file stays
 * free of Prisma. Non-integer values are skipped here: the `integer` rule reports them.
 */
export function existsIn(lookup: (id: bigint) => Promise<boolean>): RuleFn {
  return async (value, ctx) => {
    if (!/^[+-]?\d{1,18}$/.test(String(value))) return null;
    return (await lookup(BigInt(String(value)))) ? null : ctx.message('exists', `The selected ${attributeName(ctx.path)} is invalid.`);
  };
}
