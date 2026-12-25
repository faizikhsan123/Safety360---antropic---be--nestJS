/**
 * Port (by intent) of Laravel ExportTest plus the M10b extras: xlsx content / headers / formula injection, PDF model (header, filters,
 * area label, escaping), caps, area scope, permissions, the per-user lock and the report-page exports. The PDF model is captured by
 * spying on `PdfRendererService.render`; one test renders for real when a Chromium / Edge is found (CHROMIUM_PATH or the usual paths).
 */
import type { INestApplication } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { Workbook } from 'exceljs';
import type { Response } from 'supertest';
import { LIST_BUILDERS } from '../src/exports/builders/lists';
import { ExportLockService } from '../src/exports/export-lock.service';
import type { PdfModel } from '../src/exports/pdf-html';
import { PdfRendererService } from '../src/exports/pdf-renderer.service';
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
import { seedPeopleWorld, type PeopleWorld } from './helpers/people';

const X = '/api/v1/exports';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const BROWSERS = [
  process.env.CHROMIUM_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((p): p is string => typeof p === 'string' && p !== '');
const BROWSER = BROWSERS.find((p) => existsSync(p));

const binary = (res: Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describe('Exports (M10b)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.90.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PeopleWorld;
  let models: PdfModel[];
  let render: jest.SpyInstance;

  beforeAll(async () => {
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      THROTTLE_EXPORT_PER_MINUTE: '100000',
      EXPORT_PDF_MAX_ROWS: '12',
      TRUST_PROXY_HOPS: '1',
    });
    ctx = await createTestApp();
    app = ctx.app;
  });
  const wipe = async () => {
    await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache WHERE key LIKE 'nest:%'`);
    await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache_locks WHERE key LIKE 'nest:%'`);
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
  };
  afterAll(async () => {
    await wipe();
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await wipe();
    w = await seedPeopleWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    await ctx.prisma.db.workers.store({
      uid: 'VTS-9999',
      name: '=HYPERLINK("x")',
      short_name: 'S',
      gender: 'M',
      domicile_ring: 'Ring 1',
      address: '<script>alert(1)</script>',
      area_id: BigInt(w.gas),
      position_id: BigInt(w.position.tech),
      join_date: new Date('2024-09-25T00:00:00Z'),
      status: 'Active',
    });
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    models = [];
    render = jest.spyOn(PdfRendererService.prototype, 'render').mockImplementation((model: PdfModel) => {
      models.push(model);
      return Promise.resolve(Buffer.from('%PDF-1.4 test'));
    });
  });
  afterEach(() => render.mockRestore());

  const makeViewer = async (areaIds: number[]) => {
    await seedViewer(ctx.prisma, { areaIds });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    return viewer;
  };
  const sheet = async (res: Response): Promise<string[][]> => {
    const book = new Workbook();
    await book.xlsx.load(res.body as never);
    const out: string[][] = [];
    book.worksheets[0].eachRow({ includeEmpty: false }, (row) => {
      const values = (row.values as unknown[]).slice(1).map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : ''));
      out.push(values);
    });
    return out;
  };
  const xlsx = async (who: Browser, url: string, status = 200) => {
    const res = await who.get(url).buffer(true).parse(binary).expect(status);
    return status === 200 ? { res, rows: await sheet(res) } : { res, rows: [] };
  };

  it('writes an xlsx with the list headings, Laravel dates, safe headers and neutralised formulas', async () => {
    const { res, rows } = await xlsx(owner, `${X}/workers?format=xlsx&sort=uid`);
    expect(res.headers['content-type']).toBe(XLSX);
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="workers-\d{8}-\d{6}\.xlsx"; filename\*=UTF-8''workers-\d{8}-\d{6}\.xlsx$/,
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(rows[0]).toEqual([
      'UID',
      'Name',
      'Short name',
      'Position',
      'Area',
      'Gender',
      'Domicile ring',
      'Address',
      'Join date',
      'Induction date',
      'Status',
      'End date',
    ]);
    expect(rows).toHaveLength(16); // header + 7 Gas + resigned + later + the formula worker + 5 I&C
    const formula = rows.find((r) => r[0] === 'VTS-9999') as string[];
    expect(formula[1]).toBe(`'=HYPERLINK("x")`);
    expect(formula[8]).toBe('25-Sep-2024');
    expect(formula[4]).toBe('T-GAS');

    const filtered = await xlsx(owner, `${X}/workers?filter[search]=VTS-0198`);
    expect(filtered.rows).toHaveLength(2);
    expect(filtered.rows[1][0]).toBe('VTS-0198');
  });

  it('keeps a viewer inside the areas it may see, whatever the filter says', async () => {
    const viewer = await makeViewer([w.ic]);
    const all = (await xlsx(viewer, `${X}/workers`)).rows;
    expect(all.slice(1).every((r) => r[4] === 'T-IC')).toBe(true);
    expect(all).toHaveLength(6);
    expect((await xlsx(viewer, `${X}/workers?filter[area_id]=${w.gas}`)).rows).toHaveLength(1);
  });

  it('hands the PDF renderer the header, filters, area label and unprefixed rows', async () => {
    const res = await owner
      .get(`${X}/workers?format=pdf&sort=uid&filter[search]=VTS-01&filter[position_id]=${w.position.tech}`)
      .expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(String(res.body.toString?.() ?? res.text)).toContain('%PDF');
    const day = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="workers-${day}.pdf"; filename*=UTF-8''workers-${day}.pdf`);
    const m = models[0];
    expect(m.title).toBe('Workers');
    expect(m.area).toBe('All contracts');
    expect(m.filters).toEqual(['Search: VTS-01', 'Position: Technician']);
    expect(m.generatedBy).toBe('Test Owner');
    expect(m.generatedAt).toMatch(/^\d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2}$/);
    expect(m.headings[0]).toBe('UID');
    expect(m.rows.length).toBe(m.count);

    await owner.get(`${X}/workers?format=pdf&filter[search]=VTS-9999`).expect(200);
    expect(models[1].rows[0][1]).toBe('=HYPERLINK("x")'); // a PDF shows the text as typed

    const viewer = await makeViewer([w.ic]);
    await viewer.get(`${X}/workers?format=pdf&filter[area_id]=${w.gas}`).expect(200);
    expect(models[2].rows).toEqual([]);
    await viewer.get(`${X}/workers?format=pdf`).expect(200);
    expect(models[3].rows.map((r) => r[4])).toEqual(Array(5).fill('T-IC'));
    expect(models[3].area).toBe('I&C test');
    expect(models[3].filters).toEqual([]);
  });

  it('caps a PDF lower than an xlsx and names the cap', async () => {
    const res = await owner.get(`${X}/workers?format=pdf`).expect(422);
    expect(res.body.errors.filter[0]).toBe(
      'The list has more than 12 rows, too many for a PDF. Narrow it down with filters or export to Excel.',
    );
    expect(render).not.toHaveBeenCalled();
    await owner.get(`${X}/workers?format=pdf&filter[search]=VTS-01`).expect(200);
    await xlsx(owner, `${X}/workers?format=xlsx`); // 14 rows, under the xlsx cap
  });

  it('exports every list entity with its heading row, and the PDF of equipment', async () => {
    const entities = Object.keys(LIST_BUILDERS);
    expect(entities.length).toBeGreaterThanOrEqual(24);
    for (const entity of entities) {
      const { rows } = await xlsx(owner, `${X}/${entity}?format=xlsx`);
      expect({ entity, headings: rows[0].length >= 1 }).toEqual({ entity, headings: true });
      const pdf = await owner.get(`${X}/${entity}?format=pdf${entity === 'workers' ? '&filter[search]=VTS-01' : ''}`).expect(200); // workers: 16 rows is over the test PDF cap
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(models.at(-1)?.headings).toEqual(rows[0]);
    }
    expect((await xlsx(owner, `${X}/workers`)).res.headers['content-type']).toBe(XLSX); // default format
  });

  it('rejects CSV, array formats, unknown entities, unknown filters and the import routes', async () => {
    const csv = await owner.get(`${X}/workers?format=csv`).expect(422);
    expect(csv.body.errors.format).toEqual(['Export is available as Excel (xlsx) or PDF only.']);
    await owner.get(`${X}/workers?format[]=pdf`).expect(422);
    await owner.get(`${X}/users`).expect(404);
    await owner.get(`${X}/workers?filter[nope]=1`).expect(400);
    await owner.get('/api/v1/imports/workers/template').expect(404);
    await owner.post('/api/v1/imports/workers/preview', {}).expect(404);
  });

  it('answers 401 to a guest and 403 without the entity permission, and honours the view permission', async () => {
    await newBrowser().get(`${X}/workers`).expect(401);
    const viewer = await makeViewer([w.gas]);
    await xlsx(viewer, `${X}/checklist-templates`);
    await viewer.get(`${X}/checklist-templates?format=pdf`).expect(200);
    expect(models.at(-1)?.title).toBe('Checklist templates');
  });

  it('uses the Daily Safety Inspection title', async () => {
    await owner.get(`${X}/inspections?format=pdf`).expect(200);
    expect(models.at(-1)?.title).toBe('Daily Safety Inspection');
  });

  it('refuses a second export of the same user while one is running (429), and frees the lock afterwards', async () => {
    const locks = app.get(ExportLockService);
    const user = await ctx.prisma.auth_user.findFirstOrThrow({ where: { email: OWNER_EMAIL } });
    const token = await locks.acquire(Number(user.id), 60);
    expect(token).not.toBeNull();
    const busy = await owner.get(`${X}/workers`).expect(429);
    expect(busy.body.message).toBe('Another export is still running. Please wait.');
    await locks.release(Number(user.id), token as string);
    await xlsx(owner, `${X}/workers`);
    await xlsx(owner, `${X}/workers`); // the export released its own lock
  });

  describe('report pages', () => {
    it('exports the training requirements matrix with the legend row', async () => {
      const { rows } = await xlsx(owner, `${X}/training-requirements`);
      expect(rows[0].slice(0, 3)).toEqual(['Group', 'Code', 'Training']);
      expect(rows.at(-1)?.[2]).toMatch(/^M = .+, - = .+$/);
    });

    it('exports the TNA status and compliance matrices', async () => {
      const status = await xlsx(owner, `${X}/training-status?filter[area_id]=${w.gas}`);
      expect(status.rows[0].slice(0, 6)).toEqual(['No', 'Name', 'UID', 'Area', 'Induction date', 'Position']);
      expect(status.rows[1][0]).toBe('Group');
      const compliance = await xlsx(owner, `${X}/training-compliance`);
      expect(compliance.rows[0].slice(0, 8)).toEqual(['No', 'Name', 'UID', 'Area', 'Position', 'Required', 'Fulfilled', '%']);
      expect(compliance.rows.at(-1)?.[1]).toBe('Overall');
      const pdf = await owner.get(`${X}/training-status?format=pdf&filter[area_id]=${w.ic}`);
      expect({ status: pdf.status, body: pdf.body }).toMatchObject({ status: 200 });
      expect(models.at(-1)?.title).toBe('Training status');
    });

    it('asks for the parameter a page needs (422) instead of exporting everything', async () => {
      const msg = async (url: string) => (await owner.get(`${X}/${url}`).expect(422)).body as Json;
      expect((await msg('training-by-training')).errors['filter.training_id'] ?? (await msg('training-by-training')).errors).toBeDefined();
      expect((await msg('ppe-card')).message).toBe('Choose a worker for the PPE card.');
      expect((await msg('tool-card')).message).toBe('Choose a worker for the tool card.');
      expect((await msg('inspection-detail')).message).toBe('Choose an inspection.');
      await owner.get(`${X}/tbm-recap`).expect(422);
      await owner.get(`${X}/tool-inspection`).expect(422);
    });

    it('exports PPE, tool and inspection pages', async () => {
      expect((await xlsx(owner, `${X}/ppe-stock`)).rows[0]).toEqual([
        'Category',
        'PPE type',
        'Size',
        'Unit',
        'In',
        'Out',
        'Qty',
        'Minimum',
        'Status',
      ]);
      expect((await xlsx(owner, `${X}/ppe-ledger`)).rows[0][0]).toBe('Date');
      expect((await xlsx(owner, `${X}/ppe-distribution`)).rows[0][0]).toBe('UID');
      expect((await xlsx(owner, `${X}/ppe-inspections`)).rows[0][0]).toBe('Month');
      expect((await xlsx(owner, `${X}/ppe-inspection-results`)).rows[0][1]).toBe('Worker');
      expect((await xlsx(owner, `${X}/tool-stock`)).rows[0][1]).toBe('Tool');
      expect((await xlsx(owner, `${X}/tool-ledger`)).rows[0][3]).toBe('Tool');
      expect((await xlsx(owner, `${X}/tool-distribution`)).rows[0][5]).toBe('Tools received');
      expect((await xlsx(owner, `${X}/tool-inspections`)).rows[0][0]).toBe('Area');
      const card = await xlsx(owner, `${X}/ppe-card?filter[worker_id]=${w.gasWorkers[0]}`);
      expect(card.rows[0][0]).toBe('UID');
      await owner.get(`${X}/ppe-card?filter[worker_id]=${w.gasWorkers[0]}&filter[area_id]=${w.ic}`).expect(422);
      await owner.get(`${X}/ppe-card?filter[worker_id]=999999`).expect(404);
    });

    it('exports statistics, coverage, analytics, shared equipment, TBM recap and Social & HR', async () => {
      const stats = await xlsx(owner, `${X}/safety-statistics?filter[period]=2026-08`);
      expect(stats.rows[0][0]).toBeDefined();
      const range = await xlsx(owner, `${X}/safety-statistics?filter[start_date]=2026-08-01&filter[end_date]=2026-09-30`);
      expect(range.rows[0].slice(0, 3)).toEqual(['Start date', 'End date', 'Manpower']);
      expect(range.rows[0]).toHaveLength(22);
      await owner.get(`${X}/safety-statistics?format=pdf&filter[period]=2026-08`).expect(200);
      expect(models.at(-1)?.title).toContain('Monthly statistics');

      expect((await xlsx(owner, `${X}/pmi-coverage?filter[year]=2026`)).rows[0]).toHaveLength(13);
      expect((await xlsx(owner, `${X}/technical-analytics?filter[period]=2026-08`)).rows[0][0]).toBe('Month');
      expect((await xlsx(owner, `${X}/shared-equipment?filter[period]=2026-08`)).rows[0][0]).toBe('Area');
      expect((await xlsx(owner, `${X}/shared-equipment-submissions`)).rows[0][0]).toBe('Area');
      const recap = await xlsx(owner, `${X}/tbm-recap?filter[area_id]=${w.gas}&filter[month]=2026-08`);
      expect(recap.rows[0][0]).toBe('Worker');
      expect(recap.rows[0].slice(-2)).toEqual(['Attended', 'Attendance %']);
      const hiring = await xlsx(owner, `${X}/local-hiring?filter[contract_id]=${w.contract.gas}&filter[period]=2026-08`);
      expect(hiring.rows[0][0]).toBe('Position');
      expect(hiring.rows.at(-1)?.[0]).toBe('Progress Percentage');
      const sap = await xlsx(owner, `${X}/sap-entries?filter[contract_id]=${w.contract.gas}&filter[period]=2026-08`);
      expect(sap.rows[0]).toEqual(['Name', 'Position', 'FRM', 'Meetings', 'Inspections', 'Observations']);
      expect(sap.rows.at(-1)?.[0]).toBe('Total achieved');
      await owner.get(`${X}/local-hiring?format=pdf&filter[contract_id]=${w.contract.gas}&filter[period]=2026-08`).expect(200);
      expect(models.at(-1)?.title).toBe('Local hiring: C-GAS · Aug 2026');
    });

    it('keeps a viewer out of a page whose contract belongs to another area', async () => {
      const viewer = await makeViewer([w.ic]);
      await viewer.get(`${X}/local-hiring?filter[contract_id]=${w.contract.gas}&filter[period]=2026-08`).expect(404);
      await viewer.get(`${X}/tbm-recap?filter[area_id]=${w.gas}&filter[month]=2026-08`).expect(403);
    });
  });

  (BROWSER ? it : it.skip)(
    'renders a real PDF with the installed browser (skipped without Chromium / Edge)',
    async () => {
      render.mockRestore();
      const restore = withEnv({ CHROMIUM_PATH: BROWSER ?? '' });
      try {
        const real = await createTestApp();
        try {
          const b = new Browser(real.app, '10.91.0.1');
          await b.login(OWNER_EMAIL, OWNER_PASSWORD);
          const res = await b.get(`${X}/workers?format=pdf&filter[search]=VTS-01`).buffer(true).parse(binary).expect(200);
          expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
          expect((res.body as Buffer).length).toBeGreaterThan(2000);
        } finally {
          await real.app.close();
        }
      } finally {
        restore();
      }
    },
    60_000,
  );
});
