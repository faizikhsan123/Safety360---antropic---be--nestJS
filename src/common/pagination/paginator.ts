/**
 * Laravel LengthAwarePaginator serialised through an API Resource collection:
 * `{ data, links:{first,last,prev,next}, meta:{current_page, from, last_page, links[], path, per_page, to, total} }`.
 * Port of LengthAwarePaginator::linkCollection + UrlWindow (onEachSide = 3) + url() / Arr::query.
 */
export interface PageLink {
  url: string | null;
  label: string;
  page?: number | null;
  active: boolean;
}

export interface Paginated<T> {
  data: T[];
  links: { first: string | null; last: string | null; prev: string | null; next: string | null };
  meta: {
    current_page: number;
    from: number | null;
    last_page: number;
    links: PageLink[];
    path: string;
    per_page: number;
    to: number | null;
    total: number;
  };
}

const ON_EACH_SIDE = 3;

/** PHP http_build_query with PHP_QUERY_RFC3986 (`Arr::query`): brackets and every reserved character are percent-encoded. */
const rfc3986 = (value: string): string =>
  encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Flattens a parsed query ({filter:{search:'x'}, sort:'-name'}) to PHP's `filter[search]=x&sort=-name` pairs. */
export function queryPairs(query: Record<string, unknown>, prefix = ''): [string, string][] {
  const pairs: [string, string][] = [];
  for (const [key, value] of Object.entries(query)) {
    const name = prefix === '' ? key : `${prefix}[${key}]`;
    if (value === undefined || value === null) continue; // http_build_query skips nulls
    if (Array.isArray(value)) (value as unknown[]).forEach((item, i) => pairs.push(...queryPairs({ [String(i)]: item }, name)));
    else if (typeof value === 'object') pairs.push(...queryPairs(value as Record<string, unknown>, name));
    else if (typeof value === 'boolean') pairs.push([name, value ? '1' : '0']);
    else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') pairs.push([name, String(value)]);
  }
  return pairs;
}

export interface PaginateInput<T> {
  items: T[];
  total: number;
  page: number;
  perPage: number;
  /** Absolute URL without query string (Laravel `$request->url()`), e.g. http://host/api/v1/users. */
  path: string;
  /** The request's query (withQueryString()); the `page` key is replaced / appended. */
  query: Record<string, unknown>;
}

export function paginate<T>({ items, total, page, perPage, path, query }: PaginateInput<T>): Paginated<T> {
  const lastPage = Math.max(Math.ceil(total / perPage), 1);
  // array_merge($query, ['page' => n]): an existing `page` keeps its position, a new one goes last
  const url = (n: number): string =>
    `${path}?${queryPairs({ ...query, page: n })
      .map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`)
      .join('&')}`;

  const hasMore = page < lastPage;
  const prevUrl = page > 1 ? url(page - 1) : null;
  const nextUrl = hasMore ? url(page + 1) : null;

  const links: PageLink[] = [{ url: prevUrl, label: '&laquo; Previous', page: page > 1 ? page - 1 : null, active: false }];
  for (const element of urlWindow(page, lastPage)) {
    if (element === '...') links.push({ url: null, label: '...', active: false });
    else links.push({ url: url(element), label: String(element), page: element, active: element === page });
  }
  links.push({ url: nextUrl, label: 'Next &raquo;', page: hasMore ? page + 1 : null, active: false });

  return {
    data: items,
    links: { first: url(1), last: url(lastPage), prev: prevUrl, next: nextUrl },
    meta: {
      current_page: page,
      from: items.length > 0 ? (page - 1) * perPage + 1 : null,
      last_page: lastPage,
      links,
      path,
      per_page: perPage,
      to: items.length > 0 ? (page - 1) * perPage + items.length : null,
      total,
    },
  };
}

const range = (from: number, to: number): number[] => Array.from({ length: Math.max(to - from + 1, 0) }, (_, i) => from + i);

/** UrlWindow::get as one flat list of page numbers with '...' where Laravel renders a gap. */
function urlWindow(current: number, last: number): (number | '...')[] {
  if (last < ON_EACH_SIDE * 2 + 8) return range(1, last);
  const window = ON_EACH_SIDE + 4;
  if (current <= window) return [...range(1, window + ON_EACH_SIDE), '...', ...range(last - 1, last)];
  if (current > last - window) return [...range(1, 2), '...', ...range(last - (window + (ON_EACH_SIDE - 1)), last)];
  return [...range(1, 2), '...', ...range(current - ON_EACH_SIDE, current + ON_EACH_SIDE), '...', ...range(last - 1, last)];
}
