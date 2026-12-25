/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel TechDocTest: the Drive-like PDF library with two roots (Gas = area GAS, ER = area IC).
 * Differences: the "manager of Gas" is a role of its own with techdoc.manage (Nest has no per-user permissions); there is no
 * PHP post_max_size, the 413 comes from the Content-Length ceiling of the upload interceptor.
 */
import type { HttpException, INestApplication } from '@nestjs/common';
import { EMPTY } from 'rxjs';
import { TechDocUploadInterceptor } from '../src/tech-docs/tech-docs-upload.interceptor';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type request from 'supertest';
import { PermissionsService } from '../src/auth/permissions.service';
import { ALL_PERMISSIONS, VIEWER_PERMISSIONS } from '../src/auth/permissions';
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
import { PDF_HEAD, dropManagerRole, pdfBytes, seedManagerRole, seedRootAreas } from './helpers/tech-docs';

const B = '/api/v1/tech-docs';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const binary = (res: request.Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describe('Tech Docs (M10a)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.101.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let gas: number;
  let ic: number;
  let owner: Browser;
  let viewerGas: Browser;
  let viewerIc: Browser;
  let managerGas: Browser;
  let managerGasId: number;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-techdocs-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      THROTTLE_CREATE_PER_MINUTE: '100000',
      THROTTLE_UPLOAD_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
      STORAGE_ROOT: root,
    });
    ctx = await createTestApp();
    app = ctx.app;
  });
  const wipe = async () => {
    rmSync(join(root, 'tech-docs'), { recursive: true, force: true });
    await dropManagerRole(ctx.prisma);
    await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache WHERE key LIKE 'nest:%'`);
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
  };
  afterAll(async () => {
    await wipe();
    await app.close();
    restoreEnv();
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await wipe();
    ({ gas, ic } = await seedRootAreas(ctx.prisma));
    await seedManagerRole(ctx.prisma);
    await app.get(PermissionsService).sync(); // clears the role cache
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    const login = async (email: string, areaIds: number[], role?: string) => {
      const user = (await seedViewer(ctx.prisma, { email, areaIds }))!;
      if (role) await ctx.prisma.auth_user.update({ where: { id: user.id }, data: { role } });
      const b = newBrowser();
      await b.login(email, VIEWER_PASSWORD);
      return { b, id: Number(user.id) };
    };
    viewerGas = (await login('vgas@example.test', [gas])).b;
    viewerIc = (await login('vic@example.test', [ic])).b;
    const m = await login('mgas@example.test', [gas], 'techdoc-manager');
    managerGas = m.b;
    managerGasId = m.id;
  });

  // ------------------------------------------------------------------ helpers

  const upload = (who: Browser, content: Buffer | string | null, name: string, fields: Record<string, string | number> = {}) => {
    const req = who.upload(`${B}/files`);
    for (const [k, v] of Object.entries(fields)) req.field(k, String(v));
    if (content !== null)
      req.attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content), { filename: name, contentType: 'application/pdf' });
    return req;
  };
  const pdfTo = (who: Browser, name: string, target: Record<string, number>, content: Buffer = pdfBytes()) =>
    upload(who, content, name, target);
  const folder = async (area: number, name: string, parent?: number): Promise<number> =>
    (await owner.post(`${B}/folders`, parent ? { name, parent_id: parent } : { name, area_id: area }).expect(201)).body.data.id;
  const file = async (area: number, name = 'doc.pdf', parent?: number): Promise<number> =>
    (await pdfTo(owner, name, parent ? { folder_id: parent } : { area_id: area }).expect(201)).body.data.id;
  const names = (rows: Json[]) => rows.map((r) => r.name);
  const dbFile = (id: number) => ctx.prisma.tech_doc_files.findFirstOrThrow({ where: { id: BigInt(id) } });
  const dbFolder = (id: number) => ctx.prisma.tech_doc_folders.findFirstOrThrow({ where: { id: BigInt(id) } });
  const storedFiles = () => {
    const dir = join(root, 'tech-docs');
    const walk = (d: string): string[] =>
      !existsSync(d)
        ? []
        : readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    return walk(dir);
  };

  // ------------------------------------------------------------------ permissions

  it('permission names and roles', () => {
    expect(ALL_PERMISSIONS).toEqual(expect.arrayContaining(['techdoc.view', 'techdoc.manage']));
    expect(VIEWER_PERMISSIONS).toContain('techdoc.view');
    expect(VIEWER_PERMISSIONS).not.toContain('techdoc.manage');
  });

  it('a guest is unauthenticated everywhere', async () => {
    const guest = newBrowser();
    await guest.get(`${B}/roots`).expect(401);
    await guest.get(`${B}/files/1/download`).expect(401);
    await guest.csrfCookie();
    await guest.post(`${B}/folders`, { name: 'x', area_id: gas }).expect(401);
  });

  it('a user without techdoc.view gets 403', async () => {
    await ctx.prisma.auth_user.updateMany({ where: { email: 'vgas@example.test' }, data: { role: 'no-such-role' } });
    await viewerGas.get(`${B}/roots`).expect(403);
    await viewerGas.get(`${B}/browse?area_id=${gas}`).expect(403);
  });

  it('a viewer reads but cannot write anything', async () => {
    const f = await folder(gas, 'Reports');
    const id = await file(gas, 'a.pdf', f);
    await viewerGas.get(`${B}/roots`).expect(200);
    await viewerGas.get(`${B}/browse?folder_id=${f}`).expect(200);
    await viewerGas.get(`${B}/files/${id}`).expect(200);
    await viewerGas.get(`${B}/search?q=a`).expect(200);
    await viewerGas.get(`${B}/files/${id}/download`).expect(200);

    await viewerGas.post(`${B}/folders`, { name: 'New', area_id: gas }).expect(403);
    await pdfTo(viewerGas, 'x.pdf', { area_id: gas }).expect(403);
    await viewerGas.put(`${B}/folders/${f}`, { name: 'X' }).expect(403);
    await viewerGas.put(`${B}/files/${id}`, { name: 'X' }).expect(403);
    await viewerGas.post(`${B}/folders/${f}/move`, { target_folder_id: null }).expect(403);
    await viewerGas.post(`${B}/files/${id}/move`, { target_folder_id: null }).expect(403);
    await viewerGas.delete(`${B}/folders/${f}`).expect(403);
    await viewerGas.delete(`${B}/files/${id}`).expect(403);
    expect(await ctx.prisma.tech_doc_folders.count()).toBe(1);
    expect(await ctx.prisma.tech_doc_files.count()).toBe(1);
    expect(storedFiles()).toHaveLength(1);
  });

  it('a manager of Gas writes in Gas only', async () => {
    const icFolder = await folder(ic, 'IC stuff');
    const id = (await managerGas.post(`${B}/folders`, { name: 'Gas docs', area_id: gas }).expect(201)).body.data.id;
    await pdfTo(managerGas, 'g.pdf', { folder_id: id }).expect(201);
    await managerGas.post(`${B}/folders`, { name: 'Nope', area_id: ic }).expect(404);
    await managerGas.post(`${B}/folders`, { name: 'Nope', parent_id: icFolder }).expect(404);
  });

  it('the owner sees both roots, a viewer only their own', async () => {
    expect((await owner.get(`${B}/roots`).expect(200)).body).toEqual({
      data: [
        { area_id: gas, code: 'GAS', name: 'Gas' },
        { area_id: ic, code: 'IC', name: 'ER' },
      ],
    });
    expect((await viewerIc.get(`${B}/roots`).expect(200)).body).toEqual({ data: [{ area_id: ic, code: 'IC', name: 'ER' }] });
    const nobody = await seedViewer(ctx.prisma, { email: 'nobody@example.test', areaIds: [] });
    const b = newBrowser();
    expect(nobody).not.toBeNull();
    await b.login('nobody@example.test', VIEWER_PASSWORD);
    expect((await b.get(`${B}/roots`).expect(200)).body).toEqual({ data: [] });
    await b.get(`${B}/browse?area_id=${gas}`).expect(404);
  });

  // ------------------------------------------------------------------ area isolation

  it('a Gas user cannot touch ER folders or files on any endpoint', async () => {
    const icFolder = await folder(ic, 'ER secrets');
    const icFile = await file(ic, 'secret.pdf', icFolder);
    const icRootFile = await file(ic, 'root.pdf');
    const gasFolder = await folder(gas, 'Gas ok');
    const gasFile = await file(gas, 'gas.pdf');

    for (const who of [viewerGas, managerGas]) {
      await who.get(`${B}/browse?area_id=${ic}`).expect(404);
      await who.get(`${B}/browse?folder_id=${icFolder}`).expect(404);
      await who.get(`${B}/files/${icFile}`).expect(404);
      await who.get(`${B}/files/${icFile}/download`).expect(404);
      await who.get(`${B}/files/${icFile}/preview`).expect(404);
      await who.get(`${B}/search?q=secret&area_id=${ic}`).expect(404);
      expect((await who.get(`${B}/search?q=secret`).expect(200)).body.data).toHaveLength(0);
      expect((await who.get(`${B}/search?q=root`).expect(200)).body.data).toHaveLength(0);
    }
    const m = managerGas;
    await m.post(`${B}/folders`, { name: 'x', parent_id: icFolder }).expect(404);
    await m.post(`${B}/folders`, { name: 'x', area_id: ic }).expect(404);
    await pdfTo(m, 'x.pdf', { folder_id: icFolder }).expect(404);
    await pdfTo(m, 'x.pdf', { area_id: ic }).expect(404);
    await m.put(`${B}/folders/${icFolder}`, { name: 'hacked' }).expect(404);
    await m.put(`${B}/files/${icFile}`, { name: 'hacked' }).expect(404);
    await m.post(`${B}/folders/${icFolder}/move`, { target_folder_id: null }).expect(404);
    await m.post(`${B}/folders/${icFolder}/move`, { target_folder_id: gasFolder }).expect(404);
    await m.post(`${B}/files/${icFile}/move`, { target_folder_id: null }).expect(404);
    await m.post(`${B}/files/${icRootFile}/move`, { target_folder_id: gasFolder }).expect(404);
    await m.post(`${B}/files/${gasFile}/move`, { target_folder_id: icFolder }).expect(404); // a hidden target is "missing"
    await m.post(`${B}/folders/${gasFolder}/move`, { target_folder_id: icFolder }).expect(404);
    await m.delete(`${B}/folders/${icFolder}`).expect(404);
    await m.delete(`${B}/files/${icFile}`).expect(404);

    expect((await dbFolder(icFolder)).name).toBe('ER secrets');
    expect((await dbFile(icFile)).name).toBe('secret.pdf');
    expect((await dbFolder(icFolder)).parent_id).toBeNull();
    expect((await dbFile(gasFile)).folder_id).toBeNull();
    expect((await dbFile(icFile)).deleted_at).toBeNull();
  });

  // ------------------------------------------------------------------ folders and browsing

  it('create, browse and breadcrumb', async () => {
    const a = await folder(gas, 'Project A');
    const b = await folder(gas, 'Reports', a);
    await folder(gas, 'zeta');
    await folder(gas, 'Alpha');
    await file(gas, 'beta.pdf', b);

    const rootRes = (await viewerGas.get(`${B}/browse?area_id=${gas}`).expect(200)).body;
    expect(names(rootRes.data.folders)).toEqual(['Alpha', 'Project A', 'zeta']);
    expect(rootRes.data.breadcrumb).toEqual([{ id: null, area_id: gas, name: 'Gas' }]);
    expect(rootRes.data.folder).toBeNull();
    expect(rootRes.data.root).toEqual({ area_id: gas, code: 'GAS', name: 'Gas' });
    expect(rootRes.data.folders[1].folders_count).toBe(1);
    expect(rootRes.data.folders[1].files_count).toBe(0);

    const deep = (await viewerGas.get(`${B}/browse?folder_id=${b}`).expect(200)).body;
    expect(names(deep.data.breadcrumb)).toEqual(['Gas', 'Project A', 'Reports']);
    expect(deep.data.files[0].name).toBe('beta.pdf');
    expect(deep.data.folder.files_count).toBe(1);
    expect(deep.meta.files.total).toBe(1);
    await viewerGas.get(`${B}/browse`).expect(422); // needs folder_id or area_id
  });

  it('the file list is paginated', async () => {
    for (const n of ['c.pdf', 'a.pdf', 'b.pdf']) await file(gas, n);
    const page = (await viewerGas.get(`${B}/browse?area_id=${gas}&per_page=2&page=2`).expect(200)).body;
    expect(names(page.data.files)).toEqual(['c.pdf']);
    expect(page.meta.files).toEqual({ current_page: 2, per_page: 2, total: 3, last_page: 2 });
    await viewerGas.get(`${B}/browse?area_id=${gas}&per_page=101`).expect(422);
    await viewerGas.get(`${B}/browse?area_id=${gas}&page=0`).expect(422);
  });

  it('folder name rules and path traversal', async () => {
    const make = (name: string) => owner.post(`${B}/folders`, { name, area_id: gas });
    expect((await make('../../etc/passwd').expect(201)).body.data.name).toBe('passwd');
    expect((await make('a\\b\\c').expect(201)).body.data.name).toBe('c');
    expect((await make('Re\u0000port\n 1').expect(201)).body.data.name).toBe('Report 1');
    expect((await make('..').expect(422)).body.errors.name).toBeDefined();
    await make('   ').expect(422);
    await make('').expect(422);
    await make('x'.repeat(151)).expect(422);
    expect([...(await make('y'.repeat(150)).expect(201)).body.data.name]).toHaveLength(150);
  });

  it('duplicate names are rejected case-insensitively', async () => {
    const a = await folder(gas, 'Manuals');
    expect((await owner.post(`${B}/folders`, { name: 'MANUALS', area_id: gas }).expect(422)).body.errors.name).toBeDefined();
    await owner.post(`${B}/folders`, { name: 'manuals', area_id: ic }).expect(201); // another root: fine
    await owner.post(`${B}/folders`, { name: 'Manuals', parent_id: a }).expect(201); // another parent: fine

    await file(gas, 'Spec.pdf');
    expect((await pdfTo(owner, 'SPEC.PDF', { area_id: gas }).expect(422)).body.errors.file).toBeDefined();
    await pdfTo(owner, 'spec.pdf', { folder_id: a }).expect(201);

    const other = await file(gas, 'Other.pdf');
    expect((await owner.put(`${B}/files/${other}`, { name: 'spec' }).expect(422)).body.errors.name).toBeDefined();
    expect((await owner.put(`${B}/files/${other}`, { name: 'OTHER' }).expect(200)).body.data.name).toBe('OTHER.pdf'); // own name, other case
    const b = await folder(gas, 'Other folder');
    await owner.put(`${B}/folders/${b}`, { name: 'manuals' }).expect(422);
  });

  it('a name can be reused after a soft delete', async () => {
    const id = await folder(gas, 'Temp');
    await owner.delete(`${B}/folders/${id}`).expect(200);
    await owner.post(`${B}/folders`, { name: 'Temp', area_id: gas }).expect(201);
    const f = await file(gas, 'a.pdf');
    await owner.delete(`${B}/files/${f}`).expect(204);
    await pdfTo(owner, 'a.pdf', { area_id: gas }).expect(201);
  });

  it('rename a folder', async () => {
    const id = await folder(gas, 'Old');
    expect((await managerGas.put(`${B}/folders/${id}`, { name: ' New name ' }).expect(200)).body.data.name).toBe('New name');
    await managerGas.put(`${B}/folders/${id}`, {}).expect(422);
  });

  // ------------------------------------------------------------------ depth, move, cycles

  it('maximum depth is 5', async () => {
    let parent: number | undefined;
    for (const level of [1, 2, 3, 4, 5]) parent = await folder(gas, `L${level}`, parent);
    expect((await owner.post(`${B}/folders`, { name: 'L6', parent_id: parent }).expect(422)).body.errors.parent_id).toBeDefined();
    await pdfTo(owner, 'deep.pdf', { folder_id: parent! }).expect(201); // files may sit at the deepest level
  });

  it('moving a subtree cannot pass the maximum depth', async () => {
    let deep: number | undefined;
    for (const level of [1, 2, 3, 4]) deep = await folder(gas, `D${level}`, deep);
    const branch = await folder(gas, 'Branch');
    await folder(gas, 'Leaf', branch); // Branch has height 1
    expect(
      (await owner.post(`${B}/folders/${branch}/move`, { target_folder_id: deep }).expect(422)).body.errors.target_folder_id,
    ).toBeDefined();
    const lone = await folder(gas, 'Lone');
    await owner.post(`${B}/folders/${lone}/move`, { target_folder_id: deep }).expect(200); // depth 5 is allowed
  });

  it('move within the same root', async () => {
    const a = await folder(gas, 'A');
    const b = await folder(gas, 'B');
    const sub = await folder(gas, 'Sub', a);
    const f = await file(gas, 'x.pdf', sub);
    expect((await managerGas.post(`${B}/folders/${sub}/move`, { target_folder_id: b }).expect(200)).body.data.parent_id).toBe(b);
    expect((await managerGas.post(`${B}/files/${f}/move`, { target_folder_id: null }).expect(200)).body.data.folder_id).toBeNull();
    expect((await managerGas.post(`${B}/files/${f}/move`, { target_folder_id: a }).expect(200)).body.data.folder_id).toBe(a);
    expect((await managerGas.post(`${B}/folders/${sub}/move`, { target_folder_id: null }).expect(200)).body.data.parent_id).toBeNull();
    await managerGas.post(`${B}/folders/${sub}/move`, {}).expect(422); // target_folder_id must be sent (null = top)
    expect((await dbFolder(sub)).name).toBe('Sub');
  });

  it('move across roots is a 422', async () => {
    const gasFolder = await folder(gas, 'G');
    const icFolder = await folder(ic, 'I');
    const gasFile = await file(gas, 'g.pdf');
    expect(
      (await owner.post(`${B}/folders/${gasFolder}/move`, { target_folder_id: icFolder }).expect(422)).body.errors.target_folder_id,
    ).toBeDefined();
    expect(
      (await owner.post(`${B}/files/${gasFile}/move`, { target_folder_id: icFolder }).expect(422)).body.errors.target_folder_id,
    ).toBeDefined();
    expect(Number((await dbFolder(gasFolder)).area_id)).toBe(gas);
    expect(Number((await dbFile(gasFile)).area_id)).toBe(gas);
  });

  it('a folder cannot move into itself or its descendants', async () => {
    const a = await folder(gas, 'A');
    const b = await folder(gas, 'B', a);
    const c = await folder(gas, 'C', b);
    for (const target of [a, b, c]) {
      expect(
        (await owner.post(`${B}/folders/${a}/move`, { target_folder_id: target }).expect(422)).body.errors.target_folder_id,
      ).toBeDefined();
    }
    await owner.post(`${B}/folders/${b}/move`, { target_folder_id: c }).expect(422);
    expect((await dbFolder(a)).parent_id).toBeNull();
    await owner.post(`${B}/folders/${c}/move`, { target_folder_id: a }).expect(200); // upwards is fine
  });

  it('move into a place with the same name is rejected', async () => {
    const target = await folder(gas, 'Target');
    await folder(gas, 'Same', target);
    const loose = await folder(gas, 'same');
    await owner.post(`${B}/folders/${loose}/move`, { target_folder_id: target }).expect(422);
    await file(gas, 'f.pdf', target);
    const f = await file(gas, 'F.pdf');
    await owner.post(`${B}/files/${f}/move`, { target_folder_id: target }).expect(422);
  });

  // ------------------------------------------------------------------ upload

  it('upload stores a PDF on the private disk', async () => {
    const f = await folder(gas, 'Manuals');
    const bytes = pdfBytes(2000);
    const res = (await pdfTo(managerGas, 'Manual v1.pdf', { folder_id: f }, bytes).expect(201)).body.data;
    expect(res).toMatchObject({ name: 'Manual v1.pdf', type: 'file', mime: 'application/pdf', size: bytes.length, folder_id: f });
    expect(res.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(res.created_by.id).toBe(managerGasId);
    expect(res).not.toHaveProperty('path');
    expect(res.download_url).toBe(`/api/v1/tech-docs/files/${res.id}/download`);

    const row = await dbFile(res.id);
    expect(Number(row.area_id)).toBe(gas);
    expect(Number(row.created_by)).toBe(managerGasId);
    expect(row.disk).toBe('local');
    expect(row.path).toMatch(new RegExp(`^tech-docs/${gas}/\\d{4}/\\d{2}/[0-9a-f-]{36}\\.pdf$`)); // uuid, nothing from the user
    expect(readFileSync(join(root, row.path)).equals(bytes)).toBe(true);
    expect(readdirSync(join(root, '.tmp'))).toHaveLength(0); // the temp file is gone
  });

  it('upload to the root of an area', async () => {
    const res = (await pdfTo(owner, 'top.pdf', { area_id: ic }).expect(201)).body.data;
    expect(res.folder_id).toBeNull();
    expect(res.area_id).toBe(ic);
  });

  it('a file of exactly 10 MB is accepted and bigger is rejected', async () => {
    const limit = 10 * 1024 * 1024;
    const exact = Buffer.concat([Buffer.from(PDF_HEAD), Buffer.alloc(limit - PDF_HEAD.length, 0x78)]);
    expect(exact.length).toBe(limit);
    await pdfTo(owner, 'exact.pdf', { area_id: gas }, exact).expect(201);
    const res = await pdfTo(owner, 'big.pdf', { area_id: gas }, Buffer.concat([exact, Buffer.from('x')])).expect(422);
    expect(res.body.errors.file[0]).toBe('The file is too large. The maximum is 10 MB.');
    expect(await ctx.prisma.tech_doc_files.count()).toBe(1);
    expect(storedFiles()).toHaveLength(1);
    expect(readdirSync(join(root, '.tmp'))).toHaveLength(0);
  });

  it('a request over the body ceiling is a JSON 413 before anything is read', () => {
    // A real client of a too large body is reset while it is still sending, so the interceptor is called with the declared length.
    const interceptor = app.get(TechDocUploadInterceptor);
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ headers: { 'content-length': String(50 * 1024 * 1024) } }), getResponse: () => ({}) }),
    };
    let caught: HttpException | undefined;
    try {
      interceptor.intercept(context as never, { handle: () => EMPTY });
    } catch (error) {
      caught = error as HttpException;
    }
    expect(caught?.getStatus()).toBe(413);
    expect(caught?.getResponse()).toMatchObject({ errors: { file: ['The upload is too large. PDF files up to 10 MB are allowed.'] } });
  });

  it('the content is checked, not the name', async () => {
    const target = { area_id: gas };
    await pdfTo(owner, 'notes.pdf', target, Buffer.from('just some text\n')).expect(422);
    await pdfTo(owner, 'page.pdf', target, Buffer.from('<html><script>alert(1)</script></html>')).expect(422);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    await pdfTo(owner, 'pic.pdf', target, png).expect(422);
    await pdfTo(owner, 'empty.pdf', target, Buffer.alloc(0)).expect(422);
    await pdfTo(owner, 'late.pdf', target, Buffer.from('\n\n%PDF-1.4\n%%EOF')).expect(422); // the signature must come first
    const none = await owner.upload(`${B}/files`).field('area_id', String(gas)).expect(422);
    expect(none.body.errors.file[0]).toBe('Choose a PDF file to upload.');
    expect((await pdfTo(owner, 'notes.pdf', target, Buffer.from('x')).expect(422)).body.errors.file[0]).toBe(
      'Only PDF files can be uploaded.',
    );
    expect(await ctx.prisma.tech_doc_files.count()).toBe(0);
    expect(storedFiles()).toHaveLength(0);
    expect(readdirSync(join(root, '.tmp'))).toHaveLength(0);
  });

  it('a real PDF with another extension is stored as .pdf', async () => {
    const up = async (name: string) => (await pdfTo(owner, name, { area_id: gas }).expect(201)).body.data.name;
    expect(await up('scan.txt')).toBe('scan.txt.pdf');
    expect(await up('plan.PDF')).toBe('plan.pdf');
    expect(await up('noext')).toBe('noext.pdf');
  });

  it('uploaded file names cannot traverse paths', async () => {
    const t = { area_id: gas };
    const a = (await pdfTo(owner, '../../../evil.pdf', t).expect(201)).body.data;
    expect(a.name).toBe('evil.pdf');
    expect((await pdfTo(owner, '..\\..\\windows\\system32\\x.pdf', t).expect(201)).body.data.name).toBe('x.pdf');
    expect((await pdfTo(owner, 'na"me<>|:*?.pdf', t).expect(201)).body.data.name).toBe('name.pdf');
    const long = (await pdfTo(owner, `${'L'.repeat(300)}.pdf`, t).expect(201)).body.data.name as string;
    expect([...long]).toHaveLength(150);
    expect(long.endsWith('.pdf')).toBe(true);
    for (const row of await ctx.prisma.tech_doc_files.findMany()) {
      expect(row.path).not.toContain('evil');
      expect(row.path).not.toContain('..');
      expect(existsSync(join(root, row.path))).toBe(true);
    }
    expect((await owner.put(`${B}/files/${a.id}`, { name: '../../etc/passwd' }).expect(200)).body.data.name).toBe('passwd.pdf');
    await owner.put(`${B}/files/${a.id}`, { name: '/' }).expect(422);
    await owner.put(`${B}/files/${a.id}`, { name: '.pdf' }).expect(422);
  });

  it('upload target validation', async () => {
    await upload(owner, pdfBytes(), 'x.pdf').expect(422);
    await pdfTo(owner, 'x.pdf', { area_id: 999999 }).expect(404);
    await pdfTo(owner, 'x.pdf', { folder_id: 999999 }).expect(404);
    const f = await folder(gas, 'F');
    expect((await pdfTo(owner, 'x.pdf', { folder_id: f, area_id: ic }).expect(422)).body.errors.area_id).toBeDefined();
    await pdfTo(owner, 'x.pdf', { area_id: 99999999999999999999n as unknown as number }).expect(404);
  });

  // ------------------------------------------------------------------ download / preview

  it('download and preview headers', async () => {
    const f = await folder(gas, 'F');
    const bytes = pdfBytes(500);
    const id = (await pdfTo(owner, 'Laporan Éxámen "Q1".pdf', { folder_id: f }, bytes).expect(201)).body.data.id;

    const dl = await viewerGas.get(`${B}/files/${id}/download`).buffer(true).parse(binary).expect(200);
    expect(dl.headers['content-type']).toBe('application/pdf');
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect(dl.headers['cache-control']).toContain('private');
    expect(dl.headers['cross-origin-resource-policy']).toBe('same-origin');
    const disposition = dl.headers['content-disposition'];
    expect(disposition.startsWith('attachment;')).toBe(true);
    expect(disposition).toContain("filename*=utf-8''");
    expect(disposition).not.toMatch(/[\r\n]/);
    expect((dl.body as Buffer).equals(bytes)).toBe(true);

    const pv = await viewerGas.get(`${B}/files/${id}/preview`).buffer(true).parse(binary).expect(200);
    expect(pv.headers['content-disposition'].startsWith('inline;')).toBe(true);
    expect(pv.headers['content-type']).toBe('application/pdf');
    expect(pv.headers['x-content-type-options']).toBe('nosniff');
    expect((pv.body as Buffer).equals(bytes)).toBe(true);
  });

  it('a missing blob is 404 and ids must be numeric', async () => {
    const id = await file(gas, 'x.pdf');
    const row = await dbFile(id);
    rmSync(join(root, row.path));
    await owner.get(`${B}/files/${id}/download`).expect(404);
    await owner.get(`${B}/files/abc/download`).expect(404);
    await owner.get(`${B}/files/999999/preview`).expect(404);
  });

  it('a stored path that tries to leave the storage root, or another disk, is never served', async () => {
    const id = await file(gas, 'x.pdf');
    await ctx.prisma.$executeRaw`UPDATE tech_doc_files SET path = '../.env' WHERE id = ${BigInt(id)}`;
    await owner.get(`${B}/files/${id}/download`).expect(404);
    await ctx.prisma.$executeRaw`UPDATE tech_doc_files SET path = 'tech-docs/1/2026/01/a.pdf', disk = 's3' WHERE id = ${BigInt(id)}`;
    await owner.get(`${B}/files/${id}/download`).expect(404);
  });

  // ------------------------------------------------------------------ delete

  it('deleting a folder hides everything below it', async () => {
    const a = await folder(gas, 'Project');
    const b = await folder(gas, 'Inner', a);
    const fa = await file(gas, 'in-a.pdf', a);
    const fb = await file(gas, 'in-b.pdf', b);
    const keep = await file(gas, 'keep.pdf');
    const other = await folder(gas, 'Other');
    const paths = (await ctx.prisma.tech_doc_files.findMany({ where: { id: { in: [BigInt(fa), BigInt(fb)] } } })).map((r) => r.path);

    const del = await managerGas.delete(`${B}/folders/${a}`).expect(200);
    expect(del.body).toEqual({ data: { folders: 1, files: 2 } });

    const rootRes = (await managerGas.get(`${B}/browse?area_id=${gas}`).expect(200)).body;
    expect(names(rootRes.data.folders)).toEqual(['Other']);
    expect(names(rootRes.data.files)).toEqual(['keep.pdf']);
    await managerGas.get(`${B}/browse?folder_id=${a}`).expect(404);
    await managerGas.get(`${B}/browse?folder_id=${b}`).expect(404);
    await managerGas.get(`${B}/files/${fb}`).expect(404);
    await managerGas.get(`${B}/files/${fa}/download`).expect(404);
    await managerGas.get(`${B}/files/${fb}/preview`).expect(404);
    expect((await managerGas.get(`${B}/search?q=in-`).expect(200)).body.data).toHaveLength(0);
    expect((await managerGas.get(`${B}/search?q=inner`).expect(200)).body.data).toHaveLength(0);
    await managerGas.post(`${B}/folders`, { name: 'x', parent_id: a }).expect(404);
    await managerGas.delete(`${B}/folders/${a}`).expect(404); // already gone

    // Soft delete: rows and bytes stay, ONE deleted_at for the whole subtree (what a restore would need).
    const trashed = await ctx.prisma.$queryRaw<{ deleted_at: Date | null }[]>`
      SELECT deleted_at FROM tech_doc_folders WHERE id IN (${BigInt(a)}, ${BigInt(b)})
      UNION ALL SELECT deleted_at FROM tech_doc_files WHERE id IN (${BigInt(fa)}, ${BigInt(fb)})`;
    expect(trashed).toHaveLength(4);
    expect(new Set(trashed.map((r) => r.deleted_at?.getTime())).size).toBe(1);
    expect(trashed[0].deleted_at).not.toBeNull();
    expect((await dbFile(keep)).deleted_at).toBeNull();
    expect((await dbFolder(other)).deleted_at).toBeNull();
    for (const p of paths) expect(existsSync(join(root, p))).toBe(true);
    expect(await ctx.prisma.activity_log.count({ where: { event: 'subtree_deleted', subject_id: BigInt(a) } })).toBe(1);
  });

  it('deleting a file', async () => {
    const id = await file(gas, 'gone.pdf');
    const path = (await dbFile(id)).path;
    await managerGas.delete(`${B}/files/${id}`).expect(204);
    expect((await managerGas.get(`${B}/browse?area_id=${gas}`).expect(200)).body.data.files).toHaveLength(0);
    const [row] = await ctx.prisma.$queryRaw<{ deleted_at: Date | null }[]>`SELECT deleted_at FROM tech_doc_files WHERE id = ${BigInt(id)}`;
    expect(row.deleted_at).not.toBeNull();
    expect(existsSync(join(root, path))).toBe(true);
    await managerGas.delete(`${B}/files/${id}`).expect(404);
  });

  // ------------------------------------------------------------------ search

  it('search is scoped, case-insensitive and paginated', async () => {
    const g = await folder(gas, 'Pump manuals');
    await file(gas, 'pump-datasheet.pdf', g);
    await file(ic, 'PUMP-wiring.pdf');
    await folder(ic, 'Pumps ER');
    await file(gas, 'unrelated.pdf');

    const all = (await owner.get(`${B}/search?q=pump`).expect(200)).body;
    const byName = new Map<string, Json>(all.data.map((r: Json) => [r.name, r]));
    expect(byName.get('Pump manuals')).toMatchObject({ location: 'Gas', type: 'folder' });
    expect(byName.get('pump-datasheet.pdf')).toMatchObject({ location: 'Gas / Pump manuals', type: 'file' });
    expect(byName.get('PUMP-wiring.pdf')).toMatchObject({ location: 'ER', type: 'file' });
    expect(byName.get('Pumps ER')).toMatchObject({ location: 'ER', type: 'folder' });
    expect(all.meta.total).toBe(4);
    expect(all.links.first).toContain('/api/v1/tech-docs/search?page=1');

    const p1 = names((await owner.get(`${B}/search?q=PUMP&per_page=3`).expect(200)).body.data);
    const p2 = names((await owner.get(`${B}/search?q=PUMP&per_page=3&page=2`).expect(200)).body.data);
    expect(p1).toHaveLength(3);
    expect(p2).toHaveLength(1);
    expect(new Set([...p1, ...p2]).size).toBe(4);
    expect((await owner.get(`${B}/search?q=pump&area_id=${ic}`).expect(200)).body.data).toHaveLength(2);

    expect(names((await viewerGas.get(`${B}/search?q=pump`).expect(200)).body.data).sort()).toEqual(['Pump manuals', 'pump-datasheet.pdf']);
    expect(names((await viewerIc.get(`${B}/search?q=pump`).expect(200)).body.data).sort()).toEqual(['PUMP-wiring.pdf', 'Pumps ER']);
    await viewerGas.get(`${B}/search`).expect(422);
    await viewerGas.get(`${B}/search?q=${'x'.repeat(101)}`).expect(422);
  });

  it('search treats wildcards literally', async () => {
    await file(gas, 'a.pdf');
    await file(gas, '100%.pdf');
    const pct = (await owner.get(`${B}/search?q=%25`).expect(200)).body.data;
    expect(names(pct)).toEqual(['100%.pdf']);
    expect((await owner.get(`${B}/search?q=_`).expect(200)).body.data).toHaveLength(0);
    expect((await owner.get(`${B}/search?q=${encodeURIComponent("' OR 1=1 --")}`).expect(200)).body.data).toHaveLength(0);
  });

  // ------------------------------------------------------------------ activity log

  it('changes are written to the activity log without storage details', async () => {
    const f = await folder(gas, 'Logs');
    const target = await folder(gas, 'Target');
    const id = (await pdfTo(managerGas, 'log.pdf', { folder_id: f }).expect(201)).body.data.id;
    await managerGas.put(`${B}/files/${id}`, { name: 'renamed' }).expect(200);
    await managerGas.post(`${B}/files/${id}/move`, { target_folder_id: target }).expect(200);
    await managerGas.delete(`${B}/files/${id}`).expect(204);
    await managerGas.delete(`${B}/folders/${f}`).expect(200);

    const morph = 'App\\Models\\TechDocFile';
    const rows = await ctx.prisma.activity_log.findMany({ where: { subject_type: morph, subject_id: BigInt(id) }, orderBy: { id: 'asc' } });
    expect(rows.map((r) => r.event)).toEqual(['created', 'updated', 'updated', 'deleted']);
    expect(Number(rows[0].causer_id)).toBe(managerGasId);
    const json = JSON.stringify(
      (await ctx.prisma.activity_log.findMany({ where: { subject_type: morph } })).map((r) => [r.attribute_changes, r.properties]),
    );
    expect(json).not.toContain('tech-docs/');
    expect(json).not.toContain(createHash('sha256').update(pdfBytes()).digest('hex'));
    expect(await ctx.prisma.activity_log.count({ where: { subject_type: 'App\\Models\\TechDocFolder', event: 'subtree_deleted' } })).toBe(
      0,
    ); // empty by then
  });

  // ------------------------------------------------------------------ concurrency

  it('two parallel creates of the same name leave one folder', async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => owner.post(`${B}/folders`, { name: 'Race', area_id: gas })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 422, 422, 422]);
    expect(await ctx.prisma.tech_doc_folders.count()).toBe(1);
  });
});
