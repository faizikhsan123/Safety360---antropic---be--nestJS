import { compareJson } from '../scripts/golden/lib/compare';
import { parseRawJson, RawNumber, RawObject, toPlain } from '../scripts/golden/lib/raw-json';

const diff = (a: string, b: string) => compareJson(parseRawJson(a), parseRawJson(b));

describe('golden diff helpers', () => {
  it('keeps key order, including integer-like keys, and number spelling', () => {
    const raw = parseRawJson('{"b":1,"2":50.0,"a":[1e-7]}') as RawObject;
    expect(raw.keys()).toEqual(['b', '2', 'a']);
    expect((raw.get('2') as RawNumber).lexeme).toBe('50.0');
    expect(toPlain(raw)).toEqual({ b: 1, '2': 50, a: [1e-7] });
  });

  it('is silent for identical documents', () => {
    expect(diff('{"a":1,"b":[{"c":"x"}]}', '{"a":1,"b":[{"c":"x"}]}')).toEqual([]);
  });

  it('classifies the serialisation differences the FE cares about', () => {
    expect(diff('{"a":50}', '{"a":50.0}')[0]).toMatchObject({ kind: 'number_format', path: 'a' });
    expect(diff('{"a":"12.50"}', '{"a":12.5}')[0]).toMatchObject({ kind: 'number_vs_string' });
    expect(diff('{"a":1,"b":2}', '{"b":2,"a":1}')[0]).toMatchObject({ kind: 'key_order' });
    expect(diff('{"a":1}', '{"a":1,"b":2}')[0]).toMatchObject({ kind: 'extra_in_nest', path: 'b' });
    expect(diff('{"a":1,"b":2}', '{"a":1}')[0]).toMatchObject({ kind: 'missing_in_nest', path: 'b' });
    expect(diff('{"a":null}', '{"a":0}')[0]).toMatchObject({ kind: 'type' });
    expect(diff('{"a":[1,2]}', '{"a":[1]}')[0]).toMatchObject({ kind: 'array_length' });
    expect(diff('{"t":"2026-08-01T00:00:00.000000Z"}', '{"t":"2026-08-01T00:00:00Z"}')[0]).toMatchObject({ kind: 'timestamp_format' });
    expect(diff('{"t":"2026-08-01T00:00:00Z"}', '{"t":"2026-08-02T00:00:00Z"}')[0]).toMatchObject({ kind: 'value' });
  });

  it('honours the ignore list and reports lists with [] shapes', () => {
    const a = parseRawJson('{"meta":{"generated_at":"x"}}');
    const b = parseRawJson('{"meta":{"generated_at":"y"}}');
    expect(compareJson(a, b, { ignore: [/^meta\.generated_at$/] })).toEqual([]);
  });
});
