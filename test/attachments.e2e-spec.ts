/**
 * Port (by intent) of Laravel AttachmentTest (10 cases), AttachmentLimitsTest (5) and the upload parts of Phase14cSecurityTest
 * (L1 / L2) and the security rounds: content sniffing, spoofed names / mime, size and count caps, IDOR across areas, viewer
 * denied writes, path traversal, deleted parents, throttle. Files go to a throw-away STORAGE_ROOT, never the Laravel storage.
 * Mapping: docs/PARITY.md "Attachments (M3)".
 */
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type request from 'supertest';
import { of } from 'rxjs';
import { AttachableRegistry } from '../src/attachments/attachable.registry';
import { AttachmentsService } from '../src/attachments/attachments.service';
import { AttachmentUploadInterceptor } from '../src/attachments/upload.interceptor';
import { StorageService } from '../src/storage/storage.service';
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

const JPEG = (extra = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(extra, 1)]);
const PNG = (extra = 64) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(extra, 2)]);
const WEBP = () => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(32)]);
const PDF = (extra = 64) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(extra, 0x20), Buffer.from('\n%%EOF')]);
const MB = 1024 * 1024;

const binary = (res: request.Response, cb: (err: Error | null, body: unknown) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

interface Opts {
  filename?: string;
  mime?: string;
  fields?: Record<string, string>;
  noFile?: boolean;
}

describe('Attachments (M3)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let storage: StorageService;
  let root: string;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.30.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let restoreEnv: () => void;
  let owner: Browser;
  let gas: number;
  let ic: number;
  let equipmentId: number;
  let icWorkerId: number;
  let trainingId: number;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-attach-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_CREATE_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
      STORAGE_ROOT: root,
    });
    ctx = await createTestApp();
    app = ctx.app;
    storage = app.get(StorageService);
  });
  afterAll(async () => {
    await ctx.prisma.$executeRawUnsafe('TRUNCATE tech_activities RESTART IDENTITY CASCADE');
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await ctx.prisma.$executeRawUnsafe('TRUNCATE tech_activities RESTART IDENTITY CASCADE');
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    for (const entry of readdirSync(root)) rmSync(join(root, entry), { recursive: true, force: true });
    await storage.onModuleInit(); // recreate .tmp
    ({ gas, ic } = await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);

    const type = await ctx.prisma.db.instrument_types.store({ name: 'Analyzer' });
    const plant = await ctx.prisma.db.plant_areas.store({ name: 'Acid' });
    const equipment = await ctx.prisma.db.equipment.store({
      tag: '4221-AIT-0121',
      component_name: 'O2',
      location: 'Shelter',
      status: 'Active',
      area_id: BigInt(gas),
      instrument_type_id: type.id,
      plant_area_id: plant.id,
    });
    equipmentId = Number(equipment.id);
    const position = await ctx.prisma.db.positions.store({
      name: 'Tech',
      stat_group: 'Technician',
      tna_group: 'Tech',
      shr_group: 'Skilled Labor',
    });
    icWorkerId = await makeWorker('VTS-IC', ic, position.id as bigint);
    trainingId = Number(
      (await owner.post('/api/v1/trainings', { name: 'Fire', group: 'Job-Specific Training', validity_months: 12 }).expect(201)).body.data
        .id,
    );
  });

  const makeWorker = async (uid: string, areaId: number, position: bigint): Promise<number> =>
    Number(
      (
        await ctx.prisma.db.workers.store({
          uid,
          name: 'W',
          short_name: 'W',
          gender: 'M',
          domicile_ring: 'Ring 1',
          address: 'Gresik',
          area_id: BigInt(areaId),
          position_id: position,
          join_date: new Date('2026-01-01T00:00:00Z'),
          status: 'Active',
        })
      ).id,
    );

  const upload = (who: Browser, type: string | undefined, id: string | number | undefined, content: Buffer | null, o: Opts = {}) => {
    const req = who.upload('/api/v1/attachments');
    if (type !== undefined) req.field('attachable_type', type);
    if (id !== undefined) req.field('attachable_id', String(id));
    for (const [k, v] of Object.entries(o.fields ?? {})) req.field(k, v);
    if (content !== null && !o.noFile) req.attach('file', content, { filename: o.filename ?? 'p.png', contentType: o.mime ?? 'image/png' });
    return req;
  };
  const fetchFile = (who: Browser, url: string) => who.get(url).buffer(true).parse(binary);
  const tempFiles = () => readdirSync(join(root, '.tmp'));
  const eventuallyNoTemp = async () => {
    for (let i = 0; i < 40 && tempFiles().length > 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(tempFiles()).toEqual([]);
  };
  const rows = () =>
    ctx.prisma.$queryRaw<
      { id: bigint; path: string; kind: string; deleted_at: Date | null }[]
    >`SELECT id, path, kind, deleted_at FROM attachments ORDER BY id`;
  const makeViewer = async (areaIds: number[]) => {
    await seedViewer(ctx.prisma, { areaIds });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    return viewer;
  };

  // ---------------------------------------------------------------- AttachmentTest

  it('equipment photo: upload, list, stream, edit, delete (soft), file stays; counts photos_count', async () => {
    const created = (
      await upload(owner, 'equipment', equipmentId, PNG(), {
        filename: 'tag 0121.png',
        fields: { caption: ' Front view ', include_in_report: '0' },
      }).expect(201)
    ).body.data;
    expect(created).toMatchObject({
      kind: 'photo',
      file_name: 'tag 0121.png',
      mime: 'image/png',
      caption: 'Front view',
      include_in_report: false,
    });
    expect(created.created_by).toEqual({ id: expect.any(Number), name: 'Test Owner' });
    expect(created.url).toBe(`/api/v1/attachments/${created.id}/file`);
    expect(created.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000000Z$/);

    const [row] = await rows();
    expect(row.path).toMatch(/^T-GAS\/\d{4}\/\d{2}\/equipment\/[0-9a-f-]{36}\.png$/);
    expect(existsSync(join(root, row.path))).toBe(true);
    // Blameable + activity log
    const audit = await ctx.prisma.$queryRaw<
      { event: string; subject_type: string }[]
    >`SELECT event, subject_type FROM activity_log WHERE subject_type LIKE '%Attachment'`;
    expect(audit).toEqual([{ event: 'created', subject_type: 'App\\Models\\Attachment' }]);
    const blame = await ctx.prisma.$queryRaw<{ created_by: bigint | null }[]>`SELECT created_by FROM attachments`;
    expect(blame[0].created_by).not.toBeNull();

    const doc = (await upload(owner, 'equipment', equipmentId, PDF(), { filename: 'manual.pdf', mime: 'application/pdf' }).expect(201)).body
      .data;
    expect(doc).toMatchObject({ kind: 'document', include_in_report: true });
    expect((await owner.get(`/api/v1/equipment/${equipmentId}`)).body.data.photos_count).toBe(1); // documents do not count

    const list = (await owner.get(`/api/v1/attachments?filter[attachable_type]=equipment&filter[attachable_id]=${equipmentId}`).expect(200))
      .body;
    expect(list.data.map((a: { file_name: string }) => a.file_name)).toEqual(['manual.pdf', 'tag 0121.png']); // newest first
    expect(list.meta).toBeUndefined();

    const img = await fetchFile(owner, created.url).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(img.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(img.headers['cache-control']).toBe('private, no-store');
    expect(img.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(img.headers['content-disposition']).toMatch(/^inline; filename="tag 0121\.png"/);
    expect(Buffer.compare(img.body as Buffer, readFileSync(join(root, row.path)))).toBe(0);

    const pdf = await fetchFile(owner, doc.url).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-security-policy']).toBeUndefined(); // the browser PDF viewer needs it absent
    expect(pdf.headers['x-content-type-options']).toBe('nosniff');

    const edited = await owner.put(`/api/v1/attachments/${created.id}`, { caption: null, include_in_report: true }).expect(200);
    expect(edited.body.data).toMatchObject({ caption: null, include_in_report: true });
    await owner.put(`/api/v1/attachments/${created.id}`, { caption: 'x'.repeat(256) }).expect(422);
    await owner.put(`/api/v1/attachments/${created.id}`, { include_in_report: 'maybe' }).expect(422);

    await owner.delete(`/api/v1/attachments/${created.id}`).expect(204);
    expect((await rows())[0].deleted_at).not.toBeNull();
    expect(existsSync(join(root, row.path))).toBe(true); // the file stays until the parent is permanently deleted
    await fetchFile(owner, created.url).expect(404);
    expect((await owner.get(`/api/v1/equipment/${equipmentId}`)).body.data.photos_count).toBe(0);
    await owner.delete(`/api/v1/attachments/${created.id}`).expect(404); // already deleted
    await owner.put('/api/v1/attachments/999999', {}).expect(404);
  });

  it('permanent parent deletion purges attachment rows AND files (deleted ones too); soft delete keeps them', async () => {
    const first = (await upload(owner, 'equipment', equipmentId, JPEG(), { filename: 'a.jpg', mime: 'image/jpeg' }).expect(201)).body.data
      .id;
    const second = (await upload(owner, 'equipment', equipmentId, JPEG(), { filename: 'b.jpg', mime: 'image/jpeg' }).expect(201)).body.data
      .id;
    await owner.delete(`/api/v1/attachments/${second}`).expect(204);
    const paths = (await rows()).map((r) => join(root, r.path));
    expect(paths).toHaveLength(2);
    await owner.delete(`/api/v1/equipment/${equipmentId}`).expect(204);
    paths.forEach((p) => expect(existsSync(p)).toBe(true));
    // restore works for an area-scoped master (regression: deleted rows of workers / equipment were invisible to show / restore / force)
    await owner.post(`/api/v1/equipment/${equipmentId}/restore`).expect(200);
    await owner.delete(`/api/v1/equipment/${equipmentId}`).expect(204);
    await owner.deleteWithBody(`/api/v1/equipment/${equipmentId}/force`, { reason: 'Obsolete equipment' }).expect(204);
    expect(await rows()).toHaveLength(0);
    paths.forEach((p) => expect(existsSync(p)).toBe(false));
    const log = await ctx.prisma.$queryRaw<
      { event: string }[]
    >`SELECT event FROM activity_log WHERE subject_type = 'App\\Models\\Attachment' AND subject_id IN (${BigInt(first)}, ${BigInt(second)}) ORDER BY id`;
    expect(log.map((l) => l.event).filter((e) => e === 'force_deleted')).toHaveLength(2);
  });

  it('workers and trainings purge their attachments on permanent delete too', async () => {
    const w = (await upload(owner, 'workers', icWorkerId, PDF(), { filename: 'id.pdf', mime: 'application/pdf' }).expect(201)).body.data.id;
    const t = (await upload(owner, 'trainings', trainingId, PDF(), { filename: 'c.pdf', mime: 'application/pdf' }).expect(201)).body.data
      .id;
    const paths = (await rows()).map((r) => join(root, r.path));
    await owner.delete(`/api/v1/workers/${icWorkerId}`).expect(204);
    await owner.deleteWithBody(`/api/v1/workers/${icWorkerId}/force`, { reason: 'Duplicate worker' }).expect(204);
    await owner.delete(`/api/v1/trainings/${trainingId}`).expect(204);
    await owner.deleteWithBody(`/api/v1/trainings/${trainingId}/force`, { reason: 'Duplicate training' }).expect(204);
    expect(w).toBeGreaterThan(0);
    expect(t).toBeGreaterThan(0);
    expect(await rows()).toHaveLength(0);
    paths.forEach((p) => expect(existsSync(p)).toBe(false));
  });

  it('a referenced parent keeps its attachments and files when the permanent delete is blocked (409)', async () => {
    await upload(owner, 'equipment', equipmentId, JPEG(), { filename: 'k.jpg', mime: 'image/jpeg' }).expect(201);
    const [row] = await rows();
    const category = await ctx.prisma.db.activity_categories.store({ name: 'Inspection' });
    const plant = await ctx.prisma.plant_areas.findFirstOrThrow();
    const activity = await ctx.prisma.$queryRaw<
      { id: bigint }[]
    >`INSERT INTO tech_activities (number, date, area_id, plant_area_id, issue, action, activity_category_id, maintenance_class, priority, duration_hours, manpower, status, created_at, updated_at)
      VALUES ('ACT-2026-ATT', '2026-08-12', ${BigInt(gas)}, ${plant.id}, 'Historical', 'Inspection', ${category.id as bigint}, 'PM', 'Medium', 1, 1, 'Done', now(), now()) RETURNING id`;
    await ctx.prisma
      .$executeRaw`INSERT INTO tech_activity_equipment (tech_activity_id, equipment_id, position) VALUES (${activity[0].id}, ${BigInt(equipmentId)}, 0)`;
    await owner.delete(`/api/v1/equipment/${equipmentId}`).expect(204);
    await owner.deleteWithBody(`/api/v1/equipment/${equipmentId}/force`, { reason: 'Referenced equipment' }).expect(409);
    expect(existsSync(join(root, row.path))).toBe(true);
    expect(await rows()).toHaveLength(1);
  });

  it('file rules: sizes, types, unknown parent type, missing / deleted parent', async () => {
    const big = Buffer.concat([JPEG(), Buffer.alloc(10 * MB)]);
    expect(
      (await upload(owner, 'equipment', equipmentId, big, { filename: 'big.jpg', mime: 'image/jpeg' }).expect(422)).body.errors.file,
    ).toEqual(['Image must be 10 MB or smaller.']);
    await eventuallyNoTemp();
    const bigPdf = Buffer.concat([PDF(), Buffer.alloc(20 * MB)]);
    expect(
      (await upload(owner, 'equipment', equipmentId, bigPdf, { filename: 'big.pdf', mime: 'application/pdf' }).expect(422)).body.errors
        .file,
    ).toEqual(['File must be 20 MB or smaller.']);
    await eventuallyNoTemp();
    await upload(owner, 'equipment', equipmentId, Buffer.concat([PDF(), Buffer.alloc(9 * MB)]), {
      filename: 'ok.pdf',
      mime: 'application/pdf',
    }).expect(201);
    // GIF and other types are refused whatever the client says
    const gif = Buffer.from('GIF89a' + 'x'.repeat(40));
    expect(
      (await upload(owner, 'equipment', equipmentId, gif, { filename: 'anim.gif', mime: 'image/gif' }).expect(422)).body.errors.file,
    ).toEqual(['Only JPEG, PNG or WebP photos and PDF documents can be uploaded.']);
    await upload(owner, 'equipment', equipmentId, WEBP(), { filename: 'w.webp', mime: 'image/webp' }).expect(201);
    expect((await upload(owner, 'contracts', 1, PNG()).expect(422)).body.errors.attachable_type).toEqual([
      'This record type does not accept attachments.',
    ]);
    await upload(owner, 'equipment', 999999, PNG()).expect(404);
    await upload(owner, 'equipment', 'abc', PNG()).expect(422);
    await upload(owner, 'equipment', 0, PNG()).expect(422);
    expect((await upload(owner, 'equipment', equipmentId, null, { noFile: true }).expect(422)).body.errors.file).toEqual([
      'The file field is required.',
    ]);
    expect((await owner.post('/api/v1/attachments', {}).expect(422)).body.errors).toHaveProperty('file'); // JSON, no multipart
    await owner.get('/api/v1/attachments').expect(422);
    await owner.get('/api/v1/attachments?filter[attachable_type]=contracts&filter[attachable_id]=1').expect(422);
    await eventuallyNoTemp();

    // a deleted parent can be viewed by the owner but not written to
    await owner.delete(`/api/v1/equipment/${equipmentId}`).expect(204);
    await upload(owner, 'equipment', equipmentId, PNG()).expect(404);
    await owner.get(`/api/v1/attachments?filter[attachable_type]=equipment&filter[attachable_id]=${equipmentId}`).expect(200);
  }, 60000);

  it('global parents use the global folder, area parents their area code', async () => {
    await upload(owner, 'trainings', trainingId, PDF(), { filename: 'cert.pdf', mime: 'application/pdf' }).expect(201);
    await upload(owner, 'workers', icWorkerId, PNG(), { filename: 'id.png' }).expect(201);
    const paths = (await rows()).map((r) => r.path);
    expect(paths[0]).toMatch(/^global\/\d{4}\/\d{2}\/trainings\/[0-9a-f-]{36}\.pdf$/);
    expect(paths[1]).toMatch(/^T-IC\/\d{4}\/\d{2}\/workers\/[0-9a-f-]{36}\.png$/);
  });

  it('viewer: reads own area only (other area 404), never writes (403), even before validation', async () => {
    const photo = (await upload(owner, 'equipment', equipmentId, PNG()).expect(201)).body.data.id;
    const icDoc = (await upload(owner, 'workers', icWorkerId, PDF(), { filename: 'c.pdf', mime: 'application/pdf' }).expect(201)).body.data
      .id;
    const viewer = await makeViewer([gas]);
    const listed = (
      await viewer.get(`/api/v1/attachments?filter[attachable_type]=equipment&filter[attachable_id]=${equipmentId}`).expect(200)
    ).body.data;
    expect(listed.map((a: { id: number }) => a.id)).toEqual([photo]);
    await viewer.get(`/api/v1/attachments?filter[attachable_type]=workers&filter[attachable_id]=${icWorkerId}`).expect(404);
    await upload(viewer, 'equipment', equipmentId, PNG()).expect(403);
    await upload(viewer, undefined, undefined, null, { noFile: true }).expect(403); // 403 before 422
    await viewer.put(`/api/v1/attachments/${photo}`, { caption: 'x' }).expect(403);
    await viewer.delete(`/api/v1/attachments/${photo}`).expect(403);
    await viewer.delete(`/api/v1/attachments/${icDoc}`).expect(403);
    expect(await rows()).toHaveLength(2);
    expect(tempFiles()).toEqual([]); // a refused upload never wrote a byte
  });

  it('file route: session needed, parent area re-checked on every request, deactivated account 401', async () => {
    const gasPhoto = (await upload(owner, 'equipment', equipmentId, PNG()).expect(201)).body.data.url;
    const icDoc = (await upload(owner, 'workers', icWorkerId, PDF(), { filename: 'c.pdf', mime: 'application/pdf' }).expect(201)).body.data
      .url;
    const viewer = await makeViewer([gas]);
    await fetchFile(viewer, gasPhoto).expect(200);
    await fetchFile(viewer, icDoc).expect(404); // other area: same as missing
    await fetchFile(viewer, '/api/v1/attachments/999999/file').expect(404);
    await fetchFile(viewer, '/api/v1/attachments/abc/file').expect(404);

    const user = await ctx.prisma.auth_user.findFirstOrThrow({ where: { email: 'viewer@example.test' } });
    await ctx.prisma.user_areas.deleteMany({ where: { user_id: BigInt(user.id) } });
    await ctx.prisma.user_areas.create({ data: { user_id: BigInt(user.id), area_id: BigInt(ic) } });
    await fetchFile(viewer, gasPhoto).expect(404); // area taken away while the session is open: blocked at once
    await fetchFile(viewer, icDoc).expect(200);

    await ctx.prisma.auth_user.update({ where: { id: user.id }, data: { isActive: false } });
    await fetchFile(viewer, icDoc).expect(401);
  });

  it('guest gets JSON 401 on every attachment route and nothing is written', async () => {
    const url = (await upload(owner, 'equipment', equipmentId, PNG()).expect(201)).body.data.url;
    const guest = newBrowser();
    await guest.csrfCookie();
    const res = await guest.get(url).expect(401);
    expect(res.body).toEqual({ message: 'Unauthenticated.' });
    await upload(guest, 'equipment', equipmentId, PNG()).expect(401);
    await guest.get(`/api/v1/attachments?filter[attachable_type]=equipment&filter[attachable_id]=${equipmentId}`).expect(401);
    expect(tempFiles()).toEqual([]);
    expect(await rows()).toHaveLength(1);
  });

  it('a state-changing upload without the CSRF header is 419 and writes nothing', async () => {
    const req = owner.upload('/api/v1/attachments');
    req.set('X-XSRF-TOKEN', 'wrong');
    req
      .field('attachable_type', 'equipment')
      .field('attachable_id', String(equipmentId))
      .attach('file', PNG(), { filename: 'p.png', contentType: 'image/png' });
    await req.expect(419);
    expect(tempFiles()).toEqual([]);
  });

  it('the stored name takes the extension of the detected type (L2), an empty name becomes file.<ext>', async () => {
    const a = (await upload(owner, 'equipment', equipmentId, PNG(), { filename: 'page.html', mime: 'text/html' }).expect(201)).body.data;
    expect(a).toMatchObject({ file_name: 'page.png', mime: 'image/png' });
    expect((await fetchFile(owner, a.url)).headers['content-disposition']).toContain('page.png');
    const b = (await upload(owner, 'equipment', equipmentId, PNG(), { filename: '.png', mime: 'image/png' }).expect(201)).body.data;
    expect(b.file_name).toBe('file.png');
  });

  it('a non-string / unknown attachable_type is a 422, not a 500 (I8)', async () => {
    for (const type of ['equipment.module', '__proto__', 'constructor', 'toString', 'EQUIPMENT']) {
      expect((await upload(owner, type, equipmentId, PNG()).expect(422)).body.errors).toHaveProperty('attachable_type');
    }
    const arr = owner
      .upload('/api/v1/attachments')
      .field('attachable_type[]', 'equipment')
      .field('attachable_id', '1')
      .attach('file', PNG(), 'a.png');
    expect((await arr.expect(422)).body.errors).toHaveProperty('attachable_type');
    expect(await rows()).toHaveLength(0);
    await eventuallyNoTemp();
  });

  // ---------------------------------------------------------------- AttachmentLimitsTest

  it('limits endpoint matches the config; viewers may read it', async () => {
    const expected = { data: { max_images: 3, max_files: 2, max_image_mb: 10, max_file_mb: 20 } };
    expect((await owner.get('/api/v1/meta/attachment-limits').expect(200)).body).toEqual(expected);
    const viewer = await makeViewer([gas]);
    expect((await viewer.get('/api/v1/meta/attachment-limits').expect(200)).body).toEqual(expected);
  });

  it('images and files are capped separately per record (3 + 2); the cap is per record', async () => {
    for (let i = 0; i < 3; i++) await upload(owner, 'equipment', equipmentId, PNG(), { filename: `p${i}.png` }).expect(201);
    expect((await upload(owner, 'equipment', equipmentId, PNG()).expect(422)).body.errors.file).toEqual([
      'Maximum 3 images per record. Delete one first.',
    ]);
    for (let i = 0; i < 2; i++)
      await upload(owner, 'equipment', equipmentId, PDF(), { filename: `d${i}.pdf`, mime: 'application/pdf' }).expect(201);
    expect(
      (await upload(owner, 'equipment', equipmentId, PDF(), { filename: 'd.pdf', mime: 'application/pdf' }).expect(422)).body.errors.file,
    ).toEqual(['Maximum 2 files per record. Delete one first.']);
    expect(await rows()).toHaveLength(5);
    expect(readdirSync(join(root, 'T-GAS')).length).toBeGreaterThan(0);
    await upload(owner, 'workers', icWorkerId, PNG()).expect(201);
    await eventuallyNoTemp(); // the refused uploads left nothing behind
  });

  it('deleted attachments do not count; a record already above the cap keeps its files but cannot add more', async () => {
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) ids.push((await upload(owner, 'equipment', equipmentId, PNG()).expect(201)).body.data.id);
    await upload(owner, 'equipment', equipmentId, PNG()).expect(422);
    await owner.delete(`/api/v1/attachments/${ids[0]}`).expect(204);
    await upload(owner, 'equipment', equipmentId, PNG()).expect(201);
    await upload(owner, 'equipment', equipmentId, PNG()).expect(422);
    // five rows inserted behind the API's back (legacy data above the cap)
    for (let i = 0; i < 5; i++) {
      await ctx.prisma
        .$executeRaw`INSERT INTO attachments (attachable_type, attachable_id, disk, path, file_name, mime, size, kind, created_at, updated_at)
        VALUES ('App\\Models\\Worker', ${BigInt(icWorkerId)}, 'local', ${`x/${i}.png`}, ${`${i}.png`}, 'image/png', 10, 'photo', now(), now())`;
    }
    await upload(owner, 'workers', icWorkerId, PNG()).expect(422);
    const first = (await ctx.prisma.attachments.findFirstOrThrow({ where: { attachable_id: BigInt(icWorkerId) } })).id;
    await owner.delete(`/api/v1/attachments/${first}`).expect(204);
    await upload(owner, 'workers', icWorkerId, PNG()).expect(422); // 4 left, still above the cap
  });

  it('size boundaries: exactly 10 MB image and 20 MB file pass, one byte more fails', async () => {
    await upload(owner, 'equipment', equipmentId, Buffer.concat([JPEG(0), Buffer.alloc(10 * MB - 4)]), {
      filename: 'ok.jpg',
      mime: 'image/jpeg',
    }).expect(201);
    expect(
      (
        await upload(owner, 'equipment', equipmentId, Buffer.concat([JPEG(0), Buffer.alloc(10 * MB - 3)]), {
          filename: 'big.jpg',
          mime: 'image/jpeg',
        }).expect(422)
      ).body.errors.file,
    ).toEqual(['Image must be 10 MB or smaller.']);
    await upload(owner, 'equipment', equipmentId, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(20 * MB - 9)]), {
      filename: 'ok.pdf',
      mime: 'application/pdf',
    }).expect(201);
    expect(await rows()).toHaveLength(2);
  }, 60000);

  it('parallel uploads cannot exceed the cap (the parent row is locked)', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => upload(owner, 'equipment', equipmentId, PNG(), { filename: `p${i}.png` })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 422)).toHaveLength(3);
    expect(await rows()).toHaveLength(3);
    await eventuallyNoTemp();
    const files = (await rows()).map((r) => join(root, r.path));
    files.forEach((f) => expect(existsSync(f)).toBe(true));
    // the refused ones left no file under the area folder either
    const onDisk = readdirSync(join(root, 'T-GAS'), { recursive: true }).filter((f) => String(f).endsWith('.png'));
    expect(onDisk).toHaveLength(3);
  });

  it('canEdit is asked again inside the write transaction: a record that became read-only meanwhile refuses upload, edit and delete', async () => {
    const photo = (await upload(owner, 'equipment', equipmentId, PNG()).expect(201)).body.data;
    const def = app.get(AttachableRegistry).find('equipment') as { canEdit?: unknown };
    // first answer (before the transaction, no client) says yes; the answer inside the transaction (client given) says no
    def.canEdit = (_row: unknown, db?: unknown) => db === undefined;
    try {
      const refused = await upload(owner, 'equipment', equipmentId, PNG(), { filename: 'late.png' }).expect(422);
      expect(refused.body.message).toBe('This record is read-only.');
      expect((await owner.put(`/api/v1/attachments/${photo.id}`, { caption: 'x' }).expect(422)).body.message).toBe(
        'This record is read-only.',
      );
      await owner.delete(`/api/v1/attachments/${photo.id}`).expect(422);
    } finally {
      delete def.canEdit;
    }
    const left = await rows();
    expect(left).toHaveLength(1);
    expect(left[0].deleted_at).toBeNull();
    await eventuallyNoTemp();
  });

  // ---------------------------------------------------------------- upload security (Phase14c L1 / L2, rounds 2 and 3)

  it('content is sniffed: html / svg / php / empty files are refused whatever name and mime the client claims', async () => {
    const payloads: [string, Buffer, string][] = [
      ['evil.png', Buffer.from('<html><script>alert(1)</script></html>'), 'image/png'],
      ['evil.jpg', Buffer.from('<?php echo 1;'), 'image/jpeg'],
      ['evil.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'image/png'],
      ['evil.pdf', Buffer.from('<script>x</script>%PDF-1.4'), 'application/pdf'], // %PDF- not at offset 0
      ['empty.png', Buffer.alloc(0), 'image/png'],
      ['riff.webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(20)]), 'image/webp'],
    ];
    for (const [filename, content, mime] of payloads) {
      const res = await upload(owner, 'equipment', equipmentId, content, { filename, mime });
      expect([422]).toContain(res.status);
      expect(res.body.errors.file).toEqual(['Only JPEG, PNG or WebP photos and PDF documents can be uploaded.']);
    }
    expect(await rows()).toHaveLength(0);
    await eventuallyNoTemp();
  });

  it('mime / name mismatch: the detected type decides (PDF named .jpg is a document .pdf; PNG claiming pdf is a photo .png)', async () => {
    const a = (await upload(owner, 'equipment', equipmentId, PDF(), { filename: 'scan.jpg', mime: 'image/jpeg' }).expect(201)).body.data;
    expect(a).toMatchObject({ kind: 'document', mime: 'application/pdf', file_name: 'scan.pdf' });
    const b = (await upload(owner, 'equipment', equipmentId, PNG(), { filename: 'x.pdf', mime: 'application/pdf' }).expect(201)).body.data;
    expect(b).toMatchObject({ kind: 'photo', mime: 'image/png', file_name: 'x.png' });
    const stored = await rows();
    expect(stored[0].path.endsWith('.pdf')).toBe(true);
    expect(stored[1].path.endsWith('.png')).toBe(true);
    expect((await fetchFile(owner, a.url)).headers['content-type']).toBe('application/pdf');
  });

  it('polyglot: image bytes followed by markup are only ever served as that image with nosniff + sandbox CSP', async () => {
    const polyglot = Buffer.concat([PNG(8), Buffer.from('<html><script>alert(1)</script></html>')]);
    const a = (await upload(owner, 'equipment', equipmentId, polyglot, { filename: 'poly.html', mime: 'text/html' }).expect(201)).body.data;
    const res = await fetchFile(owner, a.url).expect(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
  });

  it('path traversal in the client file name never reaches the file system or the stored path', async () => {
    const names = ['../../../etc/passwd.png', '..\\..\\win.png', 'a/b/c.png', '%2e%2e%2fx.png', '....//....//y.png'];
    for (const filename of names) {
      const created = (await upload(owner, 'equipment', equipmentId, PNG(), { filename, mime: 'image/png' }).expect(201)).body.data;
      expect(created.file_name).not.toMatch(/[\\/]/);
      expect(created.file_name.includes('\u0000')).toBe(false);
      await owner.delete(`/api/v1/attachments/${created.id}`).expect(204);
      if (names.indexOf(filename) % 3 === 2) continue;
    }
    // a NUL byte in the name is a malformed multipart header: 400, nothing stored
    const nul = await upload(owner, 'equipment', equipmentId, PNG(), { filename: 'x\u0000.png', mime: 'image/png' });
    expect([400, 422]).toContain(nul.status);
    for (const r of await rows()) {
      expect(r.path).toMatch(/^T-GAS\/\d{4}\/\d{2}\/equipment\/[0-9a-f-]{36}\.png$/);
      expect(join(root, r.path).startsWith(root)).toBe(true);
    }
    // nothing was written outside the root (the parent of the root holds only the root itself and whatever was there before)
    expect(existsSync(join(root, '..', 'etc'))).toBe(false);
  }, 60000);

  it('a tampered stored path / extension / disk is never streamed (traversal, absolute, temp dir, unknown type)', async () => {
    const id = (await upload(owner, 'equipment', equipmentId, PNG()).expect(201)).body.data.id;
    const [row] = await rows();
    const bad = [
      '../x.png',
      '../../etc/passwd',
      '/etc/passwd',
      'C:/Windows/win.ini',
      '.tmp/abc',
      'T-GAS/../../x.png',
      'T-GAS//x.png',
      row.path.replace(/\.png$/, '.html'),
    ];
    for (const path of bad) {
      await ctx.prisma.$executeRaw`UPDATE attachments SET path = ${path} WHERE id = ${BigInt(id)}`;
      await fetchFile(owner, `/api/v1/attachments/${id}/file`).expect(404);
    }
    await ctx.prisma.$executeRaw`UPDATE attachments SET path = ${row.path}, disk = 's3' WHERE id = ${BigInt(id)}`;
    await fetchFile(owner, `/api/v1/attachments/${id}/file`).expect(404); // only the local disk exists
    await ctx.prisma.$executeRaw`UPDATE attachments SET disk = 'local', mime = 'text/html' WHERE id = ${BigInt(id)}`;
    const ok = await fetchFile(owner, `/api/v1/attachments/${id}/file`).expect(200);
    expect(ok.headers['content-type']).toBe('image/png'); // a tampered row mime cannot change what is served
    // the StorageService refuses the same inputs on its own (also for delete, which must not touch anything)
    for (const path of bad.slice(0, 7)) {
      expect(() => storage.resolvePath(path)).toThrow();
      await expect(storage.exists(path)).resolves.toBe(false);
      await expect(storage.stream(path)).resolves.toBeNull();
      await storage.delete(path); // no throw, no effect
    }
    expect(existsSync(join(root, row.path))).toBe(true);
  });

  it('an attachment of a parent type that is not registered yet (Laravel rows of later modules) is invisible: 404', async () => {
    await ctx.prisma
      .$executeRaw`INSERT INTO attachments (attachable_type, attachable_id, disk, path, file_name, mime, size, kind, created_at, updated_at)
      VALUES ('App\\Models\\Contract', 1, 'local', 'x/1.png', 'a.png', 'image/png', 10, 'photo', now(), now())`;
    const id = (await rows())[0].id;
    await fetchFile(owner, `/api/v1/attachments/${id}/file`).expect(404);
    await owner.put(`/api/v1/attachments/${id}`, { caption: 'x' }).expect(404);
    await owner.delete(`/api/v1/attachments/${id}`).expect(404);
    await owner.get('/api/v1/attachments?filter[attachable_type]=contracts&filter[attachable_id]=1').expect(422); // not an accepted type yet
  });

  it('request ceilings: more than one file, an extra file field, a huge Content-Length', async () => {
    const two = owner
      .upload('/api/v1/attachments')
      .field('attachable_type', 'equipment')
      .field('attachable_id', String(equipmentId))
      .attach('file', PNG(), 'a.png')
      .attach('file', PNG(), 'b.png');
    await two.expect(422);
    const other = owner
      .upload('/api/v1/attachments')
      .field('attachable_type', 'equipment')
      .field('attachable_id', String(equipmentId))
      .attach('document', PNG(), 'a.png');
    expect((await other.expect(422)).body.errors).toHaveProperty('file');
    // a declared body far above the ceiling is refused before anything is read
    const interceptor = app.get(AttachmentUploadInterceptor);
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ headers: { 'content-length': String(200 * MB) } }), getResponse: () => ({}) }),
    };
    expect(() => interceptor.intercept(context as never, { handle: () => of(null) })).toThrow(/Payload Too Large/);
    expect(await rows()).toHaveLength(0);
    await eventuallyNoTemp();
  });

  it('the registry: later milestones register their parent; duplicates are refused', () => {
    const registry = app.get(AttachableRegistry);
    expect(registry.aliases().sort()).toEqual([
      'equipment',
      'incidents',
      'inspection-answers',
      'ppe-inspection-results',
      'ppe-issues',
      'ppe-observations',
      'ppe-receipts',
      'tbm-sessions',
      'tech-activities',
      'training-records',
      'trainings',
      'workers',
    ]);
    expect(registry.modules().sort()).toEqual(['activity', 'incident', 'inspection', 'master', 'ppe', 'tbm', 'training']);
    expect(() =>
      registry.register({
        alias: 'equipment',
        morphClass: 'X',
        table: 'equipment',
        module: 'master',
        folder: 'equipment',
        areaScoped: true,
      }),
    ).toThrow();
    expect(registry.find('__proto__')).toBeUndefined();
    expect(registry.find(['equipment'])).toBeUndefined();
  });

  it('every registered parent is area scoped (areaScoped / visibleWhere) or marked Super Admin only', () => {
    for (const parent of app.get(AttachableRegistry).all()) {
      const scoped = parent.areaScoped || parent.visibleWhere !== undefined;
      expect([parent.alias, scoped || parent.superAdminWriteOnly === true]).toEqual([parent.alias, true]);
    }
  });

  it('fail closed: a parent without any area rule cannot be written by anyone but the Super Admin (reads are not affected)', async () => {
    const registry = app.get(AttachableRegistry);
    registry.register({
      alias: 'ghost',
      morphClass: 'App\\Models\\Ghost',
      table: 'equipment',
      module: 'master',
      folder: 'ghost',
      areaScoped: false,
    });
    const service = app.get(AttachmentsService);
    const admin = { id: 999, role: 'admin' } as never;
    await expect(service.parent(admin, 'ghost', 1, true)).rejects.toBeInstanceOf(ForbiddenException);
    // reads and the Super Admin are not affected (whatever the lookup answers: found or 404, never 403)
    const outcome = (pending: Promise<unknown>) =>
      pending.then(
        () => 'ok',
        (error: unknown) => error,
      );
    expect(await outcome(service.parent(admin, 'ghost', 1, false))).not.toBeInstanceOf(ForbiddenException);
    expect(await outcome(service.parent({ id: 1, role: 'owner' }, 'ghost', 1, true))).not.toBeInstanceOf(ForbiddenException);
  });

  it('StorageService: put / stream / exists / delete round trip stays inside the root', async () => {
    const tmp = join(storage.tempDir(), 'unit-test');
    writeFileSync(tmp, 'hello');
    await storage.put('global/2026/01/unit/a.pdf', tmp);
    expect(await storage.exists('global/2026/01/unit/a.pdf')).toBe(true);
    const opened = await storage.stream('global/2026/01/unit/a.pdf');
    expect(opened?.size).toBe(5);
    opened?.stream.destroy();
    writeFileSync(tmp, 'again');
    await expect(storage.put('global/2026/01/unit/a.pdf', tmp)).rejects.toThrow(); // never overwrites
    await storage.discard(tmp);
    await storage.delete('global/2026/01/unit/a.pdf');
    await storage.delete('global/2026/01/unit/a.pdf'); // idempotent
    expect(await storage.exists('global/2026/01/unit/a.pdf')).toBe(false);
  });

  it('stale temp files left by an aborted upload are swept', async () => {
    const stale = join(storage.tempDir(), 'stale');
    writeFileSync(stale, 'x');
    await storage.sweepTemp(-60_000);
    expect(existsSync(stale)).toBe(false);
  });
});

describe('Attachments throttle (create bucket)', () => {
  let ctx: TestContext;
  let root: string;
  let restoreEnv: () => void;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-attach-thr-'));
    restoreEnv = withEnv({ THROTTLE_API_PER_MINUTE: '100000', THROTTLE_CREATE_PER_MINUTE: '3', TRUST_PROXY_HOPS: '1', STORAGE_ROOT: root });
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    await dropTestAreas(ctx.prisma);
    await ctx.app.close();
    restoreEnv();
    rmSync(root, { recursive: true, force: true });
  });

  it('POST /attachments is limited per user and route (429 + Retry-After), the file stream has its own bucket', async () => {
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    const { gas } = await seedTestAreas(ctx.prisma);
    await seedOwner(ctx.prisma);
    const type = await ctx.prisma.db.instrument_types.store({ name: 'Analyzer' });
    const plant = await ctx.prisma.db.plant_areas.store({ name: 'Acid' });
    const eq = await ctx.prisma.db.equipment.store({
      tag: 'T1',
      component_name: 'O2',
      location: 'S',
      status: 'Active',
      area_id: BigInt(gas),
      instrument_type_id: type.id,
      plant_area_id: plant.id,
    });
    const browser = new Browser(ctx.app, '10.31.0.1');
    await browser.login(OWNER_EMAIL, OWNER_PASSWORD);
    const send = () =>
      browser
        .upload('/api/v1/attachments')
        .field('attachable_type', 'equipment')
        .field('attachable_id', String(eq.id))
        .attach('file', PNG(), { filename: 'a.png', contentType: 'image/png' });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await send()).status);
    expect(codes).toEqual([201, 201, 201, 429]);
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.body).toEqual({ message: 'Too Many Attempts.' });
    // reads and the file stream are not counted against `create`
    const list = await browser
      .get(`/api/v1/attachments?filter[attachable_type]=equipment&filter[attachable_id]=${String(eq.id)}`)
      .expect(200);
    await browser.get(list.body.data[0].url).expect(200);
  });
});
