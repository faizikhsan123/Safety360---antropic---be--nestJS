/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel PpeInventoryTest (receipts, stock, ledger: 6 of 7 cases, exports are M10) and PpeDistributionTest
 * (issues, applicability, card: 6 of 7 cases incl. the parallel-issue race, exports are M10). The 65-receipt / 210-issue backup
 * fixture and the seeders are not ported: the data is built in each test. Mapping: docs/PARITY.md "PPE (M6)".
 */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { seedPpeWorld, type PpeWorld } from './helpers/ppe';

const FINAL = 'PPE distribution is final — issued items cannot be returned to stock';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('PPE stock, issues, receipts and cards (M6)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.62.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PpeWorld;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-ppe-stock-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      THROTTLE_CREATE_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
      STORAGE_ROOT: root,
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
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await wipe();
    clock.freeze('2026-10-21T03:00:00Z');
    w = await seedPpeWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const receipt = (changes: Json = {}): Json => ({
    area_id: w.gas,
    ppe_item_id: w.item.helmet,
    date: '2026-08-12',
    size: 'M',
    qty: 10,
    received_by: 'Faiz',
    ...changes,
  });
  const issue = (changes: Json = {}): Json => ({
    date: '2026-10-21',
    area_id: w.gas,
    worker_id: w.worker.a,
    ppe_item_id: w.item.helmet,
    size: 'M',
    qty: 1,
    reason: 'New',
    note: null,
    ...changes,
  });
  const stockUrl = '/api/v1/ppe-stock';
  const balance = async (item = w.item.helmet, size: string | null = 'M', area = w.gas): Promise<number> =>
    (
      (await owner.get(`${stockUrl}?filter[area_id]=${area}&filter[ppe_item_id]=${item}&filter[size]=${size ?? ''}`).expect(200)).body
        .data[0] as Json
    ).balance;
  const makeViewer = async (areaIds: number[], email = 'viewer@example.test') => {
    await seedViewer(ctx.prisma, { areaIds, email });
    const viewer = newBrowser();
    await viewer.login(email, VIEWER_PASSWORD);
    return viewer;
  };
  const addStock = async (qty = 4, changes: Json = {}) =>
    (await owner.post('/api/v1/ppe-receipts', receipt({ qty, ...changes })).expect(201)).body.data as Json;
  const out = (changes: Json = {}, who: Browser = owner) => who.post('/api/v1/ppe-issues', issue(changes));

  // ================================================================ PpeInventoryTest

  it('In ignores removed metadata in records and ledger (legacy values stay hidden)', async () => {
    const res = await owner
      .post('/api/v1/ppe-receipts', receipt({ supplier: 'Retired supplier', document_ref: 'OLD-REF', note: 'Removed note' }))
      .expect(201);
    const id = res.body.data.id;
    for (const field of ['supplier', 'document_ref', 'note']) expect(res.body.data).not.toHaveProperty(field);
    const stored = await ctx.prisma.db.ppe_receipts.findFirst({ where: { id: BigInt(id) } });
    expect([stored?.supplier, stored?.document_ref, stored?.note]).toEqual([null, null, null]);
    await ctx.prisma.$executeRawUnsafe(
      `UPDATE ppe_receipts SET supplier = 'Legacy supplier', document_ref = 'OLD-REF', note = 'Legacy note' WHERE id = $1`,
      id,
    );
    expect(((await owner.get('/api/v1/ppe-ledger?filter[type]=In&filter[search]=Legacy').expect(200)).body as Json).meta.total).toBe(0);
    const ledger = (await owner.get('/api/v1/ppe-ledger?filter[type]=In').expect(200)).body.data[0];
    expect(ledger).toMatchObject({
      type: 'In',
      reference: null,
      note: null,
      who: 'Faiz',
      qty: 10,
      size: 'M',
      name: 'Helmet',
      unit: 'pcs',
      worker_id: null,
      deleted_at: null,
      date: '2026-08-12',
    });
    expect(ledger.area).toEqual(expect.any(String));
  });

  it('stock cards come from receipts and issues in one aggregate, per item and size, with status and summary', async () => {
    await addStock(10, { size: 'S' });
    await addStock(3, { size: 'M' });
    await addStock(2, { ppe_item_id: w.item.gloves, size: '' });
    await out({ size: 'S', qty: 4 }).expect(201);
    const all = (await owner.get(`${stockUrl}?per_page=100`).expect(200)).body;
    const row = (name: string, size: string) => all.data.find((r: Json) => r.name === name && r.size === size);
    expect(row('Helmet', 'S')).toMatchObject({
      received: 10,
      issued: 4,
      balance: 6,
      minimum: 5,
      status: 'OK',
      category: 'Head protection',
      category_order: 1,
      unit: 'pcs',
      is_active: true,
      item_deleted_at: null,
    });
    expect(row('Helmet', 'M')).toMatchObject({ balance: 3, status: 'Below minimum' });
    expect(row('Helmet', 'L')).toMatchObject({ balance: 0, status: 'Out of stock' }); // a configured size keeps its (empty) card
    expect(row('Helmet', '')).toBeUndefined(); // the empty size of a sized item only exists with transactions
    expect(row('Gloves', '')).toMatchObject({ balance: 2, minimum: 0, status: 'OK' });
    expect(all.data.some((r: Json) => r.name === 'Old goggles')).toBe(false); // inactive without transactions
    expect(all.summary).toEqual({ active_types: 2, total_balance: 11, below_minimum: 1, out_of_stock: 1 });
    expect(all).toHaveProperty('links');
    expect(all.meta.total).toBe(4);
    expect(((await owner.get(`${stockUrl}?filter[status]=Below minimum`).expect(200)).body.data as Json[]).map((r) => r.size)).toEqual([
      'M',
    ]);
    expect(((await owner.get(`${stockUrl}?filter[search]=glo`).expect(200)).body.data as Json[]).map((r) => r.name)).toEqual(['Gloves']);
    expect(
      ((await owner.get(`${stockUrl}?filter[ppe_category_id]=${w.category}&per_page=3&page=2`).expect(200)).body.data as Json[]).length,
    ).toBe(1);
    const ic = (await owner.get(`${stockUrl}?filter[area_id]=${w.ic}`).expect(200)).body; // another area: the same cards, all zero
    expect((ic.data as Json[]).every((r) => r.received === 0 && r.issued === 0)).toBe(true);
    // a retired item with history keeps its card
    await ctx.prisma.db.ppe_items.modify(BigInt(w.item.helmet), { is_active: false });
    expect(((await owner.get(`${stockUrl}?filter[ppe_item_id]=${w.item.helmet}`).expect(200)).body.data as Json[]).length).toBe(2);
    expect((await owner.get(`${stockUrl}`).expect(200)).body.summary.active_types).toBe(1);
  });

  it('receipt CRUD recalculates the balance and preserves history and files', async () => {
    const before = await Promise.resolve(0);
    const created = (await owner.post('/api/v1/ppe-receipts', receipt()).expect(201)).body;
    expect(created.meta.balance).toBe(before + 10);
    const id = created.data.id;
    expect(created.data).toMatchObject({
      qty: 10,
      size: 'M',
      received_by: 'Faiz',
      received_by_worker_id: null,
      deleted_at: null,
      area: { id: w.gas },
      item: { id: w.item.helmet, name: 'Helmet', sizes: ['S', 'M', 'L'] },
    });
    expect(await balance()).toBe(10);
    const updated = (await owner.put(`/api/v1/ppe-receipts/${id}`, receipt({ qty: 3 })).expect(200)).body;
    expect(updated.meta.balance).toBe(3);
    const file = await owner
      .upload('/api/v1/attachments')
      .field('attachable_type', 'ppe-receipts')
      .field('attachable_id', String(id))
      .field('include_in_report', '1')
      .attach('file', PDF, { filename: 'DO.pdf', contentType: 'application/pdf' })
      .expect(201);
    expect(
      ((await owner.get(`/api/v1/activity-log?filter[subject_type]=ppe-receipts&filter[subject_id]=${id}`).expect(200)).body as Json).meta
        .total,
    ).toBe(2);
    await owner.delete(`/api/v1/ppe-receipts/${id}`).expect(204);
    expect(await balance()).toBe(0);
    expect((await owner.get(`/api/v1/ppe-receipts/${id}`).expect(200)).body.data.deleted_at).toMatch(/Z$/);
    await owner.put(`/api/v1/ppe-receipts/${id}`, receipt()).expect(404);
    await owner.delete(`/api/v1/ppe-receipts/${id}`).expect(404);
    expect(((await owner.post(`/api/v1/ppe-receipts/${id}/restore`).expect(200)).body as Json).data.deleted_at).toBeNull();
    expect(await balance()).toBe(3);
    await owner.deleteWithBody(`/api/v1/ppe-receipts/${id}/force`, { reason: 'Duplicate receipt' }).expect(409);
    await owner.delete(`/api/v1/ppe-receipts/${id}`).expect(204);
    await owner.deleteWithBody(`/api/v1/ppe-receipts/${id}/force`, { reason: 'abc' }).expect(422);
    await owner.deleteWithBody(`/api/v1/ppe-receipts/${id}/force`, { reason: 'Duplicate receipt' }).expect(204);
    await owner.get(file.body.data.url).expect(404);
    expect(await ctx.prisma.db.attachments.count({ where: { attachable_id: BigInt(id) } })).toBe(0);
    await owner.get(`/api/v1/ppe-receipts/${id}`).expect(404);
    expect(await balance()).toBe(0);
  });

  it('receipt validation, the receiver snapshot and historical sizes that remain visible', async () => {
    const bad: Json[] = [
      { qty: 0 },
      { qty: 1.5 },
      { qty: -2 },
      { qty: 1000001 },
      { size: 'INVALID' },
      { date: '2099-01-01' },
      { date: '1999-01-01' },
      { received_by: '' },
      { area_id: 999999 },
      { ppe_item_id: 999999 },
      { ppe_item_id: w.item.retired, size: '' },
    ];
    for (const patch of bad) {
      const res = await owner.post('/api/v1/ppe-receipts', receipt(patch));
      expect([JSON.stringify(patch), res.status]).toEqual([JSON.stringify(patch), 422]);
    }
    expect((await owner.post('/api/v1/ppe-receipts', receipt({ size: 'INVALID' })).expect(422)).body.errors.size).toEqual([
      "Choose one of this item's sizes, or leave empty.",
    ]);
    expect((await owner.post('/api/v1/ppe-receipts', receipt({ area_id: 999999 })).expect(422)).body.errors.area_id).toEqual([
      'Choose an active area you may access.',
    ]);
    // the receiver is picked from the workers master: the name is stored as a snapshot
    const picked = (
      await owner.post('/api/v1/ppe-receipts', receipt({ received_by: undefined, received_by_worker_id: w.worker.a })).expect(201)
    ).body.data;
    expect(picked).toMatchObject({ received_by: 'Worker VTS-A', received_by_worker_id: w.worker.a });
    const ignored = (
      await owner.post('/api/v1/ppe-receipts', receipt({ received_by: 'Typed', received_by_worker_id: w.worker.b })).expect(201)
    ).body.data;
    expect(ignored.received_by).toBe('Worker VTS-B');
    expect(
      (await owner.post('/api/v1/ppe-receipts', receipt({ received_by_worker_id: w.worker.c })).expect(422)).body.errors
        .received_by_worker_id,
    ).toBeDefined();
    // a resigned receiver stays on an unchanged record
    await ctx.prisma.db.workers.modify(BigInt(w.worker.a), { status: 'Resigned', end_date: new Date('2026-09-30T00:00:00Z') });
    await owner
      .put(`/api/v1/ppe-receipts/${picked.id}`, receipt({ received_by: undefined, received_by_worker_id: w.worker.a, qty: 7 }))
      .expect(200);
    await owner.post('/api/v1/ppe-receipts', receipt({ received_by_worker_id: w.worker.a })).expect(422);

    // historical item / size stay editable; a new receipt with them is refused
    const item = w.item.helmet;
    const id = (await owner.post('/api/v1/ppe-receipts', receipt({ ppe_item_id: item, size: 'L' })).expect(201)).body.data.id;
    await ctx.prisma.db.ppe_items.modify(BigInt(item), { sizes: ['S'], is_active: false });
    await owner.put(`/api/v1/ppe-receipts/${id}`, receipt({ ppe_item_id: item, size: 'L', qty: 4 })).expect(200);
    await owner.post('/api/v1/ppe-receipts', receipt({ ppe_item_id: item, size: 'L' })).expect(422);
    expect(((await owner.get(`${stockUrl}?filter[ppe_item_id]=${item}&filter[size]=L`).expect(200)).body.data[0] as Json).size).toBe('L');
  });

  it('viewers are read-only and cannot widen their area in the ledger, stock, receipts and attachments', async () => {
    const r = await addStock(10);
    await out({ qty: 2 }).expect(201);
    const ic = await makeViewer([w.ic]);
    await ic.get(`/api/v1/ppe-receipts/${r.id}`).expect(404);
    await ic.get(`/api/v1/attachments?filter[attachable_type]=ppe-receipts&filter[attachable_id]=${r.id}`).expect(404);
    expect((await ic.get(`/api/v1/ppe-ledger?filter[area_id]=${w.gas}`).expect(200)).body.meta.total).toBe(0);
    expect((await ic.get('/api/v1/ppe-ledger').expect(200)).body.meta.total).toBe(0);
    const stock = (await ic.get(`${stockUrl}?filter[area_id]=${w.gas}`).expect(200)).body;
    expect(stock.meta.total).toBe(0);
    expect(stock.summary.total_balance).toBe(0);
    await ic.post('/api/v1/ppe-receipts', receipt({ area_id: w.ic })).expect(403);
    await ic.delete(`/api/v1/ppe-receipts/${r.id}`).expect(403);
    await ic.get('/api/v1/ppe-ledger?filter[type]=sideways').expect(422);
    await ic.get(`${stockUrl}?filter[area_id][]=1`).expect(422);
    await ic.get(`${stockUrl}?filter[area_id]=abc`).expect(422);

    const gas = await makeViewer([w.gas], 'gas@example.test');
    expect((await gas.get(stockUrl).expect(200)).body.summary.total_balance).toBe(8);
    expect((await gas.get(`/api/v1/ppe-ledger`).expect(200)).body.meta.total).toBe(2);
    // filter[trashed] is owner only: for a viewer it is ignored (the plain ledger), it never shows deleted rows
    expect((await gas.get(`/api/v1/ppe-ledger?filter[trashed]=only`).expect(200)).body.meta.total).toBe(2);
    await gas.get(`/api/v1/ppe-receipts/${r.id}`).expect(200);
    const none = await makeViewer([], 'none@example.test');
    const empty = (await none.get(stockUrl).expect(200)).body;
    expect(empty.meta.total).toBe(0);
    expect(empty.summary.active_types).toBe(0);
  });

  it('the ledger filters, pages, shows Out after resignation and the deleted receipts', async () => {
    await addStock(10, { date: '2026-09-19' });
    const second = await addStock(5, { date: '2026-09-20', received_by: 'Other person' });
    await out({ qty: 2, date: '2026-10-01' }).expect(201);
    await out({ qty: 1, date: '2026-10-02', worker_id: w.worker.b }).expect(201);
    const before = (await owner.get(`${stockUrl}?filter[area_id]=${w.gas}`).expect(200)).body.summary;
    await ctx.prisma.db.workers.modify(BigInt(w.worker.a), { status: 'Resigned', end_date: new Date('2026-10-21T00:00:00Z') });
    expect((await owner.get(`${stockUrl}?filter[area_id]=${w.gas}`).expect(200)).body.summary).toEqual(before);
    const paged = (await owner.get(`/api/v1/ppe-ledger?filter[worker_id]=${w.worker.a}&per_page=1`).expect(200)).body;
    expect(paged.data[0]).toMatchObject({ type: 'Out', who: 'Worker VTS-A', worker_id: w.worker.a, reference: 'New', qty: 2 });
    expect(paged.meta.per_page).toBe(1);
    const order = ((await owner.get('/api/v1/ppe-ledger').expect(200)).body.data as Json[]).map((r) => `${r.date} ${r.type}`);
    expect(order).toEqual(['2026-10-02 Out', '2026-10-01 Out', '2026-09-20 In', '2026-09-19 In']);
    const day = (await owner.get('/api/v1/ppe-ledger?filter[type]=In&filter[date_from]=2026-09-19&filter[date_to]=2026-09-19').expect(200))
      .body;
    expect(day.meta.total).toBe(1);
    expect(day.data[0].type).toBe('In');
    expect((await owner.get('/api/v1/ppe-ledger?filter[search]=Other').expect(200)).body.meta.total).toBe(1);
    expect((await owner.get('/api/v1/ppe-ledger?filter[size]=M&filter[ppe_item_id]=' + w.item.helmet).expect(200)).body.meta.total).toBe(4);
    await owner.get('/api/v1/ppe-ledger?filter[date_from]=2026-09-01&filter[date_to]=2026-08-31').expect(422);
    expect(((await owner.get(`${stockUrl}?filter[status]=Out of stock`).expect(200)).body.data as Json[]).map((r) => r.size)).toEqual([
      '',
      'L',
      'S',
    ]);
    await owner.delete(`/api/v1/ppe-receipts/${second.id}`).expect(204);
    const trashed = (await owner.get('/api/v1/ppe-ledger?filter[trashed]=only').expect(200)).body;
    expect(trashed.meta.total).toBe(1);
    expect(trashed.data[0]).toMatchObject({
      id: second.id,
      type: 'In',
      deleted_at: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/),
    });
    expect((await owner.get('/api/v1/ppe-ledger').expect(200)).body.meta.total).toBe(3);
    // owner only: a deleted receipt does not show for anyone else, whatever the filter says
    const reader = await makeViewer([w.gas, w.ic], 'reader@example.test');
    const readerPlain = (await reader.get('/api/v1/ppe-ledger').expect(200)).body;
    const readerOnly = (await reader.get('/api/v1/ppe-ledger?filter[trashed]=only').expect(200)).body;
    expect(readerOnly.meta.total).toBe(readerPlain.meta.total);
    expect((readerOnly.data as Json[]).some((r) => r.type === 'In' && r.id === second.id)).toBe(false);
  });

  it('empty sizes and negative balances keep their own stock card', async () => {
    await owner
      .post('/api/v1/ppe-receipts', receipt({ ppe_item_id: w.item.helmet, size: '' }))
      .expect(201)
      .expect((r) => expect(r.body.meta.balance).toBe(10));
    const empty = (await owner.get(`${stockUrl}?filter[ppe_item_id]=${w.item.helmet}&filter[size]=&filter[area_id]=${w.gas}`).expect(200))
      .body;
    expect(empty.meta.total).toBe(1);
    expect(empty.data[0]).toMatchObject({ size: '', balance: 10 });
    const r = await addStock(10);
    await owner.delete(`/api/v1/ppe-receipts/${r.id}`).expect(204);
    await out({ qty: 1, excess_reason: 'Counted by hand' }).expect(201);
    const row = (await owner.get(`${stockUrl}?filter[ppe_item_id]=${w.item.helmet}&filter[area_id]=${w.gas}&filter[size]=M`).expect(200))
      .body.data[0];
    expect(row).toMatchObject({ received: 0, issued: 1, balance: -1, status: 'Out of stock' });
    // deleting a receipt that is already issued is NOT refused (Laravel parity): the card goes negative
    const r2 = await addStock(3);
    await out({ qty: 2, confirm_duplicate: true }).expect(201);
    await owner.delete(`/api/v1/ppe-receipts/${r2.id}`).expect(204);
    expect(await balance()).toBe(-3);
  });

  // ================================================================ PpeDistributionTest

  it('an issue is final and only reason and note can change', async () => {
    await addStock(4);
    const created = (await out().expect(201)).body;
    expect(created.meta.balance).toBe(3);
    const id = created.data.id;
    expect(created.data).toMatchObject({
      qty: 1,
      size: 'M',
      reason: 'New',
      note: null,
      archived: false,
      worker: { id: w.worker.a, uid: 'VTS-A', name: 'Worker VTS-A' },
      item: { id: w.item.helmet, name: 'Helmet' },
    });
    expect(created.data.created_at).toMatch(/Z$/);
    const del = await owner.delete(`/api/v1/ppe-issues/${id}`).expect(422);
    expect(del.body.message).toBe(FINAL);
    for (const [field, value] of Object.entries({ qty: 2, worker_id: 1, ppe_item_id: 1, size: 'S', date: '2026-09-01', area_id: 1 })) {
      const res = await owner.put(`/api/v1/ppe-issues/${id}`, { reason: 'Lost', note: 'Correction', [field]: value }).expect(422);
      expect(res.body.errors.qty).toEqual([FINAL]);
    }
    await owner.put(`/api/v1/ppe-issues/${id}?qty=2`, { reason: 'Lost' }).expect(422);
    await owner.put(`/api/v1/ppe-issues/${id}`, { reason: 'Broken' }).expect(422);
    await owner.put(`/api/v1/ppe-issues/${id}`, { note: 'x' }).expect(422);
    const edited = (await owner.put(`/api/v1/ppe-issues/${id}`, { reason: 'Lost', note: 'Corrected reason' }).expect(200)).body.data;
    expect(edited).toMatchObject({ reason: 'Lost', note: 'Corrected reason', qty: 1 });
    const stored = await ctx.prisma.db.ppe_issues.findFirst({ where: { id: BigInt(id) } });
    expect([stored?.qty, stored?.note]).toEqual([1, 'Corrected reason']);
    expect(
      ((await owner.get(`/api/v1/activity-log?filter[subject_type]=ppe-issues&filter[subject_id]=${id}`).expect(200)).body as Json).meta
        .total,
    ).toBe(2);
    await owner.put('/api/v1/ppe-issues/999999', { reason: 'Lost' }).expect(404);
    await owner.delete('/api/v1/ppe-issues/999999').expect(404);
    expect(await balance()).toBe(3);
  });

  it('an Out above the balance needs a reason; the context shows balance, last Out and not-applicable', async () => {
    await addStock(4);
    const body = issue({ qty: 5 });
    const refused = await owner.post('/api/v1/ppe-issues', body).expect(422);
    expect(refused.body.errors.excess_reason).toEqual(['Quantity exceeds the available qty. Enter a reason.']);
    expect(await ctx.prisma.db.ppe_issues.count({})).toBe(0);
    const r = (
      await owner.post('/api/v1/ppe-issues', { ...body, note: ' kept ', excess_reason: 'Physical stock count verified' }).expect(201)
    ).body;
    expect(r.meta.balance).toBe(-1);
    expect(r.data.note).toBe('kept\nExceeds balance: Physical stock count verified');
    const ctxUrl = `/api/v1/ppe-issues/context?filter[worker_id]=${w.worker.a}&filter[ppe_item_id]=${w.item.helmet}`;
    const context = (await owner.get(`${ctxUrl}&filter[size]=M`).expect(200)).body.data;
    expect(context).toEqual({ balance: -1, can_issue: true, last: { date: '2026-10-21', size: 'M', qty: 5 }, not_applicable: null });
    expect((await owner.get(`${ctxUrl}&filter[size]=`).expect(200)).body.data.balance).toBe(0);
    await owner.get('/api/v1/ppe-issues/context').expect(422);
    expect((await owner.get(`/api/v1/ppe-issues/context?filter[worker_id]=${w.worker.a}`).expect(422)).body.message).toBe(
      'Choose a worker and PPE item.',
    );
    await owner.get(`/api/v1/ppe-issues/context?filter[worker_id]=999999&filter[ppe_item_id]=${w.item.helmet}`).expect(404);
    await owner.get(`/api/v1/ppe-issues/context?filter[worker_id]=${w.worker.a}&filter[ppe_item_id]=999999`).expect(404);
    const long = await owner
      .post('/api/v1/ppe-issues', issue({ qty: 50, note: 'n'.repeat(1990), excess_reason: 'e'.repeat(100) }))
      .expect(422);
    expect(long.body.errors.note).toEqual(['Notes and the excess-qty reason together must be at most 2,000 characters.']);
  });

  it('an Out validates worker, area, item, size, date and quantity', async () => {
    await addStock(50);
    const bad: [Json, string][] = [
      [{ reason: 'Lifetime replacement' }, 'reason'],
      [{ qty: 0 }, 'qty'],
      [{ qty: 1000001 }, 'qty'],
      [{ size: 'bad' }, 'size'],
      [{ size: 'a'.repeat(31) }, 'size'],
      [{ date: '2099-01-01' }, 'date'],
      [{ date: '2024-12-31' }, 'date'], // before the worker joined (2025-01-01)
      [{ area_id: w.ic }, 'area_id'],
      [{ ppe_item_id: w.item.retired, size: '' }, 'ppe_item_id'],
      [{ ppe_item_id: 999999 }, 'ppe_item_id'],
      [{ note: 'n'.repeat(2001) }, 'note'],
      [{ excess_reason: 'e'.repeat(1001) }, 'excess_reason'],
      [{ confirm_duplicate: 'maybe' }, 'confirm_duplicate'],
    ];
    for (const [patch, field] of bad) {
      const res = await out(patch);
      expect([JSON.stringify(patch), res.status, Object.keys(res.body.errors ?? {})]).toEqual([JSON.stringify(patch), 422, [field]]);
    }
    await out({ worker_id: 999999 }).expect(404);
    await out({ worker_id: w.worker.c }).expect(422); // resigned
    await out({ worker_id: w.worker.d, area_id: w.ic, excess_reason: 'Counted' }).expect(201); // the owner may issue in any area (the item has no stock there: needs a reason)
  });

  it('an identical Out within 30 seconds needs a confirmation', async () => {
    await addStock(20);
    await out().expect(201);
    const dup = await out().expect(409);
    expect(dup.body).toEqual({
      message: 'An identical PPE Out (same worker, item, size, qty and date) was recorded a moment ago. Confirm to record it again.',
      code: 'possible_duplicate',
    });
    await out({ confirm_duplicate: true }).expect(201);
    await out({ qty: 2 }).expect(201); // another quantity is not a duplicate
    clock.freeze('2026-10-21T03:00:31Z');
    await out().expect(201); // older than 30 seconds
    expect(await balance()).toBe(20 - 5);
  });

  it('an archived worker keeps the stock but blocks notes, new Outs, applicability and attachment writes', async () => {
    await addStock(10);
    const id = ((await out().expect(201)).body.data as Json).id;
    const issueUpload = (who: Browser) =>
      who
        .upload('/api/v1/attachments')
        .field('attachable_type', 'ppe-issues')
        .field('attachable_id', String(id))
        .attach('file', PDF, { filename: 'PPE.pdf', contentType: 'application/pdf' });
    await issueUpload(owner).expect(201);
    const before = (await owner.get(`${stockUrl}?filter[area_id]=${w.gas}`).expect(200)).body.summary.total_balance;
    await ctx.prisma.db.workers.modify(BigInt(w.worker.a), { status: 'Resigned', end_date: new Date('2026-10-21T00:00:00Z') });
    expect((await owner.get(`/api/v1/workers/${w.worker.a}/ppe-card`).expect(200)).body.data.archived).toBe(true);
    expect((await owner.put(`/api/v1/ppe-issues/${id}`, { reason: 'Lost', note: 'No' }).expect(422)).body.errors.worker_id).toEqual([
      "This worker's PPE card is archived and read-only.",
    ]);
    await out().expect(422);
    await owner.put(`/api/v1/workers/${w.worker.a}/ppe-not-applicable/${w.item.helmet}`, { reason: 'No' }).expect(422);
    await issueUpload(owner).expect(422);
    expect(((await owner.get(`/api/v1/ppe-issues/${id}`).expect(200)).body.data as Json).archived).toBe(true);
    expect((await owner.get(`${stockUrl}?filter[area_id]=${w.gas}`).expect(200)).body.summary.total_balance).toBe(before);
    expect(
      (await owner.get(`/api/v1/ppe-issues/context?filter[worker_id]=${w.worker.a}&filter[ppe_item_id]=${w.item.helmet}`).expect(200)).body
        .data.can_issue,
    ).toBe(false);
  });

  it('applicability has a reason and toggles without touching the issue history', async () => {
    await addStock(10);
    await out().expect(201);
    const url = `/api/v1/workers/${w.worker.a}/ppe-not-applicable/${w.item.helmet}`;
    await owner.put(url, { reason: '' }).expect(422);
    await owner.put(url, {}).expect(422);
    const first = (await owner.put(url, { reason: 'Different work assignment' }).expect(200)).body.data;
    expect(first).toMatchObject({ worker_id: w.worker.a, ppe_item_id: w.item.helmet, reason: 'Different work assignment' });
    const count = await ctx.prisma.db.ppe_issues.count({ where: { deleted_at: undefined } });
    await owner.delete(url).expect(204);
    await owner.delete(url).expect(204); // unmarking twice is fine
    const again = (await owner.put(url, { reason: 'Reconfirmed' }).expect(200)).body.data;
    expect(again.id).toBe(first.id);
    expect(await ctx.prisma.db.ppe_issues.count({ where: { deleted_at: undefined } })).toBe(count);
    expect(
      await ctx.prisma.db.ppe_not_applicable.count({
        where: { deleted_at: undefined, worker_id: BigInt(w.worker.a), ppe_item_id: BigInt(w.item.helmet) },
      }),
    ).toBe(1);
    const ctxBody = (
      await owner.get(`/api/v1/ppe-issues/context?filter[worker_id]=${w.worker.a}&filter[ppe_item_id]=${w.item.helmet}`).expect(200)
    ).body.data;
    expect(ctxBody.not_applicable).toBe('Reconfirmed');
    // a retired item that was never issued cannot be marked; an unknown one is a 404
    await owner.put(`/api/v1/workers/${w.worker.a}/ppe-not-applicable/${w.item.retired}`, { reason: 'x' }).expect(422);
    await owner.put(`/api/v1/workers/${w.worker.a}/ppe-not-applicable/999999`, { reason: 'x' }).expect(404);
    await owner.put(`/api/v1/workers/999999/ppe-not-applicable/${w.item.helmet}`, { reason: 'x' }).expect(404);
    const entries = (
      (await owner.get(`/api/v1/activity-log?filter[subject_type]=ppe-not-applicable&filter[subject_id]=${first.id}`).expect(200))
        .body as Json
    ).data as Json[];
    expect(entries.map((e) => e.event)).toEqual(expect.arrayContaining(['created', 'deleted']));
  });

  it('the full card has unlimited history, no lifetime and scoped counts', async () => {
    await addStock(20, { date: '2026-10-01' });
    for (let i = 0; i < 8; i++) await out({ confirm_duplicate: true }).expect(201);
    await out({ ppe_item_id: w.item.gloves, size: '', excess_reason: 'Counted' }).expect(201);
    await owner.put(`/api/v1/workers/${w.worker.a}/ppe-not-applicable/${w.item.gloves}`, { reason: 'Not needed' }).expect(200);
    const card = (await owner.get(`/api/v1/workers/${w.worker.a}/ppe-card`).expect(200)).body.data;
    expect(card.archived).toBe(false);
    expect(card.worker).toMatchObject({
      id: w.worker.a,
      uid: 'VTS-A',
      name: 'Worker VTS-A',
      status: 'Active',
      end_date: null,
      area: { id: w.gas },
      position: { id: w.position },
    });
    expect(card.worker).not.toHaveProperty('address');
    expect(card.worker).not.toHaveProperty('gender');
    const item = card.items.find((i: Json) => i.item.id === w.item.helmet);
    expect(item.history).toHaveLength(8);
    expect(item.count).toBe(8);
    expect(item.quantity).toBe(8);
    expect(item.last).toMatchObject({ date: '2026-10-21', size: 'M', qty: 1, reason: 'New' });
    expect(item).not.toHaveProperty('due');
    expect(item.item).not.toHaveProperty('lifetime_months');
    expect(item.category).toEqual({ id: w.category, name: 'Head protection' });
    expect(card.items.find((i: Json) => i.item.id === w.item.gloves).not_applicable).toMatchObject({ reason: 'Not needed' });
    expect(card.items.some((i: Json) => i.item.id === w.item.retired)).toBe(false);
    const list = (await owner.get(`/api/v1/ppe-distribution?filter[worker_id]=${w.worker.a}`).expect(200)).body;
    expect(list.data[0]).toMatchObject({
      distributions: 9,
      items_received: 2,
      quantity_received: 9,
      last_received: '2026-10-21',
      not_applicable: 1,
      archived: false,
    });
    expect(list).toHaveProperty('links');
    // default status filter is Active; the archive is reachable with status=all
    await ctx.prisma.db.workers.modify(BigInt(w.worker.c), { end_date: new Date('2026-06-30T00:00:00Z') });
    expect(((await owner.get('/api/v1/ppe-distribution').expect(200)).body.data as Json[]).map((r) => r.id)).toEqual([
      w.worker.a,
      w.worker.b,
      w.worker.d,
    ]);
    expect(((await owner.get('/api/v1/ppe-distribution?filter[status]=all').expect(200)).body.data as Json[]).length).toBe(4);
    expect(
      ((await owner.get('/api/v1/ppe-distribution?filter[status]=Resigned').expect(200)).body.data as Json[]).map((r) => r.id),
    ).toEqual([w.worker.c]);
    expect((await owner.get('/api/v1/ppe-distribution?filter[search]=VTS-B').expect(200)).body.meta.total).toBe(1);
    expect((await owner.get('/api/v1/ppe-distribution?filter[status]=bogus').expect(422)).body.errors).toHaveProperty(['filter.status']);
    await ctx.prisma.db.workers.trash(BigInt(w.worker.b));
    expect(
      ((await owner.get('/api/v1/ppe-distribution?filter[status]=all').expect(200)).body.data as Json[]).find((r) => r.id === w.worker.b),
    ).toMatchObject({ archived: true });
    await owner.get('/api/v1/workers/999999/ppe-card').expect(404);
  });

  it('a viewer sees only their areas and cannot write; the owner validates the Out form', async () => {
    await addStock(10);
    const id = ((await out().expect(201)).body.data as Json).id;
    const ic = await makeViewer([w.ic]);
    await ic.get(`/api/v1/workers/${w.worker.a}/ppe-card`).expect(404);
    await ic.get(`/api/v1/ppe-issues/${id}`).expect(404);
    await ic.get(`/api/v1/ppe-issues/context?filter[worker_id]=${w.worker.a}&filter[ppe_item_id]=${w.item.helmet}`).expect(404);
    expect((await ic.get(`/api/v1/ppe-distribution?filter[area_id]=${w.gas}`).expect(200)).body.meta.total).toBe(0);
    await ic.post('/api/v1/ppe-issues', issue()).expect(403);
    await ic.put(`/api/v1/ppe-issues/${id}`, { reason: 'Lost' }).expect(403);
    await ic.delete(`/api/v1/ppe-issues/${id}`).expect(403);
    await ic.put(`/api/v1/workers/${w.worker.a}/ppe-not-applicable/${w.item.helmet}`, { reason: 'No' }).expect(403);
    const gas = await makeViewer([w.gas], 'gas@example.test');
    expect(((await gas.get(`/api/v1/ppe-issues/${id}`).expect(200)).body.data as Json).id).toBe(id);
    expect(((await gas.get(`/api/v1/workers/${w.worker.a}/ppe-card`).expect(200)).body.data as Json).archived).toBe(false);
    expect((await gas.get('/api/v1/ppe-distribution').expect(200)).body.meta.total).toBe(2);
    await gas.get(`/api/v1/ppe-issues/context?filter[worker_id]=${w.worker.d}&filter[ppe_item_id]=${w.item.helmet}`).expect(404); // another area's worker
    await gas.get(`/api/v1/activity-log?filter[subject_type]=ppe-not-applicable&filter[subject_id]=1`).expect(404);
  });

  // ---- test_two_parallel_workers_cannot_both_issue_above_the_shared_balance_without_a_reason
  it('two parallel Outs cannot both issue above the shared balance without a reason (stock write lock)', async () => {
    await addStock(10);
    const a = newBrowser();
    const b = newBrowser();
    await a.login(OWNER_EMAIL, OWNER_PASSWORD);
    await b.login(OWNER_EMAIL, OWNER_PASSWORD);
    const results = await Promise.all([
      a.post('/api/v1/ppe-issues', issue({ qty: 8, worker_id: w.worker.a })),
      b.post('/api/v1/ppe-issues', issue({ qty: 8, worker_id: w.worker.b })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    const refused = results.find((r) => r.status === 422);
    expect(refused?.body.errors.excess_reason).toBeDefined();
    const sum = await ctx.prisma.db.ppe_issues.aggregate({ _sum: { qty: true }, where: { area_id: BigInt(w.gas) } });
    expect(sum._sum.qty).toBe(8);
    expect(await balance()).toBe(2);
  });

  it('parallel receipts, issues and a receipt delete keep the arithmetic exact', async () => {
    const first = await addStock(10);
    const browsers = await Promise.all(
      [0, 1, 2, 3].map(async () => {
        const b = newBrowser();
        await b.login(OWNER_EMAIL, OWNER_PASSWORD);
        return b;
      }),
    );
    await Promise.all([
      browsers[0].post('/api/v1/ppe-receipts', receipt({ qty: 5 })).expect(201),
      browsers[1].post('/api/v1/ppe-issues', issue({ qty: 3 })).expect(201),
      browsers[2].post('/api/v1/ppe-issues', issue({ qty: 2, worker_id: w.worker.b })).expect(201),
      browsers[3].put(`/api/v1/ppe-receipts/${first.id}`, receipt({ qty: 12 })).expect(200),
    ]);
    expect(await balance()).toBe(12 + 5 - 3 - 2);
  });

  it('viewers get 403 before 404, and PPE writes need their own permission', async () => {
    const gas = await makeViewer([w.gas]);
    await gas.post('/api/v1/ppe-receipts', receipt()).expect(403);
    await gas.post('/api/v1/ppe-inspections', { area_id: w.gas, period: '2026-08', date: '2026-08-01' }).expect(403);
    await gas.post('/api/v1/ppe-observations', {}).expect(403);
    await gas.get('/api/v1/ppe-stock').expect(200);
    await gas.get('/api/v1/ppe-ledger').expect(200);
    await gas.get('/api/v1/ppe-distribution').expect(200);
    const guest = new Browser(app);
    await guest.get('/api/v1/ppe-stock').expect(401);
    await guest.get('/api/v1/ppe-issues/context').expect(401);
  });
});
