import { ACTIVITY_PRIORITY, ACTIVITY_STATUS } from '../master/master-options';
import { STATUS_CANCELLED, STATUS_DONE, round1, workHours } from './tech-activity.constants';

/** One activity as `summarize()` reads it (the shape of Laravel's `toBase()->get([...])` rows). */
export interface StatsRow {
  status: string;
  maintenance_class: string;
  priority: string;
  duration_hours: number | string;
  manpower: number | string;
  plant_area_id?: number | bigint | null;
  plant_area_name?: string | null;
  plant_area_sort?: number | null;
  activity_category_id?: number | bigint | null;
  category_name?: string | null;
}

interface Group {
  id: number | null;
  name: string | null;
  sort: number;
  count: number;
  hours: number;
  work_hours: number;
}

export interface ClassTotals {
  count: number;
  hours: number;
  work_hours: number;
}

export interface Summary {
  total: number;
  done: number;
  done_pct: number | null;
  cancelled: number;
  pm: ClassTotals;
  cm: ClassTotals;
  pm_pct: number | null;
  cm_pct: number | null;
  man_hours: number;
  ytd_man_hours: number;
  by_priority: { priority: string; count: number }[];
  by_status: { status: string; count: number }[];
  by_plant_area: { plant_area: { id: number; name: string | null } | null; count: number; hours: number; work_hours: number }[];
  by_category: { category: { id: number; name: string | null } | null; count: number; hours: number; work_hours: number }[];
}

/** PHP int max: the "no plant area" group sorts after every real sort_order. */
const SORT_LAST = Number.MAX_SAFE_INTEGER;

/** Whole percent, half up, computed with integers so 12.5 -> 13 can never be spoiled by floating point (K87). */
export const pct = (part: number, total: number): number | null => (total === 0 ? null : Math.floor((200 * part + total) / (2 * total)));

const cmp = (a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);

function add(
  groups: Map<string, Group>,
  id: number | bigint | null | undefined,
  name: string | null,
  sort: number,
  hours: number,
  work: number,
): void {
  const key = id === null || id === undefined ? 'none' : String(id);
  let group = groups.get(key);
  if (!group) {
    group = { id: key === 'none' ? null : Number(id), name, sort: key === 'none' ? SORT_LAST : sort, count: 0, hours: 0, work_hours: 0 };
    groups.set(key, group);
  }
  group.count++;
  group.hours += hours;
  group.work_hours += work;
}

/**
 * Port of `TechActivityStatsService::summarize()` (prototype calc.js techStats(), BR-02 / BR-03 / BR-04). Pure.
 *  - Cancelled activities are left out of every number; `cancelled` reports how many there were.
 *  - done_pct = Done / total, pm_pct / cm_pct = class count / total; whole numbers, half up; null when total = 0.
 *  - hours = sum duration_hours; work_hours = sum duration x manpower; man_hours = sum work_hours of the counted rows.
 */
export function summarize(rows: readonly StatsRow[], ytdManHours = 0): Summary {
  let cancelled = 0;
  let total = 0;
  let done = 0;
  const klass: Record<string, ClassTotals> = { PM: { count: 0, hours: 0, work_hours: 0 }, CM: { count: 0, hours: 0, work_hours: 0 } };
  const priority = new Map<string, number>(ACTIVITY_PRIORITY.map((p) => [p, 0]));
  const status = new Map<string, number>(ACTIVITY_STATUS.filter((s) => s !== STATUS_CANCELLED).map((s) => [s, 0]));
  const plant = new Map<string, Group>();
  const category = new Map<string, Group>();
  let manHours = 0;

  for (const row of rows) {
    if (row.status === STATUS_CANCELLED) {
      cancelled++;
      continue;
    }
    total++;
    const hours = Number(row.duration_hours);
    const work = workHours(row.duration_hours, row.manpower);
    manHours += work;
    if (row.status === STATUS_DONE) done++;
    status.set(row.status, (status.get(row.status) ?? 0) + 1);
    priority.set(row.priority, (priority.get(row.priority) ?? 0) + 1);
    const bucket = Object.prototype.hasOwnProperty.call(klass, row.maintenance_class) ? klass[row.maintenance_class] : undefined;
    if (bucket) {
      bucket.count++;
      bucket.hours += hours;
      bucket.work_hours += work;
    }
    add(plant, row.plant_area_id ?? null, row.plant_area_name ?? null, Number(row.plant_area_sort ?? 0), hours, work);
    add(category, row.activity_category_id ?? null, row.category_name ?? null, 0, hours, work);
  }

  const totals = (c: ClassTotals): ClassTotals => ({ count: c.count, hours: round1(c.hours), work_hours: round1(c.work_hours) });
  // Plant areas in master order (sort_order, name); categories by count (most first), then name.
  const plants = [...plant.values()].sort((a, b) => cmp(a.sort, b.sort) || cmp(a.name ?? '', b.name ?? ''));
  const categories = [...category.values()].sort((a, b) => cmp(b.count, a.count) || cmp(a.name ?? '', b.name ?? ''));
  const ref = (g: Group) => (g.id === null ? null : { id: g.id, name: g.name });
  const figures = (g: Group) => ({ count: g.count, hours: round1(g.hours), work_hours: round1(g.work_hours) });

  return {
    total,
    done,
    done_pct: pct(done, total),
    cancelled,
    pm: totals(klass.PM),
    cm: totals(klass.CM),
    pm_pct: pct(klass.PM.count, total),
    cm_pct: pct(klass.CM.count, total),
    man_hours: round1(manHours),
    ytd_man_hours: round1(ytdManHours),
    by_priority: [...priority].map(([p, count]) => ({ priority: p, count })),
    by_status: [...status].map(([s, count]) => ({ status: s, count })),
    by_plant_area: plants.map((g) => ({ plant_area: ref(g), ...figures(g) })),
    by_category: categories.map((g) => ({ category: ref(g), ...figures(g) })),
  };
}
