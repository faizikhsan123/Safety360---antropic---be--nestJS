import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { createUserWithPassword } from '../../src/auth/seed';
import { PrismaService } from '../../src/prisma/prisma.service';

export const OWNER_EMAIL = 'owner@example.test';
export const OWNER_PASSWORD = 'correct-horse-battery-1';

export interface TestContext {
  app: INestApplication;
  prisma: PrismaService;
}

export async function createTestApp(): Promise<TestContext> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return { app, prisma: app.get(PrismaService) };
}

/** Empties the auth + throttle tables of the throwaway test DB (never other tables). */
export async function resetAuthState(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE auth_session, auth_account, auth_user, auth_verification, nest_rate_limits RESTART IDENTITY CASCADE',
  );
}

export async function seedOwner(prisma: PrismaService, overrides: Partial<{ email: string; password: string }> = {}) {
  return createUserWithPassword(prisma, {
    email: overrides.email ?? OWNER_EMAIL,
    name: 'Test Owner',
    password: overrides.password ?? OWNER_PASSWORD,
    role: 'owner',
  });
}

/** A browser-like client: keeps cookies and, like axios, echoes the XSRF-TOKEN cookie in X-XSRF-TOKEN. */
export class Browser {
  readonly agent: ReturnType<typeof request.agent>;
  xsrf: string | null = null;

  constructor(app: INestApplication) {
    this.agent = request.agent(app.getHttpServer());
  }

  async csrfCookie() {
    const res = await this.agent.get('/sanctum/csrf-cookie');
    const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('XSRF-TOKEN='));
    this.xsrf = raw ? decodeURIComponent(raw.split(';')[0].slice('XSRF-TOKEN='.length)) : null;
    return res;
  }

  post(url: string, body?: object, withCsrf = true) {
    const req = this.agent.post(url).set('Accept', 'application/json');
    if (withCsrf && this.xsrf) req.set('X-XSRF-TOKEN', this.xsrf);
    return req.send(body ?? {});
  }

  get(url: string) {
    return this.agent.get(url).set('Accept', 'application/json');
  }
}
