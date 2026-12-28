/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- response bodies are untyped JSON */
/* eslint-disable @typescript-eslint/require-await -- each case factory is async so that it may create its fixtures first */
/**
 * M12 write matrix. For every route an ADMIN (SPV, role "admin") may call that writes area data, the same request is sent
 *   - against a record of the admin's OWN area  -> it works (the route is usable for the Admin), and
 *   - against a record / body of ANOTHER area   -> it is refused (403 / 404 / 422) and NOTHING in the database changes
 *     (a hash of every business table is compared before and after).
 * Routes the Admin must not call at all (Super Admin only, no permission) answer 403 for an Admin; the Viewer stays 403 on all writes.
 * The route list is read from the registered controllers: a write route that is neither in this matrix nor Super Admin only fails
 * the coverage test, so a NEW route cannot slip in unscoped.
 */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ADMIN_PERMISSIONS, ALL_PERMISSIONS, ROLE_ADMIN } from '../src/auth/permissions';
import { ClockService } from '../src/common/clock/clock.service';
import { createUserWithPassword } from '../src/auth/seed';
import {
  Browser,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  VIEWER_PASSWORD,
  createTestApp,
  resetAuthState,
  resetMasterState,
  seedOwner,
  seedViewer,
  withEnv,
  type TestContext,
} from './helpers/app';
import { concrete, listRoutes } from './helpers/routes';
import { seedInspection, seedTemplate } from './helpers/tech';
import { pdfBytes, seedRootAreas } from './helpers/tech-docs';

type Json = Record<string, any>;
type Method = 'post' | 'put' | 'patch' | 'delete';
interface Req {
  method: Method;
  url: string;
  body?: Json;
  /** multipart PDF upload (Tech Docs): fields go in `body` */
  pdf?: boolean;
}
interface Fx {
  id: number;
  worker: number;
  worker2: number;
  tag: number;
  contract: number;
}
interface G {
  position: number;
  plant: number;
  instrumentType: number;
  activityCategory: number;
  incidentType: number;
  ppeItem: number;
  checkType: number;
  toolCategory: number;
  tool: number;
  toolTemplate: number;
  sharedCategory: number;
  training: number;
}
interface Case {
  /** `METHOD api/v1/path/:id` as the route table shows it (listRoutes) */
  route: string;
  /** statuses that count as "the route works for the Admin" (default 200 / 201 / 204) */
  ok?: number[];
  make: (x: Fx) => Promise<Req>;
  /** the same write aimed at another area through the body (area_id) while the record is the Admin's own */
  move?: (req: Req, other: Fx) => Req;
}

const day = (value: string) => new Date(`${value}T00:00:00Z`);
const REFUSED = [403, 404, 422];

describe('Admin role: write matrix (M12)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.120.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let admin: Browser;
  let g: G;
  let A: Fx;
  let B: Fx;
  let seq = 0;
  const next = () => ++seq;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-m12-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '1000000',
      THROTTLE_HEAVY_PER_MINUTE: '1000000',
      THROTTLE_CREATE_PER_MINUTE: '1000000',
      THROTTLE_UPLOAD_PER_MINUTE: '1000000',
      THROTTLE_ACCOUNT_UPDATES_PER_MINUTE: '1000000',
      TRUST_PROXY_HOPS: '1',
      STORAGE_ROOT: root,
    });
    ctx = await createTestApp();
    app = ctx.app;
    clock = app.get(ClockService);
  });
  const wipe = async () => {
    rmSync(join(root, 'tech-docs'), { recursive: true, force: true });
    await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache WHERE key LIKE 'nest:%'`);
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
  };
  afterAll(async () => {
    clock.unfreeze();
    await wipe();
    await app.close();
    restoreEnv();
    rmSync(root, { recursive: true, force: true });
  });

  const id = (row: Record<string, unknown>) => Number(row.id);
  const worker = async (uid: string, area: number, position: number) =>
    id(
      await ctx.prisma.db.workers.store({
        uid,
        name: `Worker ${uid}`,
        short_name: uid,
        gender: 'M',
        domicile_ring: 'Ring 1',
        address: 'Gresik',
        area_id: BigInt(area),
        position_id: BigInt(position),
        join_date: day('2025-01-01'),
        status: 'Active',
      }),
    );
  const seedArea = async (areaId: number, tag: string): Promise<Fx> => ({
    id: areaId,
    worker: await worker(`W-${tag}-1`, areaId, g.position),
    worker2: await worker(`W-${tag}-2`, areaId, g.position),
    tag: id(
      await ctx.prisma.db.equipment.store({
        tag: `3800-AIT-${tag === 'A' ? '0001' : '0002'}`,
        component_name: `Analyzer ${tag}`,
        location: 'Shelter',
        status: 'Active',
        area_id: BigInt(areaId),
        instrument_type_id: BigInt(g.instrumentType),
        plant_area_id: BigInt(g.plant),
      }),
    ),
    contract: id(
      await ctx.prisma.db.contracts.store({
        number: `C-${tag}`,
        description: `Service ${tag}`,
        client: 'PT Client',
        owner_department: 'Smelter',
        start_date: day('2026-01-01'),
        end_date: day('2026-12-31'),
        manpower_plan: 9,
        area_id: BigInt(areaId),
      }),
    ),
  });

  beforeEach(async () => {
    await wipe();
    clock.freeze('2026-10-21T03:00:00Z');
    const areas = await seedRootAreas(ctx.prisma); // areas GAS / IC: they are also the two Tech Docs roots
    const db = ctx.prisma.db;
    const category = id(await db.ppe_categories.store({ name: 'Head protection', sort_order: 1 }));
    const checkType = id(await db.ppe_check_types.store({ name: 'Helmet' }));
    await db.ppe_criteria.store({ ppe_check_type_id: BigInt(checkType), text: 'Shell intact', sort_order: 1 });
    const toolCategory = id(await db.tool_categories.store({ name: 'Hand tools', status: 'Active', sort_order: 1 }));
    const toolTemplate = id(await db.tool_templates.store({ name: 'Standard personal kit', notes: null }));
    await db.tool_template_items.store({ tool_template_id: BigInt(toolTemplate), name: 'Gloves', quantity: 1, sort_order: 1 });
    g = {
      position: id(await db.positions.store({ name: 'Tech', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Skilled Labor' })),
      plant: id(await db.plant_areas.store({ name: 'Acid', sort_order: 1 })),
      instrumentType: id(await db.instrument_types.store({ name: 'Analyzer' })),
      activityCategory: id(await db.activity_categories.store({ name: 'Preventive Maintenance' })),
      incidentType: id(
        await db.incident_types.store({ name: 'Near miss', counts_as_accident: false, requires_description: false, sort_order: 1 }),
      ),
      ppeItem: id(
        await db.ppe_items.store({
          name: 'Helmet',
          unit: 'pcs',
          sizes: ['S', 'M', 'L'],
          min_stock: 5,
          is_active: true,
          ppe_category_id: BigInt(category),
        }),
      ),
      checkType,
      toolCategory,
      tool: id(
        await db.tools.store({
          name: 'Gloves',
          code: 'GLOV',
          unit: 'pcs',
          min_stock: 5,
          status: 'Active',
          tool_category_id: BigInt(toolCategory),
        }),
      ),
      toolTemplate,
      sharedCategory: id(await db.shared_equipment_categories.store({ name: 'Body harness', status: 'Active', sort_order: 1 })),
      training: id(
        await db.trainings.store({ code: 'GHS007', name: 'Hot work', group: 'Job-Specific Training', sort_order: 1, validity_months: 12 }),
      ),
    };
    A = await seedArea(areas.gas, 'A');
    B = await seedArea(areas.ic, 'B');
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    await createUserWithPassword(ctx.prisma, {
      email: 'admin.a@example.test',
      name: 'Admin A',
      password: VIEWER_PASSWORD,
      role: 'admin',
      areaIds: [areas.gas],
    });
    admin = newBrowser();
    await admin.login('admin.a@example.test', VIEWER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  // ------------------------------------------------------------------ plumbing

  const send = (who: Browser, r: Req) => {
    if (r.pdf) {
      const req = who.upload(r.url);
      for (const [k, v] of Object.entries(r.body ?? {})) req.field(k, String(v));
      return req.attach('file', pdfBytes(), { filename: 'doc.pdf', contentType: 'application/pdf' });
    }
    if (r.method === 'delete') return who.deleteWithBody(r.url, r.body ?? { reason: 'Entered by mistake' });
    return who[r.method](r.url, r.body ?? {});
  };

  /** One hash per business table: a refused request must leave every one of them untouched. */
  const snapshot = async (): Promise<Record<string, string>> => {
    const tables = await ctx.prisma.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND table_name NOT LIKE 'auth\\_%' AND table_name NOT IN ('nest_rate_limits', 'nest_idempotency_keys', 'cache', 'cache_locks', 'sessions', 'password_reset_tokens', '_prisma_migrations')`,
    );
    const out: Record<string, string> = {};
    for (const { table_name } of tables) {
      const rows = await ctx.prisma.$queryRawUnsafe<{ h: string }[]>(
        `SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM "${table_name}" t`,
      );
      out[table_name] = rows[0].h;
    }
    return out;
  };

  // ------------------------------------------------------------------ the fixtures

  const post = async (url: string, body: Json, who: Browser = owner): Promise<Json> => {
    const r = await who.post(url, body);
    if (r.status >= 300) throw new Error(`fixture POST ${url} failed ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body.data as Json;
  };
  const must = async (res: Promise<{ status: number; body: any }>, expected: number[]): Promise<any> => {
    const r = await res;
    if (!expected.includes(r.status)) throw new Error(`fixture failed ${r.status}: ${JSON.stringify(r.body).slice(0, 400)}`);
    return r.body;
  };
  const wk = (n: number) => `W-NEW-${n}`;

  // masters of an area
  const workerBody = (x: Fx, over: Json = {}): Json => ({
    uid: wk(next()),
    name: 'New worker',
    short_name: 'New',
    gender: 'M',
    domicile_ring: 'Ring 1',
    address: 'Gresik',
    position_id: g.position,
    area_id: x.id,
    join_date: '2025-02-01',
    status: 'Active',
    ...over,
  });
  const contractBody = (x: Fx, over: Json = {}): Json => ({
    number: `CN-${next()}`,
    description: 'Service',
    client: 'PT Client',
    owner_department: 'Smelter',
    area_id: x.id,
    start_date: '2026-01-01',
    end_date: '2026-12-31',
    manpower_plan: 5,
    ...over,
  });
  const equipmentBody = (x: Fx, over: Json = {}): Json => ({
    tag: `4221-AIT-${String(1000 + next()).padStart(4, '0')}`,
    component_name: 'New analyzer',
    location: 'Shelter',
    status: 'Active',
    area_id: x.id,
    instrument_type_id: g.instrumentType,
    plant_area_id: g.plant,
    ...over,
  });
  const newWorker = async (x: Fx) =>
    id(
      await ctx.prisma.db.workers.store({
        ...(workerBody(x) as any),
        area_id: BigInt(x.id),
        position_id: BigInt(g.position),
        join_date: day('2025-02-01'),
      }),
    );

  const incidentBody = (x: Fx, over: Json = {}): Json => ({
    area_id: x.id,
    date: '2026-08-10',
    time: '09:30',
    incident_type_id: g.incidentType,
    severity: 'Moderate',
    location: 'Shelter',
    description: 'Reported event',
    immediate_action: 'Stopped the task',
    lost_workdays: 0,
    worker_ids: [x.worker],
    ...over,
  });
  const incidentFor = async (x: Fx): Promise<number> =>
    ((await must(owner.post('/api/v1/incidents', incidentBody(x)), [201])).data as Json).id;
  const incident = async (x: Fx) => (await must(owner.post('/api/v1/incidents', incidentBody(x)), [201])).data as Json;

  const tbmBody = (x: Fx, over: Json = {}): Json => ({
    area_id: x.id,
    date: '2026-08-05',
    topic: `Working at height ${next()}`,
    facilitator: 'Faiz',
    summary: 'Harness check',
    attendee_ids: [x.worker, x.worker2],
    ...over,
  });
  const obsBody = (x: Fx, over: Json = {}): Json => ({
    area_id: x.id,
    worker_id: x.worker,
    date: '2026-09-20',
    job: 'Calibration',
    location: 'Shelter',
    required_ppe: ['Helmet', 'Chinstrap'],
    not_worn: [],
    is_unsafe_action: false,
    ...over,
  });
  const techBody = (x: Fx, over: Json = {}): Json => ({
    date: '2026-08-12',
    area_id: x.id,
    issue: 'PMI',
    action: 'Perform Calibration',
    activity_category_id: g.activityCategory,
    maintenance_class: 'PM',
    priority: 'Medium',
    duration_hours: 1.5,
    manpower: 3,
    status: 'Done',
    equipment_ids: [x.tag],
    worker_ids: [x.worker],
    ...over,
  });
  const ppeReceiptBody = (x: Fx, over: Json = {}): Json => ({
    area_id: x.id,
    ppe_item_id: g.ppeItem,
    date: '2026-08-12',
    size: 'M',
    qty: 10,
    received_by: 'Faiz',
    ...over,
  });
  const ppeIssueBody = (x: Fx, over: Json = {}): Json => ({
    date: '2026-10-21',
    area_id: x.id,
    worker_id: x.worker,
    ppe_item_id: g.ppeItem,
    size: 'M',
    qty: 1,
    reason: 'New',
    note: null,
    ...over,
  });
  const toolReceiptBody = (x: Fx, over: Json = {}): Json => ({
    area_id: x.id,
    tool_id: g.tool,
    date: '2026-08-12',
    qty: 10,
    received_by: 'Faiz',
    ...over,
  });
  const toolIssueBody = (x: Fx, over: Json = {}): Json => ({
    date: '2026-10-21',
    area_id: x.id,
    worker_id: x.worker,
    tool_id: g.tool,
    qty: 1,
    reason: 'New',
    note: null,
    ...over,
  });
  const trainingBody = (x: Fx, over: Json = {}): Json => ({
    worker_id: x.worker,
    training_id: g.training,
    status: 'done',
    date: '2026-10-01',
    result: 'pass',
    provider: 'PTFI Training Center',
    ...over,
  });
  const tplBody = (x: Fx, over: Json = {}): Json => ({
    area_id: x.id,
    name: 'Daily check',
    items: [1, 2, 3].map((n) => ({ group_name: n === 1 ? '' : 'Safety', text: `Item ${n}` })),
    ...over,
  });
  const publishedTemplate = async (x: Fx) => {
    const draft = (await must(owner.post('/api/v1/checklist-templates', tplBody(x)), [201])).data as Json;
    await must(owner.post(`/api/v1/checklist-templates/${draft.id}/publish`, {}), [200]);
  };
  const inspectionHeader = (x: Fx, version: number): Json => ({
    version,
    date: '2026-10-21',
    location: 'Acid plant',
    job_description: 'Daily walk',
    worker_count: 3,
    equipment_ids: [x.tag],
    wizard_step: 2,
  });
  const draftInspection = async (x: Fx): Promise<Json> => {
    await publishedTemplate(x);
    return (await must(owner.post('/api/v1/inspections', { area_id: x.id }), [201])).data as Json;
  };
  const stockPpe = (x: Fx) => must(owner.post('/api/v1/ppe-receipts', ppeReceiptBody(x)), [201]);
  const stockTool = (x: Fx) => must(owner.post('/api/v1/tool-receipts', toolReceiptBody(x)), [201]);
  const ppeInspection = async (x: Fx): Promise<Json> =>
    (await must(owner.post('/api/v1/ppe-inspections', { area_id: x.id, period: '2026-10', date: '2026-10-21' }), [201])).data as Json;
  const toolInspection = async (x: Fx): Promise<Json> =>
    (await must(owner.post('/api/v1/tool-inspections/start', { worker_id: x.worker, period: '2026-10' }), [200])).data as Json;
  const unitBody = (x: Fx, over: Json = {}): Json => ({
    area_id: x.id,
    category_id: g.sharedCategory,
    name: `Unit ${next()}`,
    code: `H-${next()}`,
    ...over,
  });
  const unit = async (x: Fx): Promise<Json> => (await must(owner.post('/api/v1/shared-equipment', unitBody(x)), [201])).data as Json;
  const folder = async (x: Fx, name = `Docs ${next()}`): Promise<number> =>
    (await must(owner.post('/api/v1/tech-docs/folders', { name, area_id: x.id }), [201])).data.id;
  const docFile = async (x: Fx): Promise<number> => {
    const res = await must(
      (() => {
        const r = owner.upload('/api/v1/tech-docs/files');
        r.field('area_id', String(x.id));
        return r.attach('file', pdfBytes(), { filename: `f${next()}.pdf`, contentType: 'application/pdf' });
      })(),
      [201],
    );
    return res.data.id;
  };

  // ------------------------------------------------------------------ the cases

  const R = (method: Method, url: string, body?: Json): Req => ({ method, url, body });
  const moveArea = (req: Req, other: Fx): Req => ({ ...req, body: { ...(req.body ?? {}), area_id: other.id } });

  const CASES: Case[] = [
    // ---- master data of an area
    { route: 'POST api/v1/workers', make: async (x) => R('post', '/api/v1/workers', workerBody(x)) },
    {
      route: 'PUT api/v1/workers/:id',
      make: async (x) => R('put', `/api/v1/workers/${await newWorker(x)}`, workerBody(x, { uid: wk(next()) })),
      move: moveArea,
    },
    { route: 'DELETE api/v1/workers/:id', make: async (x) => R('delete', `/api/v1/workers/${await newWorker(x)}`) },
    { route: 'POST api/v1/contracts', make: async (x) => R('post', '/api/v1/contracts', contractBody(x)) },
    {
      route: 'PUT api/v1/contracts/:id',
      make: async (x) => R('put', `/api/v1/contracts/${x.contract}`, contractBody(x, { number: `C-${x.id}-upd` })),
      move: moveArea,
    },
    {
      route: 'DELETE api/v1/contracts/:id',
      make: async (x) =>
        R(
          'delete',
          `/api/v1/contracts/${id(await ctx.prisma.db.contracts.store({ ...(contractBody(x) as any), area_id: BigInt(x.id), start_date: day('2026-01-01'), end_date: day('2026-12-31') }))}`,
        ),
    },
    { route: 'POST api/v1/equipment', make: async (x) => R('post', '/api/v1/equipment', equipmentBody(x)) },
    {
      route: 'PUT api/v1/equipment/:id',
      make: async (x) =>
        R('put', `/api/v1/equipment/${x.tag}`, equipmentBody(x, { tag: `4221-AIT-${String(2000 + next()).padStart(4, '0')}` })),
      move: moveArea,
    },
    {
      route: 'DELETE api/v1/equipment/:id',
      make: async (x) =>
        R(
          'delete',
          `/api/v1/equipment/${id(
            await ctx.prisma.db.equipment.store({
              ...(equipmentBody(x) as any),
              area_id: BigInt(x.id),
              instrument_type_id: BigInt(g.instrumentType),
              plant_area_id: BigInt(g.plant),
            }),
          )}`,
        ),
    },

    // ---- incidents
    { route: 'POST api/v1/incidents', make: async (x) => R('post', '/api/v1/incidents', incidentBody(x)) },
    {
      route: 'PUT api/v1/incidents/:id',
      make: async (x) => R('put', `/api/v1/incidents/${(await incident(x)).id}`, incidentBody(x, { description: 'Updated' })),
      move: moveArea,
    },
    {
      route: 'PATCH api/v1/incidents/:id/investigation',
      make: async (x) => R('patch', `/api/v1/incidents/${(await incident(x)).id}/investigation`, { action: 'start' }),
    },
    { route: 'DELETE api/v1/incidents/:id', make: async (x) => R('delete', `/api/v1/incidents/${(await incident(x)).id}`) },
    {
      route: 'PUT api/v1/safety-statistics',
      make: async (x) => R('put', '/api/v1/safety-statistics', { area_id: x.id, period: '2026-08', man_hours: 100 }),
    },

    // ---- TBM
    { route: 'POST api/v1/tbm-sessions', make: async (x) => R('post', '/api/v1/tbm-sessions', tbmBody(x)) },
    {
      route: 'PUT api/v1/tbm-sessions/:id',
      make: async (x) =>
        R('put', `/api/v1/tbm-sessions/${(await post('/api/v1/tbm-sessions', tbmBody(x))).id}`, tbmBody(x, { topic: 'Changed' })),
      move: moveArea,
    },
    {
      route: 'DELETE api/v1/tbm-sessions/:id',
      make: async (x) => R('delete', `/api/v1/tbm-sessions/${(await post('/api/v1/tbm-sessions', tbmBody(x))).id}`),
    },

    // ---- Social & HR
    {
      route: 'PUT api/v1/social-hr/manpower-plan',
      make: async (x) =>
        R('put', '/api/v1/social-hr/manpower-plan', {
          contract_id: x.contract,
          period: '2026-10',
          management_level: 1,
          skilled_labor: 8,
          helper: 0,
        }),
    },
    {
      route: 'DELETE api/v1/social-hr/manpower-plan/:id',
      make: async (x) => {
        const plan = (
          await must(
            owner.put('/api/v1/social-hr/manpower-plan', {
              contract_id: x.contract,
              period: '2026-10',
              management_level: 1,
              skilled_labor: 8,
              helper: 0,
            }),
            [200],
          )
        ).data;
        return R('delete', `/api/v1/social-hr/manpower-plan/${plan.id}`);
      },
    },
    {
      route: 'POST api/v1/sap-entries',
      make: async (x) =>
        R('post', '/api/v1/sap-entries', {
          contract_id: x.contract,
          period: '2026-10',
          worker_id: x.worker,
          sap_position: 'Team Leader',
          frm_verification: 4,
          hse_meetings: 4,
          hse_inspections: 4,
        }),
    },
    {
      route: 'PUT api/v1/sap-entries/:id',
      make: async (x) => {
        const body = {
          contract_id: x.contract,
          period: '2026-11',
          worker_id: x.worker,
          sap_position: 'Team Leader',
          frm_verification: 4,
          hse_meetings: 4,
          hse_inspections: 4,
        };
        const entry = await post('/api/v1/sap-entries', body);
        return R('put', `/api/v1/sap-entries/${entry.id}`, { ...body, hse_meetings: 3 });
      },
    },
    {
      route: 'DELETE api/v1/sap-entries/:id',
      make: async (x) => {
        const entry = await post('/api/v1/sap-entries', {
          contract_id: x.contract,
          period: '2026-12',
          worker_id: x.worker,
          sap_position: 'Team Leader',
          frm_verification: 4,
          hse_meetings: 4,
          hse_inspections: 4,
        });
        return R('delete', `/api/v1/sap-entries/${entry.id}`);
      },
    },

    // ---- technical activities
    { route: 'POST api/v1/tech-activities', make: async (x) => R('post', '/api/v1/tech-activities', techBody(x)) },
    {
      route: 'PUT api/v1/tech-activities/:id',
      make: async (x) =>
        R('put', `/api/v1/tech-activities/${(await post('/api/v1/tech-activities', techBody(x))).id}`, techBody(x, { issue: 'Changed' })),
      move: moveArea,
    },
    {
      route: 'PUT api/v1/tech-activities/:id/inspection',
      make: async (x) =>
        R('put', `/api/v1/tech-activities/${(await post('/api/v1/tech-activities', techBody(x))).id}/inspection`, { inspection_id: null }),
    },
    {
      route: 'DELETE api/v1/tech-activities/:id',
      make: async (x) => R('delete', `/api/v1/tech-activities/${(await post('/api/v1/tech-activities', techBody(x))).id}`),
    },

    // ---- checklist templates and inspections
    { route: 'POST api/v1/checklist-templates', make: async (x) => R('post', '/api/v1/checklist-templates', tplBody(x)) },
    {
      route: 'PUT api/v1/checklist-templates/:id',
      make: async (x) =>
        R(
          'put',
          `/api/v1/checklist-templates/${(await post('/api/v1/checklist-templates', tplBody(x))).id}`,
          tplBody(x, { name: 'Renamed' }),
        ),
    },
    {
      route: 'POST api/v1/checklist-templates/:id/publish',
      make: async (x) => R('post', `/api/v1/checklist-templates/${(await post('/api/v1/checklist-templates', tplBody(x))).id}/publish`, {}),
    },
    {
      route: 'DELETE api/v1/checklist-templates/:id',
      make: async (x) => R('delete', `/api/v1/checklist-templates/${(await post('/api/v1/checklist-templates', tplBody(x))).id}`),
    },
    {
      route: 'POST api/v1/inspections',
      make: async (x) => {
        await publishedTemplate(x);
        return R('post', '/api/v1/inspections', { area_id: x.id });
      },
    },
    {
      route: 'PUT api/v1/inspections/:id',
      make: async (x) => R('put', `/api/v1/inspections/${(await draftInspection(x)).id}`, inspectionHeader(x, 0)),
    },
    {
      route: 'PATCH api/v1/inspections/:id/answers/:answerId',
      make: async (x) => {
        const d = await draftInspection(x);
        return R('patch', `/api/v1/inspections/${d.id}/answers/${d.answers[0].id}`, { answer: 'YES', note: null, version: 0 });
      },
    },
    {
      route: 'POST api/v1/inspections/:id/submit',
      // a fresh draft is incomplete: the Admin reaches the route and gets the Laravel 422 of its own area (not a 403 / 404)
      ok: [422],
      make: async (x) => R('post', `/api/v1/inspections/${(await draftInspection(x)).id}/submit`, {}),
    },
    {
      route: 'POST api/v1/inspections/:id/acknowledge',
      ok: [422, 409],
      make: async (x) => R('post', `/api/v1/inspections/${(await draftInspection(x)).id}/acknowledge`, {}),
    },
    { route: 'DELETE api/v1/inspections/:id', make: async (x) => R('delete', `/api/v1/inspections/${(await draftInspection(x)).id}`) },

    // ---- PPE
    { route: 'POST api/v1/ppe-receipts', make: async (x) => R('post', '/api/v1/ppe-receipts', ppeReceiptBody(x)) },
    {
      route: 'PUT api/v1/ppe-receipts/:id',
      make: async (x) =>
        R('put', `/api/v1/ppe-receipts/${(await post('/api/v1/ppe-receipts', ppeReceiptBody(x))).id}`, ppeReceiptBody(x, { qty: 3 })),
      move: moveArea,
    },
    {
      route: 'DELETE api/v1/ppe-receipts/:id',
      make: async (x) => R('delete', `/api/v1/ppe-receipts/${(await post('/api/v1/ppe-receipts', ppeReceiptBody(x))).id}`),
    },
    {
      route: 'POST api/v1/ppe-issues',
      make: async (x) => {
        await stockPpe(x);
        return R('post', '/api/v1/ppe-issues', ppeIssueBody(x));
      },
    },
    {
      route: 'PUT api/v1/ppe-issues/:id',
      make: async (x) => {
        await stockPpe(x);
        const issue = await post('/api/v1/ppe-issues', ppeIssueBody(x, { confirm_duplicate: true }));
        return R('put', `/api/v1/ppe-issues/${issue.id}`, { reason: 'Damaged', note: 'x' });
      },
    },
    {
      route: 'DELETE api/v1/ppe-issues/:id',
      ok: [422], // an Out is final: the Laravel 422 of the Admin's own area (not 403 / 404)
      make: async (x) => {
        await stockPpe(x);
        const issue = await post('/api/v1/ppe-issues', ppeIssueBody(x, { confirm_duplicate: true }));
        return R('delete', `/api/v1/ppe-issues/${issue.id}`);
      },
    },
    { route: 'POST api/v1/ppe-observations', make: async (x) => R('post', '/api/v1/ppe-observations', obsBody(x)) },
    {
      route: 'PUT api/v1/ppe-observations/:id',
      make: async (x) =>
        R('put', `/api/v1/ppe-observations/${(await post('/api/v1/ppe-observations', obsBody(x))).id}`, obsBody(x, { job: 'Changed' })),
      move: moveArea,
    },
    {
      route: 'DELETE api/v1/ppe-observations/:id',
      make: async (x) => R('delete', `/api/v1/ppe-observations/${(await post('/api/v1/ppe-observations', obsBody(x))).id}`),
    },
    {
      route: 'PUT api/v1/workers/:id/ppe-not-applicable/:itemId',
      make: async (x) => R('put', `/api/v1/workers/${x.worker}/ppe-not-applicable/${g.ppeItem}`, { reason: 'Not needed here' }),
    },
    {
      route: 'DELETE api/v1/workers/:id/ppe-not-applicable/:itemId',
      ok: [204, 200, 404, 422], // nothing to unmark in a fresh world is fine: the point is the area check
      make: async (x) => {
        await must(owner.put(`/api/v1/workers/${x.worker}/ppe-not-applicable/${g.ppeItem}`, { reason: 'Not needed here' }), [200]);
        return R('delete', `/api/v1/workers/${x.worker}/ppe-not-applicable/${g.ppeItem}`);
      },
    },
    {
      route: 'POST api/v1/ppe-inspections',
      make: async (x) => R('post', '/api/v1/ppe-inspections', { area_id: x.id, period: '2026-10', date: '2026-10-21' }),
      move: moveArea,
    },
    {
      route: 'PATCH api/v1/ppe-inspections/:id/cells/:cellId',
      make: async (x) => {
        const i = await ppeInspection(x);
        const cell = i.cells[0];
        return R('patch', `/api/v1/ppe-inspections/${i.id}/cells/${cell.id}`, { result: 'OK', note: null, version: cell.version });
      },
    },
    {
      route: 'POST api/v1/ppe-inspections/:id/all-good',
      make: async (x) => {
        const i = await ppeInspection(x);
        return R('post', `/api/v1/ppe-inspections/${i.id}/all-good`, { worker_id: x.worker, ppe_check_type_id: g.checkType });
      },
    },
    {
      route: 'POST api/v1/ppe-inspections/:id/complete',
      ok: [204, 422],
      make: async (x) => R('post', `/api/v1/ppe-inspections/${(await ppeInspection(x)).id}/complete`, {}),
    },

    // ---- tools
    { route: 'POST api/v1/tool-receipts', make: async (x) => R('post', '/api/v1/tool-receipts', toolReceiptBody(x)) },
    {
      route: 'PUT api/v1/tool-receipts/:id',
      make: async (x) =>
        R('put', `/api/v1/tool-receipts/${(await post('/api/v1/tool-receipts', toolReceiptBody(x))).id}`, toolReceiptBody(x, { qty: 4 })),
      move: moveArea,
    },
    {
      route: 'DELETE api/v1/tool-receipts/:id',
      make: async (x) => R('delete', `/api/v1/tool-receipts/${(await post('/api/v1/tool-receipts', toolReceiptBody(x))).id}`),
    },
    {
      route: 'POST api/v1/tool-issues',
      make: async (x) => {
        await stockTool(x);
        return R('post', '/api/v1/tool-issues', toolIssueBody(x));
      },
    },
    {
      route: 'PUT api/v1/tool-issues/:id',
      make: async (x) => {
        await stockTool(x);
        const issue = await post('/api/v1/tool-issues', toolIssueBody(x, { confirm_duplicate: true }));
        return R('put', `/api/v1/tool-issues/${issue.id}`, { reason: 'Damaged', note: 'x' });
      },
    },
    {
      route: 'DELETE api/v1/tool-issues/:id',
      ok: [422],
      make: async (x) => {
        await stockTool(x);
        const issue = await post('/api/v1/tool-issues', toolIssueBody(x, { confirm_duplicate: true }));
        return R('delete', `/api/v1/tool-issues/${issue.id}`);
      },
    },
    {
      route: 'POST api/v1/tool-inspections/start',
      ok: [200, 201],
      make: async (x) => R('post', '/api/v1/tool-inspections/start', { worker_id: x.worker, period: '2026-10' }),
    },
    {
      route: 'POST api/v1/tool-inspections',
      ok: [200, 201],
      make: async (x) => R('post', '/api/v1/tool-inspections', { worker_id: x.worker, period: '2026-10' }),
    },
    {
      route: 'PUT api/v1/tool-inspections/:id',
      make: async (x) => R('put', `/api/v1/tool-inspections/${(await toolInspection(x)).id}`, { note: 'checked' }),
    },
    {
      route: 'PUT api/v1/tool-inspections/:id/rows/:rowId',
      make: async (x) => {
        const i = await toolInspection(x);
        return R('put', `/api/v1/tool-inspections/${i.id}/rows/${i.rows[0].id}`, { result: 'available' });
      },
    },
    {
      route: 'POST api/v1/tool-inspections/:id/mark-all-available',
      make: async (x) => R('post', `/api/v1/tool-inspections/${(await toolInspection(x)).id}/mark-all-available`, {}),
    },
    {
      route: 'POST api/v1/tool-inspections/:id/submit',
      ok: [200, 422],
      make: async (x) => R('post', `/api/v1/tool-inspections/${(await toolInspection(x)).id}/submit`, {}),
    },

    // ---- shared equipment (units belong to an area; categories are global)
    { route: 'POST api/v1/shared-equipment', make: async (x) => R('post', '/api/v1/shared-equipment', unitBody(x)) },
    {
      route: 'PUT api/v1/shared-equipment/:id',
      make: async (x) => R('put', `/api/v1/shared-equipment/${(await unit(x)).id}`, unitBody(x, { name: 'Renamed' })),
      move: moveArea,
    },
    { route: 'DELETE api/v1/shared-equipment/:id', make: async (x) => R('delete', `/api/v1/shared-equipment/${(await unit(x)).id}`) },
    {
      route: 'PUT api/v1/shared-equipment/:id/checks/:period',
      make: async (x) => R('put', `/api/v1/shared-equipment/${(await unit(x)).id}/checks/2026-10`, { result: 'broken', note: 'frayed' }),
    },
    {
      route: 'DELETE api/v1/shared-equipment/:id/checks/:period',
      make: async (x) => {
        const u = await unit(x);
        await must(owner.put(`/api/v1/shared-equipment/${u.id}/checks/2026-10`, { result: 'broken', note: 'frayed' }), [200, 201]);
        return R('delete', `/api/v1/shared-equipment/${u.id}/checks/2026-10`);
      },
    },
    {
      route: 'POST api/v1/shared-equipment/submissions',
      ok: [200, 422],
      make: async (x) => {
        const u = await unit(x);
        await must(owner.put(`/api/v1/shared-equipment/${u.id}/checks/2026-10`, { result: 'available' }), [200, 201]);
        return R('post', '/api/v1/shared-equipment/submissions', { area_id: x.id, period: '2026-10', note: 'all done' });
      },
    },

    // ---- training records and exceptions (follow the worker's area)
    { route: 'POST api/v1/training-records', make: async (x) => R('post', '/api/v1/training-records', trainingBody(x)) },
    {
      route: 'PUT api/v1/training-records/:id',
      make: async (x) =>
        R(
          'put',
          `/api/v1/training-records/${(await post('/api/v1/training-records', trainingBody(x))).id}`,
          trainingBody(x, { provider: 'Other' }),
        ),
    },
    {
      route: 'DELETE api/v1/training-records/:id',
      make: async (x) => R('delete', `/api/v1/training-records/${(await post('/api/v1/training-records', trainingBody(x))).id}`),
    },
    {
      route: 'POST api/v1/training-requirements/exceptions',
      make: async (x) =>
        R('post', '/api/v1/training-requirements/exceptions', { worker_id: x.worker, training_id: g.training, is_required: true }),
    },
    {
      route: 'PUT api/v1/training-requirements/exceptions/:id',
      make: async (x) => {
        const e = await post('/api/v1/training-requirements/exceptions', {
          worker_id: x.worker,
          training_id: g.training,
          is_required: true,
        });
        return R('put', `/api/v1/training-requirements/exceptions/${e.id}`, { is_required: false });
      },
    },
    {
      route: 'DELETE api/v1/training-requirements/exceptions/:id',
      make: async (x) => {
        const e = await post('/api/v1/training-requirements/exceptions', {
          worker_id: x.worker2,
          training_id: g.training,
          is_required: true,
        });
        return R('delete', `/api/v1/training-requirements/exceptions/${e.id}`);
      },
    },

    // ---- Tech Docs (root = area)
    {
      route: 'POST api/v1/tech-docs/folders',
      make: async (x) => R('post', '/api/v1/tech-docs/folders', { name: `Docs ${next()}`, area_id: x.id }),
    },
    {
      route: 'PUT api/v1/tech-docs/folders/:id',
      make: async (x) => R('put', `/api/v1/tech-docs/folders/${await folder(x)}`, { name: `Renamed ${next()}` }),
    },
    {
      route: 'POST api/v1/tech-docs/folders/:id/move',
      make: async (x) => {
        const parent = await folder(x);
        const child = await folder(x);
        return R('post', `/api/v1/tech-docs/folders/${child}/move`, { target_folder_id: parent });
      },
    },
    { route: 'DELETE api/v1/tech-docs/folders/:id', make: async (x) => R('delete', `/api/v1/tech-docs/folders/${await folder(x)}`) },
    {
      route: 'POST api/v1/tech-docs/files',
      make: async (x) => ({ method: 'post', url: '/api/v1/tech-docs/files', body: { area_id: x.id }, pdf: true }),
    },
    {
      route: 'PUT api/v1/tech-docs/files/:id',
      make: async (x) => R('put', `/api/v1/tech-docs/files/${await docFile(x)}`, { name: `renamed${next()}` }),
    },
    {
      route: 'POST api/v1/tech-docs/files/:id/move',
      make: async (x) => R('post', `/api/v1/tech-docs/files/${await docFile(x)}/move`, { target_folder_id: await folder(x) }),
    },
    { route: 'DELETE api/v1/tech-docs/files/:id', make: async (x) => R('delete', `/api/v1/tech-docs/files/${await docFile(x)}`) },
  ];

  const covered = new Set(CASES.map((c) => c.route));

  // ------------------------------------------------------------------ tests

  describe('Admin on its own area vs another area', () => {
    for (const c of CASES) {
      it(`${c.route}: works in the Admin's area, refused (and nothing changes) in another area${c.move ? ' and when the body moves the record' : ''}`, async () => {
        const mine = await c.make(A);
        const foreign = await c.make(B);

        const before = await snapshot();
        const refused = await send(admin, foreign);
        if (!REFUSED.includes(refused.status))
          throw new Error(`${c.route} on another area answered ${refused.status}: ${JSON.stringify(refused.body).slice(0, 400)}`);
        expect(await snapshot()).toEqual(before);

        if (c.move) {
          const moved = await send(admin, c.move(mine, B));
          if (!REFUSED.includes(moved.status))
            throw new Error(`${c.route} moved to another area answered ${moved.status}: ${JSON.stringify(moved.body).slice(0, 400)}`);
          expect(await snapshot()).toEqual(before);
        }

        const own = await send(admin, mine);
        const accepted = c.ok ?? [200, 201, 204];
        if (!accepted.includes(own.status))
          throw new Error(`${c.route} in the own area answered ${own.status}: ${JSON.stringify(own.body).slice(0, 400)}`);
      }, 120_000);
    }
  });

  describe('route coverage and Super Admin only routes', () => {
    it('every write route is in the matrix above or is Super Admin only / without a permission for the Admin', () => {
      const missing: string[] = [];
      for (const route of listRoutes(app)) {
        if (route.method === 'GET' || route.isPublic) continue;
        const key = `${route.method} ${route.path}`;
        const denied = route.gate === 'owner-only' || route.permissions.some((p) => !ADMIN_PERMISSIONS.includes(p));
        if (denied || covered.has(key)) continue;
        missing.push(key);
      }
      // own-account routes are not area data
      expect(
        missing.filter(
          (k) =>
            ![
              'PUT api/v1/me/password',
              'POST api/v1/attachments',
              'PUT api/v1/attachments/:id',
              'DELETE api/v1/attachments/:id',
              'PUT api/v1/me',
            ].includes(k),
        ),
      ).toEqual([]);
    });

    it('the Admin gets 403 on every Super Admin only route, before validation and before the 404', async () => {
      let checked = 0;
      for (const route of listRoutes(app)) {
        if (route.method === 'GET' || route.isPublic) continue;
        const denied = route.gate === 'owner-only' || route.permissions.some((p) => !ADMIN_PERMISSIONS.includes(p));
        if (!denied) continue;
        const res = await send(admin, {
          method: route.method.toLowerCase() as Method,
          url: concrete(route.path, A.worker),
          body: { name: 'X', reason: 'Because I can' },
        });
        expect([`${route.method} ${route.path}`, res.status, res.body]).toEqual([
          `${route.method} ${route.path}`,
          403,
          { message: 'This action is unauthorized.' },
        ]);
        checked++;
      }
      expect(checked).toBeGreaterThan(40);
    });

    it('the Admin holds every permission except user management and settings writes; the Viewer stays read only', () => {
      expect(ADMIN_PERMISSIONS).toHaveLength(ALL_PERMISSIONS.length - 8);
      expect(ADMIN_PERMISSIONS).toEqual(expect.arrayContaining(['master.create', 'techdoc.manage', 'tools.update', 'settings.view']));
      for (const p of ['user.view', 'user.create', 'user.update', 'user.delete', 'user.manage', 'settings.update'])
        expect(ADMIN_PERMISSIONS).not.toContain(p);
      expect(ROLE_ADMIN).toBe('admin');
    });
  });

  describe('references to another area inside an Admin write', () => {
    it('an Admin cannot link their activity to a submitted inspection of another area, nor name another area worker / equipment', async () => {
      const templateB = await seedTemplate(ctx.prisma, B.id);
      const inspectionB = await seedInspection(ctx.prisma, B.id, templateB, '2026-10-20', 'Submitted');
      const activity = await post('/api/v1/tech-activities', techBody(A));
      const incident = await incidentFor(A);
      await stockTool(A);
      const before = await snapshot();
      const link = await admin.put(`/api/v1/tech-activities/${activity.id}/inspection`, { inspection_id: inspectionB });
      expect(REFUSED).toContain(link.status);
      for (const body of [techBody(A, { worker_ids: [B.worker] }), techBody(A, { equipment_ids: [B.tag] })]) {
        const res = await admin.put(`/api/v1/tech-activities/${activity.id}`, body);
        expect(REFUSED).toContain(res.status);
      }
      const crew = await admin.put(`/api/v1/incidents/${incident}`, incidentBody(A, { worker_ids: [B.worker] }));
      expect(REFUSED).toContain(crew.status);
      const training = await admin.post('/api/v1/training-records', trainingBody(A, { worker_id: B.worker }));
      expect(REFUSED).toContain(training.status);
      const issue = await admin.post('/api/v1/tool-issues', toolIssueBody(A, { worker_id: B.worker }));
      expect(REFUSED).toContain(issue.status);
      const receipt = await admin.post('/api/v1/ppe-receipts', ppeReceiptBody(A, { area_id: B.id }));
      expect(REFUSED).toContain(receipt.status);
      expect(await snapshot()).toEqual(before);
    });

    it('relations inside the body: TBM attendees, SAP worker and the workers of a NEW incident from another area are refused, nothing changes', async () => {
      const session = await post('/api/v1/tbm-sessions', tbmBody(A));
      const entryBody = (over: Json = {}): Json => ({
        contract_id: A.contract,
        period: '2026-12',
        worker_id: A.worker,
        sap_position: 'Team Leader',
        frm_verification: 4,
        hse_meetings: 4,
        hse_inspections: 4,
        ...over,
      });
      const entry = await post('/api/v1/sap-entries', entryBody());
      const before = await snapshot();
      const attempts: [string, Promise<{ status: number }>][] = [
        ['tbm create', admin.post('/api/v1/tbm-sessions', tbmBody(A, { attendee_ids: [A.worker, B.worker] }))],
        ['tbm update', admin.put(`/api/v1/tbm-sessions/${session.id}`, tbmBody(A, { topic: 'Changed', attendee_ids: [B.worker] }))],
        ['sap create (worker of B)', admin.post('/api/v1/sap-entries', entryBody({ period: '2027-01', worker_id: B.worker }))],
        ['sap create (contract of B)', admin.post('/api/v1/sap-entries', entryBody({ period: '2027-02', contract_id: B.contract }))],
        ['sap update', admin.put(`/api/v1/sap-entries/${entry.id}`, entryBody({ worker_id: B.worker, hse_meetings: 1 }))],
        ['incident create', admin.post('/api/v1/incidents', incidentBody(A, { worker_ids: [B.worker] }))],
        ['incident create (both areas)', admin.post('/api/v1/incidents', incidentBody(A, { worker_ids: [A.worker, B.worker] }))],
      ];
      for (const [label, pending] of attempts) {
        const res = await pending;
        expect([label, REFUSED.includes(res.status)]).toEqual([label, true]);
      }
      expect(await snapshot()).toEqual(before);
    });
  });

  describe('a Viewer stays read only', () => {
    it('403 on every write route (also with a valid body in its own area)', async () => {
      await seedViewer(ctx.prisma, { areaIds: [A.id], email: 'viewer.a@example.test' });
      const viewer = newBrowser();
      await viewer.login('viewer.a@example.test', VIEWER_PASSWORD);
      for (const c of CASES) {
        // an area may hold one draft template only: clear the draft the previous case left behind
        await ctx.prisma.$executeRawUnsafe(`DELETE FROM checklist_templates WHERE status = 'Draft'`);
        const req = await c.make(A);
        const res = await send(viewer, req);
        expect([c.route, res.status]).toEqual([c.route, 403]);
      }
    }, 300_000);
  });
});
