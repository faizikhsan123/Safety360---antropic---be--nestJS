/**
 * Port of Laravel Unit TrainingStatusServiceTest (5 cases) and TrainingRequirementResolveTest (6 cases): pure rules, no database.
 * Mapping: docs/PARITY.md "Training (M5)".
 */
import { expiryFor } from '../src/master/master.defs';
import { resolveRequired } from '../src/training/training-requirement.logic';
import * as S from '../src/training/training-status';

const TODAY = '2026-10-21';

describe('Training status rules (K56) - TrainingStatusServiceTest', () => {
  it('validity boundaries', () => {
    expect(S.validity('2026-10-20', TODAY)).toBe(S.EXPIRED); // yesterday
    expect(S.validity('2026-10-21', TODAY)).toBe(S.EXPIRING); // expires today: still valid
    expect(S.validity('2026-11-20', TODAY)).toBe(S.EXPIRING); // +30 days
    expect(S.validity('2026-11-21', TODAY)).toBe(S.COMPETENT); // +31 days
    expect(S.validity('2029-01-01', TODAY)).toBe(S.COMPETENT);
    expect(S.validity(null, TODAY)).toBe(S.COMPETENT); // no validity
    expect(S.validity('', TODAY)).toBe(S.COMPETENT);
  });

  it('the 30 day window crosses month and year ends', () => {
    expect(S.validity('2027-01-30', '2026-12-31')).toBe(S.EXPIRING);
    expect(S.validity('2027-01-31', '2026-12-31')).toBe(S.COMPETENT);
    expect(S.validity('2024-03-30', '2024-02-29')).toBe(S.EXPIRING); // leap day: 29-Feb + 30 days = 30-Mar
    expect(S.validity('2024-03-31', '2024-02-29')).toBe(S.COMPETENT);
  });

  it('latest pass ignores fail, scheduled and waiting', () => {
    const records = [
      { id: 1, status: 'done', result: 'pass', date: '2025-01-10', expiry_date: '2026-01-10' },
      { id: 2, status: 'done', result: 'fail', date: '2026-05-01', expiry_date: '2027-05-01' },
      { id: 3, status: 'scheduled', result: null, date: null, expiry_date: null },
      { id: 4, status: 'done', result: 'pass', date: '2025-06-01', expiry_date: '2026-06-01' },
      { id: 5, status: 'done', result: 'pass', date: '2025-06-01', expiry_date: '2026-06-01' },
    ];
    expect(S.latestPass(records)?.id).toBe(5); // same date -> higher id
    expect(S.latestPass([records[1], records[2]])).toBeNull();
  });

  it('compliance codes', () => {
    const valid = { expiry_date: '2027-01-01' };
    const expired = { expiry_date: '2026-01-01' };
    const noExpiry = { expiry_date: null };
    expect(S.code(true, valid, TODAY)).toBe(2);
    expect(S.code(true, noExpiry, TODAY)).toBe(2);
    expect(S.code(true, { expiry_date: TODAY }, TODAY)).toBe(2);
    expect(S.code(true, expired, TODAY)).toBe(1);
    expect(S.code(true, null, TODAY)).toBe(1);
    expect(S.code(false, valid, TODAY)).toBe(0); // not required but trained
    expect(S.code(false, expired, TODAY)).toBe(0); // trained, even if expired
    expect(S.code(false, null, TODAY)).toBeNull();
  });

  it('worker stats and totals (sum / sum, not the average of percentages)', () => {
    expect(S.workerStats({ 1: 2, 2: 2, 3: 1, 4: 0 })).toEqual({ required: 3, fulfilled: 2, percent: 66.7 });
    expect(S.workerStats({ 4: 0 })).toEqual({ required: 0, fulfilled: 0, percent: null });
    const rows = [
      { required: 12, fulfilled: 11 },
      { required: 16, fulfilled: 13 },
      { required: 70, fulfilled: 39 },
    ];
    expect(S.totals(rows)).toEqual({ required: 98, fulfilled: 63, percent: 64.3 });
    expect(S.totals([])).toEqual({ required: 0, fulfilled: 0, percent: null });
    expect(S.percent(5, 5)).toBe(100);
  });

  it('percent rounds half up to one decimal, exactly like PHP round() on the reference numbers', () => {
    expect(S.percent(147, 230)).toBe(63.9); // the TNA reference case
    expect(S.percent(85, 133)).toBe(63.9);
    expect(S.percent(62, 97)).toBe(63.9);
    expect(S.percent(1, 3)).toBe(33.3);
    expect(S.percent(2, 3)).toBe(66.7);
    expect(S.percent(1, 8)).toBe(12.5); // 12.5 exactly
    expect(S.percent(1, 16)).toBe(6.3); // 6.25 -> half up
    expect(S.percent(0, 5)).toBe(0);
    expect(S.percent(0, 0)).toBeNull();
  });

  it('expiry is date + validity months, clamped to the month end (no overflow into March)', () => {
    expect(expiryFor('2025-09-15', 24)).toBe('2027-09-15');
    expect(expiryFor('2025-01-31', 13)).toBe('2026-02-28');
    expect(expiryFor('2024-01-31', 1)).toBe('2024-02-29');
    expect(expiryFor('2025-09-15', null)).toBeNull();
    expect(expiryFor(null, 12)).toBeNull();
  });
});

describe('Required trainings resolution (TRN-02) - TrainingRequirementResolveTest', () => {
  const resolve = (position: number[], overrides: [number, boolean][]) => resolveRequired(position, new Map(overrides));

  it('position requirements only', () => expect(resolve([1, 2, 3], [])).toEqual([1, 2, 3]));
  it('a worker "required" exception adds a training', () => expect(resolve([1, 2], [[9, true]])).toEqual([1, 2, 9]));
  it('a worker "not required" exception removes a position training', () => expect(resolve([1, 2, 3], [[2, false]])).toEqual([1, 3]));
  it('a required exception for an already required training does not duplicate', () =>
    expect(resolve([1, 2], [[2, true]])).toEqual([1, 2]));
  it('a not-required exception for a training the position does not need is harmless', () => {
    expect(resolve([1], [[5, false]])).toEqual([1]);
    expect(resolve([], [[5, false]])).toEqual([]);
  });
  it('duplicates from the position are collapsed', () => expect(resolve([1, 2, 1], [])).toEqual([1, 2]));
  it('accepts bigint ids from the database', () => expect(resolveRequired([1n, 2n], new Map([[2, false]]))).toEqual([1]));
});
