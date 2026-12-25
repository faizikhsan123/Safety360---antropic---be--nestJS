/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel ToolInspectionTest (10 of 11 cases: start, template list / swap, viewer swap, header + rows +
 * mark-all, submit / lock / reopen, board + history, viewer scope, audit; exports are M10). Mapping: docs/PARITY.md "Tools and shared equipment (M7)".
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

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Tool inspections (M7)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.73.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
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

  const makeViewer = async (areaIds: number[]) => {
    await seedViewer(ctx.prisma, { areaIds });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    return viewer;
  };
  const start = (workerId = w.worker.a, period = '2026-10', extra: Json = {}, who: Browser = owner) =>
    who.post('/api/v1/tool-inspections', { worker_id: workerId, period, ...extra });
  const rowsOf = (res: { body: Json }): Json[] => res.body.data.rows;
  const fillAll = async (id: number, rows: Json[]) => {
    for (const r of rows) await owner.put(`/api/v1/tool-inspections/${id}/rows/${r.id}`, { result: 'available' }).expect(200);
  };

  // ================================================================ start

  it('start is idempotent, copies the template items into rows and validates the worker, template and period', async () => {
    const first = await start().expect(200);
    expect(first.body.data).toMatchObject({
      worker: { uid: 'VTS-A' },
      template: { name: 'Standard personal kit' },
      area: { id: w.gas },
      period: '2026-10',
      period_label: 'Oct 2026',
      status: 'draft',
      status_label: 'Draft',
      inspected_on: null,
      inspected_by: null,
      submitted_at: null,
      counts: { available: 0, not_available: 0, broken: 0, total: 3, not_checked: 3 },
    });
    expect(rowsOf(first).map((r) => [r.item_name, r.quantity, r.result, r.result_label])).toEqual([
      ['Gloves', 1, null, 'Not checked'],
      ['Harness', 1, null, 'Not checked'],
      ['Torch', 2, null, 'Not checked'],
    ]);
    expect(Object.keys(rowsOf(first)[0])).toEqual([
      'id',
      'tool_template_item_id',
      'item_name',
      'quantity',
      'result',
      'result_label',
      'remarks',
      'follow_up',
    ]);
    const again = await owner.post('/api/v1/tool-inspections/start', { worker_id: w.worker.a, period: '2026-10' }).expect(200);
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(rowsOf(again)).toHaveLength(3);
    await owner
      .get(`/api/v1/tool-inspections/${first.body.data.id}`)
      .expect(200)
      .expect((r) => expect(r.body.data.rows).toHaveLength(3));

    await start(w.worker.c)
      .expect(422)
      .expect((r) => expect(r.body.errors.worker_id).toEqual(['This worker is not Active. Only Active workers are inspected.']));
    await start(99999)
      .expect(422)
      .expect((r) => expect(r.body.errors).toHaveProperty('worker_id'));
    await start(w.worker.b, '2026-11')
      .expect(422)
      .expect((r) => expect(r.body.errors.period).toEqual(['The period cannot be in the future.']));
    await start(w.worker.b, '1999-12')
      .expect(422)
      .expect((r) => expect(r.body.errors.period).toEqual(['The period must look like 2026-08.', 'The period cannot be before 2000-01.']));
    await start(w.worker.b, '2026-1')
      .expect(422)
      .expect((r) => expect(r.body.errors.period).toEqual(['The period must look like 2026-08.']));
    await start(w.worker.b, '2026-09', { tool_template_id: 99999 })
      .expect(422)
      .expect((r) => expect(r.body.errors).toHaveProperty('tool_template_id'));
    await ctx.prisma.$executeRawUnsafe(`UPDATE tool_templates SET name = 'Renamed' WHERE id = ${w.template}`);
    await start(w.worker.b, '2026-09')
      .expect(422)
      .expect((r) =>
        expect(r.body.errors.tool_template_id).toEqual(['The template "Standard personal kit" does not exist. Choose a template.']),
      );
    await start(w.worker.b, '2026-09', { template_id: w.template }).expect(200); // the alias of tool_template_id
    const empty = (await owner.post('/api/v1/tool-templates', { name: 'Tmp', items: [{ name: 'x', quantity: 1 }] }).expect(201)).body.data
      .id;
    await ctx.prisma.$executeRawUnsafe(`UPDATE tool_template_items SET deleted_at = now() WHERE tool_template_id = ${empty}`);
    await start(w.worker.b, '2026-08', { tool_template_id: empty })
      .expect(422)
      .expect((r) => expect(r.body.errors.tool_template_id).toEqual(['This template has no tools.']));
    await start(w.worker.d, '2026-10', { tool_template_id: w.template }).expect(200); // another area: the owner may start anywhere
  });

  it('a template is swapped only on an untouched draft; a viewer cannot start or swap at all', async () => {
    const other = (
      await owner
        .post('/api/v1/tool-templates', {
          name: 'Welder kit',
          items: [
            { name: 'Helmet', quantity: 1 },
            { name: 'Apron', quantity: 1 },
          ],
        })
        .expect(201)
    ).body.data.id;
    const first = await start().expect(200);
    const id = first.body.data.id;
    const swapped = await start(w.worker.a, '2026-10', { tool_template_id: other }).expect(200);
    expect(swapped.body.data.id).toBe(id);
    expect(swapped.body.data.template.name).toBe('Welder kit');
    expect(rowsOf(swapped).map((r) => r.item_name)).toEqual(['Helmet', 'Apron']);
    await owner.put(`/api/v1/tool-inspections/${id}/rows/${rowsOf(swapped)[0].id}`, { result: 'available' }).expect(200);
    const kept = await start(w.worker.a, '2026-10', { tool_template_id: w.template }).expect(200);
    expect(kept.body.data.template.name).toBe('Welder kit'); // touched: unchanged
    const viewer = await makeViewer([w.gas]);
    await start(w.worker.a, '2026-10', { tool_template_id: w.template }, viewer).expect(403);
    await start(w.worker.b, '2026-10', {}, viewer).expect(403);
  });

  // ================================================================ header, rows, mark all

  it('header and row rules, mark-all-available fills only the blank rows, a submitted inspection is locked (409)', async () => {
    const created = await start().expect(200);
    const id = created.body.data.id;
    const rows = rowsOf(created);
    const url = `/api/v1/tool-inspections/${id}`;

    await owner
      .put(url, { inspected_on: '2026-09-30' })
      .expect(422)
      .expect((r) => expect(r.body.errors.inspected_on).toEqual(['The date must lie in Oct 2026.']));
    await owner
      .put(url, { inspected_on: '2026-10-22' })
      .expect(422)
      .expect((r) => expect(r.body.errors.inspected_on).toEqual(['The inspection date cannot be in the future.']));
    await owner.put(url, { inspected_on: 'nope' }).expect(422);
    await owner
      .put(url, { inspected_by_worker_id: w.worker.d })
      .expect(422)
      .expect((r) => expect(r.body.errors.inspected_by_worker_id).toEqual(['Choose an Active worker of this area.']));
    await owner.put(url, { inspected_by_worker_id: w.worker.c }).expect(422);
    await owner.put(url, { note: 'x'.repeat(501) }).expect(422);
    const header = await owner
      .put(url, { inspected_on: '2026-10-20', inspected_by_worker_id: w.worker.b, note: 'ok', name: 'ignored' })
      .expect(200);
    expect(header.body.data).toMatchObject({
      inspected_on: '2026-10-20',
      inspected_by: { id: w.worker.b, name: 'Worker VTS-B' },
      note: 'ok',
    });
    await owner
      .put(url, { note: null })
      .expect(200)
      .expect((r) => expect(r.body.data).toMatchObject({ note: null, inspected_on: '2026-10-20' })); // only the sent fields change

    await owner.put(`${url}/rows/${rows[0].id}`, {}).expect(422); // result must be present
    await owner.put(`${url}/rows/${rows[0].id}`, { result: 'good' }).expect(422);
    await owner.put(`${url}/rows/99999`, { result: 'broken' }).expect(404);
    const saved = await owner.put(`${url}/rows/${rows[0].id}`, { result: 'broken', remarks: 'cracked', follow_up: 'replace' }).expect(200);
    expect(saved.body.data).toMatchObject({
      id: rows[0].id,
      result: 'broken',
      result_label: 'Broken',
      remarks: 'cracked',
      follow_up: 'replace',
    });
    expect(saved.body.meta.counts).toEqual({ available: 0, not_available: 0, broken: 1, total: 3, not_checked: 2 });
    const all = await owner.post(`${url}/mark-all-available`).expect(200);
    expect(rowsOf(all).map((r) => r.result)).toEqual(['broken', 'available', 'available']);
    await owner
      .put(`${url}/rows/${rows[0].id}`, { result: null })
      .expect(200)
      .expect((r) => expect(r.body.data.result_label).toBe('Not checked'));
    await owner.put(`${url}/rows/${rows[0].id}`, { result: 'available' }).expect(200);

    await owner.post(`${url}/submit`).expect(200);
    await owner
      .put(url, { note: 'late' })
      .expect(409)
      .expect((r) => expect(r.body.message).toBe('This inspection was already submitted. Reopen it to change it.'));
    await owner.put(`${url}/rows/${rows[0].id}`, { result: 'broken', remarks: 'x' }).expect(409);
    await owner.post(`${url}/mark-all-available`).expect(409);
  });

  // ================================================================ submit, reopen

  it('submit names everything that is missing, then locks with counts and a snapshot, and reopen clears them', async () => {
    const created = await start().expect(200);
    const id = created.body.data.id;
    const rows = rowsOf(created);
    const url = `/api/v1/tool-inspections/${id}`;

    const refused = await owner.post(`${url}/submit`).expect(422);
    expect(refused.body.message).toBe(
      'The inspection cannot be submitted yet. The inspection date is required. Choose who inspected the tools. 3 tools have no condition: Gloves; Harness; Torch.',
    );
    expect(Object.keys(refused.body.errors)).toEqual(['inspected_on', 'inspected_by_worker_id', 'rows']);
    expect(refused.body.pending_rows).toEqual(rows.map((r) => ({ id: r.id, item_name: r.item_name, missing: 'result' })));

    await owner.put(url, { inspected_on: '2026-10-20', inspected_by_worker_id: w.worker.b }).expect(200);
    await owner.put(`${url}/rows/${rows[0].id}`, { result: 'not_available' }).expect(200);
    await owner.put(`${url}/rows/${rows[1].id}`, { result: 'broken', remarks: 'cracked' }).expect(200);
    const second = await owner.post(`${url}/submit`).expect(422);
    expect(second.body.errors.rows).toEqual([
      '1 tool has no condition: Torch.',
      '1 tool has no remarks (needed for Not available and Broken): Gloves.',
    ]);
    expect(second.body.pending_rows.map((p: Json) => [p.item_name, p.missing])).toEqual([
      ['Torch', 'result'],
      ['Gloves', 'remarks'],
    ]);
    await owner.put(`${url}/rows/${rows[0].id}`, { result: 'not_available', remarks: 'lost' }).expect(200);
    await owner.put(`${url}/rows/${rows[2].id}`, { result: 'available' }).expect(200);

    const done = await owner.post(`${url}/submit`).expect(200);
    expect(done.body.data).toMatchObject({
      status: 'submitted',
      status_label: 'Submitted',
      counts: { available: 1, not_available: 1, broken: 1, total: 3, not_checked: 0 },
      submitted_by: { name: expect.any(String) },
    });
    expect(done.body.data.submitted_at).not.toBeNull();
    const stored = await ctx.prisma.tool_inspections.findFirst({ where: { id: BigInt(id) } });
    expect((stored?.snapshot as Json[]).map((s) => s.result)).toEqual(['not_available', 'broken', 'available']);
    const again = await owner.post(`${url}/submit`).expect(200); // idempotent: returned unchanged
    expect(again.body.data.submitted_at).toBe(done.body.data.submitted_at);
    // the submitted detail comes from the snapshot, whatever happens to the live rows
    await ctx.prisma.$executeRawUnsafe(`UPDATE tool_inspection_rows SET item_name = 'Changed' WHERE tool_inspection_id = ${id}`);
    expect(rowsOf(await owner.get(url).expect(200)).map((r) => r.item_name)).toEqual(['Gloves', 'Harness', 'Torch']);

    await owner.post(`${url}/reopen`, { reason: 'abc' }).expect(422);
    await owner.post(`${url}/reopen`, {}).expect(422);
    const reopened = await owner.post(`${url}/reopen`, { reason: 'Wrong result entered' }).expect(200);
    expect(reopened.body.data).toMatchObject({
      status: 'draft',
      submitted_at: null,
      submitted_by: null,
      reopen_reason: 'Wrong result entered',
    });
    expect(reopened.body.data.reopened_at).not.toBeNull();
    expect(reopened.body.data.counts.not_checked).toBe(0);
    const reopenedRow = await ctx.prisma.tool_inspections.findFirst({ where: { id: BigInt(id) } });
    expect([reopenedRow?.counts, reopenedRow?.snapshot]).toEqual([null, null]);
    await owner
      .post(`${url}/reopen`, { reason: 'Second time round' })
      .expect(409)
      .expect((r) => expect(r.body.message).toBe('Only a submitted inspection can be reopened.'));
  });

  it('submit refuses an empty inspection and a double submit in parallel records one snapshot', async () => {
    const created = await start().expect(200);
    const id = created.body.data.id;
    await owner.put(`/api/v1/tool-inspections/${id}`, { inspected_on: '2026-10-20', inspected_by_worker_id: w.worker.b }).expect(200);
    await fillAll(id, rowsOf(created));
    const [a, b] = await Promise.all([
      owner.post(`/api/v1/tool-inspections/${id}/submit`),
      owner.post(`/api/v1/tool-inspections/${id}/submit`),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.data.submitted_at).toBe(b.body.data.submitted_at);
    const empty = await start(w.worker.b).expect(200);
    await ctx.prisma.$executeRawUnsafe(
      `UPDATE tool_inspection_rows SET deleted_at = now() WHERE tool_inspection_id = ${empty.body.data.id}`,
    );
    await owner
      .put(`/api/v1/tool-inspections/${empty.body.data.id}`, { inspected_on: '2026-10-20', inspected_by_worker_id: w.worker.a })
      .expect(200);
    await owner
      .post(`/api/v1/tool-inspections/${empty.body.data.id}/submit`)
      .expect(422)
      .expect((r) => expect(r.body.errors.rows).toEqual(['This inspection has no tools to check.']));
  });

  // ================================================================ board, history

  it('the board lists every Active worker with the state of the month and a summary; the history filters and sorts', async () => {
    const a = await start(w.worker.a).expect(200);
    await start(w.worker.b).expect(200);
    await owner
      .put(`/api/v1/tool-inspections/${a.body.data.id}`, { inspected_on: '2026-10-20', inspected_by_worker_id: w.worker.b })
      .expect(200);
    await fillAll(a.body.data.id, rowsOf(a));
    await owner.post(`/api/v1/tool-inspections/${a.body.data.id}/submit`).expect(200);
    await start(w.worker.a, '2026-09').expect(200);

    const board = await owner.get('/api/v1/tool-inspections/board').expect(200);
    expect(board.body.meta).toEqual({ period: '2026-10', summary: { workers: 3, submitted: 1, draft: 1, not_started: 1 } });
    const expected = [
      ['VTS-A', 'submitted'],
      ['VTS-B', 'draft'],
    ];
    // ordered by area id, then name
    expect(board.body.data.map((r: Json) => [r.worker.uid, r.inspection?.status ?? null])).toEqual(
      w.ic < w.gas ? [['VTS-D', null], ...expected] : [...expected, ['VTS-D', null]],
    );
    expect(board.body.data.find((r: Json) => r.worker.uid === 'VTS-A')).toMatchObject({
      worker: { id: w.worker.a, name: 'Worker VTS-A', position: { name: 'Tech' } },
      area: { id: w.gas },
      inspection: {
        template: { name: 'Standard personal kit' },
        counts: { available: 3, total: 3, not_checked: 0 },
        inspected_on: '2026-10-20',
        inspected_by: { name: 'Worker VTS-B' },
      },
    });
    await owner
      .get(`/api/v1/tool-inspections/board?filter[area_id]=${w.ic}`)
      .expect((r) => expect(r.body.data.map((x: Json) => x.worker.uid)).toEqual(['VTS-D']));
    await owner.get('/api/v1/tool-inspections/board?filter[search]=vts-b').expect((r) => expect(r.body.meta.summary.workers).toBe(1));
    await owner
      .get('/api/v1/tool-inspections/board?filter[period]=2026-09')
      .expect((r) => expect(r.body.meta.summary).toEqual({ workers: 3, submitted: 0, draft: 1, not_started: 2 }));
    await owner.get('/api/v1/tool-inspections/board?filter[period]=2026-11').expect(422);
    await owner
      .get('/api/v1/tool-inspections/board?filter[period]=2026-13')
      .expect(422)
      .expect((r) => expect(r.body.errors['filter.period']).toContain('The period must look like 2026-08.'));

    const history = await owner.get('/api/v1/tool-inspections').expect(200);
    expect(history.body.data.map((i: Json) => [i.period, i.worker.uid])).toEqual([
      ['2026-10', 'VTS-A'],
      ['2026-10', 'VTS-B'],
      ['2026-09', 'VTS-A'],
    ]);
    expect(history.body.data[1].counts).toEqual({ available: 0, not_available: 0, broken: 0, total: 3, not_checked: 3 }); // live counts of a draft
    expect(history.body.data[0]).not.toHaveProperty('rows');
    await owner.get('/api/v1/tool-inspections?filter[status]=submitted').expect((r) => expect(r.body.meta.total).toBe(1));
    await owner.get('/api/v1/tool-inspections?filter[year]=2026&filter[period]=2026-09').expect((r) => expect(r.body.meta.total).toBe(1));
    await owner.get(`/api/v1/tool-inspections?filter[worker_id]=${w.worker.b}`).expect((r) => expect(r.body.meta.total).toBe(1));
    await owner
      .get('/api/v1/tool-inspections?sort=period&per_page=2')
      .expect((r) => expect(r.body.data.map((i: Json) => i.period)).toEqual(['2026-09', '2026-10']));
    await owner
      .get('/api/v1/tool-inspections?filter[year]=26')
      .expect(422)
      .expect((r) => expect(r.body.errors['filter.year']).toEqual(['The year must look like 2026.']));
    await owner.get('/api/v1/tool-inspections?filter[status]=weird').expect(422);
  });

  // ================================================================ viewer

  it('a viewer reads only the inspections and workers of their own areas and cannot write; other areas are 404', async () => {
    const mine = await start(w.worker.d).expect(200);
    const theirs = await start(w.worker.a).expect(200);
    const viewer = await makeViewer([w.ic]);
    await viewer.get('/api/v1/tool-inspections').expect((r) => expect(r.body.data.map((i: Json) => i.id)).toEqual([mine.body.data.id]));
    await viewer.get('/api/v1/tool-inspections/board').expect((r) => expect(r.body.data.map((x: Json) => x.worker.uid)).toEqual(['VTS-D']));
    await viewer.get(`/api/v1/tool-inspections/${mine.body.data.id}`).expect(200);
    await viewer.get(`/api/v1/tool-inspections/${theirs.body.data.id}`).expect(404);
    await viewer.put(`/api/v1/tool-inspections/${mine.body.data.id}`, { note: 'x' }).expect(403);
    await viewer.post(`/api/v1/tool-inspections/${mine.body.data.id}/submit`).expect(403);
    await viewer.post(`/api/v1/tool-inspections/${mine.body.data.id}/reopen`, { reason: 'Because I can' }).expect(403);
    await viewer.post(`/api/v1/tool-inspections/${mine.body.data.id}/mark-all-available`).expect(403);
    await viewer.put(`/api/v1/tool-inspections/${mine.body.data.id}/rows/1`, { result: null }).expect(403);
    // the owner's 404 for another area's rows / ids that cannot exist
    await owner.put(`/api/v1/tool-inspections/${mine.body.data.id}/rows/${rowsOf(theirs)[0].id}`, { result: 'available' }).expect(404);
    await owner.get('/api/v1/tool-inspections/99999').expect(404);
    await owner.get('/api/v1/tool-inspections/abc').expect(404);
  });

  it('changes are audited: the inspection (not counts / snapshot) and its rows appear in the change history', async () => {
    const created = await start().expect(200);
    const id = created.body.data.id;
    await owner.put(`/api/v1/tool-inspections/${id}/rows/${rowsOf(created)[0].id}`, { result: 'available' }).expect(200);
    await owner.put(`/api/v1/tool-inspections/${id}`, { note: 'checked' }).expect(200);
    const history = (await owner.get(`/api/v1/activity-log?filter[subject_type]=tool-inspections&filter[subject_id]=${id}`).expect(200))
      .body.data as Json[];
    const events = history.map((e) => e.event);
    expect(events).toContain('created');
    expect(events).toContain('updated');
    expect(JSON.stringify(history)).toContain('row.');
    expect(JSON.stringify(history)).not.toContain('snapshot');
    await owner.get(`/api/v1/activity-log?filter[subject_type]=tool-inspections&filter[subject_id]=${id}`).expect(200);
    const viewer = await makeViewer([w.ic]);
    await viewer.get(`/api/v1/activity-log?filter[subject_type]=tool-inspections&filter[subject_id]=${id}`).expect(404); // another area
  });
});
