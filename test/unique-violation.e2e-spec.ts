/** P2002 / pg 23505 -> Laravel 422 (real database errors, not hand-made objects). */
import { Controller, Post, type INestApplication } from '@nestjs/common';
import { uniqueViolationErrors } from '../src/common/filters/unique-violation';
import { PrismaService } from '../src/prisma/prisma.service';
import { Browser, OWNER_EMAIL, OWNER_PASSWORD, createTestApp, resetAuthState, seedOwner, withEnv, type TestContext } from './helpers/app';

@Controller('test-unique')
class TestUniqueController {
  constructor(private readonly prisma: PrismaService) {}

  /** Inserts a second account with the owner's email through Prisma (the index lower(email) rejects it). */
  @Post('prisma')
  prismaInsert() {
    return this.prisma.auth_user.create({ data: { name: 'Dup', email: OWNER_EMAIL.toUpperCase() } });
  }

  /** The same through a raw query (Prisma reports it as P2010 with pg code 23505). */
  @Post('raw')
  rawInsert() {
    return this.prisma.$executeRaw`INSERT INTO auth_user ("name", "email") VALUES ('Dup', ${OWNER_EMAIL.toUpperCase()})`;
  }

  /** A unique violation on a table without a registered message (spatie permissions: name + guard_name). */
  @Post('generic')
  generic() {
    return this.prisma.permissions.create({ data: { name: 'user.manage', guard_name: 'web' } });
  }
}

describe('unique violations', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let restoreEnv: () => void;
  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_API_PER_MINUTE: '10000' });
    ctx = await createTestApp({ controllers: [TestUniqueController] });
    app = ctx.app;
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await resetAuthState(ctx.prisma);
    await seedOwner(ctx.prisma);
  });

  it('maps the real errors of the pg driver adapter', async () => {
    const prismaError = await ctx.prisma.auth_user
      .create({ data: { name: 'Dup', email: OWNER_EMAIL.toUpperCase() } })
      .catch((e: unknown) => e);
    expect(uniqueViolationErrors(prismaError)).toEqual({ email: ['Email already used by another account'] });
    const rawError = await ctx.prisma.$executeRaw`INSERT INTO auth_user ("name", "email") VALUES ('Dup', ${OWNER_EMAIL})`.catch(
      (e: unknown) => e,
    );
    expect(uniqueViolationErrors(rawError)).toEqual({ email: ['Email already used by another account'] });
    const generic = await ctx.prisma.permissions.create({ data: { name: 'user.manage', guard_name: 'web' } }).catch((e: unknown) => e);
    expect(uniqueViolationErrors(generic)).toEqual({ record: ['The record has already been taken.'] }); // the pg driver reports only the index name for a named constraint; register it in UNIQUE_CONSTRAINTS for a field-specific message;
    expect(uniqueViolationErrors(new Error('boom'))).toBeNull();
    expect(uniqueViolationErrors(null)).toBeNull();
  });

  it('answers 422 { message, errors } instead of 500 on the HTTP path', async () => {
    const b = new Browser(app);
    await b.login(OWNER_EMAIL, OWNER_PASSWORD);
    for (const route of ['prisma', 'raw']) {
      const res = await b.post(`/api/v1/test-unique/${route}`).expect(422);
      expect(res.body).toEqual({
        message: 'Email already used by another account',
        errors: { email: ['Email already used by another account'] },
      });
    }
    const generic = await b.post('/api/v1/test-unique/generic').expect(422);
    expect(Object.keys(generic.body)).toEqual(['message', 'errors']);
    expect(JSON.stringify(generic.body)).not.toMatch(/prisma|constraint|permissions_name/i); // no schema details leak
  });
});
