import type { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { createUserWithPassword } from '../../src/auth/seed';
import { MailService, type MailMessage } from '../../src/mail/mail.service';
import { PrismaService } from '../../src/prisma/prisma.service';

export const OWNER_EMAIL = 'owner@example.test';
export const OWNER_PASSWORD = 'correct-horse-battery-1';
/** Default password of seeded viewers (Laravel UserFactory::PASSWORD = "Secret123"). */
export const VIEWER_PASSWORD = 'Secret123';

/** Records mails instead of sending them (the MailService provider is replaced in tests). */
export class FakeMail {
  sent: MailMessage[] = [];
  failWith: Error | null = null;
  /** Simulated SMTP latency. */
  delayMs = 0;
  async send(message: MailMessage): Promise<void> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (this.failWith) throw this.failWith;
    this.sent.push(message);
  }
}

export interface TestContext {
  app: INestApplication;
  prisma: PrismaService;
  mail: FakeMail;
}

/** `controllers`: extra throw-away controllers for a spec (they sit behind the same global guards as real ones). */
export async function createTestApp(options: { controllers?: Type[] } = {}): Promise<TestContext> {
  const mail = new FakeMail();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule], controllers: options.controllers ?? [] })
    .overrideProvider(MailService)
    .useValue(mail)
    .compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return { app, prisma: app.get(PrismaService), mail };
}

/** Empties the auth, user-area and throttle tables of the throwaway test DB (and the history rows of accounts; never other tables). */
export async function resetAuthState(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE auth_session, auth_account, auth_user, auth_verification, nest_rate_limits, user_areas, password_reset_tokens RESTART IDENTITY CASCADE',
  );
  // account ids restart at 1: history rows of earlier accounts would be mistaken for the new ones
  await prisma.$executeRawUnsafe(`DELETE FROM activity_log WHERE subject_type = 'App\\Models\\User'`);
}

export const TEST_AREA_CODES = ['T-GAS', 'T-IC'];

/** Two areas used by the tests; removed by `dropTestAreas`. Returns their ids. */
export async function seedTestAreas(prisma: PrismaService): Promise<{ gas: number; ic: number }> {
  await dropTestAreas(prisma);
  await prisma.areas.createMany({
    data: [
      { code: 'T-IC', name: 'I&C test' },
      { code: 'T-GAS', name: 'Gas test' },
    ],
  });
  const rows = await prisma.areas.findMany({ where: { code: { in: TEST_AREA_CODES } } });
  const id = (code: string) => Number(rows.find((r) => r.code === code)!.id);
  return { gas: id('T-GAS'), ic: id('T-IC') };
}

export async function dropTestAreas(prisma: PrismaService): Promise<void> {
  await prisma.areas.deleteMany({ where: { code: { in: TEST_AREA_CODES } } });
}

export async function seedOwner(prisma: PrismaService, overrides: Partial<{ email: string; password: string; name: string }> = {}) {
  return createUserWithPassword(prisma, {
    email: overrides.email ?? OWNER_EMAIL,
    name: overrides.name ?? 'Test Owner',
    password: overrides.password ?? OWNER_PASSWORD,
    role: 'owner',
  });
}

export async function seedViewer(
  prisma: PrismaService,
  overrides: Partial<{
    email: string;
    password: string;
    name: string;
    areaIds: number[];
    isActive: boolean;
    mustChangePassword: boolean;
  }> = {},
) {
  return createUserWithPassword(prisma, {
    email: overrides.email ?? 'viewer@example.test',
    name: overrides.name ?? 'Test Viewer',
    password: overrides.password ?? VIEWER_PASSWORD,
    role: 'viewer',
    areaIds: overrides.areaIds ?? [],
    isActive: overrides.isActive,
    mustChangePassword: overrides.mustChangePassword,
  });
}

/** Simulates time passing for the Postgres-backed throttles (Laravel `$this->travel(n)->seconds()`). */
export async function travel(prisma: PrismaService, seconds: number): Promise<void> {
  await prisma.$executeRaw`UPDATE nest_rate_limits SET "expires_at" = "expires_at" - make_interval(secs => ${seconds})`;
}

/** A browser-like client: keeps cookies and, like axios, echoes the XSRF-TOKEN cookie in X-XSRF-TOKEN. */
export class Browser {
  readonly agent: ReturnType<typeof request.agent>;
  xsrf: string | null = null;

  /** Client IP seen by the API (needs TRUST_PROXY_HOPS=1 in the app env: withEnv({ TRUST_PROXY_HOPS: "1" })). */
  constructor(
    app: INestApplication,
    private ip?: string,
  ) {
    this.agent = request.agent(app.getHttpServer());
  }

  from(ip: string): this {
    this.ip = ip;
    return this;
  }

  /** Asserts nothing: keep the cookie jar, refresh the CSRF token. */
  async csrfCookie() {
    const req = this.agent.get('/sanctum/csrf-cookie');
    if (this.ip) req.set('X-Forwarded-For', this.ip);
    return this.captureXsrf(await req);
  }

  /** Like axios reading the cookie: the newest XSRF-TOKEN a response set is the one echoed from now on. */
  private captureXsrf(res: request.Response): request.Response {
    const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('XSRF-TOKEN='));
    if (raw) this.xsrf = decodeURIComponent(raw.split(';')[0].slice('XSRF-TOKEN='.length));
    return res;
  }

  private prepare(req: request.Test, withCsrf: boolean): request.Test {
    req.set('Accept', 'application/json');
    if (this.ip) req.set('X-Forwarded-For', this.ip);
    if (withCsrf && this.xsrf) req.set('X-XSRF-TOKEN', this.xsrf);
    return req;
  }

  post(url: string, body?: object, withCsrf = true) {
    return this.prepare(this.agent.post(url), withCsrf).send(body ?? {});
  }

  put(url: string, body?: object, withCsrf = true) {
    return this.prepare(this.agent.put(url), withCsrf).send(body ?? {});
  }

  patch(url: string, body?: object, withCsrf = true) {
    return this.prepare(this.agent.patch(url), withCsrf).send(body ?? {});
  }

  delete(url: string, withCsrf = true) {
    return this.prepare(this.agent.delete(url), withCsrf);
  }

  /** DELETE with a JSON body (the force-delete routes). */
  deleteWithBody(url: string, body: object, withCsrf = true) {
    return this.prepare(this.agent.delete(url), withCsrf).send(body);
  }

  get(url: string) {
    return this.prepare(this.agent.get(url), false);
  }

  /** POST for a multipart upload: the caller adds `.field()` / `.attach()`. */
  upload(url: string) {
    return this.prepare(this.agent.post(url), true);
  }

  /** Full sign-in (csrf-cookie + login). Fails the test when the credentials are refused. */
  async login(email: string, password: string): Promise<request.Response> {
    await this.csrfCookie();
    return this.captureXsrf(await this.post('/login', { email, password }).expect(200));
  }
}

/** Sets env vars for one spec file (they are read when the app module is created); returns the restore function. */
export function withEnv(vars: Record<string, string>): () => void {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  return () => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

/** The tables the M2 tests write to. Emptied before each spec file / test (throwaway test database only). */
export const MASTER_TABLES = [
  'activity_log',
  'app_settings',
  'document_counters',
  'nest_idempotency_keys',
  'attachments',
  'training_records',
  'training_requirements',
  'tool_templates',
  'tools',
  'tool_categories',
  'shared_equipment_categories',
  'ppe_criteria',
  'ppe_items',
  'ppe_check_types',
  'ppe_categories',
  'equipment',
  'workers',
  'contracts',
  'trainings',
  'incident_types',
  'activity_categories',
  'instrument_types',
  'plant_areas',
  'positions',
  'areas',
] as const;

/** Empties the master tables (and, through CASCADE, anything that references them) of the throwaway test DB. */
export async function resetMasterState(prisma: PrismaService): Promise<void> {
  const url = process.env.DATABASE_URL ?? '';
  if (!/_nest_test(\?|$)/.test(url)) throw new Error('resetMasterState only runs against *_nest_test');
  await prisma.$executeRawUnsafe(`TRUNCATE ${MASTER_TABLES.join(', ')} RESTART IDENTITY CASCADE`);
}
