import { afterOrEqual, dateYmd, inList, validate, type Spec } from '../common/validation/rules';
import { keyedArray } from '../ppe/ppe.rules';
import { normalizeQuery } from '../training/normalize-query';
import { TOOL_STOCK_STATUSES, WORKER_STATUS_FILTERS } from './tools.constants';

/** The validated `filter[...]` of `ToolStockRequest` (only the keys that were sent). */
export interface ToolFilters {
  area_id?: string;
  tool_id?: string;
  tool_category_id?: string;
  worker_id?: string;
  search?: string;
  status?: string;
  type?: string;
  trashed?: string;
  date_from?: string;
  date_to?: string;
}
const KEYS = [
  'area_id',
  'tool_id',
  'tool_category_id',
  'worker_id',
  'search',
  'status',
  'type',
  'trashed',
  'date_from',
  'date_to',
] as const;

export interface ToolQuery {
  filters: ToolFilters;
  page: number;
  perPage: number | undefined;
  query: Record<string, unknown>;
}

const id = (): Spec[string] => ['nullable', 'integer', 'min:1'];

/** `ToolStockRequest::rules`: 422 on any bad filter; unknown filter keys are dropped. */
export async function toolQuery(raw: Record<string, unknown>): Promise<ToolQuery> {
  const query = normalizeQuery(raw) as Record<string, unknown>;
  const filter = query.filter !== null && typeof query.filter === 'object' ? (query.filter as Record<string, unknown>) : {};
  const hasFrom = filter.date_from !== undefined && filter.date_from !== null;
  const spec: Spec = {
    filter: ['sometimes', keyedArray],
    'filter.area_id': id(),
    'filter.tool_id': id(),
    'filter.tool_category_id': id(),
    'filter.worker_id': id(),
    'filter.search': ['nullable', 'string', 'max:255'],
    'filter.status': ['nullable', inList([...TOOL_STOCK_STATUSES, ...WORKER_STATUS_FILTERS])],
    'filter.type': ['nullable', inList(['In', 'Out'])],
    'filter.trashed': ['nullable', inList(['only'])],
    'filter.date_from': ['nullable', dateYmd()],
    'filter.date_to': ['nullable', dateYmd(), ...(hasFrom ? [afterOrEqual('filter.date_from')] : [])],
    page: ['sometimes', 'integer', 'min:1'],
    per_page: ['sometimes', 'integer', 'min:1', 'max:100'],
  };
  await validate(query, spec);
  const filters: ToolFilters = {};
  for (const key of KEYS) {
    if (Object.prototype.hasOwnProperty.call(filter, key)) (filters as Record<string, unknown>)[key] = filter[key];
  }
  return {
    filters,
    page: query.page === undefined ? 1 : Number(query.page),
    perPage: query.per_page === undefined ? undefined : Number(query.per_page),
    query,
  };
}
