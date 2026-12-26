/** The probes of the golden diff: read-only GET endpoints plus the error-shape probes (nothing here writes data). */
export type Actor = 'owner' | 'viewer' | 'guest';

export interface Probe {
  /** Grouping key in the report: the route template without the variant query. */
  group: string;
  method: string;
  path: string;
  as: Actor;
  body?: unknown;
  /** `xlsx`: compare sheet names, header row and row count instead of the JSON body. */
  kind?: 'json' | 'xlsx';
  /** Skip the CSRF header (419 probe). */
  noXsrf?: boolean;
}

const MASTER_SLUGS = [
  'contracts',
  'workers',
  'areas',
  'positions',
  'plant-areas',
  'instrument-types',
  'activity-categories',
  'incident-types',
  'ppe-categories',
  'trainings',
  'equipment',
  'ppe-check-types',
  'ppe-items',
];

/** Lists with a `/{id}` detail route (the first id is taken from the Laravel list response). */
export const DETAIL_LISTS = [
  ...MASTER_SLUGS,
  'tech-activities',
  'training-records',
  'incidents',
  'inspections',
  'ppe-inspections',
  'ppe-observations',
  'tbm-sessions',
  'shared-equipment',
  'shared-equipment-categories',
  'tools',
  'tool-categories',
  'tool-templates',
  'checklist-templates',
  'tool-inspections',
  'shared-equipment/submissions',
  'tool-receipts',
];

/** Sub-resources of the first id of a list: [list, template with {id}]. */
export const SUB_RESOURCES: Array<[string, string]> = [
  ['workers', 'workers/{id}/ppe-card'],
  ['workers', 'workers/{id}/required-trainings'],
  ['workers', 'workers/{id}/training-summary'],
  ['workers', 'workers/{id}/tool-card'],
  ['ppe-check-types', 'ppe-check-types/{id}/criteria'],
  ['equipment', 'equipment/{id}/activity-summary'],
  ['trainings', 'training/by-training/{id}'],
  ['tech-activities', 'tech-activities/{id}/inspection'],
];

const LIST_VARIANTS = [
  '',
  '?per_page=2&page=2',
  '?per_page=1',
  '?per_page=abc&page=zzz',
  '?per_page=0',
  '?per_page=5000',
  '?page=999',
  '?sort=-id',
  '?sort=nope',
  '?filter[search]=a',
  '?filter[trashed]=only',
  '?filter[trashed]=with',
  '?filter[nope]=1',
  '?include=nope',
];

const STATIC_GETS: string[] = [
  'me',
  'meta/enums',
  'meta/attachment-limits',
  'settings',
  'users',
  'users?per_page=1&page=2',
  'users?filter[role]=owner',
  'users?filter[is_active]=0',
  'users?sort=-email',
  'users?sort=password',
  'activity-log',
  'activity-log?filter[subject_type]=workers&filter[subject_id]=1',
  'activity-log?filter[subject_type]=nope&filter[subject_id]=1',
  'activity-log?filter[subject_type]=workers&filter[subject_id]=abc',
  'workers/available',
  'workers/available?per_page=0',
  'workers/available?area_id=abc',
  'attachments?filter[attachable_type]=workers&filter[attachable_id]=1',
  'attachments',
  // dashboard
  'dashboard/summary',
  'dashboard/summary?filter[period]=2026-08',
  'dashboard/summary?filter[period]=nope',
  'dashboard/summary?filter[area_id]=1',
  'dashboard/summary?filter[area_id]=999999',
  'dashboard/charts/technical',
  'dashboard/charts/technical?filter[period]=2026-08',
  'dashboard/charts/technical?from=2026-08-01&to=2026-08-31',
  'dashboard/charts/technical?from=2026-08-31&to=2026-08-01',
  'dashboard/charts/safety',
  'dashboard/charts/safety?filter[period]=2026-08',
  'dashboard/charts/safety?from=2026-08-01&to=2026-08-31',
  // technical
  'tech-activities/stats',
  'tech-activities/stats?filter[period]=2026-08',
  'analytics/technical',
  'analytics/technical?period=2026-08',
  'analytics/technical?filter[period]=2026-08',
  'analytics/technical?filter[period]=nope',
  'pmi-coverage',
  'pmi-coverage?filter[year]=2026',
  'pmi-coverage?filter[year]=abc',
  // training
  'training/status-matrix',
  'training/status-matrix?filter[include_inactive]=1',
  'training/status-matrix?filter[group]=Nope',
  'training/status-matrix?filter[area_id]=abc',
  'training/compliance',
  'training/compliance?filter[area_id]=1',
  'training-requirements/matrix',
  'training-requirements/exceptions',
  // ppe
  'ppe-stock',
  'ppe-stock?per_page=1',
  'ppe-stock?filter[search]=a',
  'ppe-ledger',
  'ppe-ledger?per_page=2&page=2',
  'ppe-ledger?filter[type]=In',
  'ppe-ledger?filter[type]=sideways',
  'ppe-ledger?filter[date_from]=2026-09-01&filter[date_to]=2026-08-31',
  'ppe-distribution',
  'ppe-distribution?filter[status]=all',
  'ppe-distribution?filter[status]=bogus',
  'ppe-distribution?per_page=2',
  'ppe-inspections/options',
  'ppe-inspections/results',
  'ppe-inspections/results?filter[search]=a',
  'ppe-observations/stats',
  'ppe-observations/stats?filter[period]=2026-08',
  'ppe-issues/context',
  'ppe-issues/context?worker_id=1',
  // tools / shared equipment
  'tool-stock',
  'tool-stock?per_page=1',
  'tool-stock?filter[status]=Below%20minimum',
  'tool-stock?filter[date_from]=2026-02-30',
  'tool-ledger',
  'tool-ledger?per_page=2&page=2',
  'tool-ledger?filter[type]=In',
  'tool-distribution',
  'tool-distribution?filter[status]=all',
  'tool-inspections/board',
  'tool-inspections/board?filter[period]=2026-09',
  'tool-inspections/board?filter[period]=2026-13',
  'tool-issues/context',
  'shared-equipment/checks',
  'shared-equipment/checks?filter[period]=2026-09',
  'shared-equipment/submissions',
  // inspections / incidents / safety
  'inspections/stats',
  'inspections/stats?filter[period]=2026-08',
  'incidents/options',
  'incidents/summary',
  'incidents/summary?filter[period]=2026-08',
  'incidents/summary?filter[period]=nope',
  'safety-statistics',
  'safety-statistics?year=2026',
  'safety-statistics?year=abc',
  'safety-statistics?filter[year]=2026',
  // tbm / social / sap
  'tbm-sessions/summary',
  'tbm-sessions/summary?filter[period]=2026-08',
  'tbm-sessions/options',
  'tbm-sessions/repeat-check',
  'tbm-sessions/recap',
  'tbm-sessions/recap?filter[period]=2026-08',
  'tbm-sessions/recap?filter[period]=2026-08&filter[area_id]=1',
  'tbm-sessions/recap?area_id=1&month=2026-08',
  'tbm-sessions/recap?area_id=2&month=2026-08',
  'tbm-sessions/recap?area_id=1&month=2026-13',
  'tbm-sessions/recap?area_id=1',
  'social-hr',
  'social-hr?filter[period]=2026-08',
  'social-hr?filter[year]=2026',
  'social-hr/options',
  // tech docs
  'tech-docs/roots',
  'tech-docs/browse',
  'tech-docs/browse?folder_id=999999',
  'tech-docs/search',
  'tech-docs/search?q=a',
  'tech-docs/search?filter[search]=a',
];

/** Export entities whose xlsx needs no extra parameter. */
export const EXPORT_ENTITIES = [
  'areas',
  'positions',
  'plant-areas',
  'instrument-types',
  'activity-categories',
  'incident-types',
  'ppe-categories',
  'trainings',
  'workers',
  'contracts',
  'equipment',
  'ppe-items',
  'ppe-check-types',
  'checklist-templates',
  'training-records',
  'ppe-observations',
  'inspections',
  'incidents',
  'tbm-sessions',
  'tech-activities',
  'shared-equipment-items',
  'shared-equipment-categories',
  'tools',
  'tool-categories',
  'training-status',
  'training-compliance',
  'training-requirements',
  'pmi-coverage',
  'technical-analytics',
  'ppe-stock',
  'ppe-ledger',
  'ppe-distribution',
  'ppe-inspections',
  'safety-statistics',
  'shared-equipment',
  'shared-equipment-submissions',
  'tool-stock',
  'tool-ledger',
  'tool-distribution',
  'tool-inspections',
  'tbm-recap',
  'local-hiring',
  'sap-entries',
];

/** Report-like endpoints: every parameter spelling the Laravel code accepts is tried, over the months the demo seeders fill. */
const REPORT_BASES = [
  'dashboard/summary',
  'dashboard/charts/technical',
  'dashboard/charts/safety',
  'tech-activities/stats',
  'analytics/technical',
  'incidents/summary',
  'inspections/stats',
  'safety-statistics',
  'tbm-sessions/summary',
  'tbm-sessions/recap',
  'tbm-sessions/options',
  'tbm-sessions/repeat-check',
  'social-hr',
  'social-hr/options',
  'ppe-observations/stats',
  'ppe-stock',
  'ppe-ledger',
  'ppe-distribution',
  'ppe-inspections/results',
  'tool-stock',
  'tool-ledger',
  'tool-distribution',
  'tool-inspections/board',
  'tool-inspections',
  'shared-equipment/checks',
  'shared-equipment/submissions',
  'training/status-matrix',
  'training/compliance',
  'training-requirements/matrix',
  'pmi-coverage',
  'tech-activities',
  'incidents',
  'inspections',
  'tbm-sessions',
  'ppe-observations',
  'ppe-inspections',
  'training-records',
];

function reportVariants(): string[] {
  const variants = [
    '?start=2026-08-01&end=2026-10-31',
    '?start=2026-08-01&end=2026-08-31&filter[area_id]=1',
    '?start=2026-10-31&end=2026-08-01',
    '?start=2026-08-01',
    '?filter[date_from]=2026-08-01&filter[date_to]=2026-10-31',
    '?filter[month_from]=2026-08&filter[month_to]=2026-10',
    '?year=2026',
    '?filter[year]=2026',
    '?filter[area_id]=1',
    '?filter[area_id]=2',
    '?area_id=1',
    '?filter[contract_id]=1',
    '?filter[status]=all',
  ];
  for (const period of ['2026-08', '2026-09', '2026-10']) {
    variants.push(
      `?filter[period]=${period}`,
      `?period=${period}`,
      `?filter[period]=${period}&filter[area_id]=1`,
      `?filter[period]=${period}&filter[contract_id]=1`,
      `?filter[period]=${period}&filter[area_id]=2`,
      `?month=${period}`,
    );
  }
  return variants;
}

function template(path: string): string {
  return `/api/v1/${path.split('?')[0]}`;
}

export function staticProbes(): Probe[] {
  const probes: Probe[] = [];
  const add = (path: string, as: Actor = 'owner'): void =>
    void probes.push({ group: template(path), method: 'GET', path: `/api/v1/${path}`, as });
  for (const path of STATIC_GETS) add(path);
  for (const base of DETAIL_LISTS) for (const variant of LIST_VARIANTS) add(`${base}${variant}`);
  for (const base of REPORT_BASES) for (const variant of reportVariants()) add(`${base}${variant}`);
  for (const entity of EXPORT_ENTITIES) {
    probes.push({
      group: '/api/v1/exports/{entity}',
      method: 'GET',
      path: `/api/v1/exports/${entity}?format=xlsx`,
      as: 'owner',
      kind: 'xlsx',
    });
  }
  probes.push({ group: '/api/v1/exports/{entity}', method: 'GET', path: '/api/v1/exports/areas?format=csv', as: 'owner' });
  probes.push({ group: '/api/v1/exports/{entity}', method: 'GET', path: '/api/v1/exports/nope', as: 'owner' });

  // viewer (read-only, one area): same lists, plus forbidden ones
  for (const path of [
    'me',
    'users',
    'settings',
    'dashboard/summary',
    'areas',
    'workers',
    'tech-activities',
    'ppe-stock',
    'incidents',
    'activity-log',
  ]) {
    add(path, 'viewer');
  }
  // guest, wrong method, unknown route, validation, CSRF
  add('me', 'guest');
  add('dashboard/summary', 'guest');
  const wrong: Array<[string, string, Actor]> = [
    ['POST', '/api/v1/me', 'owner'],
    ['DELETE', '/api/v1/dashboard/summary', 'owner'],
    ['PATCH', '/api/v1/areas', 'owner'],
    ['PUT', '/api/v1/areas', 'owner'],
    ['POST', '/api/v1/areas/1', 'owner'],
    ['DELETE', '/api/v1/tech-activities', 'owner'],
    ['POST', '/api/v1/ppe-stock', 'owner'],
    ['GET', '/api/v1/nope', 'owner'],
    ['GET', '/api/v1/nope/1', 'owner'],
    ['GET', '/api/v1/areas/abc', 'owner'],
    ['GET', '/api/v1/areas/999999', 'owner'],
    ['GET', '/api/v1/areas/99999999999999999999', 'owner'],
    ['GET', '/nope', 'owner'],
    ['POST', '/api/v1/areas', 'viewer'],
    ['PUT', '/api/v1/areas/1', 'viewer'],
    ['DELETE', '/api/v1/areas/1', 'viewer'],
    ['PUT', '/api/v1/areas/999999', 'owner'],
    ['DELETE', '/api/v1/areas/999999', 'owner'],
    ['POST', '/api/v1/areas', 'guest'],
  ];
  for (const [method, path, as] of wrong)
    probes.push({
      group: `${method} ${path.replace(/\/\d+$/, '/{id}')}`,
      method,
      path,
      as,
      body: method === 'GET' || method === 'DELETE' ? undefined : {},
    });
  const invalid: Array<[string, string, unknown]> = [
    ['POST', '/api/v1/areas', {}],
    ['POST', '/api/v1/areas', { code: '', name: '' }],
    ['POST', '/api/v1/areas', { code: 'X'.repeat(300), name: 123 }],
    ['POST', '/api/v1/positions', { name: ['x'] }],
    ['POST', '/api/v1/workers', {}],
    ['POST', '/api/v1/tech-activities', {}],
    ['POST', '/api/v1/incidents', {}],
    ['POST', '/api/v1/inspections', {}],
    ['POST', '/api/v1/tbm-sessions', {}],
    ['POST', '/api/v1/sap-entries', {}],
    ['PUT', '/api/v1/safety-statistics', {}],
    ['PUT', '/api/v1/social-hr/manpower-plan', {}],
    ['PUT', '/api/v1/me', {}],
    ['PUT', '/api/v1/me/password', {}],
    ['POST', '/api/v1/users', {}],
    ['POST', '/api/v1/ppe-receipts', {}],
    ['POST', '/api/v1/tool-receipts', {}],
    ['POST', '/api/v1/training-records', {}],
    ['POST', '/api/v1/ppe-observations', {}],
    ['POST', '/api/v1/tech-docs/folders', {}],
    ['POST', '/api/v1/areas', '{"broken json'],
  ];
  for (const [method, path, body] of invalid) probes.push({ group: `${method} ${path} (invalid body)`, method, path, as: 'owner', body });
  probes.push({ group: 'POST /api/v1/areas (no CSRF header)', method: 'POST', path: '/api/v1/areas', as: 'owner', body: {}, noXsrf: true });
  return probes;
}
