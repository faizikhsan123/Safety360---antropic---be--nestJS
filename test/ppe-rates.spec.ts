/** Port of Laravel PpeObservationRatesTest (2) and PpeStockServiceTest (1). Pure functions, no database. */
import { rates, round1 } from '../src/ppe/ppe-observation-rates';
import { escapeLike, stockStatus } from '../src/ppe/ppe-stock.logic';

describe('PPE observation rates (BR-07)', () => {
  it('uses observations as the denominator and rounds to one decimal', () => {
    expect(rates(6, 5, 1)).toEqual({ total: 6, compliant: 5, unsafe: 1, compliance_pct: 83.3, unsafe_pct: 16.7 });
    expect(rates(1, 1, 1).compliance_pct).toBe(100);
    expect(rates(1, 1, 1).unsafe_pct).toBe(100);
    expect(rates(37, 35, 1)).toMatchObject({ compliance_pct: 94.6, unsafe_pct: 2.7 });
  });

  it('no observations has no rate, but zero cases is 0 percent', () => {
    expect(rates(0, 0, 0).compliance_pct).toBeNull();
    expect(rates(0, 0, 0).unsafe_pct).toBeNull();
    expect(rates(7, 7, 0).unsafe_pct).toBe(0);
  });

  it('rounds half away from zero like PHP round()', () => {
    expect(round1(0.25)).toBe(0.3);
    expect(round1(83.25)).toBe(83.3);
    expect(round1(1.005 * 10)).toBe(10.1);
    expect(round1(-0.25)).toBe(-0.3);
  });
});

describe('PPE stock status', () => {
  it('has the Laravel boundaries', () => {
    expect(stockStatus(-1, 0)).toBe('Out of stock');
    expect(stockStatus(0, 0)).toBe('Out of stock');
    expect(stockStatus(1, 2)).toBe('Below minimum');
    expect(stockStatus(2, 2)).toBe('OK');
    expect(stockStatus(1, 0)).toBe('OK');
  });

  it('escapes LIKE wildcards', () => {
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
  });
});
