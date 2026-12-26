/**
 * JSON parser that keeps what JSON.parse throws away: the key order of every object (integer-like keys included) and the
 * exact spelling of every number (`50` vs `50.0`, `1e-7`). Used by the golden diff to compare serialisation, not just values.
 */
export class RawNumber {
  constructor(readonly lexeme: string) {}
  get value(): number {
    return Number(this.lexeme);
  }
}

export class RawObject {
  readonly entries: Array<[string, RawValue]> = [];
  keys(): string[] {
    return this.entries.map(([key]) => key);
  }
  get(key: string): RawValue | undefined {
    return this.entries.find(([k]) => k === key)?.[1];
  }
}

export type RawValue = RawObject | RawValue[] | RawNumber | string | boolean | null;

export function parseRawJson(text: string): RawValue {
  let i = 0;
  const fail = (message: string): never => {
    throw new Error(`Invalid JSON at ${i}: ${message}`);
  };
  const ws = (): void => {
    while (i < text.length && ' \t\r\n'.includes(text[i])) i++;
  };
  const string = (): string => {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    if (i >= text.length) fail('unterminated string');
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (): RawValue => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      const object = new RawObject();
      ws();
      if (text[i] === '}') {
        i++;
        return object;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail('expected a key');
        const key = string();
        ws();
        if (text[i++] !== ':') fail('expected ":"');
        object.entries.push([key, value()]);
        ws();
        const next = text[i++];
        if (next === '}') return object;
        if (next !== ',') fail('expected "," or "}"');
      }
    }
    if (c === '[') {
      i++;
      const list: RawValue[] = [];
      ws();
      if (text[i] === ']') {
        i++;
        return list;
      }
      for (;;) {
        list.push(value());
        ws();
        const next = text[i++];
        if (next === ']') return list;
        if (next !== ',') fail('expected "," or "]"');
      }
    }
    if (c === '"') return string();
    if (text.startsWith('true', i)) {
      i += 4;
      return true;
    }
    if (text.startsWith('false', i)) {
      i += 5;
      return false;
    }
    if (text.startsWith('null', i)) {
      i += 4;
      return null;
    }
    const match = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 40));
    if (!match) return fail(`unexpected "${String(c)}"`);
    i += match[0].length;
    return new RawNumber(match[0]);
  };
  const result = value();
  ws();
  if (i !== text.length) fail('trailing characters');
  return result;
}

/** Back to a plain JS value (numbers become numbers, objects plain objects). For printing and for lookups. */
export function toPlain(raw: RawValue): unknown {
  if (raw instanceof RawNumber) return raw.value;
  if (raw instanceof RawObject) return Object.fromEntries(raw.entries.map(([key, v]) => [key, toPlain(v)]));
  if (Array.isArray(raw)) return raw.map(toPlain);
  return raw;
}
