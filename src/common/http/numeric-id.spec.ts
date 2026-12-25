import { NotFoundException } from '@nestjs/common';
import { NumericIdPipe, toBigIntId } from './numeric-id.pipe';

describe('toBigIntId / NumericIdPipe', () => {
  it('accepts positive integers up to bigint and rejects everything else without throwing', () => {
    expect(toBigIntId(5)).toBe(5n);
    expect(toBigIntId('42')).toBe(42n);
    expect(toBigIntId(9007199254740993n)).toBe(9007199254740993n);
    expect(toBigIntId('9223372036854775807')).toBe(9223372036854775807n);
    for (const bad of [
      '9223372036854775808',
      '99999999999999999999',
      1.5,
      NaN,
      Infinity,
      1e30,
      0,
      -3,
      '-3',
      '0',
      'abc',
      '1e3',
      ' 5',
      '',
      null,
      undefined,
      {},
      [],
      true,
    ]) {
      expect(toBigIntId(bad)).toBeNull();
    }
  });

  it('the route pipe answers 404 for malformed or int4-overflowing ids', () => {
    const pipe = new NumericIdPipe();
    expect(pipe.transform('12')).toBe(12);
    for (const bad of ['abc', '1.5', '-1', '2147483648', '99999999999999999999'])
      expect(() => pipe.transform(bad)).toThrow(NotFoundException);
  });
});
