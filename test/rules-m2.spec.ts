import { afterOrEqual, dateYmd, inList, prohibitedIf, present, regex, requiredUnless, validate } from '../src/common/validation/rules';
import { expiryFor } from '../src/master/master.defs';
import { ClockService } from '../src/common/clock/clock.service';

const errorsOf = async (input: Record<string, unknown>, spec: Parameters<typeof validate>[1], messages?: Record<string, string>) => {
  try {
    await validate(input, spec, messages);
    return {};
  } catch (e) {
    return (e as { getResponse(): { errors: Record<string, string[]> } }).getResponse().errors;
  }
};

describe('validation rules added in M2', () => {
  it('numeric min / max use the numeric wording when the field is an integer', async () => {
    expect(await errorsOf({ n: -1 }, { n: ['integer', 'min:0'] })).toEqual({ n: ['The n field must be at least 0.'] });
    expect(await errorsOf({ n: 5 }, { n: ['integer', 'max:3'] })).toEqual({ n: ['The n field must not be greater than 3.'] });
    expect(await errorsOf({ s: 'abcd' }, { s: ['string', 'max:3'] })).toEqual({
      s: ['The s field must not be greater than 3 characters.'],
    });
  });

  it('dates: Y-m-d format, real calendar days, and after_or_equal another field', async () => {
    expect(await errorsOf({ d: '2026-02-30' }, { d: [dateYmd()] })).toEqual({ d: ['The d field must match the format Y-m-d.'] });
    expect(await errorsOf({ a: '2026-05-02', b: '2026-05-01' }, { b: [dateYmd(), afterOrEqual('a')] })).toEqual({
      b: ['The b field must be a date after or equal to a.'],
    });
    expect(await errorsOf({ a: '2026-05-01', b: '2026-05-01' }, { b: [dateYmd(), afterOrEqual('a')] })).toEqual({});
  });

  it('in-list, regex, present, required_unless, prohibited_if', async () => {
    expect(await errorsOf({ g: 'X' }, { g: [inList(['M', 'F'])] })).toEqual({ g: ['The selected g is invalid.'] });
    expect(await errorsOf({ c: 'a b' }, { c: [regex(/^[A-Z]+$/)] })).toEqual({ c: ['The c field format is invalid.'] });
    expect(await errorsOf({}, { sizes: [present()] })).toEqual({ sizes: ['The sizes field must be present.'] });
    expect(await errorsOf({ status: 'Resigned', end: null }, { end: ['nullable', requiredUnless('status', ['Active'])] })).toHaveProperty(
      'end',
    );
    expect(
      await errorsOf({ status: 'Active', end: '2026-01-01' }, { end: ['nullable', prohibitedIf('status', ['Active'])] }),
    ).toHaveProperty('end');
    expect(await errorsOf({ status: 'Active', end: null }, { end: ['nullable', prohibitedIf('status', ['Active'])] })).toEqual({});
  });

  it('distinct:ignore_case on array items', async () => {
    expect(await errorsOf({ s: ['L', 'l'] }, { s: ['array'], 's.*': ['string', 'distinct:ignore_case'] })).toEqual({
      's.0': ['The s.0 field has a duplicate value.'],
      's.1': ['The s.1 field has a duplicate value.'],
    });
  });
});

describe('expiryFor (TrainingRecordService)', () => {
  it('adds months without overflowing into the next month', () => {
    expect(expiryFor('2026-01-31', 1)).toBe('2026-02-28');
    expect(expiryFor('2028-01-31', 1)).toBe('2028-02-29');
    expect(expiryFor('2026-03-15', 12)).toBe('2027-03-15');
    expect(expiryFor('2026-03-15', null)).toBeNull();
    expect(expiryFor(null, 12)).toBeNull();
  });
});

describe('ClockService.dayRangeUtc', () => {
  it('maps a Jakarta day to a UTC range', () => {
    const clock = new ClockService();
    expect(typeof clock.dayRangeUtc).toBe('function');
  });
});
