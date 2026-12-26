import { HttpException } from '@nestjs/common';

/**
 * spatie/laravel-query-builder request conventions: `filter[x]=a,b`, `sort=-field,other`, plus Laravel's `page` /
 * `per_page`. Every endpoint passes its own allow-lists; an unknown filter or sort answers 400 with spatie's message.
 */
export interface ListQueryOptions {
  allowedFilters: readonly string[];
  allowedSorts: readonly string[];
  /** spatie `allowedIncludes()`: the relation names (`area`, plus the `areaCount` / `areaExists` variants spatie adds). [] = none allowed; omit to skip the check. */
  allowedIncludes?: readonly string[];
  defaultPerPage?: number; // default 25
  maxPerPage?: number; // default 100
}

export interface ParsedListQuery {
  /** filter[name] => raw values: a comma list is split like spatie (`a,b` => ['a','b']); filter[x][]=a stays an array. */
  filters: Record<string, string[]>;
  /** Requested sorts in request order, `-` prefix already turned into `desc`. */
  sorts: { field: string; direction: 'asc' | 'desc' }[];
  page: number;
  perPage: number;
  /** The untouched query object, for the paginator's withQueryString(). */
  raw: Record<string, unknown>;
}

const badRequest = (message: string): HttpException => new HttpException({ message }, 400);

const asStrings = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(asStrings);
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return [String(value)];
  return [];
};

const toPositiveInt = (value: unknown): number => {
  const text = asStrings(value)[0];
  if (text === undefined || !/^-?\d+$/.test(text.trim())) return 0;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : 0;
};

export function parseListQuery(query: Record<string, unknown>, options: ListQueryOptions): ParsedListQuery {
  // include (spatie checks includes first, then filters, then sorts)
  if (options.allowedIncludes) {
    const allowed = options.allowedIncludes.flatMap((name) => [name, `${name}Count`, `${name}Exists`]);
    const requested = asStrings(query.include)
      .flatMap((v) => v.split(','))
      .map((v) => v.trim())
      .filter((v) => v !== '');
    const unknown = requested.filter((name) => !allowed.includes(name));
    if (unknown.length > 0) {
      throw badRequest(
        'Requested include(s) `' +
          unknown.join(', ') +
          '` are not allowed. ' +
          (allowed.length === 0 ? 'There are no allowed includes.' : 'Allowed include(s) are `' + allowed.join(', ') + '`.'),
      );
    }
  }

  // filter
  const filters: Record<string, string[]> = {};
  const rawFilter = query.filter;
  if (rawFilter !== undefined && rawFilter !== null) {
    if (typeof rawFilter !== 'object' || Array.isArray(rawFilter)) throw badRequest('Invalid filter query.');
    for (const [name, value] of Object.entries(rawFilter as Record<string, unknown>)) {
      const parts = Array.isArray(value) ? asStrings(value) : asStrings(value).flatMap((v) => v.split(','));
      filters[name] = parts;
    }
  }
  const unknownFilters = Object.keys(filters).filter((name) => !options.allowedFilters.includes(name));
  if (unknownFilters.length > 0) {
    throw badRequest(
      `Requested filter(s) \`${unknownFilters.join(', ')}\` are not allowed. Allowed filter(s) are \`${options.allowedFilters.join(', ')}\`.`,
    );
  }

  // sort
  const requested = asStrings(query.sort)
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => v !== '');
  const names = requested.map((s) => s.replace(/^-+/, ''));
  const unknownSorts = names.filter((name) => !options.allowedSorts.includes(name));
  if (unknownSorts.length > 0) {
    throw badRequest(
      `Requested sort(s) \`${unknownSorts.join(', ')}\` is not allowed. Allowed sort(s) are \`${options.allowedSorts.join(', ')}\`.`,
    );
  }
  const sorts = requested.map((s) => ({
    field: s.replace(/^-+/, ''),
    direction: s.startsWith('-') ? ('desc' as const) : ('asc' as const),
  }));

  // page / per_page (Laravel: `$request->integer('per_page')`, non-numeric => default; page < 1 => 1)
  const perPageRaw = toPositiveInt(query.per_page);
  const maxPerPage = options.maxPerPage ?? 100;
  const perPage = perPageRaw > 0 ? Math.min(perPageRaw, maxPerPage) : (options.defaultPerPage ?? 25);
  const pageRaw = toPositiveInt(query.page);
  const page = pageRaw >= 1 ? pageRaw : 1;

  return { filters, sorts, page, perPage, raw: query };
}
