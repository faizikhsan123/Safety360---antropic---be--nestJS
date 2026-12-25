import { HttpException } from '@nestjs/common';
import { parseListQuery } from './list-query';

const options = { allowedFilters: ['search', 'is_active'], allowedSorts: ['name', 'email'] } as const;

describe('parseListQuery (spatie/laravel-query-builder conventions)', () => {
  it('parses filter[x], sort=-field and paging', () => {
    const q = parseListQuery({ filter: { search: 'budi', is_active: '1,0' }, sort: '-name,email', page: '3', per_page: '10' }, options);
    expect(q.filters).toEqual({ search: ['budi'], is_active: ['1', '0'] }); // comma lists are split
    expect(q.sorts).toEqual([
      { field: 'name', direction: 'desc' },
      { field: 'email', direction: 'asc' },
    ]);
    expect([q.page, q.perPage]).toEqual([3, 10]);
  });

  it('defaults: 25 per page, page 1; per_page is capped at 100; junk falls back like $request->integer()', () => {
    expect(parseListQuery({}, options)).toMatchObject({ page: 1, perPage: 25, filters: {}, sorts: [] });
    expect(parseListQuery({ per_page: '5000' }, options).perPage).toBe(100);
    expect(parseListQuery({ per_page: 'abc', page: 'x' }, options)).toMatchObject({ perPage: 25, page: 1 });
    expect(parseListQuery({ per_page: '-4', page: '0' }, options)).toMatchObject({ perPage: 25, page: 1 });
    expect(parseListQuery({ per_page: ['7'], page: ['2'] }, options)).toMatchObject({ perPage: 7, page: 2 });
  });

  it("an unknown filter or sort is a 400 with spatie's message", () => {
    const fail = (query: Record<string, unknown>) => {
      try {
        parseListQuery(query, options);
      } catch (e) {
        return e as HttpException;
      }
      throw new Error('expected a 400');
    };
    const filter = fail({ filter: { role: 'owner', x: '1' } });
    expect(filter.getStatus()).toBe(400);
    expect(filter.getResponse()).toEqual({
      message: 'Requested filter(s) `role, x` are not allowed. Allowed filter(s) are `search, is_active`.',
    });
    expect(fail({ sort: '-password' }).getResponse()).toEqual({
      message: 'Requested sort(s) `password` is not allowed. Allowed sort(s) are `name, email`.',
    });
    expect(fail({ filter: 'x' }).getStatus()).toBe(400);
  });

  it('ignores empty sort segments and nested array values safely', () => {
    expect(parseListQuery({ sort: ',name,' }, options).sorts).toEqual([{ field: 'name', direction: 'asc' }]);
    expect(parseListQuery({ filter: { search: ['a', 'b'] } }, options).filters.search).toEqual(['a', 'b']);
  });
});
