import { afterOrEqual, dateYmd, inList, validate, type Messages, type Spec } from '../common/validation/rules';
import { normalizeQuery } from '../training/normalize-query';
import { STOCK_STATUSES } from './ppe.constants';
import { keyedArray } from './ppe.rules';

/** The validated `filter[...]` of PpeInventoryRequest (only keys that were sent; `size` may be null = the empty size). */
export interface InventoryFilters {
  area_id?: string;
  ppe_item_id?: string;
  ppe_category_id?: string;
  worker_id?: string;
  size?: string | null;
  search?: string;
  status?: string;
  type?: string;
  trashed?: string;
  date_from?: string;
  date_to?: string;
}
const KEYS = [
  'area_id',
  'ppe_item_id',
  'ppe_category_id',
  'worker_id',
  'size',
  'search',
  'status',
  'type',
  'trashed',
  'date_from',
  'date_to',
] as const;

export interface InventoryQuery {
  filters: InventoryFilters;
  page: number;
  perPage: number | undefined;
  /** The query string as the paginator repeats it (`withQueryString()`). */
  query: Record<string, unknown>;
}

const id = (): Spec[string] => ['nullable', 'integer', 'min:1'];

/** `PpeInventoryRequest::rules`: 422 on any bad filter; unknown filter keys are dropped (Laravel `validated()`). */
export async function inventoryQuery(raw: Record<string, unknown>): Promise<InventoryQuery> {
  const query = normalizeQuery(raw) as Record<string, unknown>;
  const filter = query.filter !== null && typeof query.filter === 'object' ? (query.filter as Record<string, unknown>) : {};
  const hasFrom = filter.date_from !== undefined && filter.date_from !== null;
  const spec: Spec = {
    filter: ['sometimes', keyedArray],
    'filter.area_id': id(),
    'filter.ppe_item_id': id(),
    'filter.ppe_category_id': id(),
    'filter.worker_id': id(),
    'filter.size': ['nullable', 'string', 'max:30'],
    'filter.search': ['nullable', 'string', 'max:255'],
    'filter.status': ['nullable', inList(STOCK_STATUSES)],
    'filter.type': ['nullable', inList(['In', 'Out'])],
    'filter.trashed': ['nullable', inList(['only'])],
    'filter.date_from': ['nullable', dateYmd()],
    'filter.date_to': ['nullable', dateYmd(), ...(hasFrom ? [afterOrEqual('filter.date_from')] : [])],
    page: ['sometimes', 'integer', 'min:1'],
    per_page: ['sometimes', 'integer', 'min:1', 'max:100'],
  };
  const messages: Messages = {};
  await validate(query, spec, messages);
  const filters: InventoryFilters = {};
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
