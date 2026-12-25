import { paginate, queryPairs } from './paginator';

const PATH = 'http://localhost/api/v1/users';

describe('paginate (Laravel LengthAwarePaginator through a resource collection)', () => {
  it('has the exact key sets and order of Laravel', () => {
    const res = paginate({ items: ['a', 'b'], total: 5, page: 2, perPage: 2, path: PATH, query: { per_page: '2', page: '2' } });
    expect(Object.keys(res)).toEqual(['data', 'links', 'meta']);
    expect(Object.keys(res.links)).toEqual(['first', 'last', 'prev', 'next']);
    expect(Object.keys(res.meta)).toEqual(['current_page', 'from', 'last_page', 'links', 'path', 'per_page', 'to', 'total']);
    expect(res.meta).toMatchObject({ current_page: 2, from: 3, last_page: 3, per_page: 2, to: 4, total: 5, path: PATH });
    expect(res.links).toEqual({
      first: `${PATH}?per_page=2&page=1`, // an existing `page` keeps its position
      last: `${PATH}?per_page=2&page=3`,
      prev: `${PATH}?per_page=2&page=1`,
      next: `${PATH}?per_page=2&page=3`,
    });
  });

  it('meta.links: Previous / pages / Next with labels, urls, page and active', () => {
    const { meta } = paginate({ items: ['a'], total: 3, page: 1, perPage: 1, path: PATH, query: {} });
    expect(meta.links).toEqual([
      { url: null, label: '&laquo; Previous', page: null, active: false },
      { url: `${PATH}?page=1`, label: '1', page: 1, active: true },
      { url: `${PATH}?page=2`, label: '2', page: 2, active: false },
      { url: `${PATH}?page=3`, label: '3', page: 3, active: false },
      { url: `${PATH}?page=2`, label: 'Next &raquo;', page: 2, active: false },
    ]);
  });

  it('empty result: last_page 1, from / to null, prev / next null', () => {
    const res = paginate({ items: [], total: 0, page: 1, perPage: 25, path: PATH, query: {} });
    expect(res.meta).toMatchObject({ current_page: 1, from: null, to: null, last_page: 1, total: 0 });
    expect(res.links).toEqual({ first: `${PATH}?page=1`, last: `${PATH}?page=1`, prev: null, next: null });
    expect(res.meta.links.map((l) => l.label)).toEqual(['&laquo; Previous', '1', 'Next &raquo;']);
  });

  it('past the last page: empty data, prev points at page-1 like Laravel', () => {
    const res = paginate({ items: [], total: 3, page: 99, perPage: 2, path: PATH, query: {} });
    expect(res.meta).toMatchObject({ from: null, to: null, last_page: 2, current_page: 99 });
    expect(res.links.next).toBeNull();
    expect(res.links.prev).toBe(`${PATH}?page=98`);
  });

  it('keeps the other query parameters, percent-encoding brackets like PHP http_build_query (RFC 3986)', () => {
    const res = paginate({
      items: ['a'],
      total: 4,
      page: 1,
      perPage: 1,
      path: PATH,
      query: { filter: { search: 'a b&c' }, sort: '-name' },
    });
    expect(res.links.next).toBe(`${PATH}?filter%5Bsearch%5D=a%20b%26c&sort=-name&page=2`); // new page goes last
    expect(queryPairs({ a: [1, 2], b: { c: { d: true } }, n: null })).toEqual([
      ['a[0]', '1'],
      ['a[1]', '2'],
      ['b[c][d]', '1'],
    ]);
  });

  it('UrlWindow: 13 pages show all; 14+ slide with "..." (on each side 3)', () => {
    const labels = (page: number, lastPage: number) =>
      paginate({ items: ['x'], total: lastPage, page, perPage: 1, path: PATH, query: {} }).meta.links.map((l) => l.label);
    expect(labels(1, 13)).toHaveLength(15); // Previous + 13 + Next
    expect(labels(1, 20)).toEqual([
      '&laquo; Previous',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
      '...',
      '19',
      '20',
      'Next &raquo;',
    ]); // Laravel: window = onEachSide + 4, first block = 1..(window + onEachSide)
    expect(labels(10, 20)).toEqual([
      '&laquo; Previous',
      '1',
      '2',
      '...',
      '7',
      '8',
      '9',
      '10',
      '11',
      '12',
      '13',
      '...',
      '19',
      '20',
      'Next &raquo;',
    ]);
    expect(labels(20, 20)).toEqual([
      '&laquo; Previous',
      '1',
      '2',
      '...',
      '11',
      '12',
      '13',
      '14',
      '15',
      '16',
      '17',
      '18',
      '19',
      '20',
      'Next &raquo;',
    ]);
    const gap = paginate({ items: ['x'], total: 20, page: 10, perPage: 1, path: PATH, query: {} }).meta.links.find(
      (l) => l.label === '...',
    )!;
    expect(gap).toEqual({ url: null, label: '...', active: false }); // no `page` key on a gap
  });
});
