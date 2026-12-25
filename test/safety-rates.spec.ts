/** Port of Laravel SafetyRateTest. */
import { rate, round } from '../src/incidents/safety-rates';

describe('FR / SR rates (Laravel SafetyRateTest)', () => {
  it('computes events per 1,000,000 man-hours rounded to two decimals', () => {
    expect(rate(2, 1225)).toBe(1632.65);
    expect(rate(3, 1225)).toBe(2448.98);
    expect(rate(0, 1225)).toBe(0);
    expect(rate(1, 1400.5)).toBe(714.03);
    expect(rate(3, 1400.5)).toBe(2142.09);
    expect(rate(1, 1225)).toBe(816.33);
  });

  it('is blank (null) without hours or with zero or negative hours', () => {
    expect(rate(2, null)).toBeNull();
    expect(rate(2, 0)).toBeNull();
    expect(rate(2, -5)).toBeNull();
  });

  it('rounds half away from zero like PHP round()', () => {
    expect(round(2.675, 2)).toBe(2.68);
    expect(round(1.005, 2)).toBe(1.01);
    expect(round(78.25, 1)).toBe(78.3);
  });
});
