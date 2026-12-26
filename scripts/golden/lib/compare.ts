import { RawNumber, RawObject, type RawValue } from './raw-json';

export type DiffKind =
  | 'missing_in_nest' // key present in Laravel only
  | 'extra_in_nest' // key present in Nest only
  | 'key_order' // same keys, different order
  | 'type' // null / bool / number / string / array / object differ
  | 'number_vs_string' // "12.50" vs 12.5
  | 'number_format' // same numeric value, other spelling (50 vs 50.0)
  | 'timestamp_format' // same instant, other spelling
  | 'value' // different value
  | 'array_length';

export interface Diff {
  kind: DiffKind;
  path: string;
  laravel: string;
  nest: string;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/;

function describe(value: RawValue | undefined): string {
  if (value === undefined) return '(absent)';
  if (value instanceof RawNumber) return value.lexeme;
  if (value instanceof RawObject) return `{${value.keys().slice(0, 6).join(',')}${value.entries.length > 6 ? ',...' : ''}}`;
  if (Array.isArray(value)) return `[${value.length} items]`;
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function kindOf(value: RawValue): string {
  if (value === null) return 'null';
  if (value instanceof RawNumber) return 'number';
  if (value instanceof RawObject) return 'object';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function instant(text: string): number | null {
  const iso = /(Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text.replace(' ', 'T')}Z`;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

export interface CompareOptions {
  /** Paths (with `[]` for array indexes) whose differences are legitimate (random / time-dependent values). */
  ignore?: RegExp[];
  /** How many array items to descend into per array (the rest is length-checked only). */
  maxItems?: number;
}

/** Normalises `data[3].name` to `data[].name` so the same defect in a list is reported once with a count. */
export function shape(path: string): string {
  return path.replace(/\[\d+\]/g, '[]');
}

export function compareJson(laravel: RawValue, nest: RawValue, options: CompareOptions = {}): Diff[] {
  const diffs: Diff[] = [];
  const maxItems = options.maxItems ?? 25;
  const ignored = (path: string): boolean => (options.ignore ?? []).some((pattern) => pattern.test(shape(path)));
  const push = (kind: DiffKind, path: string, a: RawValue | undefined, b: RawValue | undefined): void => {
    if (!ignored(path)) diffs.push({ kind, path: path || '$', laravel: describe(a), nest: describe(b) });
  };

  const walk = (a: RawValue, b: RawValue, path: string): void => {
    if (a instanceof RawObject && b instanceof RawObject) {
      const keysA = a.keys();
      const keysB = b.keys();
      for (const key of keysA) if (!keysB.includes(key)) push('missing_in_nest', path ? `${path}.${key}` : key, a.get(key), undefined);
      for (const key of keysB) if (!keysA.includes(key)) push('extra_in_nest', path ? `${path}.${key}` : key, undefined, b.get(key));
      const common = keysA.filter((key) => keysB.includes(key));
      if (common.join('\u0000') !== keysB.filter((key) => keysA.includes(key)).join('\u0000')) {
        push('key_order', path, a, b);
      }
      for (const key of common) walk(a.get(key) as RawValue, b.get(key) as RawValue, path ? `${path}.${key}` : key);
      return;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) push('array_length', path, a, b);
      for (let n = 0; n < Math.min(a.length, b.length, maxItems); n++) walk(a[n], b[n], `${path}[${n}]`);
      return;
    }
    if (a instanceof RawNumber && b instanceof RawNumber) {
      if (a.lexeme === b.lexeme) return;
      push(a.value === b.value ? 'number_format' : 'value', path, a, b);
      return;
    }
    if ((a instanceof RawNumber && typeof b === 'string') || (typeof a === 'string' && b instanceof RawNumber)) {
      push('number_vs_string', path, a, b);
      return;
    }
    if (kindOf(a) !== kindOf(b)) {
      push('type', path, a, b);
      return;
    }
    if (a === b) return;
    if (typeof a === 'string' && typeof b === 'string' && TIMESTAMP.test(a) && TIMESTAMP.test(b)) {
      const left = instant(a);
      push(left !== null && left === instant(b) ? 'timestamp_format' : 'value', path, a, b);
      return;
    }
    push('value', path, a, b);
  };

  walk(laravel, nest, '');
  return diffs;
}
