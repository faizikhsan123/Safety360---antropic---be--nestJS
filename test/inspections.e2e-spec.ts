/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel ChecklistTemplateTest (5 cases) and WorkInspectionTest (3 cases; the 52-inspection seeder fixture is
 * not ported: the data is built here), plus the F-02 restore / force-delete rules. Exports are M10. Mapping: docs/PARITY.md "M8".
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
import { seedInspection, seedTechWorld, seedTemplate, type TechWorld } from './helpers/tech';

const T = '/api/v1/checklist-templates';
const I = '/api/v1/inspections';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Checklist templates and Daily Safety Inspection (M8)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.81.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: TechWorld;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-insp-'));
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
    clock.freeze('2026-10-21T03:00:00Z'); // Wednesday 2026-10-21 10:00 in Asia/Jakarta
    w = await seedTechWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const items = (n = 3): Json[] => Array.from({ length: n }, (_, i) => ({ group_name: i === 0 ? '' : 'Safety', text: `Item ${i + 1}` }));
  const tpl = (areaId: number, extra: Json = {}): Json => ({ area_id: areaId, name: 'Daily check', items: items(), ...extra });
  const makeViewer = async (areaIds: number[]) => {
    await seedViewer(ctx.prisma, { areaIds });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    return viewer;
  };
  /** A published template of the area, made through the API. */
  const publishTemplate = async (areaId: number, extra: Json = {}): Promise<Json> => {
    const draft = (await owner.post(T, tpl(areaId, extra)).expect(201)).body.data;
    return (await owner.post(`${T}/${draft.id}/publish`, {}).expect(200)).body.data;
  };
  const header = (version: number, extra: Json = {}): Json => ({
    version,
    date: '2026-10-21',
    location: 'Acid plant',
    job_description: 'Daily walk',
    worker_count: 3,
    equipment_ids: [w.tag['3800-AIT-0001'], w.tag['4221-AIT-0101']],
    wizard_step: 2,
    ...extra,
  });
  const upload = (who: Browser, id: number, file = PNG, name = 'p.png', type = 'image/png') =>
    who
      .upload('/api/v1/attachments')
      .field('attachable_type', 'inspection-answers')
      .field('attachable_id', String(id))
      .attach('file', file, { filename: name, contentType: type });

  // ---------------- checklist templates ----------------

  // ChecklistTemplateTest: draft create / edit / publish / delete
  it('creates a draft, edits it in place, publishes it and refuses a second draft or an archived edit', async () => {
    const draft = (await owner.post(T, tpl(w.gas)).expect(201)).body.data;
    expect(draft).toMatchObject({ version: 1, status: 'Draft', area_id: w.gas, items_count: 3, published_at: null });
    expect(draft.area).toMatchObject({ id: w.gas, code: 'T-GAS' });
    expect(draft.items.map((i: Json) => [i.group_name, i.sort_order, i.note_required_on_no])).toEqual([
      ['General', 1, true],
      ['Safety', 2, true],
      ['Safety', 3, true],
    ]);
    await owner.post(T, tpl(w.gas)).expect(422); // one draft per area
    const edited = (await owner.put(`${T}/${draft.id}`, { name: 'Renamed', items: items(4) }).expect(200)).body.data;
    expect(edited).toMatchObject({ id: draft.id, name: 'Renamed', version: 1, status: 'Draft', items_count: 4 });

    const published = (await owner.post(`${T}/${draft.id}/publish`, {}).expect(200)).body.data;
    expect(published).toMatchObject({ status: 'Published' });
    expect(published.published_at).not.toBeNull();
    await owner.post(`${T}/${draft.id}/publish`, {}).expect(422); // only a draft can be published
    await owner.delete(`${T}/${draft.id}`).expect(422); // only a draft can be deleted

    const second = (await owner.post(T, tpl(w.gas, { name: 'Next' })).expect(201)).body.data;
    expect(second.version).toBe(2);
    await owner.delete(`${T}/${second.id}`).expect(204);
    await owner.get(`${T}/${second.id}`).expect(404);
    expect(await ctx.prisma.checklist_items.count({ where: { checklist_template_id: BigInt(second.id) } })).toBe(0);
  });

  // ChecklistTemplateTest: a published template is versioned, never changed
  it('versions a published template: the old one is archived and unchanged, and an archived one cannot be edited', async () => {
    const v1 = await publishTemplate(w.gas);
    const v2 = (await owner.put(`${T}/${v1.id}`, { name: 'Daily v2', items: items(5) }).expect(200)).body.data;
    expect(v2).toMatchObject({ version: 2, status: 'Published', items_count: 5 });
    expect(v2.id).not.toBe(v1.id);
    const old = (await owner.get(`${T}/${v1.id}`).expect(200)).body.data;
    expect(old).toMatchObject({ status: 'Archived', items_count: 3, name: 'Daily check' });
    const res = await owner.put(`${T}/${v1.id}`, { name: 'x', items: items() }).expect(422);
    expect(res.body.errors.status).toEqual(['An archived template cannot be changed.']);

    // with a draft present the published template cannot be versioned
    await owner.post(T, tpl(w.gas)).expect(201);
    const blocked = await owner.put(`${T}/${v2.id}`, { name: 'x', items: items() }).expect(422);
    expect(blocked.body.errors.status).toEqual(['This area has a draft template. Publish or delete the draft first.']);

    const list = (await owner.get(`${T}?filter[area_id]=${w.gas}`).expect(200)).body;
    expect(list.data.map((r: Json) => [r.version, r.status])).toEqual([
      [3, 'Draft'],
      [2, 'Published'],
      [1, 'Archived'],
    ]);
    expect((await owner.get(`${T}?filter[status]=Archived`).expect(200)).body.data).toHaveLength(1);
    await owner.get(`${T}?filter[bogus]=1`).expect(400);
  });

  // ChecklistTemplateTest: validation
  it('validates a template: at least 3 items, texts, lengths and an existing area', async () => {
    const few = await owner.post(T, tpl(w.gas, { items: items(2) })).expect(422);
    expect(few.body.errors.items).toEqual(['A checklist needs at least 3 items.']);
    const none = await owner.post(T, { area_id: w.gas, name: 'x' }).expect(422);
    expect(none.body.errors.items).toEqual(['A checklist needs at least 3 items.']);
    const bad = await owner
      .post(T, tpl(w.gas, { name: '', items: [{ text: 'a' }, { text: '' }, { group_name: 'g'.repeat(101), text: 'c' }] }))
      .expect(422);
    expect(Object.keys(bad.body.errors).sort()).toEqual(['items.1.text', 'items.2.group_name', 'name']);
    await owner.post(T, tpl(999999)).expect(422);
    await owner.post(T, { name: 'x', items: items() }).expect(422);
    // the flag defaults to true and is kept when sent; an empty group becomes General
    const draft = (
      await owner.post(T, tpl(w.gas, { items: [{ text: 'a', note_required_on_no: false }, { text: 'b' }, { text: 'c' }] })).expect(201)
    ).body.data;
    expect(draft.items.map((i: Json) => i.note_required_on_no)).toEqual([false, true, true]);
  });

  // ChecklistTemplateTest: viewer area scope
  it('scopes templates to the viewer areas: other areas are 404, writes are 403', async () => {
    const gasTemplate = await publishTemplate(w.gas);
    const icTemplate = await publishTemplate(w.ic);
    const viewer = await makeViewer([w.gas]);
    const rows = (await viewer.get(T).expect(200)).body.data as Json[];
    expect(rows.map((r) => r.id)).toEqual([gasTemplate.id]);
    await viewer.get(`${T}/${icTemplate.id}`).expect(404);
    await viewer.get(`${T}/${gasTemplate.id}`).expect(200);
    await viewer.post(T, tpl(w.gas)).expect(403);
    await viewer.put(`${T}/${gasTemplate.id}`, { name: 'x', items: items() }).expect(403);
    await viewer.post(`${T}/${gasTemplate.id}/publish`, {}).expect(403);
    await viewer.delete(`${T}/${gasTemplate.id}`).expect(403);
  });

  // ---------------- work inspections ----------------

  it('starts only from a published template, one blank answer per item, on today (Jakarta)', async () => {
    const empty = await owner.post(I, { area_id: w.gas }).expect(422);
    expect(empty.body.errors.area_id).toEqual(['Publish a checklist template for this area first.']);
    await owner.post(I, {}).expect(422);
    const template = await publishTemplate(w.gas);
    const res = await owner.post(I, { area_id: w.gas }).expect(201);
    const inspection = res.body.data;
    expect(inspection).toMatchObject({
      number: null,
      status: 'Draft',
      date: '2026-10-21',
      template: 'Daily check',
      template_version: 1,
      version: 0,
      wizard_step: 1,
      counts: { yes: 0, no: 0, na: 0, blank: 3 },
    });
    expect(inspection.inspector).toBe('Test Owner');
    expect(inspection.answers.map((a: Json) => [a.group, a.text, a.answer, a.version, a.photos])).toEqual([
      ['General', 'Item 1', null, 0, []],
      ['Safety', 'Item 2', null, 0, []],
      ['Safety', 'Item 3', null, 0, []],
    ]);
    expect(template.id).toBeGreaterThan(0);
    await owner.post(I, { area_id: 999999 }).expect(422);
    // an inactive area is refused
    await ctx.prisma.areas.update({ where: { id: BigInt(w.ic) }, data: { is_active: false } });
    await publishTemplate(w.ic);
    const inactive = await owner.post(I, { area_id: w.ic }).expect(422);
    expect(inactive.body.errors.area_id).toEqual(['Choose an active area.']);
  });

  // WorkInspectionTest: submit rules + photo + acknowledge
  it('submits only a complete draft (answers, NO needs a note and a photo), numbers it once and acknowledges a NO', async () => {
    await publishTemplate(w.gas);
    const draft = (await owner.post(I, { area_id: w.gas }).expect(201)).body.data;
    const [a1, a2, a3] = draft.answers as Json[];

    const incomplete = await owner.post(`${I}/${draft.id}/submit`, {}).expect(422);
    expect(Object.keys(incomplete.body.errors).sort()).toEqual(
      ['answers.' + a1.id, 'answers.' + a2.id, 'answers.' + a3.id, 'header'].sort(),
    );
    expect(incomplete.body.errors.header).toEqual(['Enter location, job, equipment and worker count.']);
    expect(incomplete.body.errors['answers.' + a1.id]).toEqual(['Select YES, NO or N/A.']);

    const saved = (await owner.put(`${I}/${draft.id}`, header(0)).expect(200)).body.data;
    expect(saved).toMatchObject({ version: 1, wizard_step: 2, location: 'Acid plant', worker_count: 3 });
    expect(saved.equipment.map((e: Json) => e.tag)).toEqual(['3800-AIT-0001', '4221-AIT-0101']);

    const answer = (a: Json, value: string | null, note: string | null, version = 0) =>
      owner.patch(`${I}/${draft.id}/answers/${a.id}`, { answer: value, note, version });
    await answer(a1, 'YES', null).expect(200);
    await answer(a2, 'NA', null).expect(200);
    const no = (await answer(a3, 'NO', 'Gas detector reads low, recalibrated').expect(200)).body.data;
    expect(no).toMatchObject({ answer: 'NO', version: 1, photos: [] });

    const needsPhoto = await owner.post(`${I}/${draft.id}/submit`, {}).expect(422);
    expect(needsPhoto.body.errors).toEqual({ ['answers.' + a3.id]: ['Enter the condition and action taken and attach a photo.'] });

    // the photo allow-list: images only
    const pdf = await upload(owner, a3.id, PDF, 'doc.pdf', 'application/pdf').expect(422);
    expect(pdf.body.errors.file).toEqual(['Attach a JPEG, PNG or WebP photo to the inspection answer.']);
    await upload(owner, a3.id).expect(201);

    const done = (await owner.post(`${I}/${draft.id}/submit`, {}).expect(200)).body.data;
    expect(done).toMatchObject({
      status: 'Submitted',
      number: 'INS-2026-00001',
      wizard_step: 3,
      counts: { yes: 1, no: 1, na: 1, blank: 0 },
    });
    expect(done.answers.find((a: Json) => a.id === a3.id).photos).toHaveLength(1);
    const again = (await owner.post(`${I}/${draft.id}/submit`, {}).expect(200)).body.data; // a retry consumes no number
    expect(again.number).toBe('INS-2026-00001');

    // submitted = read-only
    await owner.put(`${I}/${draft.id}`, header(1)).expect(409);
    await answer(a1, 'NO', 'x', 0).expect(409);
    await upload(owner, a3.id).expect(422); // the photo list is read-only now

    const ack = (await owner.post(`${I}/${draft.id}/acknowledge`, {}).expect(200)).body.data;
    expect(ack).toMatchObject({ status: 'Acknowledged', acknowledger: 'Test Owner' });
    expect(ack.acknowledged_at).not.toBeNull();
    await owner.post(`${I}/${draft.id}/acknowledge`, {}).expect(200); // idempotent
  });

  it('refuses to acknowledge an inspection without a NO answer and numbers the next one INS-2026-00002', async () => {
    await publishTemplate(w.gas);
    const make = async () => {
      const d = (await owner.post(I, { area_id: w.gas }).expect(201)).body.data;
      await owner.put(`${I}/${d.id}`, header(0)).expect(200);
      for (const a of d.answers as Json[])
        await owner.patch(`${I}/${d.id}/answers/${a.id}`, { answer: 'YES', note: null, version: 0 }).expect(200);
      return (await owner.post(`${I}/${d.id}/submit`, {}).expect(200)).body.data;
    };
    const first = await make();
    const second = await make();
    expect([first.number, second.number]).toEqual(['INS-2026-00001', 'INS-2026-00002']);
    const res = await owner.post(`${I}/${first.id}/acknowledge`, {}).expect(409);
    expect(res.body.message).toBe('Only submitted inspections with a NO answer need acknowledgment.');
  });

  it('keeps optimistic versions: a stale header or answer is a 409 and tags must come from the area', async () => {
    await publishTemplate(w.gas);
    const draft = (await owner.post(I, { area_id: w.gas }).expect(201)).body.data;
    await owner.put(`${I}/${draft.id}`, header(0)).expect(200);
    const stale = await owner.put(`${I}/${draft.id}`, header(0)).expect(409);
    expect(stale.body.message).toBe('The draft header has changed. Reload before saving.');
    const foreign = await owner.put(`${I}/${draft.id}`, header(1, { equipment_ids: [w.tag['4610-AIT-0101']] })).expect(422);
    expect(foreign.body.errors.equipment_ids).toEqual(['Choose tags from this inspection area.']);
    const future = await owner.put(`${I}/${draft.id}`, header(1, { date: '2026-10-22' })).expect(422);
    expect(Object.keys(future.body.errors)).toEqual(['date']);
    const dupe = await owner
      .put(`${I}/${draft.id}`, header(1, { equipment_ids: [w.tag['3800-AIT-0001'], w.tag['3800-AIT-0001']] }))
      .expect(422);
    expect(Object.keys(dupe.body.errors).length).toBeGreaterThan(0);
    const a = draft.answers[0] as Json;
    await owner.patch(`${I}/${draft.id}/answers/${a.id}`, { answer: 'YES', note: null, version: 0 }).expect(200);
    const staleAnswer = await owner.patch(`${I}/${draft.id}/answers/${a.id}`, { answer: 'NO', note: null, version: 0 }).expect(409);
    expect(staleAnswer.body.message).toBe('This answer has changed. Reload before saving.');
    await owner.patch(`${I}/${draft.id}/answers/${a.id}`, { answer: 'MAYBE', note: null, version: 1 }).expect(422);
    await owner.patch(`${I}/${draft.id}/answers/${a.id}`, { note: null, version: 1 }).expect(422); // `answer` must be present
    await owner.patch(`${I}/${draft.id}/answers/999999`, { answer: 'YES', note: null, version: 0 }).expect(404);

    // dropping a tag logs the equipment change in the history
    await owner.put(`${I}/${draft.id}`, header(1, { equipment_ids: [w.tag['3800-AIT-0001']] })).expect(200);
    const history = (await owner.get(`/api/v1/activity-log?filter[subject_type]=inspections&filter[subject_id]=${draft.id}`).expect(200))
      .body.data as Json[];
    const change = history.flatMap((e) => e.changes as Json[]).find((c) => c.field === 'equipment');
    expect(change).toEqual({ field: 'equipment', old: '3800-AIT-0001, 4221-AIT-0101', new: '3800-AIT-0001' });
  });

  // WorkInspectionTest: a new template version leaves an open draft on its own version
  it('keeps a draft on the template version it started with', async () => {
    const v1 = await publishTemplate(w.gas);
    const draft = (await owner.post(I, { area_id: w.gas }).expect(201)).body.data;
    await owner.put(`${T}/${v1.id}`, { name: 'Daily v2', items: items(4) }).expect(200);
    const reread = (await owner.get(`${I}/${draft.id}`).expect(200)).body.data;
    expect(reread).toMatchObject({ template: 'Daily check', template_version: 1 });
    expect(reread.answers).toHaveLength(3);
    const fresh = (await owner.post(I, { area_id: w.gas }).expect(201)).body.data;
    expect(fresh).toMatchObject({ template: 'Daily v2', template_version: 2 });
    expect(fresh.answers).toHaveLength(4);
  });

  it('lists with filters and area scope, and computes the weekday coverage of the month', async () => {
    const gasTpl = await seedTemplate(ctx.prisma, w.gas);
    const icTpl = await seedTemplate(ctx.prisma, w.ic);
    await seedInspection(ctx.prisma, w.gas, gasTpl, '2026-10-05', 'Submitted', { number: 'INS-2026-00001', job_description: 'Valve walk' });
    await seedInspection(ctx.prisma, w.gas, gasTpl, '2026-10-06', 'Acknowledged', { number: 'INS-2026-00002' });
    await seedInspection(ctx.prisma, w.gas, gasTpl, '2026-10-10', 'Submitted', { number: 'INS-2026-00003' }); // a Saturday
    await seedInspection(ctx.prisma, w.gas, gasTpl, '2026-10-12', 'Draft');
    await seedInspection(ctx.prisma, w.gas, gasTpl, '2026-09-30', 'Submitted', { number: 'INS-2026-00004' });
    await seedInspection(ctx.prisma, w.ic, icTpl, '2026-10-07', 'Submitted', { number: 'INS-2026-00005' });
    const ids = async (query: string, who: Browser = owner) =>
      ((await who.get(`${I}${query}`).expect(200)).body.data as Json[]).map((r) => r.number);

    expect(await ids('?filter[period]=2026-10&filter[area_id]=' + w.gas)).toEqual([
      null,
      'INS-2026-00003',
      'INS-2026-00002',
      'INS-2026-00001',
    ]);
    expect(await ids('?filter[status]=Acknowledged')).toEqual(['INS-2026-00002']);
    expect(await ids('?filter[search]=valve')).toEqual(['INS-2026-00001']);
    expect(await ids('?filter[search]=INS-2026-00005')).toEqual(['INS-2026-00005']);
    await owner.get(`${I}?filter[period]=2026-13`).expect(422);
    await owner.get(`${I}?filter[status]=Bogus`).expect(422);
    await owner.get(`${I}?per_page=500`).expect(422);

    // 2026-10-01..21: 15 weekdays; submitted weekdays: 05, 06, 07 (I&C) -> 3 covered over both areas; Gas alone 2
    const all = (await owner.get(`${I}/stats?filter[period]=2026-10`).expect(200)).body.data;
    expect(all).toMatchObject({ submitted: 5 - 1, drafts: 1, no_answers: 0, workdays: 15, covered: 3, coverage_pct: 20 });
    const gas = (await owner.get(`${I}/stats?filter[period]=2026-10&filter[area_id]=${w.gas}`).expect(200)).body.data;
    expect(gas).toMatchObject({ submitted: 3, covered: 2, coverage_pct: 13.3 });

    const viewer = await makeViewer([w.gas]);
    expect(await ids('?filter[period]=2026-10', viewer)).not.toContain('INS-2026-00005');
    const icRow = (await owner.get(`${I}?filter[area_id]=${w.ic}`).expect(200)).body.data[0];
    await viewer.get(`${I}/${icRow.id}`).expect(404);
    await viewer.post(I, { area_id: w.gas }).expect(403);
    const viewerStats = (await viewer.get(`${I}/stats?filter[period]=2026-10`).expect(200)).body.data;
    expect(viewerStats.submitted).toBe(3);
  });

  // F-02
  it('soft deletes with a reason, shows deleted ones to the owner only, restores and force deletes with the 409 rules', async () => {
    const gasTpl = await seedTemplate(ctx.prisma, w.gas);
    const id = await seedInspection(ctx.prisma, w.gas, gasTpl, '2026-10-05', 'Submitted', { number: 'INS-2026-00001' });
    const url = `${I}/${id}`;
    await owner.delete(url).expect(422); // the reason is required
    await owner.deleteWithBody(url, { reason: 'Duplicate entry' }).expect(204);
    await owner.get(url).expect(200); // the owner can open a deleted record
    expect((await owner.get(`${I}?filter[trashed]=only`).expect(200)).body.data).toHaveLength(1);
    expect((await owner.get(I).expect(200)).body.data).toHaveLength(0);
    const viewer = await makeViewer([w.gas]);
    await viewer.get(url).expect(404);
    expect((await viewer.get(`${I}?filter[trashed]=only`).expect(200)).body.data).toHaveLength(0); // ignored for a viewer
    await viewer.deleteWithBody(`${url}/force`, { reason: 'Because I can' }).expect(403);

    // still linked to a technical activity -> 409 (even when that activity is deleted)
    const activity = await ctx.prisma.tech_activities.create({
      data: {
        number: 'ACT-2026-00001',
        date: new Date('2026-10-05T00:00:00Z'),
        area_id: BigInt(w.gas),
        plant_area_id: BigInt(w.plant.acid),
        issue: 'Reading drift',
        action: 'Recalibrated',
        activity_category_id: BigInt(w.cat.pm),
        maintenance_class: 'PM',
        priority: 'Medium',
        duration_hours: 1,
        manpower: 1,
        status: 'Done',
        inspection_id: BigInt(id),
        created_at: new Date(),
        updated_at: new Date(),
      },
    });
    const linked = await owner.deleteWithBody(`${url}/force`, { reason: 'Clean up now' }).expect(409);
    expect(linked.body.message).toContain('still linked to a technical activity');
    await ctx.prisma.tech_activities.delete({ where: { id: activity.id } });

    const restored = (await owner.post(`${url}/restore`, {}).expect(200)).body.data;
    expect(restored).toMatchObject({ deleted_at: null, deletion_reason: null, number: 'INS-2026-00001' });
    const notDeleted = await owner.deleteWithBody(`${url}/force`, { reason: 'Clean up now' }).expect(409);
    expect(notDeleted.body.message).toBe('Delete the record first; hard delete is only allowed from Deleted data.');
    await owner.deleteWithBody(url, { reason: 'Duplicate entry' }).expect(204);
    await owner.deleteWithBody(`${url}/force`, { reason: 'Clean up now' }).expect(204);
    expect(await ctx.prisma.inspections.count({ where: { id: BigInt(id) } })).toBe(0);
    await owner.get(url).expect(404);
  });

  it('deletes the photos of an inspection together with it and refuses photo changes outside a draft', async () => {
    await publishTemplate(w.gas);
    const draft = (await owner.post(I, { area_id: w.gas }).expect(201)).body.data;
    const a = draft.answers[0] as Json;
    const photo = (await upload(owner, a.id).expect(201)).body.data;
    const listed = (
      await owner.get(`/api/v1/attachments?filter[attachable_type]=inspection-answers&filter[attachable_id]=${a.id}`).expect(200)
    ).body.data;
    expect(listed).toHaveLength(1);
    const viewer = await makeViewer([w.gas]);
    await viewer.get(`/api/v1/attachments?filter[attachable_type]=inspection-answers&filter[attachable_id]=${a.id}`).expect(200);
    await owner.deleteWithBody(`${I}/${draft.id}`, { reason: 'Started by mistake' }).expect(204);
    await owner.get(`/api/v1/attachments?filter[attachable_type]=inspection-answers&filter[attachable_id]=${a.id}`).expect(200); // owner: trashed view
    await viewer.get(`/api/v1/attachments?filter[attachable_type]=inspection-answers&filter[attachable_id]=${a.id}`).expect(404);
    await owner.delete(`/api/v1/attachments/${photo.id}`).expect(422); // read-only: the inspection is deleted
    await owner.deleteWithBody(`${I}/${draft.id}/force`, { reason: 'Remove for good' }).expect(204);
    expect(await ctx.prisma.attachments.count({ where: { attachable_type: 'App\\Models\\InspectionAnswer' } })).toBe(0);
  });

  it('is idempotent on start with an Idempotency-Key', async () => {
    await publishTemplate(w.gas);
    const key = { 'Idempotency-Key': '6f1c9d34-2b7e-4a51-9c3a-0d8e5b7a1f20' };
    const first = await owner.post(I, { area_id: w.gas }).set(key).expect(201);
    const replay = await owner.post(I, { area_id: w.gas }).set(key).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(await ctx.prisma.inspections.count()).toBe(1);
  });
});
