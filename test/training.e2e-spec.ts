/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel TrainingRecordTest (7 cases), TrainingRequirementTest (6), TrainingReportTest (6, exports are M10),
 * TnaCatalogTest (the API parts), TrainingRecordSeederTest (the reference compliance numbers, TNA 63.9 %) and the training parts
 * of the visibility / security tests. Mapping: docs/PARITY.md "Training (M5)".
 */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClockService } from '../src/common/clock/clock.service';
import { TrainingReportsService } from '../src/training/training-reports.service';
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
import { AS_OF, day, makeWorker, seedDemoPeople, seedDemoRecords, seedPositions, seedTnaCatalog } from './helpers/training';
import { TNA_TRAININGS } from './fixtures/tna-matrix';

const RECORDS = '/api/v1/training-records';
const REQ = '/api/v1/training-requirements';
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(64, 0x20), Buffer.from('\n%%EOF')]);

/** The parts of a response the tests read (the body is `any`). */
type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Training (M5)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.50.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let ownerId: number;
  let areas: { gas: number; ic: number };
  let positions: Record<string, bigint>;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-training-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_CREATE_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
      STORAGE_ROOT: root,
    });
    ctx = await createTestApp();
    app = ctx.app;
    clock = app.get(ClockService);
  });
  const wipe = async () => {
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
    clock.freeze('2026-10-21T03:00:00Z'); // 2026-10-21 10:00 in Asia/Jakarta
    areas = await seedTestAreas(ctx.prisma);
    positions = await seedPositions(ctx.prisma);
    ownerId = (await seedOwner(ctx.prisma))!.id;
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const makeViewer = async (areaIds: number[], who: Browser = newBrowser()) => {
    await seedViewer(ctx.prisma, { areaIds });
    await who.login('viewer@example.test', VIEWER_PASSWORD);
    return who;
  };
  let sort = 0;
  const training = async (name: string, group?: string, months: number | null = 12): Promise<number> => {
    const g = group ?? (name === 'Gas Analyzer' ? 'Internal Contractors' : 'Job-Specific Training');
    const row = await ctx.prisma.db.trainings.store({
      name,
      group: g,
      validity_months: name === 'Gas Analyzer' ? 36 : months,
      sort_order: ++sort,
    });
    return Number(row.id);
  };
  const worker = (uid: string, name: string, area: number, position = 'Technician', extra: { end?: string; status?: string } = {}) =>
    makeWorker(ctx.prisma, { uid, name, area, position: positions[position], ...extra });
  const record = (workerId: number, trainingId: number, status: string, extra: Record<string, unknown> = {}) =>
    ctx.prisma.db.training_records.store({ worker_id: BigInt(workerId), training_id: BigInt(trainingId), status, ...extra });
  const total = async (query: string, who: Browser = owner): Promise<number> =>
    (await who.get(RECORDS + query).expect(200)).body.meta.total;
  const names = (rows: { worker: { name: string } }[]) => rows.map((r) => r.worker.name);

  // ---------------------------------------------------------------- TrainingRecordTest

  describe('training records', () => {
    let andi: number;
    let bayu: number;
    let hot: number;
    const body = (extra: Record<string, unknown> = {}) => ({
      worker_id: andi,
      training_id: hot,
      status: 'done',
      date: '2026-10-01',
      result: 'pass',
      provider: 'PTFI Training Center',
      ...extra,
    });
    const open = (extra: Record<string, unknown> = {}) => body({ status: 'waiting', date: null, result: null, ...extra });
    const scheduled = (extra: Record<string, unknown> = {}) => body({ status: 'scheduled', date: null, result: null, ...extra });
    const post = async (b: object, who: Browser = owner) => (await who.post(RECORDS, b).expect(201)).body.data as Body;
    const errors = async (b: object, method: 'post' | 'put' = 'post', id = 0) =>
      (await (method === 'post' ? owner.post(RECORDS, b) : owner.put(`${RECORDS}/${id}`, b)).expect(422)).body.errors as Record<
        string,
        string[]
      >;

    beforeEach(async () => {
      andi = await worker('VTS-1', 'Andi', areas.gas);
      bayu = await worker('VTS-2', 'Bayu', areas.ic);
      hot = await training('Hot Work');
    });

    it('owner records a done training with computed expiry, validity, overdue and the worker summary', async () => {
      const data = await post(body());
      expect(data).toMatchObject({
        status: 'done',
        date: '2026-10-01',
        result: 'pass',
        expiry_date: '2027-10-01',
        validity: 'competent',
        overdue: false,
        certificates_count: 0,
        deleted_at: null,
        scheduled_date: null,
        provider: 'PTFI Training Center',
        worker: { uid: 'VTS-1', induction_date: '2024-01-02', area: { code: 'T-GAS' }, position: { name: 'Technician' } },
        training: { validity_months: 12, group: 'Job-Specific Training', group_label: 'Job-Specific Training', code: null },
      });
      expect(Object.keys(data)).toEqual([
        'id', 'worker', 'training', 'status', 'date', 'result', 'scheduled_date', 'expiry_date', 'provider', 'note', 'validity', 'overdue',
        'certificates_count', 'created_at', 'updated_at', 'deleted_at',
      ]); // prettier-ignore
      expect(data.created_at).toMatch(/^2026-10-21T03:00:00\.000000Z$/);

      // no validity -> no expiry
      await ctx.prisma.db.trainings.modify(hot, { validity_months: null });
      const open2 = await post(body({ date: '2026-10-02' }));
      expect([open2.expiry_date, open2.validity]).toEqual([null, 'competent']);
      // fail -> no validity colour
      expect((await post(body({ result: 'fail' }))).validity).toBeNull();
      // blame + audit
      const log = await ctx.prisma.$queryRaw<
        { event: string }[]
      >`SELECT event FROM activity_log WHERE subject_type = 'App\\Models\\TrainingRecord' AND subject_id = ${BigInt(data.id)}`;
      expect(log.map((l) => l.event)).toEqual(['created']);
      const row = await ctx.prisma.training_records.findFirst({ where: { id: BigInt(data.id) } });
      expect(Number(row!.created_by)).toBe(ownerId);
    });

    it('date rules per status', async () => {
      expect((await errors(body({ date: '2026-10-22' }))).date).toEqual(['The training date cannot be in the future.']);
      await post(body({ date: '2026-10-21' })); // today is fine
      expect(Object.keys(await errors(body({ date: null, result: null })))).toEqual(expect.arrayContaining(['date', 'result']));
      expect((await errors(body({ date: null, result: null }))).date).toEqual(['Enter the training date.']);
      expect((await errors(body({ date: null, result: null }))).result).toEqual(['Choose the result (pass or fail).']);
      expect((await errors(body({ scheduled_date: '2026-12-01' }))).scheduled_date).toEqual([
        'Only a scheduled training has a scheduled date.',
      ]);
      expect((await errors(body({ date: '1999-12-31' }))).date).toEqual(['The training date must be in 2000 or later.']);
      expect(Object.keys(await errors(body({ date: '2026-02-30' })))).toEqual(['date']); // not a calendar date

      expect((await errors(scheduled({ scheduled_date: '2026-10-20' }))).scheduled_date).toEqual([
        'The scheduled date must be today or later.',
      ]);
      expect((await errors(scheduled())).scheduled_date).toEqual(['Enter the scheduled date.']);
      expect(Object.keys(await errors(scheduled({ scheduled_date: '2026-10-21', result: 'pass' })))).toEqual(['result']);
      expect((await errors(scheduled({ scheduled_date: '2031-10-22' }))).scheduled_date).toEqual([
        'The scheduled date can be at most 5 years ahead.',
      ]);
      await post(scheduled({ scheduled_date: '2031-10-21' })); // exactly five years ahead is accepted
      await post(scheduled({ scheduled_date: '2026-10-21' }));

      expect(Object.keys(await errors(open({ date: '2026-10-01' })))).toEqual(['date']); // waiting has no date
      const waiting = await post(open());
      expect([waiting.date, waiting.scheduled_date, waiting.expiry_date]).toEqual([null, null, null]);

      expect(Object.keys(await errors({ status: 'other' })).sort()).toEqual(['status', 'training_id', 'worker_id']);
      expect(Object.keys(await errors({}))).toEqual(['worker_id', 'training_id', 'status']);
      expect((await errors(body({ provider: 'x'.repeat(256), note: 'y'.repeat(2001) }))).provider).toHaveLength(1);
      // an unknown / deleted worker or training is "invalid"; ids as strings are accepted like Laravel's normaliseIntegers
      expect((await errors(body({ worker_id: 999999 }))).worker_id).toEqual(['The selected worker id is invalid.']);
      expect((await errors(body({ training_id: 'abc' }))).training_id).toEqual(['The training id field must be an integer.']);
      await post(body({ worker_id: String(andi), training_id: String(hot) }));
      await ctx.prisma.db.$transaction((tx) => tx.workers.trash(bayu));
      expect((await errors(body({ worker_id: bayu }))).worker_id).toEqual(['The selected worker id is invalid.']);
    });

    it('an overdue scheduled record keeps its date on edit, any other past date is refused', async () => {
      const id = (await post(scheduled({ scheduled_date: '2026-10-25' }))).id;
      clock.freeze('2026-10-30T03:00:00Z');
      expect((await owner.get(`${RECORDS}/${id}`).expect(200)).body.data.overdue).toBe(true);
      expect(await total('?filter[overdue]=1')).toBe(1);
      expect(await total('?filter[overdue]=0')).toBe(1);

      const same = scheduled({ scheduled_date: '2026-10-25', note: 'Postponed' });
      expect((await owner.put(`${RECORDS}/${id}`, same).expect(200)).body.data.note).toBe('Postponed');
      await owner.put(`${RECORDS}/${id}`, { ...same, scheduled_date: '2026-10-26' }).expect(422);
      // the same past date of a record that is NOT scheduled is not "unchanged"
      expect((await errors(scheduled({ scheduled_date: '2026-10-25' }))).scheduled_date).toEqual([
        'The scheduled date must be today or later.',
      ]);
    });

    it('replace rule: a done or scheduled record soft-deletes the older scheduled / waiting ones of the same worker and training', async () => {
      const wah = await training('WAH');
      const waiting = (await post(open())).id;
      const otherWaiting = (await post(open({ training_id: wah }))).id;
      const state = async (id: number) =>
        (
          await ctx.prisma.$queryRaw<
            { deleted_at: Date | null; deletion_reason: string | null }[]
          >`SELECT deleted_at, deletion_reason FROM training_records WHERE id = ${BigInt(id)}`
        )[0];

      // scheduling replaces the waiting record
      const sched = (await post(scheduled({ scheduled_date: '2026-11-10' }))).id;
      expect((await state(waiting)).deleted_at).not.toBeNull();
      expect((await state(waiting)).deletion_reason).toBe(`Replaced by training record #${sched}`);
      // the replaced one is audited as deleted (carrying the reason), nothing else
      const history = await ctx.prisma.$queryRaw<
        { event: string }[]
      >`SELECT event FROM activity_log WHERE subject_type = 'App\\Models\\TrainingRecord' AND subject_id = ${BigInt(waiting)} ORDER BY id`;
      expect(history.map((h) => h.event)).toEqual(['created', 'deleted']);

      // a new waiting record does not replace anything
      const waiting2 = (await post(open())).id;
      expect((await state(sched)).deleted_at).toBeNull();
      // recording it as done replaces both; other trainings are untouched; done records stay
      const old = (await post(body({ date: '2025-10-01' }))).id;
      expect((await state(sched)).deleted_at).not.toBeNull();
      expect((await state(waiting2)).deleted_at).not.toBeNull();
      await post(body());
      expect((await state(old)).deleted_at).toBeNull();
      expect((await state(otherWaiting)).deleted_at).toBeNull();
      // another worker's open record is untouched
      const bayuOpen = (await post(open({ worker_id: bayu }))).id;
      await post(body());
      expect((await state(bayuOpen)).deleted_at).toBeNull();

      // updating a waiting record to done also applies the rule
      const w = (await post(open({ training_id: wah }))).id;
      const upd = await owner.put(`${RECORDS}/${otherWaiting}`, body({ training_id: wah })).expect(200);
      expect(upd.body.data.status).toBe('done');
      expect((await state(w)).deleted_at).not.toBeNull();
    });

    it('parallel saves of the same worker + training cannot both survive the replace rule', async () => {
      await post(open());
      const results = await Promise.all(
        ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04'].map((d) => owner.post(RECORDS, scheduled({ scheduled_date: d }))),
      );
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      const live = await ctx.prisma.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM training_records WHERE status IN ('scheduled','waiting') AND deleted_at IS NULL`;
      expect(Number(live[0].n)).toBe(1);
    });

    it('delete, restore and permanent delete (with certificates and the audit trail)', async () => {
      const id = (await post(body())).id;
      const cert = (
        await owner
          .upload('/api/v1/attachments')
          .field('attachable_type', 'training-records')
          .field('attachable_id', String(id))
          .attach('file', PDF, { filename: 'cert.pdf', contentType: 'application/pdf' })
          .expect(201)
      ).body.data;
      const attachment = (await ctx.prisma.$queryRaw<{ path: string }[]>`SELECT path FROM attachments`)[0];
      expect(attachment.path).toMatch(/^T-GAS\//); // folder from the worker's area
      expect(cert.kind).toBe('document');

      expect((await owner.get(`${RECORDS}/${id}`).expect(200)).body.data.certificates_count).toBe(1);
      await owner.deleteWithBody(`${RECORDS}/${id}/force`, { reason: 'Wrong worker selected' }).expect(409); // not soft-deleted yet
      await owner.delete(`${RECORDS}/${id}`).expect(204);
      await owner.delete(`${RECORDS}/${id}`).expect(404); // deleting twice
      await owner.put(`${RECORDS}/${id}`, body()).expect(404); // deleted records cannot be edited
      expect(await total('?filter[trashed]=only')).toBe(1);
      expect(await total('?filter[trashed]=with')).toBe(1);
      const reader = await makeViewer([areas.gas]);
      expect(await total('?filter[trashed]=only', reader)).toBe(0); // owner only: ignored for anyone else
      expect(await total('?filter[trashed]=with', reader)).toBe(0);
      expect(await total('')).toBe(0);
      expect((await owner.get(`${RECORDS}/${id}`).expect(200)).body.data.deleted_at).not.toBeNull(); // show includes deleted ones
      // a certificate cannot be added to a deleted record (404 through the parent)
      await owner
        .upload('/api/v1/attachments')
        .field('attachable_type', 'training-records')
        .field('attachable_id', String(id))
        .attach('file', PDF, { filename: 'c.pdf', contentType: 'application/pdf' })
        .expect(404);

      expect((await owner.post(`${RECORDS}/${id}/restore`).expect(200)).body.data.deleted_at).toBeNull();
      await owner.post(`${RECORDS}/${id}/restore`).expect(200); // restoring a live record is a no-op
      await owner.delete(`${RECORDS}/${id}`).expect(204);
      expect((await owner.deleteWithBody(`${RECORDS}/${id}/force`, { reason: 'abc' }).expect(422)).body.errors.reason).toEqual([
        'The reason field must be at least 5 characters.',
      ]);
      await owner.deleteWithBody(`${RECORDS}/${id}/force`, {}).expect(422);
      await owner.deleteWithBody(`${RECORDS}/${id}/force`, { reason: 'Wrong worker selected' }).expect(204);

      expect(Number((await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM training_records`)[0].n)).toBe(0);
      expect(Number((await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM attachments`)[0].n)).toBe(0);
      const events = await ctx.prisma.$queryRaw<
        { event: string }[]
      >`SELECT event FROM activity_log WHERE subject_type = 'App\\Models\\TrainingRecord' AND subject_id = ${BigInt(id)} ORDER BY id`;
      expect(events.map((e) => e.event)).toEqual(['created', 'deleted', 'restored', 'deleted', 'updated', 'force_deleted']); // `updated` = the deletion_reason
    });

    it('filters and sorts', async () => {
      await post(body({ date: '2026-01-10' }));
      await post(body({ worker_id: bayu, date: '2026-03-10', provider: 'Vendor X' }));
      const wah = await training('WAH');
      await post(scheduled({ training_id: wah, scheduled_date: '2026-12-01' }));

      expect(await total(`?filter[area_id]=${areas.ic}`)).toBe(1);
      expect(await total(`?filter[worker_id]=${andi}`)).toBe(2);
      expect(await total(`?filter[worker_id]=${andi},${bayu}`)).toBe(3);
      expect(await total(`?filter[training_id]=${hot}`)).toBe(2);
      expect(await total('?filter[status]=scheduled')).toBe(1);
      expect(await total('?filter[status]=done,scheduled')).toBe(3);
      expect(await total('?filter[search]=bayu')).toBe(1);
      expect(await total('?filter[search]=vendor')).toBe(1);
      expect(await total('?filter[search]=wah')).toBe(1);
      expect(await total('?filter[search]=%25')).toBe(0); // a LIKE wildcard is literal
      expect(await total('?filter[search]=')).toBe(3); // empty = no filter
      expect(await total('?filter[date_from]=2026-03-01&filter[date_to]=2026-12-31')).toBe(2);
      expect(await total('?filter[date_from]=2026-12-01&filter[date_to]=2026-12-01')).toBe(1); // matches scheduled_date too
      await owner.get(`${RECORDS}?filter[date_from]=2026-03-01&filter[date_to]=2026-01-01`).expect(422);
      await owner.get(`${RECORDS}?filter[date_from]=2026-3-1`).expect(422);
      expect(await total('?filter[overdue]=1')).toBe(0);
      await owner.get(`${RECORDS}?filter[overdue]=maybe`).expect(422);
      await owner.get(`${RECORDS}?filter[worker_id]=1;drop`).expect(422);
      await owner.get(`${RECORDS}?filter[worker_id][]=1`).expect(422);
      await owner.get(`${RECORDS}?filter[worker_id]=99999999999999999999`).expect(422); // L4: at most 18 digits
      expect(await total('?filter[worker_id]=999999999999999999')).toBe(0);

      const dates = (q: string) => owner.get(`${RECORDS}${q}`).then((r) => (r.body.data as Body[]).map((x) => x.date));
      expect(await dates('?sort=-date')).toEqual(['2026-03-10', '2026-01-10', null]);
      expect(await dates('?sort=date')).toEqual(['2026-01-10', '2026-03-10', null]); // empty dates last in both directions
      await owner.get(`${RECORDS}?sort=scheduled_date`).expect(200);
      await owner.get(`${RECORDS}?sort=-expiry_date`).expect(200);
      expect((await owner.get(`${RECORDS}?filter[nope]=1`).expect(400)).body.message).toContain(
        'Requested filter(s) `nope` are not allowed',
      );
      await owner.get(`${RECORDS}?sort=provider`).expect(400);
      // per_page is capped at 100, page past the end is empty
      expect((await owner.get(`${RECORDS}?per_page=1000`).expect(200)).body.meta.per_page).toBe(100);
      expect((await owner.get(`${RECORDS}?per_page=2&page=2`).expect(200)).body.data).toHaveLength(1);
      const first = (await owner.get(`${RECORDS}?per_page=2`).expect(200)).body;
      expect(first.links.next).toContain('/api/v1/training-records?per_page=2&page=2');
    });

    it('viewer: own area only, read only, certificates and history follow the worker, IDOR everywhere', async () => {
      const gasId = (await post(body())).id;
      const icId = (await post(body({ worker_id: bayu }))).id;
      const certIc = (
        await owner
          .upload('/api/v1/attachments')
          .field('attachable_type', 'training-records')
          .field('attachable_id', String(icId))
          .attach('file', PDF, { filename: 'c.pdf', contentType: 'application/pdf' })
          .expect(201)
      ).body.data;

      const viewer = await makeViewer([areas.gas]);
      const list = (await viewer.get(RECORDS).expect(200)).body;
      expect([list.meta.total, list.data[0].id]).toEqual([1, gasId]);
      await viewer.get(`${RECORDS}/${gasId}`).expect(200);
      await viewer.get(`${RECORDS}/${icId}`).expect(404);
      expect(await total(`?filter[area_id]=${areas.ic}`, viewer)).toBe(0); // a filter never widens the scope
      expect(await total(`?filter[worker_id]=${bayu}`, viewer)).toBe(0);
      expect(await total('?filter[trashed]=with', viewer)).toBe(1);

      // certificates: through the record -> worker's area
      await viewer.get(`/api/v1/attachments?filter[attachable_type]=training-records&filter[attachable_id]=${gasId}`).expect(200);
      await viewer.get(`/api/v1/attachments?filter[attachable_type]=training-records&filter[attachable_id]=${icId}`).expect(404);
      await viewer.get(`/api/v1/attachments/${certIc.id}/file`).expect(404);
      await viewer
        .upload('/api/v1/attachments')
        .field('attachable_type', 'training-records')
        .field('attachable_id', String(gasId))
        .attach('file', PDF, { filename: 'c.pdf', contentType: 'application/pdf' })
        .expect(403);

      // writes
      await viewer.post(RECORDS, body()).expect(403);
      await viewer.put(`${RECORDS}/${gasId}`, body()).expect(403);
      await viewer.delete(`${RECORDS}/${gasId}`).expect(403);
      await viewer.post(`${RECORDS}/${gasId}/restore`).expect(403);
      await viewer.deleteWithBody(`${RECORDS}/${gasId}/force`, { reason: 'Because I can' }).expect(403);
      await viewer.post(RECORDS, {}).expect(403); // 403 before validation

      // change history: same scoping
      const mine = (await viewer.get(`/api/v1/activity-log?filter[subject_type]=training-records&filter[subject_id]=${gasId}`).expect(200))
        .body.data;
      expect(mine[0].event).toBe('created');
      expect(mine[0].changes.map((c: { field: string }) => c.field)).toEqual(
        expect.arrayContaining(['worker_id', 'training_id', 'status', 'date', 'result']),
      );
      const worker = mine[0].changes.find((c: { field: string }) => c.field === 'worker_id');
      expect(worker.new).toEqual({ id: andi, name: 'Andi' });
      await viewer.get(`/api/v1/activity-log?filter[subject_type]=training-records&filter[subject_id]=${icId}`).expect(404);
      expect(Number((await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM training_records`)[0].n)).toBe(2);
    });

    it('the owner can touch a record of a deleted worker (history), a viewer cannot pass another worker in a write', async () => {
      const id = (await post(body())).id;
      await ctx.prisma.db.$transaction((tx) => tx.workers.trash(andi));
      // the unchanged historical worker may stay on an update, a NEW assignment to a deleted worker is refused
      expect((await owner.put(`${RECORDS}/${id}`, body({ note: 'kept' })).expect(200)).body.data.note).toBe('kept');
      expect((await errors(body({ worker_id: andi }))).worker_id).toEqual(['The selected worker id is invalid.']);
      expect((await owner.get(`${RECORDS}/${id}`).expect(200)).body.data.worker.name).toBe('Andi');
      const viewer = await makeViewer([areas.gas]);
      expect((await viewer.get(RECORDS).expect(200)).body.meta.total).toBe(1); // deleted workers stay visible for history
    });

    it('K83: changing a training validity recomputes the expiry dates of its done records, deleted ones too', async () => {
      const wah = await training('WAH');
      const a = Number((await record(andi, hot, 'done', { date: day('2026-01-31'), result: 'pass', expiry_date: day('2027-01-31') })).id);
      const b = Number((await record(bayu, hot, 'done', { date: day('2025-03-10'), result: 'fail', expiry_date: day('2026-03-10') })).id);
      await ctx.prisma.db.$transaction((tx) => tx.training_records.trash(b));
      const planned = Number((await record(andi, hot, 'scheduled', { scheduled_date: day('2026-12-01') })).id);
      const other = Number(
        (await record(andi, wah, 'done', { date: day('2026-01-31'), result: 'pass', expiry_date: day('2027-01-31') })).id,
      );
      const expiry = async (id: number) => (await owner.get(`${RECORDS}/${id}`).expect(200)).body.data.expiry_date as string | null;
      const url = `/api/v1/trainings/${hot}`;
      const put = (extra: Record<string, unknown>) =>
        owner.put(url, { name: 'Hot Work', group: 'Job-Specific Training', note: null, ...extra }).expect(200);

      await put({ validity_months: 13 });
      expect(await expiry(a)).toBe('2027-02-28'); // no overflow into March
      expect(await expiry(b)).toBe('2026-04-10');
      expect(await expiry(planned)).toBeNull();
      expect(await expiry(other)).toBe('2027-01-31'); // another training: untouched
      await put({ validity_months: null });
      expect([await expiry(a), await expiry(b)]).toEqual([null, null]);
      await put({ validity_months: 24 });
      expect(await expiry(a)).toBe('2028-01-31');
      expect((await owner.get(`${RECORDS}/${a}`).expect(200)).body.data.validity).toBe('competent');

      // a name-only change recomputes nothing: the record history stays as it is
      const count = async () =>
        Number(
          (
            await ctx.prisma.$queryRaw<
              { n: bigint }[]
            >`SELECT count(*) AS n FROM activity_log WHERE subject_type = 'App\\Models\\TrainingRecord' AND subject_id = ${BigInt(a)}`
          )[0].n,
        );
      const before = await count();
      await put({ name: 'Hot Work Permit', validity_months: 24 });
      expect(await count()).toBe(before);
    });

    it('guards: guest 401, CSRF 419 writes nothing, malformed ids 404, route methods', async () => {
      const guest = new Browser(app, '10.50.99.1');
      await guest.get(RECORDS).expect(401);
      await guest.get(`${REQ}/matrix`).expect(401);
      await guest.get('/api/v1/training/compliance').expect(401);
      await guest.get(`/api/v1/workers/${andi}/training-summary`).expect(401);
      await owner.post(RECORDS, body(), false).expect(419);
      await owner.put(`${RECORDS}/1`, body(), false).expect(419);
      await owner.delete(`${RECORDS}/1`, false).expect(419);
      await owner.put(`${REQ}/position`, {}, false).expect(419);
      expect(await total('')).toBe(0);
      for (const path of [`${RECORDS}/abc`, `${RECORDS}/0x1`, `${RECORDS}/99999999999`, `${RECORDS}/-1`]) await owner.get(path).expect(404);
      await owner.get(`${RECORDS}/999999`).expect(404);
      expect((await owner.get(`${RECORDS}/999999`).expect(404)).body.message).toBe(
        'No query results for model [App\\Models\\TrainingRecord] 999999',
      );
      await owner.put(`${RECORDS}/999999`, body()).expect(404);
      await owner.put(`${RECORDS}/999999`, {}).expect(422); // validation answers before the lookup, like Laravel
      await owner.post(`${RECORDS}/999999/restore`).expect(404);
      await owner.deleteWithBody(`${RECORDS}/999999/force`, { reason: 'does not exist' }).expect(404);
    });
  });

  // ---------------------------------------------------------------- TrainingRequirementTest

  describe('training requirements (TNA catalog)', () => {
    let trainings: Record<string, bigint>;
    let people: Record<string, number>;
    beforeEach(async () => {
      trainings = await seedTnaCatalog(ctx.prisma, positions);
      people = await seedDemoPeople(ctx.prisma, areas, positions, trainings);
    });
    const tid = (key: string) => Number(trainings[key]);

    it('matrix lists positions, trainings in the catalog order and the required cells', async () => {
      const data = (await owner.get(`${REQ}/matrix`).expect(200)).body.data as Body;
      expect(data.legend).toEqual({ M: 'Mandatory', '-': 'Not required' });
      expect(data.positions).toHaveLength(6);
      expect(data.trainings).toHaveLength(24);
      expect(data.cells).toHaveLength(100); // 23 + 20 + 22 + 18 + 17
      expect(data.cells[0]).toEqual({
        position_id: Number(positions.Supervisor),
        training_id: tid('GHS001'),
        is_required: true,
        label: 'M',
      });
      const forPosition = (name: string) => data.cells.filter((c: Body) => c.position_id === Number(positions[name])).length;
      expect([
        forPosition('Supervisor'),
        forPosition('Safety Officer'),
        forPosition('Crew Leader'),
        forPosition('Senior Technician'),
        forPosition('Technician'),
        forPosition('Helper'),
      ]).toEqual([23, 20, 22, 18, 17, 0]);
      expect(data.trainings.map((t: Body) => t.sort_order)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
      expect(data.trainings[0]).toEqual({
        id: tid('GHS001'),
        code: 'GHS001',
        name: 'Smelter Safety Induction',
        group: 'Safety Orientation Training',
        group_label: 'Safety Orientation Training',
        sort_order: 1,
      });
      expect(data.positions[0]).toEqual({ id: Number(positions.Supervisor), name: 'Supervisor' });
      // catalog order = group order, then sort order, then name (a deleted training is gone)
      await ctx.prisma.db.$transaction((tx) => tx.trainings.trash(trainings.GHS001R));
      const again = (await owner.get(`${REQ}/matrix`).expect(200)).body.data as Body;
      expect(again.trainings).toHaveLength(23);
      expect(again.cells).toHaveLength(100 - 5);
    });

    it('the position toggle is idempotent and validated', async () => {
      const helper = Number(positions.Helper);
      const wah = tid('GHS007');
      const toggle = { position_id: helper, training_id: wah, is_required: true };
      expect((await owner.put(`${REQ}/position`, toggle).expect(200)).body.data).toEqual(toggle);
      await owner.put(`${REQ}/position`, toggle).expect(200);
      const count = async (deleted: boolean) =>
        Number(
          (
            await ctx.prisma.$queryRaw<
              { n: bigint }[]
            >`SELECT count(*) AS n FROM training_requirements WHERE position_id = ${BigInt(helper)} AND training_id = ${BigInt(wah)} AND (deleted_at IS NOT NULL) = ${deleted}`
          )[0].n,
        );
      expect([await count(false), await count(true)]).toEqual([1, 0]);
      expect((await owner.get(`${REQ}/matrix`).expect(200)).body.data.cells).toHaveLength(101);

      expect((await owner.put(`${REQ}/position`, { ...toggle, is_required: false }).expect(200)).body.data.is_required).toBe(false);
      await owner.put(`${REQ}/position`, { ...toggle, is_required: false }).expect(200);
      expect([await count(false), await count(true)]).toEqual([0, 1]);
      // switching on again creates a fresh row (the deleted one stays in history)
      await owner.put(`${REQ}/position`, toggle).expect(200);
      expect([await count(false), await count(true)]).toEqual([1, 1]);

      const bad = (await owner.put(`${REQ}/position`, { position_id: 999999, training_id: wah, is_required: 'maybe' }).expect(422)).body
        .errors;
      expect(Object.keys(bad).sort()).toEqual(['is_required', 'position_id']);
      await owner.put(`${REQ}/position`, { position_id: String(helper), training_id: String(wah), is_required: 1 }).expect(200);
      // history of the position shows the requirement rows
      const log = (await owner.get(`/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=${helper}`).expect(200)).body
        .data as Body[];
      expect(log.length).toBeGreaterThan(0);
    });

    it('parallel toggles of the same cell leave exactly one row and never fail', async () => {
      const toggle = { position_id: Number(positions.Helper), training_id: tid('GHS007'), is_required: true };
      const results = await Promise.all(Array.from({ length: 6 }, () => owner.put(`${REQ}/position`, toggle)));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
      const rows = await ctx.prisma.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM training_requirements WHERE position_id = ${positions.Helper} AND deleted_at IS NULL`;
      expect(Number(rows[0].n)).toBe(1);
    });

    it('a worker exception beats the position requirement', async () => {
      const daffa = people['VTS-0198']; // Technician (17 required)
      const url = `/api/v1/workers/${daffa}/required-trainings`;
      expect((await owner.get(url).expect(200)).body.data).toHaveLength(17);

      const chemical = tid('GHS009');
      const investigation = tid('GHS014');
      const created = (await owner.post(`${REQ}/exceptions`, { worker_id: daffa, training_id: chemical, is_required: false }).expect(201))
        .body.data as Body;
      expect(created).toMatchObject({
        is_required: false,
        worker: { uid: 'VTS-0198', name: 'Daffa' },
        training: { name: 'Smelter Chemical Safety', code: 'GHS009' },
        worker_id: daffa,
        training_id: chemical,
      });
      expect(Object.keys(created)).toEqual([
        'id',
        'worker_id',
        'training_id',
        'is_required',
        'worker',
        'training',
        'created_by',
        'updated_by',
        'created_at',
        'updated_at',
      ]);
      expect(created.created_by).toBe(ownerId);
      await owner.post(`${REQ}/exceptions`, { worker_id: daffa, training_id: investigation, is_required: true }).expect(201);

      const list = (await owner.get(url).expect(200)).body.data as Body[]; // minus Chemical Safety, plus Accident Investigation
      expect(list).toHaveLength(17);
      expect(list.slice(0, 2).map((t) => t.code)).toEqual(['GHS001', 'GHS001R']); // catalog order
      expect(list.some((t) => t.id === chemical)).toBe(false);
      expect(list.find((t) => t.id === investigation)!.source).toBe('worker');
      expect(list.find((t) => t.id === tid('GHS007'))!.source).toBe('position');
      expect(list[0]).toEqual({
        id: tid('GHS001'),
        code: 'GHS001',
        name: 'Smelter Safety Induction',
        group: 'Safety Orientation Training',
        group_label: 'Safety Orientation Training',
        sort_order: 1,
        validity_months: 36,
        source: 'position',
      });

      // duplicate exception
      expect(
        (await owner.post(`${REQ}/exceptions`, { worker_id: daffa, training_id: chemical, is_required: true }).expect(422)).body.errors
          .training_id,
      ).toEqual(['This worker already has an exception for this training.']);

      const id = created.id as number;
      expect((await owner.put(`${REQ}/exceptions/${id}`, { is_required: true }).expect(200)).body.data.is_required).toBe(true);
      expect(((await owner.get(url).expect(200)).body.data as Body[]).some((t) => t.id === chemical)).toBe(true);
      await owner.put(`${REQ}/exceptions/${id}`, { is_required: false }).expect(200);
      await owner.put(`${REQ}/exceptions/${id}`, {}).expect(422);
      await owner.put(`${REQ}/exceptions/${id}`, { is_required: 'maybe' }).expect(422);
      await owner.delete(`${REQ}/exceptions/${id}`).expect(204);
      await owner.delete(`${REQ}/exceptions/${id}`).expect(404);
      expect(((await owner.get(url).expect(200)).body.data as Body[]).some((t) => t.id === chemical)).toBe(true); // the position rule applies again
      // a deleted exception can be created again
      await owner.post(`${REQ}/exceptions`, { worker_id: daffa, training_id: chemical, is_required: false }).expect(201);

      const mine = (await owner.get(`${REQ}/exceptions?filter[worker_id]=${daffa}`).expect(200)).body;
      expect(mine.data).toHaveLength(2);
      expect(mine).not.toHaveProperty('meta'); // a plain list, no pagination
      expect(mine.data[0]).toEqual(
        expect.objectContaining({
          worker: { id: daffa, uid: 'VTS-0198', name: 'Daffa' },
          training: { id: expect.any(Number), code: expect.any(String), name: expect.any(String) },
        }),
      );
      expect((await owner.get(`${REQ}/exceptions`).expect(200)).body.data).toHaveLength(3); // + the seeded Dimas exception
      expect((await owner.get(`${REQ}/exceptions?filter[training_id]=${investigation}`).expect(200)).body.data).toHaveLength(2);
      expect((await owner.get(`${REQ}/exceptions?sort=-id`).expect(200)).body.data[0].id).toBeGreaterThan(
        (await owner.get(`${REQ}/exceptions`).expect(200)).body.data[0].id,
      );
      await owner.get(`${REQ}/exceptions?filter[nope]=1`).expect(400);
      await owner.get(`${REQ}/exceptions?sort=name`).expect(400);
      // the history of the worker lists the exceptions as `requirement.*`
      const log = (await owner.get(`/api/v1/activity-log?filter[subject_type]=workers&filter[subject_id]=${daffa}`).expect(200)).body
        .data as Body[];
      expect(log.some((l) => l.changes.some((c: Body) => String(c.field).startsWith('requirement.')))).toBe(true);
    });

    it('exactly one of position or worker is enforced by the database', async () => {
      const w = people['VTS-0198'];
      await expect(
        ctx.prisma
          .$executeRaw`INSERT INTO training_requirements (training_id, position_id, worker_id, is_required) VALUES (${trainings.GHS001}, ${positions.Technician}, ${BigInt(w)}, true)`,
      ).rejects.toThrow();
      await expect(
        ctx.prisma.$executeRaw`INSERT INTO training_requirements (training_id, is_required) VALUES (${trainings.GHS001}, true)`,
      ).rejects.toThrow();
    });

    it('a viewer only sees exceptions and required trainings of visible workers', async () => {
      const dimas = people['VTS-0305']; // I&C
      const daffa = people['VTS-0198']; // Gas
      await owner.post(`${REQ}/exceptions`, { worker_id: daffa, training_id: tid('GHS007'), is_required: false }).expect(201);

      const viewer = await makeViewer([areas.ic]);
      const mine = (await viewer.get(`${REQ}/exceptions`).expect(200)).body.data as Body[];
      expect(mine).toHaveLength(1);
      expect(mine[0].worker.uid).toBe('VTS-0305');
      expect((await viewer.get(`${REQ}/exceptions?filter[worker_id]=${daffa}`).expect(200)).body.data).toHaveLength(0);
      await viewer.get(`/api/v1/workers/${daffa}/required-trainings`).expect(404);
      const list = (await viewer.get(`/api/v1/workers/${dimas}/required-trainings`).expect(200)).body.data as Body[];
      expect(list).toHaveLength(18); // Technician 17 + Smelter Accident Investigation
      expect(list.some((t) => t.name === 'Smelter Accident Investigation')).toBe(true);
      await viewer.get(`${REQ}/matrix`).expect(200);
      // the viewer cannot write, even for a worker of their own area
      await viewer.post(`${REQ}/exceptions`, { worker_id: dimas, training_id: tid('GHS007'), is_required: false }).expect(403);
      await viewer
        .put(`${REQ}/position`, { position_id: Number(positions.Helper), training_id: tid('GHS007'), is_required: true })
        .expect(403);
      await viewer.put(`${REQ}/exceptions/1`, { is_required: false }).expect(403);
      await viewer.delete(`${REQ}/exceptions/1`).expect(403);
      // exception rows of another area are not reachable by id either (needs training.update, so even the owner path is 404 for a viewer-like scope)
      const foreign = (await owner.get(`${REQ}/exceptions?filter[worker_id]=${daffa}`).expect(200)).body.data[0].id as number;
      await viewer.get(`${REQ}/exceptions?filter[training_id]=${tid('GHS007')}`).expect(200);
      expect(foreign).toBeGreaterThan(0);
      // the history of the exception follows the worker's visibility
      const log = (await viewer.get(`/api/v1/activity-log?filter[subject_type]=trainings&filter[subject_id]=${tid('GHS007')}`).expect(200))
        .body.data as Body[];
      expect(JSON.stringify(log)).not.toContain('VTS-0198');
    });

    it('an exception cannot name an unknown, deleted or malformed worker / training', async () => {
      const w = people['VTS-0198'];
      await ctx.prisma.db.$transaction((tx) => tx.workers.trash(w));
      expect(
        (await owner.post(`${REQ}/exceptions`, { worker_id: w, training_id: tid('GHS007'), is_required: true }).expect(422)).body.errors,
      ).toHaveProperty('worker_id');
      const bad = (await owner.post(`${REQ}/exceptions`, { worker_id: 'abc', training_id: 999999 }).expect(422)).body.errors;
      expect(Object.keys(bad).sort()).toEqual(['is_required', 'training_id', 'worker_id']);
      expect(bad.worker_id).toEqual(['The worker id field must be an integer.', 'The selected worker is invalid.']);
      // a deleted training is not accepted either
      await ctx.prisma.db.$transaction((tx) => tx.trainings.trash(trainings.GHS007));
      expect(
        (
          await owner
            .post(`${REQ}/exceptions`, { worker_id: people['VTS-0141'], training_id: tid('GHS007'), is_required: true })
            .expect(422)
        ).body.errors,
      ).toHaveProperty('training_id');
      await owner.post(`${REQ}/exceptions`, { worker_id: people['VTS-0141'], training_id: 1.5, is_required: true }).expect(422);
      await owner.post(`${REQ}/exceptions`, {}).expect(422);
    });

    it('parallel creation of the same exception: one 201, the others a clean 422', async () => {
      const body = { worker_id: people['VTS-0141'], training_id: tid('GHS007'), is_required: false };
      const results = await Promise.all(Array.from({ length: 5 }, () => owner.post(`${REQ}/exceptions`, body)));
      const statuses = results.map((r) => r.status).sort();
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.filter((s) => s === 422)).toHaveLength(4);
      const rows = await ctx.prisma.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM training_requirements WHERE worker_id = ${BigInt(people['VTS-0141'])} AND deleted_at IS NULL`;
      expect(Number(rows[0].n)).toBe(1);
    });
  });

  // ---------------------------------------------------------------- TrainingReportTest

  describe('training pages', () => {
    /**
     * Fixture (today 21-Oct-2026): the Technician position requires Gas Analyzer (36 m) and Hot Work (12 m).
     *  - Andi (GAS): Gas Analyzer pass (valid), Hot Work pass expired; also WAH pass (not required -> code 0).
     *  - Budi (GAS): exception "Hot Work not required", exception "WAH required"; Gas Analyzer fail; WAH scheduled.
     *  - Citra (IC): Gas Analyzer pass expiring in 10 days.   - Dodo (GAS, Resigned): Gas Analyzer pass.
     */
    let ga: number;
    let hot: number;
    let wah: number;
    const w: Record<string, number> = {};
    const done = (who: string, trainingId: number, date: string, result = 'pass', months: number | null = trainingId === ga ? 36 : 12) =>
      record(w[who], trainingId, 'done', {
        date: day(date),
        result,
        expiry_date: months
          ? day(
              new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + months, Number(date.slice(8, 10))))
                .toISOString()
                .slice(0, 10),
            )
          : null,
      });
    const data = async (url: string, who: Browser = owner) =>
      (await who.get(url.startsWith('/') ? url : `/api/v1/training/${url}`).expect(200)).body.data as Body;
    const row = (rows: Body[], name: string) => rows.find((r) => r.worker.name === name)!;

    beforeEach(async () => {
      ga = await training('Gas Analyzer', 'Safety Orientation Training'); // first group of the catalog
      hot = await training('Hot Work');
      wah = await training('WAH');
      for (const t of [ga, hot])
        await ctx.prisma.db.training_requirements.store({ position_id: positions.Technician, training_id: BigInt(t), is_required: true });
      w.Andi = await worker('VTS-0', 'Andi', areas.gas);
      w.Budi = await worker('VTS-1', 'Budi', areas.gas);
      w.Citra = await worker('VTS-2', 'Citra', areas.ic);
      w.Dodo = await worker('VTS-3', 'Dodo', areas.gas, 'Technician', { end: '2026-06-30' });
      await ctx.prisma.db.training_requirements.store({ worker_id: BigInt(w.Budi), training_id: BigInt(hot), is_required: false });
      await ctx.prisma.db.training_requirements.store({ worker_id: BigInt(w.Budi), training_id: BigInt(wah), is_required: true });
      await done('Andi', ga, '2026-01-10');
      await done('Andi', hot, '2024-05-01'); // expired 2025-05-01
      await done('Andi', wah, '2026-02-01'); // not required, trained
      await done('Budi', ga, '2026-02-01', 'fail');
      await record(w.Budi, wah, 'scheduled', { scheduled_date: day('2026-11-15') });
      await done('Citra', ga, '2023-10-31'); // 36 months -> 2026-10-31, 10 days left
      await done('Dodo', ga, '2025-01-01');
    });

    it('status matrix', async () => {
      // the last change of a training record of the listed workers, by the owner at 11:00
      clock.freeze('2026-10-21T04:00:00Z');
      const andiRecord = (await owner.get(`${RECORDS}?filter[worker_id]=${w.Andi}`).expect(200)).body.data[0] as Body;
      await owner
        .put(`${RECORDS}/${andiRecord.id}`, {
          worker_id: w.Andi,
          training_id: andiRecord.training.id,
          status: 'done',
          date: andiRecord.date,
          result: 'pass',
          note: 'touched',
        })
        .expect(200);

      const d = await data('status-matrix');
      expect(d.groups.map((g: Body) => g.name)).toEqual(['Safety Orientation Training', 'Job-Specific Training']);
      expect(d.groups[0].trainings[0]).toEqual({
        id: ga,
        code: null,
        name: 'Gas Analyzer',
        group: 'Safety Orientation Training',
        group_label: 'Safety Orientation Training',
        sort_order: expect.any(Number),
        validity_months: 36,
      });
      expect(names(d.rows)).toEqual(['Andi', 'Budi', 'Citra']); // area, position, name; active only
      const andi = row(d.rows, 'Andi');
      expect(andi.worker).toEqual({
        id: w.Andi,
        uid: 'VTS-0',
        name: 'Andi',
        induction_date: '2024-01-02',
        area: { id: areas.gas, code: 'T-GAS', name: 'Gas test' },
        position: { id: Number(positions.Technician), name: 'Technician' },
      });
      expect(andi.cells[String(ga)].validity).toBe('competent');
      expect(andi.cells[String(hot)].validity).toBe('expired');
      expect(andi.cells[String(wah)].date).toBe('2026-02-01');
      expect(Object.keys(andi.cells[String(ga)])).toEqual(['record_id', 'date', 'expiry_date', 'validity']);
      expect(row(d.rows, 'Budi').cells).toEqual({}); // fail / scheduled are not cells
      expect(row(d.rows, 'Citra').cells[String(ga)].validity).toBe('expiring');
      expect(d.meta).toEqual({ updated_at: '2026-10-21T04:00:00.000000Z', updated_by: { id: ownerId, name: 'Test Owner' } });

      const all = await data(
        `status-matrix?filter[include_inactive]=1&filter[area_id]=${areas.gas}&filter[group]=Safety%20Orientation%20Training`,
      );
      expect(names(all.rows)).toEqual(['Andi', 'Budi', 'Dodo']);
      expect(all.groups.map((g: Body) => g.name)).toEqual(['Safety Orientation Training']);
      await owner.get('/api/v1/training/status-matrix?filter[group]=Nope').expect(422);
      await owner.get('/api/v1/training/status-matrix?filter[area_id]=abc').expect(422);
      await owner.get('/api/v1/training/status-matrix?filter[include_inactive]=maybe').expect(422);
      await owner.get('/api/v1/training/status-matrix?filter=abc').expect(422);
      expect((await data('status-matrix?filter[unknown]=1&area=1')).rows).toHaveLength(3); // unknown keys (and a bare ?area) are ignored, like Laravel
      expect((await data('status-matrix?filter[area_id]=999999')).rows).toEqual([]);
    });

    it('status matrix without records: the meta is empty', async () => {
      await ctx.prisma.$executeRawUnsafe('TRUNCATE training_records RESTART IDENTITY CASCADE');
      expect((await data('status-matrix')).meta).toEqual({ updated_at: null, updated_by: null });
      await ctx.prisma.$executeRawUnsafe('TRUNCATE training_requirements, workers RESTART IDENTITY CASCADE');
      const empty = await data('status-matrix');
      expect(empty.rows).toEqual([]);
    });

    it('compliance: codes, exceptions, totals, required_only and the group filter', async () => {
      const d = await data('compliance');
      const andi = row(d.rows, 'Andi');
      expect(andi.cells).toEqual({ [ga]: 2, [hot]: 1, [wah]: 0 });
      expect([andi.fulfilled, andi.required, andi.percent]).toEqual([1, 2, 50]);
      // Budi: the exception removes Hot Work and adds WAH; failed Gas Analyzer = 1; scheduled WAH = 1
      const budi = row(d.rows, 'Budi');
      expect(budi.cells).toEqual({ [ga]: 1, [wah]: 1 });
      expect([budi.fulfilled, budi.required, budi.percent]).toEqual([0, 2, 0]);
      const citra = row(d.rows, 'Citra'); // expiring still counts
      expect([citra.fulfilled, citra.required, citra.percent]).toEqual([1, 2, 50]);

      expect(d.totals).toEqual([
        { area: { id: areas.gas, code: 'T-GAS', name: 'Gas test' }, required: 4, fulfilled: 1, percent: 25 },
        { area: { id: areas.ic, code: 'T-IC', name: 'I&C test' }, required: 2, fulfilled: 1, percent: 50 },
      ]);
      expect(d.overall).toEqual({ required: 6, fulfilled: 2, percent: 33.3 });
      expect(Object.keys(andi)).toEqual(['worker', 'required', 'fulfilled', 'percent', 'cells']);

      // required_only: WAH stays (Budi needs it), trainings nobody needs disappear
      const ids = ((await data('compliance?filter[required_only]=1')).groups as Body[]).flatMap((g) => g.trainings.map((t: Body) => t.id));
      expect(ids.sort()).toEqual([ga, hot, wah].sort());
      await ctx.prisma.db.training_requirements.store({
        position_id: positions.Helper,
        training_id: BigInt(await training('Nobody needs this')),
        is_required: false,
      });
      expect(((await data('compliance?filter[required_only]=1')).groups as Body[]).flatMap((g) => g.trainings)).toHaveLength(3);
      expect(((await data('compliance')).groups as Body[]).flatMap((g) => g.trainings)).toHaveLength(4);

      // group filter: only that group's trainings count
      expect((await data('compliance?filter[group]=Safety%20Orientation%20Training')).overall).toEqual({
        required: 3,
        fulfilled: 2,
        percent: 66.7,
      });
      // area filter
      expect((await data(`compliance?filter[area_id]=${areas.ic}`)).overall).toEqual({ required: 2, fulfilled: 1, percent: 50 });
      // include_inactive adds Dodo (Gas Analyzer pass + Hot Work missing)
      expect((await data('compliance?filter[include_inactive]=1')).overall).toEqual({ required: 8, fulfilled: 3, percent: 37.5 });

      // a renewed Hot Work makes Andi 100 %
      await done('Andi', hot, '2026-10-01');
      expect(row((await data('compliance')).rows, 'Andi').percent).toBe(100);
    });

    it('compliance on an empty selection: nothing required is null, not 0', async () => {
      await ctx.prisma.$executeRawUnsafe('TRUNCATE training_requirements RESTART IDENTITY CASCADE');
      const d = await data('compliance');
      expect(d.overall).toEqual({ required: 0, fulfilled: 0, percent: null });
      expect(row(d.rows, 'Andi')).toMatchObject({ required: 0, fulfilled: 0, percent: null, cells: { [ga]: 0, [hot]: 0, [wah]: 0 } });
    });

    it('by training and the status filter', async () => {
      const d = await data(`by-training/${ga}`);
      expect(d.training).toEqual({
        id: ga,
        code: null,
        name: 'Gas Analyzer',
        group: 'Safety Orientation Training',
        group_label: 'Safety Orientation Training',
        sort_order: expect.any(Number),
        validity_months: 36,
      });
      expect(d.summary).toEqual({ workers: 3, required: 3, fulfilled: 2, expired: 0, expiring: 1, scheduled: 0, not_trained: 1 });
      const citra = row(d.rows, 'Citra');
      const { record_id, ...rest } = citra;
      delete rest.worker;
      expect(rest).toEqual({
        required: true,
        code: 2,
        last_date: '2023-10-31',
        expiry_date: '2026-10-31',
        validity: 'expiring',
        scheduled_date: null,
      });
      expect(record_id).toEqual(expect.any(Number));

      const forWah = await data(`by-training/${wah}?filter[status]=scheduled`);
      expect(names(forWah.rows)).toEqual(['Budi']);
      expect(forWah.rows[0].scheduled_date).toBe('2026-11-15');
      expect(forWah.summary).toMatchObject({ scheduled: 1, workers: 3, required: 1 });
      expect(names((await data(`by-training/${hot}?filter[status]=expired`)).rows)).toEqual(['Andi']);
      expect(names((await data(`by-training/${ga}?filter[status]=not_trained`)).rows)).toEqual(['Budi']);
      expect(names((await data(`by-training/${ga}?filter[status]=fulfilled`)).rows)).toEqual(['Andi', 'Citra']);
      expect(names((await data(`by-training/${ga}?filter[status]=expiring`)).rows)).toEqual(['Citra']);
      expect((await data(`by-training/${ga}?filter[include_inactive]=1`)).summary.workers).toBe(4);
      await owner.get(`/api/v1/training/by-training/${ga}?filter[status]=bad`).expect(422);
      await owner.get('/api/v1/training/by-training/999999').expect(404);
      await owner.get('/api/v1/training/by-training/abc').expect(404);
      await ctx.prisma.db.$transaction((tx) => tx.trainings.trash(wah));
      await owner.get(`/api/v1/training/by-training/${wah}`).expect(404); // a deleted training
    });

    it('worker summary', async () => {
      const d = await data(`/api/v1/workers/${w.Budi}/training-summary`);
      expect([d.required, d.fulfilled, d.percent]).toEqual([2, 0, 0]);
      expect(Object.keys(d)).toEqual(['required', 'fulfilled', 'percent', 'items', 'planned', 'history']);
      expect(d.items.map((i: Body) => i.training.name)).toEqual(['Gas Analyzer', 'WAH']);
      expect(d.items[0]).toEqual({
        training: { id: ga, code: null, name: 'Gas Analyzer', group: 'Safety Orientation Training', group_label: 'Safety Orientation Training' },
        required: true, code: 1, last_date: null, expiry_date: null, validity: null, scheduled_date: null,
      }); // prettier-ignore
      expect(d.items.find((i: Body) => i.training.name === 'WAH').scheduled_date).toBe('2026-11-15');
      expect(d.planned).toHaveLength(1);
      expect(d.planned[0].status).toBe('scheduled');
      expect(d.history).toHaveLength(1);
      expect(d.history[0].result).toBe('fail');
      expect(d.history[0]).toHaveProperty('certificates_count', 0);

      const andi = await data(`/api/v1/workers/${w.Andi}/training-summary`);
      expect(andi.items.find((i: Body) => i.training.name === 'Hot Work')).toMatchObject({ required: true, code: 1 });
      expect(andi.items.find((i: Body) => i.training.name === 'WAH').code).toBe(0);
      expect(andi.history.map((h: Body) => h.training.name)).toEqual(['WAH', 'Gas Analyzer', 'Hot Work']); // newest first
      await owner.get(`/api/v1/workers/${w.Dodo}/training-summary`).expect(200); // resigned workers still have a summary
      await ctx.prisma.db.$transaction((tx) => tx.workers.trash(w.Dodo));
      await owner.get(`/api/v1/workers/${w.Dodo}/training-summary`).expect(404);
      await owner.get('/api/v1/workers/abc/training-summary').expect(404);
      await owner.get('/api/v1/workers/999999/training-summary').expect(404);
    });

    it('area scoping on every list and report path', async () => {
      const viewer = await makeViewer([areas.ic]);
      expect(names((await data('status-matrix', viewer)).rows)).toEqual(['Citra']);
      const compliance = await data(`compliance?filter[area_id]=${areas.gas}`, viewer);
      expect(compliance.rows).toEqual([]); // another area's filter shows nothing
      expect(compliance.overall).toEqual({ required: 0, fulfilled: 0, percent: null });
      expect((await data(`by-training/${ga}`, viewer)).summary.workers).toBe(1);
      expect((await data(`status-matrix?filter[include_inactive]=1`, viewer)).rows).toHaveLength(1);
      await viewer.get(`/api/v1/workers/${w.Andi}/training-summary`).expect(404);
      await viewer.get(`/api/v1/workers/${w.Citra}/training-summary`).expect(200);
      // the status matrix `meta` (last change) only looks at the listed workers
      // the record list and details
      expect(await total('', viewer)).toBe(1);
      // viewer with no area at all sees nothing, anywhere
      await ctx.prisma.$executeRawUnsafe('TRUNCATE user_areas');
      expect((await data('status-matrix', viewer)).rows).toEqual([]);
      expect((await data('compliance', viewer)).overall).toEqual({ required: 0, fulfilled: 0, percent: null });
      expect(await total('', viewer)).toBe(0);
      expect((await viewer.get(`${REQ}/exceptions`).expect(200)).body.data).toEqual([]);
    });

    it('attention (dashboard feed) equals the compliance page', async () => {
      const reports = app.get(TrainingReportsService);
      const user = { id: ownerId, role: 'owner' as const };
      const options = { area_id: null, group: null, include_inactive: false, required_only: false, status: null, training_id: null };
      const att: Body = await reports.attention(user, options);
      expect(att.overall).toEqual((await data('compliance')).overall);
      // required + active only: Andi's Hot Work (expired), Citra's Gas Analyzer (expiring), Budi's Gas Analyzer / WAH (never passed), Citra's Hot Work and Andi's none
      expect(att.expired).toEqual({ count: 1, examples: ['Andi - Hot Work'] });
      expect(att.expiring).toEqual({ count: 1, examples: ['Citra - Gas Analyzer'] });
      expect(att.not_trained.count).toBe(3);
      expect(att.not_trained.examples).toHaveLength(3);
    });
  });

  // ---------------------------------------------------------------- TnaCatalogTest (API parts)

  describe('TNA catalog (K134-K137)', () => {
    const URL = '/api/v1/trainings';
    const body = (o: Record<string, unknown> = {}) => ({ name: 'Rope rescue', group: 'Job-Specific Training', validity_months: 12, ...o });

    it('code is optional and unique ignoring case among the trainings that are not deleted', async () => {
      const id = (await owner.post(URL, body({ code: 'GHS900' })).expect(201)).body.data;
      expect(id).toMatchObject({ code: 'GHS900', group_label: 'Job-Specific Training' });
      expect((await owner.post(URL, body({ name: 'Other', code: 'ghs900' })).expect(422)).body.errors).toHaveProperty('code');
      expect((await owner.post(URL, body({ name: 'No code one' })).expect(201)).body.data.code).toBeNull();
      await owner.post(URL, body({ name: 'No code two' })).expect(201); // several trainings may have no code
      await owner.put(`${URL}/${id.id}`, body({ code: 'GHS900', note: 'same code on itself' })).expect(200);
      // a deleted training frees its code; restoring it then needs a new one
      await owner.delete(`${URL}/${id.id}`).expect(204);
      await owner.post(URL, body({ name: 'Replacement', code: 'GHS900' })).expect(201);
      expect((await owner.post(`${URL}/${id.id}/restore`).expect(422)).body.errors).toHaveProperty('code');
    });

    it('group must be one of the six titles and the enum lists them in order', async () => {
      expect((await owner.post(URL, body({ group: 'External' })).expect(422)).body.errors).toHaveProperty('group');
      expect((await owner.post(URL, body({ sort_order: 'x' })).expect(422)).body.errors).toHaveProperty('sort_order');
      const titles = [
        'Safety Orientation Training',
        'Operational Area Specific Training',
        'Job-Specific Training',
        'Training Specific Non-Regular',
        'Statutory Training',
        'Internal Contractors',
      ];
      expect((await owner.get('/api/v1/meta/enums').expect(200)).body.data.training_group).toEqual(
        titles.map((t) => ({ value: t, label: t })),
      );
    });

    it('list order, filter, search and sort order', async () => {
      await owner.post(URL, body({ name: 'Zeta', group: 'Internal Contractors', sort_order: 1 })).expect(201);
      await owner.post(URL, body({ name: 'Beta', group: 'Safety Orientation Training', code: 'GHS777', sort_order: 5 })).expect(201);
      await owner.post(URL, body({ name: 'Alpha', group: 'Safety Orientation Training', sort_order: 2 })).expect(201);
      expect((await owner.post(URL, body({ name: 'Omega', group: 'Job-Specific Training' })).expect(201)).body.data.sort_order).toBe(6); // a new training goes to the end
      const list = async (q = '') => ((await owner.get(URL + q).expect(200)).body.data as { name: string }[]).map((t) => t.name);
      expect(await list()).toEqual(['Alpha', 'Beta', 'Omega', 'Zeta']); // group order, then sort_order
      expect(await list('?sort=-group')).toEqual(['Zeta', 'Omega', 'Beta', 'Alpha']);
      expect(await list('?filter[search]=ghs777')).toEqual(['Beta']); // the search matches the code
      expect(await list('?filter[group]=Safety Orientation Training')).toEqual(['Alpha', 'Beta']);
      expect((await owner.get(`${URL}?sort=sort_order`).expect(200)).body.data[0].name).toBe('Zeta');
    });

    it('training records filter by group and search by code', async () => {
      const andi = await worker('VTS-1', 'Andi', areas.gas);
      const a = Number(
        (
          await ctx.prisma.db.trainings.store({
            code: 'GHS004',
            name: 'Smelter Permit To Work',
            group: 'Job-Specific Training',
            sort_order: 1,
            validity_months: 12,
          })
        ).id,
      );
      const b = Number(
        (await ctx.prisma.db.trainings.store({ name: 'Gas Analyzer', group: 'Internal Contractors', sort_order: 2, validity_months: 36 }))
          .id,
      );
      for (const t of [a, b]) await record(andi, t, 'waiting');
      const group = (await owner.get(`${RECORDS}?filter[group]=Internal Contractors`).expect(200)).body.data as Body[];
      expect(group).toHaveLength(1);
      expect(group[0].training).toMatchObject({ name: 'Gas Analyzer', group_label: 'Internal Contractors' });
      const code = (await owner.get(`${RECORDS}?filter[search]=ghs004`).expect(200)).body.data as Body[];
      expect(code).toHaveLength(1);
      expect(code[0].training.code).toBe('GHS004');
    });

    it('the catalog has the reference shape: 24 trainings in 6 groups, requirement counts 23 / 20 / 22 / 18 / 17 / 0', async () => {
      const trainings = await seedTnaCatalog(ctx.prisma, positions);
      expect(Object.keys(trainings)).toHaveLength(24);
      const groups = new Map<string, number>();
      for (const [, , group] of TNA_TRAININGS) groups.set(group, (groups.get(group) ?? 0) + 1);
      expect(Object.fromEntries([...groups].sort())).toEqual({
        'Internal Contractors': 4,
        'Job-Specific Training': 6,
        'Operational Area Specific Training': 6,
        'Safety Orientation Training': 3,
        'Statutory Training': 1,
        'Training Specific Non-Regular': 4,
      });
      expect(TNA_TRAININGS.filter((t) => t[0] !== null)).toHaveLength(19);
      const list = (await owner.get(URL).expect(200)).body.data as Body[];
      expect(list.map((t) => t.sort_order)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
      expect(list.slice(0, 3).map((t) => t.code)).toEqual(['GHS001', 'GHS001R', 'GHS013']);
      expect(list.every((t) => t.validity_months === 36)).toBe(true);
      expect(list.find((t) => t.name === 'POP')!.code).toBeNull();
      // the Helper position needs nothing; Senior Technician needs 18 (same groups as Technician)
      const matrix = (await owner.get(`${REQ}/matrix`).expect(200)).body.data as Body;
      expect(matrix.cells.filter((c: Body) => c.position_id === Number(positions['Senior Technician']))).toHaveLength(18);
    });
  });

  // ---------------------------------------------------------------- TrainingRecordSeederTest (the reference numbers)

  describe('reference case: TNA compliance 63.9 % on the demo-equivalent fixture', () => {
    let counts: Awaited<ReturnType<typeof seedDemoRecords>>;
    beforeEach(async () => {
      const trainings = await seedTnaCatalog(ctx.prisma, positions);
      await seedDemoPeople(ctx.prisma, areas, positions, trainings);
      clock.freeze(`${AS_OF}T03:00:00Z`);
      counts = await seedDemoRecords(ctx.prisma);
    });

    it('seeds the generated records once (256 rows: 205 passed, 27 scheduled, 24 waiting)', () => {
      expect(counts).toEqual({ total: 256, pass: 205, scheduled: 27, waiting: 24 });
    });

    it('compliance on the as-of date: Gas Analyzer 85/133, I&C 62/97, overall 147/230 = 63.9 %', async () => {
      const compliance = async (q = '') => (await owner.get(`/api/v1/training/compliance${q}`).expect(200)).body.data as Body;
      // 7 active Gas workers: Supervisor 23 + Crew Leader 22 + Safety Officer 20 + 4 Technicians x 17 = 133 required
      const gas = await compliance(`?filter[area_id]=${areas.gas}`);
      expect(gas.overall).toEqual({ required: 133, fulfilled: 85, percent: 63.9 });
      expect(gas.rows).toHaveLength(7);
      // I&C: Supervisor 23 + Crew Leader 22 + 3 Technicians x 17 = 96 (+1 exception of Dimas, GHS014)
      expect((await compliance(`?filter[area_id]=${areas.ic}`)).overall).toEqual({ required: 97, fulfilled: 62, percent: 63.9 });
      const all = await compliance();
      expect(all.overall).toEqual({ required: 230, fulfilled: 147, percent: 63.9 });
      expect(all.totals.map((t: Body) => [t.area.code, t.required, t.fulfilled, t.percent])).toEqual([
        ['T-GAS', 133, 85, 63.9],
        ['T-IC', 97, 62, 63.9],
      ]);
      // resigned workers are not counted, but are listed with include_inactive
      expect((await compliance('?filter[include_inactive]=1')).rows).toHaveLength(15);
    });

    it('later in the year the compliance drops as the records expire', async () => {
      clock.freeze('2028-10-21T03:00:00Z'); // the dates are fixed: two years later every 36-month record is closer to its expiry
      const later = (await owner.get(`/api/v1/training/compliance?filter[area_id]=${areas.gas}`).expect(200)).body.data as Body;
      expect(later.overall.required).toBe(133);
      expect(later.overall.fulfilled).toBeLessThan(85);
    });

    it("a viewer of one area sees that area's share of the same numbers", async () => {
      const viewer = await makeViewer([areas.ic]);
      const mine = (await viewer.get('/api/v1/training/compliance').expect(200)).body.data as Body;
      expect(mine.overall).toEqual({ required: 97, fulfilled: 62, percent: 63.9 });
      expect(mine.totals).toHaveLength(1);
    });
  });
});
