/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel ToolCatalogTest (7 cases: categories, catalog, templates) plus the security cases of the tools module
 * (viewer 403 on writes, area scope = 404). Mapping: docs/PARITY.md "Tools and shared equipment (M7)".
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

describe('Tools catalog: categories, tools, templates (M7)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.71.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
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

  // ================================================================ categories

  it('creates, lists, edits and soft-deletes a category with the exact resource shape', async () => {
    const created = await owner.post('/api/v1/tool-categories', { name: 'Safety', notes: 'PPE-like' }).expect(201);
    expect(Object.keys(created.body.data)).toEqual([
      'id',
      'name',
      'notes',
      'status',
      'sort_order',
      'units_count',
      'created_at',
      'updated_at',
      'deleted_at',
      'deletion_reason',
    ]);
    expect(created.body.data).toMatchObject({ name: 'Safety', status: 'Active', sort_order: 0, units_count: 0, deleted_at: null });
    const id = created.body.data.id;

    await owner
      .post('/api/v1/tool-categories', { name: 'safety' })
      .expect(422)
      .expect((r) => expect(r.body.errors.name).toEqual(['Already exists']));
    await owner.post('/api/v1/tool-categories', { name: '' }).expect(422);
    await owner.put(`/api/v1/tool-categories/${id}`, { name: 'Safety kit', status: 'Inactive', sort_order: 5 }).expect(200);

    const list = await owner.get('/api/v1/tool-categories?sort=sort_order').expect(200);
    expect(list.body.data.map((c: Json) => c.name)).toEqual(['Hand tools', 'Safety kit']);
    expect(list.body.data[0].units_count).toBe(3);
    await owner
      .get('/api/v1/tool-categories?filter[status]=Inactive')
      .expect(200)
      .expect((r) => expect(r.body.data).toHaveLength(1));
    await owner.get('/api/v1/tool-categories?filter[status]=Nope').expect(422);
    await owner.get('/api/v1/tool-categories?sort=nope').expect(422);
    await owner.get('/api/v1/tool-categories?per_page=500').expect(422);

    await owner.delete(`/api/v1/tool-categories/${id}`).expect(204);
    await owner
      .get(`/api/v1/tool-categories/${id}`)
      .expect(200)
      .expect((r) => expect(r.body.data.deleted_at).not.toBeNull());
    await owner.put(`/api/v1/tool-categories/${id}`, { name: 'Again' }).expect(404);
    await owner.get('/api/v1/tool-categories').expect((r) => expect(r.body.data.map((c: Json) => c.name)).toEqual(['Hand tools']));
    await owner
      .get('/api/v1/tool-categories?filter[trashed]=only')
      .expect((r) => expect(r.body.data.map((c: Json) => c.name)).toEqual(['Safety kit']));
  });

  it('refuses to delete a category that still has tools, restores it with a free name only, and force deletes with a reason', async () => {
    const res = await owner.delete(`/api/v1/tool-categories/${w.category}`).expect(422);
    expect(res.body.errors.category).toEqual(['This category still has 3 tools. Move or delete them first.']);
    const lone = (await owner.post('/api/v1/tool-categories', { name: 'Lone' }).expect(201)).body.data.id;
    await owner.post('/api/v1/tools', { name: 'One', unit: 'pcs', tool_category_id: lone }).expect(201);
    await owner
      .delete(`/api/v1/tool-categories/${lone}`)
      .expect(422)
      .expect((r) => expect(r.body.errors.category[0]).toContain('1 tool.'));

    const spare = (await owner.post('/api/v1/tool-categories', { name: 'Spare' }).expect(201)).body.data.id;
    await owner.delete(`/api/v1/tool-categories/${spare}`).expect(204);
    await owner.post('/api/v1/tool-categories', { name: 'Spare' }).expect(201);
    await owner
      .post(`/api/v1/tool-categories/${spare}/restore`)
      .expect(422)
      .expect((r) => expect(r.body.errors.name).toEqual(['Another category already uses this name. Rename that one first.']));

    await owner.deleteWithBody(`/api/v1/tool-categories/${spare}/force`, { reason: 'x' }).expect(422);
    await owner
      .deleteWithBody(`/api/v1/tool-categories/${w.category}/force`, { reason: 'Cleaning up the data' })
      .expect(409)
      .expect((r) => expect(r.body.message).toBe('Delete the record first; hard delete is only allowed from Deleted data.'));
    await owner.deleteWithBody(`/api/v1/tool-categories/${spare}/force`, { reason: 'Cleaning up the data' }).expect(204);
    await owner.get(`/api/v1/tool-categories/${spare}`).expect(404);
    await owner.get('/api/v1/tool-categories/abc').expect(404);
  });

  it('a viewer reads categories but cannot write, and cannot see deleted categories', async () => {
    const viewer = await makeViewer([w.gas]);
    await viewer.get('/api/v1/tool-categories').expect(200);
    await viewer.post('/api/v1/tool-categories', { name: 'X' }).expect(403);
    await viewer.put(`/api/v1/tool-categories/${w.category}`, { name: 'X' }).expect(403);
    await viewer.delete(`/api/v1/tool-categories/${w.category}`).expect(403);
    const spare = (await owner.post('/api/v1/tool-categories', { name: 'Spare' }).expect(201)).body.data.id;
    await owner.delete(`/api/v1/tool-categories/${spare}`).expect(204);
    await viewer.get(`/api/v1/tool-categories/${spare}`).expect(404); // the deleted view is owner only
    await viewer
      .get('/api/v1/tool-categories?filter[trashed]=only')
      .expect(200)
      .expect((r) => expect(r.body.data.map((c: Json) => c.name)).toEqual(['Hand tools'])); // the filter is ignored for a viewer
  });

  // ================================================================ tools

  it('creates and edits a tool: unique name and code (ignoring case), empty code = none, Active category only', async () => {
    const body = { name: 'Spanner', code: 'SP-1', unit: 'pcs', tool_category_id: w.category, min_stock: 3 };
    const created = await owner.post('/api/v1/tools', body).expect(201);
    expect(created.body.data).toMatchObject({
      name: 'Spanner',
      code: 'SP-1',
      unit: 'pcs',
      min_stock: 3,
      status: 'Active',
      category: { id: w.category, name: 'Hand tools' },
    });
    expect(Object.keys(created.body.data)).toEqual([
      'id',
      'name',
      'code',
      'unit',
      'min_stock',
      'status',
      'notes',
      'tool_category_id',
      'category',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
    await owner
      .post('/api/v1/tools', { ...body, name: 'spanner', code: 'X' })
      .expect(422)
      .expect((r) => expect(r.body.errors.name).toEqual(['Already exists']));
    await owner
      .post('/api/v1/tools', { ...body, name: 'Other', code: 'sp-1' })
      .expect(422)
      .expect((r) => expect(r.body.errors.code).toEqual(['Already exists']));
    const a = await owner.post('/api/v1/tools', { ...body, name: 'No code A', code: '' }).expect(201);
    await owner.post('/api/v1/tools', { ...body, name: 'No code B', code: '' }).expect(201);
    expect(a.body.data.code).toBeNull();
    expect(a.body.data.min_stock).toBe(3);
    await owner
      .post('/api/v1/tools', { name: 'Zero', unit: 'pcs', tool_category_id: w.category })
      .expect(201)
      .expect((r) => expect(r.body.data.min_stock).toBe(0));

    const inactive = (await owner.post('/api/v1/tool-categories', { name: 'Closed', status: 'Inactive' }).expect(201)).body.data.id;
    await owner
      .post('/api/v1/tools', { ...body, name: 'In closed', code: 'IC', tool_category_id: inactive })
      .expect(422)
      .expect((r) => expect(r.body.errors.tool_category_id).toEqual(['Choose an Active category.']));
    await owner.post('/api/v1/tools', { ...body, name: 'Ghost', code: 'GH', tool_category_id: 99999 }).expect(422);
    await owner.post('/api/v1/tools', { name: 'N', unit: 'pcs', tool_category_id: w.category, min_stock: -1 }).expect(422);

    const id = created.body.data.id;
    await owner
      .put(`/api/v1/tools/${id}`, { ...body, name: 'Spanner 12', min_stock: 9 })
      .expect(200)
      .expect((r) => expect(r.body.data).toMatchObject({ name: 'Spanner 12', min_stock: 9 }));
    // a tool may keep its (now inactive) category
    await ctx.prisma.$executeRawUnsafe(`UPDATE tool_categories SET status = 'Inactive' WHERE id = ${w.category}`);
    await owner.put(`/api/v1/tools/${id}`, { ...body, name: 'Spanner 13' }).expect(200);
  });

  it('lists tools with search / filters / sorts, 400 on unknown filter and sort, and keeps deleted tools out unless asked', async () => {
    const list = await owner.get('/api/v1/tools?filter[search]=glov').expect(200);
    expect(list.body.data.map((t: Json) => t.name)).toEqual(['Gloves']);
    expect(list.body.meta.total).toBe(1);
    await owner
      .get('/api/v1/tools?filter[status]=Inactive')
      .expect((r) => expect(r.body.data.map((t: Json) => t.name)).toEqual(['Old wrench']));
    await owner
      .get(`/api/v1/tools?filter[tool_category_id]=${w.category}&sort=-name`)
      .expect((r) => expect(r.body.data.map((t: Json) => t.name)).toEqual(['Old wrench', 'Harness', 'Gloves']));
    await owner.get('/api/v1/tools?filter[search]=%25').expect((r) => expect(r.body.data).toHaveLength(0)); // LIKE wildcards are literal
    await owner.get('/api/v1/tools?filter[nope]=1').expect(400);
    await owner.get('/api/v1/tools?sort=nope').expect(400);
    await owner.delete(`/api/v1/tools/${w.tool.retired}`).expect(204);
    await owner.get('/api/v1/tools').expect((r) => expect(r.body.meta.total).toBe(2));
    await owner.get('/api/v1/tools?filter[trashed]=with').expect((r) => expect(r.body.meta.total).toBe(3));
    const reader = await makeViewer([w.gas, w.ic]);
    await reader.get('/api/v1/tools?filter[trashed]=with').expect((r) => expect(r.body.meta.total).toBe(2)); // owner only
    await reader.get('/api/v1/tools?filter[trashed]=only').expect((r) => expect(r.body.meta.total).toBe(2));
    await owner
      .get(`/api/v1/tools/${w.tool.retired}`)
      .expect(200)
      .expect((r) => expect(r.body.data.deleted_at).not.toBeNull());
    await owner.post(`/api/v1/tools/${w.tool.retired}/restore`).expect(200);
    await owner.get('/api/v1/tools/nope').expect(404);
  });

  it('a tool in the audit history: created and updated entries, with the category shown by name', async () => {
    const id = (await owner.post('/api/v1/tools', { name: 'Audited', unit: 'pcs', tool_category_id: w.category }).expect(201)).body.data.id;
    await owner.put(`/api/v1/tools/${id}`, { name: 'Audited 2', unit: 'pcs', tool_category_id: w.category }).expect(200);
    const history = await owner.get(`/api/v1/activity-log?filter[subject_type]=tools&filter[subject_id]=${id}`).expect(200);
    expect(history.body.data.map((e: Json) => e.event)).toEqual(['updated', 'created']);
    const rows = await ctx.prisma.activity_log.findMany({
      where: { subject_type: 'App\\Models\\Tool', subject_id: BigInt(id) },
      orderBy: { id: 'asc' },
    });
    expect(rows.map((r) => r.event)).toEqual(['created', 'updated']);
  });

  // ================================================================ templates

  it('creates, edits, replaces the items of and deletes a template (items link to the catalog tool by name)', async () => {
    const created = await owner
      .post('/api/v1/tool-templates', {
        name: 'Welder kit',
        notes: 'n',
        items: [
          { name: 'gloves', quantity: 2 },
          { name: 'Helmet', quantity: 1 },
        ],
      })
      .expect(201);
    expect(created.body.data).toMatchObject({ name: 'Welder kit', items_count: 2 });
    expect(created.body.data.items.map((i: Json) => [i.name, i.quantity, i.sort_order, i.tool_id])).toEqual([
      ['gloves', 2, 1, w.tool.gloves],
      ['Helmet', 1, 2, null],
    ]);
    const id = created.body.data.id;
    await owner
      .post('/api/v1/tool-templates', { name: 'WELDER KIT', items: [{ name: 'x', quantity: 1 }] })
      .expect(422)
      .expect((r) => expect(r.body.errors.name).toEqual(['Already exists']));
    await owner.post('/api/v1/tool-templates', { name: 'Empty', items: [] }).expect(422);
    await owner.post('/api/v1/tool-templates', { name: 'No items' }).expect(422);
    await owner.post('/api/v1/tool-templates', { name: 'Bad', items: [{ name: 'x', quantity: 0 }] }).expect(422);

    await owner
      .put(`/api/v1/tool-templates/${id}`, { name: 'Welder kit 2' })
      .expect(200)
      .expect((r) => expect(r.body.data.items_count).toBe(2)); // items omitted = kept
    const replaced = await owner
      .put(`/api/v1/tool-templates/${id}`, { name: 'Welder kit 2', items: [{ name: 'Torch', quantity: 3 }] })
      .expect(200);
    expect(replaced.body.data.items.map((i: Json) => i.name)).toEqual(['Torch']);
    const list = await owner.get('/api/v1/tool-templates?filter[search]=welder').expect(200);
    expect(list.body.data[0]).toMatchObject({ name: 'Welder kit 2', items_count: 1 });
    expect(list.body.data[0]).not.toHaveProperty('items');
    expect(
      Number(
        (
          await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM tool_template_items WHERE tool_template_id = ${BigInt(id)}`
        )[0].n,
      ),
    ).toBe(3); // 2 + 1 rows: the replaced ones are soft deleted, never removed
    await owner.delete(`/api/v1/tool-templates/${id}`).expect(204);
    await owner.get(`/api/v1/tool-templates/${id}`).expect(404);
    await owner.get('/api/v1/tool-templates?per_page=0').expect(422);
  });

  it('a viewer reads templates and tools but cannot write; a template of another area needs nothing (global)', async () => {
    const viewer = await makeViewer([w.gas]);
    await viewer.get('/api/v1/tool-templates').expect(200);
    await viewer.get('/api/v1/tools').expect(200);
    await viewer.post('/api/v1/tools', { name: 'N', unit: 'pcs', tool_category_id: w.category }).expect(403);
    await viewer.post('/api/v1/tool-templates', { name: 'N', items: [{ name: 'a', quantity: 1 }] }).expect(403);
    await viewer.delete(`/api/v1/tool-templates/${w.template}`).expect(403);
    await viewer.deleteWithBody(`/api/v1/tools/${w.tool.gloves}/force`, { reason: 'Because I can' }).expect(403);
  });
});
