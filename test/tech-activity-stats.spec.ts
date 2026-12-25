/** Port of Laravel TechActivityStatsServiceTest / TechAnalyticsServiceTest (the pure part; no database). */
import { pct, summarize, type StatsRow } from '../src/tech-activities/tech-activity-stats';
import { summarizeHistory, type HistoryRow } from '../src/tech-activities/tech-analytics.service';
import { round1, workHours } from '../src/tech-activities/tech-activity.constants';

const row = (extra: Partial<StatsRow> = {}): StatsRow => ({
  status: 'Done',
  maintenance_class: 'PM',
  priority: 'Medium',
  duration_hours: 1,
  manpower: 1,
  plant_area_id: 1,
  plant_area_name: 'Acid',
  plant_area_sort: 1,
  activity_category_id: 1,
  category_name: 'PM',
  ...extra,
});

describe('TechActivityStatsService.summarize', () => {
  it('empty: zero totals, null percentages, every priority and status present', () => {
    const s = summarize([]);
    expect(s).toMatchObject({
      total: 0,
      done: 0,
      done_pct: null,
      cancelled: 0,
      pm_pct: null,
      cm_pct: null,
      man_hours: 0,
      ytd_man_hours: 0,
    });
    expect(s.by_priority.map((p) => p.priority)).toEqual(['Urgent', 'High', 'Medium', 'Low']);
    expect(s.by_status.map((p) => p.status)).toEqual(['Planned', 'In Progress', 'Done']);
    expect(s.by_plant_area).toEqual([]);
  });

  it('cancelled rows are counted separately and excluded from every total', () => {
    const s = summarize([row(), row({ status: 'Cancelled', duration_hours: 9, manpower: 9 }), row({ status: 'In Progress' })]);
    expect(s.total).toBe(2);
    expect(s.cancelled).toBe(1);
    expect(s.done).toBe(1);
    expect(s.done_pct).toBe(50);
    expect(s.man_hours).toBe(2);
  });

  it('work hours are duration x manpower and never mix with hours', () => {
    const s = summarize([row({ duration_hours: '2.5', manpower: 3 }), row({ maintenance_class: 'CM', duration_hours: 0.5, manpower: 4 })]);
    expect(s.pm).toEqual({ count: 1, hours: 2.5, work_hours: 7.5 });
    expect(s.cm).toEqual({ count: 1, hours: 0.5, work_hours: 2 });
    expect(s.man_hours).toBe(9.5);
  });

  it('percentages round half up with integer maths (12.5 -> 13, 87.5 -> 88)', () => {
    expect(pct(1, 8)).toBe(13);
    expect(pct(7, 8)).toBe(88);
    expect(pct(1, 3)).toBe(33);
    expect(pct(2, 3)).toBe(67);
    expect(pct(0, 0)).toBeNull();
    expect(pct(5, 5)).toBe(100);
  });

  it('plant areas sort by sort order then name with "none" last; categories by count then name', () => {
    const s = summarize([
      row({ plant_area_id: 2, plant_area_name: 'B', plant_area_sort: 1 }),
      row({ plant_area_id: 1, plant_area_name: 'A', plant_area_sort: 1 }),
      row({ plant_area_id: null, plant_area_name: null, plant_area_sort: null }),
      row({ plant_area_id: 3, plant_area_name: 'Z', plant_area_sort: 0 }),
      row({ activity_category_id: 9, category_name: 'Zeta' }),
      row({ activity_category_id: 8, category_name: 'Alpha' }),
    ]);
    expect(s.by_plant_area.map((g) => g.plant_area?.name ?? null)).toEqual(['Z', 'A', 'B', null]);
    expect(s.by_category.map((g) => g.category?.name)).toEqual(['PM', 'Alpha', 'Zeta']);
  });

  it('ytd man hours are passed through untouched', () => {
    expect(summarize([row()], 4094).ytd_man_hours).toBe(4094);
  });

  it('helpers', () => {
    expect(round1(0.05 + 0.1)).toBe(0.2);
    expect(workHours('1.5', 3)).toBe(4.5);
  });
});

const h = (date: string, extra: Partial<HistoryRow> = {}): HistoryRow => ({ ...row(), date, equipment: [], ...extra });

describe('TechAnalyticsService.summarize (pure)', () => {
  it('always returns 16 months ending at the period, zero filled, across a year boundary', () => {
    const r = summarizeHistory([], '2026-03');
    expect(r.trend).toHaveLength(16);
    expect(r.trend[0].period).toBe('2024-12');
    expect(r.trend[15].period).toBe('2026-03');
    expect(r.trend.every((m) => m.total === 0 && m.pm === 0 && m.hours === 0)).toBe(true);
    expect(r.top_tags).toEqual([]);
  });

  it('cancelled rows never enter the trend, tags or totals; work hours and hours stay separate', () => {
    const r = summarizeHistory(
      [
        h('2026-08-03', { duration_hours: 2, manpower: 3, equipment: [{ id: 1, tag: 'A' }] }),
        h('2026-08-04', { status: 'Cancelled', duration_hours: 9, manpower: 9, equipment: [{ id: 1, tag: 'A' }] }),
        h('2026-07-31', { maintenance_class: 'CM', duration_hours: 1, manpower: 2 }),
      ],
      '2026-08',
    );
    expect(r.trend[15]).toMatchObject({ period: '2026-08', pm: 1, cm: 0, total: 1, hours: 2, work_hours: 6 });
    expect(r.trend[14]).toMatchObject({ period: '2026-07', pm: 0, cm: 1, hours: 1, work_hours: 2 });
    expect(r.top_tags).toEqual([{ id: 1, tag: 'A', count: 1 }]);
    expect(r.summary.total).toBe(1);
    expect(r.summary.cancelled).toBe(1);
  });

  it('ytd counts January to the period of the same year only', () => {
    const r = summarizeHistory(
      [
        h('2025-12-31', { duration_hours: 10 }),
        h('2026-01-01', { duration_hours: 2 }),
        h('2026-08-31', { duration_hours: 3 }),
        h('2026-09-01', { duration_hours: 5 }),
      ],
      '2026-08',
    );
    expect(r.summary.ytd_man_hours).toBe(5);
  });

  it('month boundaries: the last and the first day belong to their own month', () => {
    const r = summarizeHistory([h('2026-07-31'), h('2026-08-01'), h('2026-08-31')], '2026-08');
    expect(r.trend[14].total).toBe(1);
    expect(r.trend[15].total).toBe(2);
  });

  it('a tag on one activity counts once per activity (multi tag), top ten is stable: count desc, tag case-insensitive, id', () => {
    const tags = Array.from({ length: 12 }, (_v, i) => ({ id: i + 1, tag: i % 2 === 0 ? `t-${i}` : `T-${i}` }));
    const r = summarizeHistory([h('2026-08-01', { equipment: tags }), h('2026-08-02', { equipment: [tags[5], tags[3]] })], '2026-08');
    expect(r.top_tags).toHaveLength(10);
    expect(r.top_tags.slice(0, 2).map((t) => t.id)).toEqual([4, 6]); // count 2: T-3 before T-5
    expect(r.top_tags[2].tag).toBe('t-0');
    expect(r.top_tags.map((t) => t.count)).toEqual([2, 2, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('per plant area pm / cm only for the period', () => {
    const r = summarizeHistory([h('2026-08-01'), h('2026-08-02', { maintenance_class: 'CM' }), h('2026-07-02')], '2026-08');
    expect(r.summary.by_plant_area[0]).toMatchObject({ pm: 1, cm: 1 });
  });
});
