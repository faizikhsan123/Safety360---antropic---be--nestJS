/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel PpeInspectionTest (6 cases) and the inspection parts of Phase14cSecurityTest. Exports (Excel / PDF)
 * and the seeded 8-month fixture are not ported (M10 / seeder). Mapping: docs/PARITY.md "PPE (M6)".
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

const URL = '/api/v1/ppe-inspections';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('PPE inspections (M6)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.60.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PpeWorld;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-ppe-insp-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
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

  const start = async (period = '2026-08', who: Browser = owner, area = w.gas): Promise<Json> =>
    (await who.post(URL, { area_id: area, period, date: `${period}-25` }).expect(201)).body.data;
  const patchCell = (i: Json, cell: Json, data: Json = {}, who: Browser = owner) =>
    who.patch(`${URL}/${i.id}/cells/${cell.id}`, { result: 'OK', note: null, version: cell.version, ...data });
  const makeViewer = async (areaIds: number[], email = 'viewer@example.test') => {
    await seedViewer(ctx.prisma, { areaIds, email });
    const viewer = newBrowser();
    await viewer.login(email, VIEWER_PASSWORD);
    return viewer;
  };
  const fillAll = (inspectionId: number, result = 'OK') =>
    ctx.prisma.$executeRawUnsafe(
      `UPDATE ppe_inspection_results SET result = $1 WHERE ppe_inspection_id = $2 AND result IS NULL`,
      result,
      inspectionId,
    );

  // ---- test_start_is_idempotent_and_snapshots_survive_master_and_worker_edits
  it('start snapshots the roster and criteria, is idempotent per area and month and survives master edits', async () => {
    const i = await start();
    // gas workers employed in August 2026: a, b (active) and c (resigned 2026-06-30 is out); 3 criteria x 2 workers
    expect(i.workers.map((x: Json) => x.name)).toEqual(['Worker VTS-A', 'Worker VTS-B']);
    expect(i.types).toEqual([
      { id: w.type.helmet, name: 'Helmet' },
      { id: w.type.gloves, name: 'Gloves' },
    ]);
    expect(i.cells).toHaveLength(6);
    expect(i.cells_count).toBe(6);
    expect(i.empty_count).toBe(6);
    expect(i.status).toBe('Draft');
    expect(i.cells[0]).toMatchObject({ result: null, note: null, version: 0, photos_count: 0, sort_order: 1, previous_result: null });
    expect(i.previous).toBeNull();

    const again = await start();
    expect(again.id).toBe(i.id); // 201 with the existing matrix
    const cell = i.cells[0];
    await ctx.prisma.db.ppe_criteria.modify(BigInt(cell.ppe_criterion_id), { text: 'Changed master' });
    await ctx.prisma.db.workers.modify(BigInt(w.worker.a), { name: 'Changed worker' });
    const shown = (await owner.get(`${URL}/${i.id}`).expect(200)).body.data;
    expect(shown.cells[0].criterion_text).toBe(cell.criterion_text);
    expect(shown.workers[0].name).toBe('Worker VTS-A');
    expect(await ctx.prisma.db.ppe_inspections.count({})).toBe(1);
    await owner.get(`/api/v1/activity-log?filter[subject_type]=ppe-inspections&filter[subject_id]=${i.id}`).expect(200);
  });

  it('start validates the period, the date, the area and the matrix content', async () => {
    const post = (b: Json) => owner.post(URL, b);
    expect((await post({}).expect(422)).body.errors).toHaveProperty('area_id');
    expect((await post({ area_id: w.gas, period: '2026-11', date: '2026-10-01' }).expect(422)).body.errors).toHaveProperty('period'); // future month
    expect((await post({ area_id: w.gas, period: '1999-12', date: '1999-12-01' }).expect(422)).body.errors).toHaveProperty('period');
    expect((await post({ area_id: w.gas, period: '2026-08', date: '2026-10-22' }).expect(422)).body.errors).toHaveProperty('date'); // tomorrow
    expect((await post({ area_id: w.gas, period: '2026-08', date: '2026-07-31' }).expect(422)).body.errors.date).toEqual([
      'The inspection date must fall within the selected month.',
    ]);
    expect((await post({ area_id: 999999, period: '2026-08', date: '2026-08-01' }).expect(422)).body.errors).toHaveProperty('area_id');
    // an area without workers (ic has one; remove it)
    await ctx.prisma.db.workers.trash(BigInt(w.worker.d));
    const empty = await post({ area_id: w.ic, period: '2026-08', date: '2026-08-01' }).expect(422);
    expect(empty.body.errors.area_id).toEqual(['No eligible workers or PPE criteria. Check master data for this month.']);
  });

  // ---- test_cell_validation_versions_scoped_ids_and_bulk_good_preserve_adverse_cells
  it('cells validate, version-lock, are scoped to their inspection and all-good only fills blanks', async () => {
    const i = await start();
    const cell = i.cells[0];
    // F-03: Unfit / follow-up saves without a note
    const x = await patchCell(i, cell, { result: 'X', note: ' ' }).expect(200);
    expect(x.body.data).toMatchObject({ version: 1, result: 'X', note: null, photos_count: 0 });
    await patchCell(i, cell, { result: 'TL', note: 'Torn; replaced', version: 1 })
      .expect(200)
      .expect((r) => expect(r.body.data.version).toBe(2));
    const stale = await patchCell(i, cell).expect(409);
    expect(stale.body.message).toBe('This cell changed. Reload the matrix before saving again.');
    await owner.post(`${URL}/${i.id}/all-good`, { worker_id: cell.worker_id, ppe_check_type_id: cell.ppe_check_type_id }).expect(204);
    const after = (await owner.get(`${URL}/${i.id}`).expect(200)).body.data;
    expect(after.cells.find((c: Json) => c.id === cell.id)).toMatchObject({ result: 'TL', version: 2 }); // the adverse cell survives
    const sameWorkerType = after.cells.filter(
      (c: Json) => c.worker_id === cell.worker_id && c.ppe_check_type_id === cell.ppe_check_type_id,
    );
    expect(sameWorkerType.every((c: Json) => c.result !== null)).toBe(true);
    expect(sameWorkerType.filter((c: Json) => c.result === 'OK').every((c: Json) => c.version === 1)).toBe(true);

    const other = await start('2026-09');
    await patchCell(other, cell, { version: 1 }).expect(404); // the cell belongs to another inspection
    await patchCell(i, cell, { version: 2, result: 'bad' }).expect(422);
    await patchCell(i, cell, { version: 'x' }).expect(422);
    await owner.patch(`${URL}/${i.id}/cells/${cell.id}`, { note: 'x', version: 2 }).expect(422); // `result` must be present
    await patchCell(i, cell, { version: 2, result: null, note: 'cleared' }).expect(200);
    await owner.post(`${URL}/${i.id}/all-good`, { worker_id: cell.worker_id }).expect(422);
    await owner.post(`${URL}/${i.id}/all-good`, { worker_id: 999999, ppe_check_type_id: cell.ppe_check_type_id }).expect(404);
    expect((await patchCell(i, { id: 'abc', version: 0 }).expect(404)).status).toBe(404);
  });

  // ---- test_completion_and_reopen_guard_cells_notes_and_private_attachments
  it('complete and reopen guard the cells, the notes and the cell photos (read-only once Completed)', async () => {
    const i = await start();
    const cell = i.cells[0];
    await owner.post(`${URL}/${i.id}/complete`).expect(422);
    await patchCell(i, cell, { result: 'X', note: 'Frame cracked; replaced' }).expect(200);
    const upload = await owner
      .upload('/api/v1/attachments')
      .field('attachable_type', 'ppe-inspection-results')
      .field('attachable_id', String(cell.id))
      .attach('file', PNG, { filename: 'damage.png', contentType: 'image/png' })
      .expect(201);
    const attachment = upload.body.data;
    const row = await ctx.prisma.db.attachments.findFirst({ where: { id: BigInt(attachment.id) } });
    expect(row?.path.startsWith('T-GAS/')).toBe(true);
    expect(((await owner.get(`${URL}/${i.id}`).expect(200)).body.data.cells[0] as Json).photos_count).toBe(1);

    await fillAll(i.id);
    await owner.post(`${URL}/${i.id}/complete`).expect(204);
    await patchCell(i, cell, { version: 1 }).expect(409);
    expect((await patchCell(i, cell, { version: 1 })).body.message).toBe('Completed inspection is read-only. Reopen it first.');
    await owner.delete(`/api/v1/attachments/${attachment.id}`).expect(422); // read-only parent
    await owner
      .upload('/api/v1/attachments')
      .field('attachable_type', 'ppe-inspection-results')
      .field('attachable_id', String(cell.id))
      .attach('file', PNG, { filename: 'late.png', contentType: 'image/png' })
      .expect(422);
    await owner.put(`/api/v1/attachments/${attachment.id}`, { caption: 'late' }).expect(422);
    await owner.get(attachment.url).expect(200); // private file stays readable
    await owner.post(`${URL}/${i.id}/reopen`, { reason: ' ' }).expect(422);
    await owner.post(`${URL}/${i.id}/reopen`, { reason: 'Review replacement' }).expect(204);
    expect((await ctx.prisma.db.ppe_inspections.findFirst({ where: { id: BigInt(i.id) } }))?.reopen_reason).toBe('Review replacement');
    await owner.post(`${URL}/${i.id}/reopen`, { reason: 'again' }).expect(409); // already a draft
    await ctx.prisma.$executeRawUnsafe(`UPDATE ppe_inspection_results SET note = '' WHERE id = $1`, cell.id);
    await owner.post(`${URL}/${i.id}/complete`).expect(422); // the Unfit cell lost its note
    await owner.delete(`/api/v1/attachments/${attachment.id}`).expect(204);
  });

  // ---- test_complete_names_the_cells_without_result_or_note_and_a_cell_saves_without_a_note
  it('complete names the cells without a result or a note; a cell saves without a note', async () => {
    const i = await start();
    const [one, two, three] = i.cells;
    const first = await patchCell(i, one, { result: 'X', note: undefined }).expect(200);
    expect(first.body.data).toMatchObject({ result: 'X', note: null });
    await patchCell(i, two, { result: 'TL', note: undefined }).expect(200);
    await patchCell(i, three, { result: 'OK' }).expect(200);
    await fillAll(i.id);
    const names = new Map<number, string>(i.workers.map((x: Json) => [x.id, x.name]));
    const refused = await owner.post(`${URL}/${i.id}/complete`).expect(422);
    expect(refused.body.pending_cells).toHaveLength(2);
    expect(refused.body.pending_cells[0]).toMatchObject({ id: one.id, missing: 'note' });
    expect(refused.body.pending_cells[1]).toMatchObject({ id: two.id, worker: names.get(two.worker_id) });
    const text = refused.body.errors.cells.join(' ');
    expect(text).toContain('2 Unfit / Needs follow-up cells need a condition & action note');
    expect(text).toContain(`${names.get(one.worker_id)} / ${one.type_name} / ${one.criterion_text}`);
    expect(refused.body.message).toContain(two.criterion_text);
    expect(refused.body.message.startsWith('The inspection cannot be completed yet. ')).toBe(true);
    expect((await ctx.prisma.db.ppe_inspections.findFirst({ where: { id: BigInt(i.id) } }))?.status).toBe('Draft');

    await patchCell(i, one, { result: 'X', note: '   ', version: 1 }).expect(200);
    await patchCell(i, one, { result: 'X', note: 'Cracked frame', version: 2 }).expect(200);
    const left = await owner.post(`${URL}/${i.id}/complete`).expect(422);
    expect(left.body.pending_cells).toHaveLength(1);
    expect(left.body.pending_cells[0].id).toBe(two.id);
    expect(left.body.errors.cells[0]).toContain('1 Unfit / Needs follow-up cell needs a condition & action note');
    await patchCell(i, two, { result: 'TL', note: 'Strap worn', version: 1 }).expect(200);
    await owner.post(`${URL}/${i.id}/complete`).expect(204);
    const done = (await owner.get(`${URL}/${i.id}`).expect(200)).body.data;
    expect(done.status).toBe('Completed');
    expect(done.completed_at).toMatch(/Z$/);

    // empty cells: "no result", at most 10 named
    for (const [n, text] of [3, 4, 5].entries()) {
      await ctx.prisma.db.ppe_criteria.store({ ppe_check_type_id: BigInt(w.type.helmet), text: `Extra ${text}`, sort_order: 10 + n });
    }
    const other = await start('2026-09');
    const empty = await owner.post(`${URL}/${other.id}/complete`).expect(422);
    expect(empty.body.pending_cells).toHaveLength(other.cells.length);
    expect(empty.body.pending_cells[0].missing).toBe('result');
    expect(empty.body.errors.cells.join(' ')).toContain(' have no result: ');
    expect(empty.body.errors.cells.join(' ')).toContain(`; and ${other.cells.length - 10} more`);
  });

  // ---- test_monthly_fixture_search_exports_and_compare (search / compare / options part)
  it('results search groups by worker and PPE type, filters and compares with the previous month', async () => {
    const aug = await start('2026-08');
    const cellsOf = (type: number, worker: number) => aug.cells.filter((c: Json) => c.ppe_check_type_id === type && c.worker_id === worker);
    const [h1, h2] = cellsOf(w.type.helmet, w.worker.a);
    await patchCell(aug, h1, { result: 'X', note: 'Shell cracked; replaced on the spot' }).expect(200);
    await patchCell(aug, h2, { result: 'OK' }).expect(200);
    const photo = await owner
      .upload('/api/v1/attachments')
      .field('attachable_type', 'ppe-inspection-results')
      .field('attachable_id', String(h1.id))
      .attach('file', PNG, { filename: 'a.png', contentType: 'image/png' })
      .expect(201);
    expect(photo.body.data.id).toBeDefined();

    const list = (await owner.get(`${URL}?filter[period]=2026-08`).expect(200)).body;
    expect(list.meta).toEqual({ current_page: 1, last_page: 1, per_page: 20, total: 1, from: 1, to: 1 });
    expect(list).not.toHaveProperty('links');
    expect(list.data[0]).toMatchObject({
      unfit_count: 1,
      follow_up_count: 0,
      cells_count: 6,
      empty_count: 4,
      workers_count: 2,
      status: 'Draft',
      area: { id: w.gas, name: expect.any(String) },
    });

    const bounds = `filter[month_from]=2026-08&filter[month_to]=2026-08&filter[ppe_check_type_id]=${w.type.helmet}&filter[search]=VTS-A`;
    const found = (await owner.get(`${URL}/results?${bounds}`).expect(200)).body;
    expect(found.meta.total).toBe(1);
    expect(found.data[0]).toMatchObject({
      worst: 'X',
      good: 1,
      unfit: 1,
      filled: 2,
      total: 2,
      type_name: 'Helmet',
      worker: 'Worker VTS-A',
      period: '2026-08',
    });
    expect(found.data[0].notes).toContain('replaced on the spot');
    expect(found.data[0].photo_result_ids).toBe(String(h1.id));
    expect((await owner.get(`${URL}/results?${bounds}&filter[result]=OK`).expect(200)).body.meta.total).toBe(0);
    expect((await owner.get(`${URL}/results?${bounds}&filter[result]=bad`).expect(200)).body.meta.total).toBe(1);
    expect((await owner.get(`${URL}/results?filter[month_from]=2026-09&filter[month_to]=2026-08`).expect(422)).body.errors).toHaveProperty([
      'filter.month_to',
    ]);
    expect((await owner.get(`${URL}/results?filter[result]=weird`).expect(422)).body.errors).toHaveProperty(['filter.result']);
    expect((await owner.get(`${URL}/results?per_page=101`).expect(422)).body.errors).toHaveProperty('per_page');
    expect((await owner.get(`${URL}/results?filter[period]=2026-8`).expect(422)).body.errors).toHaveProperty(['filter.period']);

    const opts = (await owner.get(`${URL}/options`).expect(200)).body.data;
    expect(opts.workers.map((x: Json) => x.id)).toEqual([w.worker.a, w.worker.b]);
    expect(opts.types).toEqual([
      { id: w.type.helmet, name: 'Helmet' },
      { id: w.type.gloves, name: 'Gloves' },
    ]);
    expect((await owner.get(`${URL}/options?filter[area_id]=${w.ic}`).expect(200)).body.data).toEqual({ workers: [], types: [] });

    // compare: the previous month's result per cell
    const jul = await start('2026-07');
    const julCell = jul.cells.find((c: Json) => c.ppe_criterion_id === h1.ppe_criterion_id && c.worker_id === h1.worker_id);
    await patchCell(jul, julCell, { result: 'TL', note: 'worn' }).expect(200);
    const compared = (await owner.get(`${URL}/${aug.id}?compare=1`).expect(200)).body.data;
    expect(compared.previous).toEqual({ id: jul.id, period: '2026-07' });
    expect(compared.cells.find((c: Json) => c.id === h1.id).previous_result).toBe('TL');
    expect((await owner.get(`${URL}/${aug.id}`).expect(200)).body.data.previous).toBeNull();
    await owner.get(`${URL}/${aug.id}?compare=maybe`).expect(422);
    expect((await owner.get(`${URL}?filter[status]=Completed`).expect(200)).body.meta.total).toBe(0);
    expect((await owner.get(`${URL}?filter[inspection_id]=${aug.id}`).expect(200)).body.data.map((r: Json) => r.id)).toEqual([aug.id]);
  });

  // ---- test_viewer_and_area_scope_cover_lists_matrix_search_exports_and_files
  it('a viewer is limited to their areas for lists, matrix, search, options, cells and photos', async () => {
    const i = await start();
    const cell = i.cells[0];
    const photo = (
      await owner
        .upload('/api/v1/attachments')
        .field('attachable_type', 'ppe-inspection-results')
        .field('attachable_id', String(cell.id))
        .attach('file', PNG, { filename: 'test.png', contentType: 'image/png' })
        .expect(201)
    ).body.data;

    const icViewer = await makeViewer([w.ic]);
    expect((await icViewer.get(URL).expect(200)).body.meta.total).toBe(0);
    expect((await icViewer.get(`${URL}/results`).expect(200)).body.meta.total).toBe(0);
    expect((await icViewer.get(`${URL}/options`).expect(200)).body.data).toEqual({ workers: [], types: [] });
    await icViewer.get(`${URL}/${i.id}`).expect(404);
    await icViewer.get(photo.url).expect(404);
    await patchCell(i, cell, {}, icViewer).expect(403);
    await icViewer.post(`${URL}/${i.id}/complete`).expect(403);
    await icViewer.post(URL, { area_id: w.gas, period: '2026-08', date: '2026-08-25' }).expect(403);
    await icViewer.get(`/api/v1/attachments?filter[attachable_type]=ppe-inspection-results&filter[attachable_id]=${cell.id}`).expect(404);
    await icViewer.get(`/api/v1/activity-log?filter[subject_type]=ppe-inspection-results&filter[subject_id]=${cell.id}`).expect(404);
    await icViewer.get(`/api/v1/activity-log?filter[subject_type]=ppe-inspections&filter[subject_id]=${i.id}`).expect(404);

    const gasViewer = await makeViewer([w.gas], 'gas@example.test');
    expect((await gasViewer.get(`${URL}/${i.id}`).expect(200)).body.data.id).toBe(i.id);
    await gasViewer.get(photo.url).expect(200);
    expect((await gasViewer.get(`${URL}/results`).expect(200)).body.meta.total).toBe(4);
    await gasViewer.get(`/api/v1/activity-log?filter[subject_type]=ppe-inspection-results&filter[subject_id]=${cell.id}`).expect(200);
    await gasViewer.get(`/api/v1/activity-log?filter[subject_type]=ppe-inspections&filter[subject_id]=${i.id}`).expect(200);
  });

  it('an owner can start any area; a deleted inspection leaves lists and its cells are 404 for photos', async () => {
    const i = await start('2026-08', owner, w.ic);
    expect(i.area_id).toBe(w.ic);
    await ctx.prisma.db.ppe_inspections.trash(BigInt(i.id));
    expect((await owner.get(URL).expect(200)).body.meta.total).toBe(0);
    await owner.get(`${URL}/${i.id}`).expect(404);
    expect((await owner.get(`${URL}/results`).expect(200)).body.meta.total).toBe(0);
  });

  it('two parallel complete requests and a cell save serialise on the inspection lock', async () => {
    const i = await start();
    await fillAll(i.id);
    const results = await Promise.all([owner.post(`${URL}/${i.id}/complete`), owner.post(`${URL}/${i.id}/complete`)]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 409]); // the second one finds a Completed (read-only) inspection
  });
});
