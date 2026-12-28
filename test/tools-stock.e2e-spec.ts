/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel ToolStockTest (6 cases: receipts In, stock, ledger, Out rules, distribution, tool card; exports are M10)
 * plus the race, the area scope and the permission cases. Mapping: docs/PARITY.md "Tools and shared equipment (M7)".
 */
import type { INestApplication } from '@nestjs/common';
import { ClockService } from '../src/common/clock/clock.service';
import {
  Browser,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  VIEWER_PASSWORD,
  createTestApp,
  dropTestAreas,
  resetAuthState,
  resetMasterState,
  seedOwner,
  seedTestAreas,
  seedViewer,
  withEnv,
  type TestContext,
} from './helpers/app';
import { seedToolWorld, type ToolWorld } from './helpers/tools';

const FINAL = 'Tool distribution is final — issued tools cannot be returned to stock';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Tool stock, receipts, issues and cards (M7)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.72.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: ToolWorld;

  beforeAll(async () => {
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      THROTTLE_CREATE_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
    });
    ctx = await createTestApp();
    app = ctx.app;
    clock = app.get(ClockService);
  });
  const wipe = async () => {
    await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache WHERE key LIKE 'nest:%'`);
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
  };
  afterAll(async () => {
    clock.unfreeze();
    await wipe();
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await wipe();
    clock.freeze('2026-10-21T03:00:00Z');
    w = await seedToolWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const receipt = (changes: Json = {}): Json => ({
    area_id: w.gas,
    tool_id: w.tool.gloves,
    date: '2026-08-12',
    qty: 10,
    received_by: 'Faiz',
    ...changes,
  });
  const issue = (changes: Json = {}): Json => ({
    date: '2026-10-21',
    area_id: w.gas,
    worker_id: w.worker.a,
    tool_id: w.tool.gloves,
    qty: 1,
    reason: 'New',
    note: null,
    ...changes,
  });
  const addStock = async (qty = 4, changes: Json = {}) =>
    (await owner.post('/api/v1/tool-receipts', receipt({ qty, ...changes })).expect(201)).body as Json;
  const out = (changes: Json = {}, who: Browser = owner) => who.post('/api/v1/tool-issues', issue(changes));
  const balance = async (tool = w.tool.gloves, area = w.gas): Promise<number> =>
    ((await owner.get(`/api/v1/tool-stock?filter[area_id]=${area}&filter[tool_id]=${tool}`).expect(200)).body.data[0] as Json).balance;
  const makeViewer = async (areaIds: number[]) => {
    await seedViewer(ctx.prisma, { areaIds });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    return viewer;
  };

  // ================================================================ receipts (In)

  it('records an In with the balance, the receiver snapshot and the exact resource keys; edits and deletes it', async () => {
    const created = await addStock(10);
    expect(Object.keys(created.data)).toEqual([
      'id',
      'date',
      'area_id',
      'area',
      'tool_id',
      'tool',
      'qty',
      'received_by',
      'received_by_worker_id',
      'supplier',
      'note',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
    expect(created.meta).toEqual({ balance: 10 });
    expect(created.data).toMatchObject({
      qty: 10,
      received_by: 'Faiz',
      received_by_worker_id: null,
      tool: { id: w.tool.gloves, name: 'Gloves', unit: 'pcs' },
      area: { id: w.gas, name: expect.any(String) },
    });

    const picked = (
      await owner.post('/api/v1/tool-receipts', receipt({ received_by: undefined, received_by_worker_id: w.worker.a, qty: 2 })).expect(201)
    ).body;
    expect(picked.data).toMatchObject({ received_by: 'Worker VTS-A', received_by_worker_id: w.worker.a });
    expect(picked.meta.balance).toBe(12);

    const id = created.data.id;
    const edited = await owner.put(`/api/v1/tool-receipts/${id}`, receipt({ qty: 20, supplier: 'ACME', note: 'Delivery' })).expect(200);
    expect(edited.body.meta.balance).toBe(22);
    expect(edited.body.data).toMatchObject({ supplier: 'ACME', note: 'Delivery' });
    await owner.delete(`/api/v1/tool-receipts/${id}`).expect(204);
    expect(await balance()).toBe(2);
    await owner.get('/api/v1/tool-receipts').expect((r) => expect(r.body.meta.total).toBe(1));
    await owner.get('/api/v1/tool-receipts?filter[trashed]=only').expect((r) => expect(r.body.data.map((x: Json) => x.id)).toEqual([id]));
    const reader = await makeViewer([w.gas, w.ic]);
    const readerPlain = (await reader.get('/api/v1/tool-ledger').expect(200)).body;
    const readerOnly = (await reader.get('/api/v1/tool-ledger?filter[trashed]=only').expect(200)).body;
    expect(readerOnly.meta.total).toBe(readerPlain.meta.total); // owner only: ignored for anyone else
    expect((readerOnly.data as Json[]).some((r) => r.type === 'In' && r.id === id)).toBe(false);
    await owner.post(`/api/v1/tool-receipts/${id}/restore`).expect(200);
    expect(await balance()).toBe(22);
    await owner.delete(`/api/v1/tool-receipts/${id}`).expect(204);
    await owner.deleteWithBody(`/api/v1/tool-receipts/${id}/force`, { reason: 'tiny' }).expect(422);
    await owner.deleteWithBody(`/api/v1/tool-receipts/${id}/force`, { reason: 'Entered by mistake' }).expect(204);
    await owner.get(`/api/v1/tool-receipts/${id}`).expect(404);
  });

  it('validates an In: date window, qty, receiver, active area / tool, 409 on the hard delete of a live receipt', async () => {
    const bad = async (changes: Json, field: string) =>
      owner
        .post('/api/v1/tool-receipts', receipt(changes))
        .expect(422)
        .expect((r) => expect(r.body.errors).toHaveProperty(field));
    await bad({ date: '2026-10-22' }, 'date'); // tomorrow in Jakarta (the clock is 10:00 on the 21st)
    await bad({ date: '1999-12-31' }, 'date');
    await bad({ qty: 0 }, 'qty');
    await bad({ qty: 1000001 }, 'qty');
    await bad({ received_by: undefined }, 'received_by');
    await bad({ tool_id: w.tool.retired }, 'tool_id');
    await bad({ received_by_worker_id: w.worker.c, received_by: undefined }, 'received_by_worker_id'); // Resigned
    await bad({ area_id: 99999 }, 'area_id');
    const id = (await addStock()).data.id;
    await owner.deleteWithBody(`/api/v1/tool-receipts/${id}/force`, { reason: 'Entered by mistake' }).expect(409);
  });

  // ================================================================ stock, ledger

  it('computes the stock card from In minus Out: status, summary, filters, paging, ledger order and filters', async () => {
    await addStock(10);
    await addStock(3, { tool_id: w.tool.harness, date: '2026-08-13' });
    await out({ qty: 7 }).expect(201);
    await out({ qty: 1, tool_id: w.tool.harness, worker_id: w.worker.b }).expect(201);

    const stock = await owner.get('/api/v1/tool-stock').expect(200);
    const gloves = stock.body.data.find((r: Json) => r.name === 'Gloves');
    expect(Object.keys(gloves)).toEqual([
      'tool_id',
      'name',
      'code',
      'unit',
      'tool_status',
      'tool_deleted_at',
      'tool_category_id',
      'category',
      'category_order',
      'received',
      'issued',
      'balance',
      'minimum',
      'status',
    ]);
    expect(gloves).toMatchObject({ received: 10, issued: 7, balance: 3, minimum: 5, status: 'Below minimum', category: 'Hand tools' });
    expect(stock.body.data.find((r: Json) => r.name === 'Harness')).toMatchObject({ balance: 2, status: 'OK' });
    expect(stock.body.summary).toEqual({ active_tools: 2, total_balance: 5, below_minimum: 1, out_of_stock: 0 });
    expect(stock.body.data.some((r: Json) => r.name === 'Old wrench')).toBe(false); // inactive without movements

    await owner
      .get('/api/v1/tool-stock?filter[status]=Below%20minimum')
      .expect((r) => expect(r.body.data.map((x: Json) => x.name)).toEqual(['Gloves']));
    await owner.get('/api/v1/tool-stock?filter[search]=harn&per_page=1').expect((r) => expect(r.body.meta.total).toBe(1));
    await owner
      .get(`/api/v1/tool-stock?filter[area_id]=${w.ic}`)
      .expect((r) => expect(r.body.data.every((x: Json) => x.received === 0 && x.balance === 0)).toBe(true));
    await owner.get('/api/v1/tool-stock?filter[area_id]=abc').expect(422);
    await owner.get('/api/v1/tool-stock?filter[date_from]=2026-02-30').expect(422);
    await owner.get('/api/v1/tool-stock?per_page=101').expect(422);

    const ledger = await owner.get('/api/v1/tool-ledger').expect(200);
    expect(ledger.body.data.map((r: Json) => [r.type, r.name, r.qty])).toEqual([
      ['Out', 'Harness', 1],
      ['Out', 'Gloves', 7],
      ['In', 'Harness', 3],
      ['In', 'Gloves', 10],
    ]);
    expect(ledger.body.data[0]).toMatchObject({ type: 'Out', who: expect.stringContaining('Worker'), reference: 'New' });
    await owner.get('/api/v1/tool-ledger?filter[type]=In').expect((r) => expect(r.body.meta.total).toBe(2));
    await owner.get(`/api/v1/tool-ledger?filter[worker_id]=${w.worker.a}`).expect((r) => expect(r.body.meta.total).toBe(1));
    await owner
      .get('/api/v1/tool-ledger?filter[date_from]=2026-10-01&filter[date_to]=2026-10-31')
      .expect((r) => expect(r.body.meta.total).toBe(2));
    await owner.get('/api/v1/tool-ledger?filter[search]=Faiz').expect((r) => expect(r.body.meta.total).toBe(2));
    await owner.get('/api/v1/tool-ledger?filter[trashed]=only').expect((r) => expect(r.body.meta.total).toBe(0));
  });

  // ================================================================ Out rules

  it('an Out: balance warning with excess reason, joining date, area, active tool, final record, 30 s duplicate guard', async () => {
    await addStock(2);
    const first = await out({ qty: 1 }).expect(201);
    expect(first.body.meta).toEqual({ balance: 1 });
    expect(Object.keys(first.body.data)).toEqual([
      'id',
      'date',
      'area_id',
      'worker_id',
      'tool_id',
      'qty',
      'reason',
      'note',
      'worker',
      'tool',
      'archived',
      'created_at',
      'updated_at',
    ]);
    await out({ qty: 1 })
      .expect(409)
      .expect((r) =>
        expect(r.body).toEqual({
          message: 'An identical tool Out (same worker, tool, qty and date) was recorded a moment ago. Confirm to record it again.',
          code: 'possible_duplicate',
        }),
      );
    await out({ qty: 1, confirm_duplicate: true }).expect(201);
    expect(await balance()).toBe(0);

    await out({ qty: 3 })
      .expect(422)
      .expect((r) => expect(r.body.errors.excess_reason).toEqual(['Quantity exceeds the available qty. Enter a reason.']));
    const excess = await out({ qty: 3, note: 'urgent', excess_reason: 'Site shutdown' }).expect(201);
    expect(excess.body.data.note).toBe('urgent\nExceeds balance: Site shutdown');
    expect(excess.body.meta.balance).toBe(-3);
    await out({ qty: 9, note: 'x'.repeat(1990), excess_reason: 'a long reason' })
      .expect(422)
      .expect((r) => expect(r.body.errors.note).toBeDefined());

    await out({ worker_id: w.worker.d })
      .expect(422)
      .expect((r) => expect(r.body.errors.area_id).toEqual(["Choose the worker's active area."]));
    await out({ date: '2024-12-31' })
      .expect(422)
      .expect((r) => expect(r.body.errors.date).toEqual(["Date cannot precede the worker's joining date."]));
    await out({ tool_id: w.tool.retired })
      .expect(422)
      .expect((r) => expect(r.body.errors.tool_id).toEqual(['Choose an active tool.']));
    await out({ worker_id: w.worker.c })
      .expect(422)
      .expect((r) => expect(r.body.errors.worker_id).toEqual(["This worker's tool card is archived and read-only."]));
    await out({ reason: 'Stolen' }).expect(422);
    await out({ qty: 0 }).expect(422);

    const id = first.body.data.id;
    await owner
      .put(`/api/v1/tool-issues/${id}`, { reason: 'Damaged', note: 'cracked' })
      .expect(200)
      .expect((r) => expect(r.body.data).toMatchObject({ reason: 'Damaged', note: 'cracked', qty: 1 }));
    await owner
      .put(`/api/v1/tool-issues/${id}`, { reason: 'Damaged', qty: 5 })
      .expect(422)
      .expect((r) => expect(r.body.errors.qty).toEqual([FINAL]));
    await owner.put(`/api/v1/tool-issues/${id}`, { reason: 'Nope' }).expect(422);
    await owner
      .delete(`/api/v1/tool-issues/${id}`)
      .expect(422)
      .expect((r) => expect(r.body.message).toBe(FINAL));
    await owner.delete('/api/v1/tool-issues/99999').expect(404);
    await owner
      .get(`/api/v1/tool-issues/${id}`)
      .expect(200)
      .expect((r) => expect(r.body.data.worker).toMatchObject({ uid: 'VTS-A' }));
  });

  it('the Out context answers balance, can_issue, held and the last Out; 422 without a worker and tool; 404 for an unknown one', async () => {
    await addStock(5);
    await out({ qty: 2, date: '2026-10-20' }).expect(201);
    const ctxRes = await owner
      .get(`/api/v1/tool-issues/context?filter[worker_id]=${w.worker.a}&filter[tool_id]=${w.tool.gloves}`)
      .expect(200);
    expect(ctxRes.body.data).toEqual({ balance: 3, can_issue: true, held: 2, last: { date: '2026-10-20', qty: 2 } });
    await owner
      .get(`/api/v1/tool-issues/context?filter[worker_id]=${w.worker.c}&filter[tool_id]=${w.tool.gloves}`)
      .expect((r) => expect(r.body.data.can_issue).toBe(false));
    await owner
      .get(`/api/v1/tool-issues/context?filter[worker_id]=${w.worker.a}`)
      .expect(422)
      .expect((r) => expect(r.body.message).toBe('Choose a worker and a tool.'));
    await owner.get(`/api/v1/tool-issues/context?filter[worker_id]=99999&filter[tool_id]=${w.tool.gloves}`).expect(404);
  });

  it('two parallel Outs of the last unit: exactly one wins, the balance never goes negative without a reason', async () => {
    await addStock(1);
    const [a, b] = await Promise.all([out({ worker_id: w.worker.a }), out({ worker_id: w.worker.b })]);
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    expect(await balance()).toBe(0);
  });

  it('an Out is idempotent with an Idempotency-Key: the retry replays the first answer and records one Out', async () => {
    await addStock(5);
    const key = '3f1c1d3e-8b0e-4c79-9d0a-5d5b0d0f8a11';
    const send = () =>
      owner.agent
        .post('/api/v1/tool-issues')
        .set('Accept', 'application/json')
        .set('Idempotency-Key', key)
        .set('X-XSRF-TOKEN', owner.xsrf ?? '')
        .send(issue({ qty: 2 }));
    const first = await send();
    const second = await send();
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(await balance()).toBe(3);
  });

  // ================================================================ distribution, card

  it('lists workers with their totals (default Active), and the tool card with every Active tool plus the history', async () => {
    await addStock(10);
    await out({ qty: 2, date: '2026-10-01' }).expect(201);
    await out({ qty: 1, date: '2026-10-10', reason: 'Lost' }).expect(201);
    const list = await owner.get('/api/v1/tool-distribution').expect(200);
    expect(list.body.data.map((x: Json) => x.uid)).toEqual(['VTS-A', 'VTS-B', 'VTS-D']);
    expect(list.body.data[0]).toMatchObject({
      distributions: 2,
      tools_received: 1,
      quantity_received: 3,
      last_received: '2026-10-10',
      archived: false,
      area: { id: w.gas, name: expect.any(String) },
    });
    expect(Object.keys(list.body.data[0]).slice(-5)).toEqual([
      'archived',
      'distributions',
      'tools_received',
      'quantity_received',
      'last_received',
    ]);
    await owner
      .get('/api/v1/tool-distribution?filter[status]=Resigned')
      .expect((r) => expect(r.body.data.map((x: Json) => x.uid)).toEqual(['VTS-C']));
    await owner.get('/api/v1/tool-distribution?filter[status]=all&filter[search]=vts-b').expect((r) => expect(r.body.meta.total).toBe(1));

    const card = (await owner.get(`/api/v1/workers/${w.worker.a}/tool-card`).expect(200)).body.data;
    expect(Object.keys(card)).toEqual(['worker', 'archived', 'items']);
    expect(card.items.map((i: Json) => i.tool.name)).toEqual(['Gloves', 'Harness']); // the inactive wrench has no history
    expect(card.items[0]).toMatchObject({ count: 2, quantity: 3, last: { qty: 1, reason: 'Lost' }, category: { name: 'Hand tools' } });
    expect(Object.keys(card.items[0])).toEqual(['tool', 'category', 'count', 'quantity', 'last', 'history']);
    expect(card.items[0].history.map((h: Json) => h.date)).toEqual(['2026-10-01', '2026-10-10']);
    expect((await owner.get(`/api/v1/workers/${w.worker.c}/tool-card`).expect(200)).body.data.archived).toBe(true);
    await owner.get('/api/v1/workers/99999/tool-card').expect(404);
    await owner.get('/api/v1/workers/abc/tool-card').expect(404);
  });

  // ================================================================ area scope and permissions

  it('area scope: a viewer sees only the stock, ledger, cards and records of their areas; others are 404, never 403', async () => {
    await addStock(10);
    await addStock(7, { area_id: w.ic });
    const outId = (await out({ qty: 1 }).expect(201)).body.data.id;
    const receiptIc = (await owner.get(`/api/v1/tool-receipts?filter[area_id]=${w.ic}`).expect(200)).body.data[0].id;
    const viewer = await makeViewer([w.ic]);

    await viewer.get('/api/v1/tool-stock').expect((r) => expect(r.body.data.find((x: Json) => x.name === 'Gloves').received).toBe(7));
    await viewer.get(`/api/v1/tool-stock?filter[area_id]=${w.gas}`).expect((r) => expect(r.body.data).toHaveLength(0));
    await viewer.get('/api/v1/tool-ledger').expect((r) => expect(r.body.meta.total).toBe(1));
    await viewer
      .get('/api/v1/tool-distribution?filter[status]=all')
      .expect((r) => expect(r.body.data.map((x: Json) => x.uid)).toEqual(['VTS-D']));
    await viewer.get(`/api/v1/workers/${w.worker.a}/tool-card`).expect(404);
    await viewer.get(`/api/v1/tool-issues/${outId}`).expect(404);
    await viewer.get(`/api/v1/tool-issues/context?filter[worker_id]=${w.worker.a}&filter[tool_id]=${w.tool.gloves}`).expect(404);
    await viewer.get(`/api/v1/tool-receipts/${receiptIc}`).expect(200);
    await viewer.get('/api/v1/tool-receipts').expect((r) => expect(r.body.meta.total).toBe(1));

    // viewers hold no write permission at all
    await viewer.post('/api/v1/tool-receipts', receipt({ area_id: w.ic })).expect(403);
    await viewer.post('/api/v1/tool-issues', issue({ area_id: w.ic, worker_id: w.worker.d })).expect(403);
    await viewer.put(`/api/v1/tool-receipts/${receiptIc}`, receipt()).expect(403);
    await viewer.delete(`/api/v1/tool-issues/${outId}`).expect(403);
  });

  it('unknown references: an unknown area is 422, an unknown worker / receipt is 404, ids beyond the range are 404', async () => {
    await owner.post('/api/v1/tool-receipts', receipt({ area_id: 9999999999 })).expect(422);
    await out({ worker_id: 99999 }).expect(404);
    await owner.get('/api/v1/tool-receipts/99999999999999999999').expect(404);
    await owner.put('/api/v1/tool-receipts/99999', receipt()).expect(404);
  });
});
