# SAFETY360 API (NestJS)

NestJS port of the Laravel `../backend` (the reference oracle). This repository is at **milestone M2**: M0 (scaffold, database
copy, Better Auth + a Laravel-compatible auth facade, health, Swagger, error shapes) plus users, roles / permissions, area
scoping, own account, forgot / reset password and the common list infrastructure (paginator, query parser), plus (M2) the
soft-delete / blame / audit-log layer, document numbering, idempotency keys, settings, meta lists, the 13 master-data families
and the change-history endpoint. Everything else is still to port (see [docs/PARITY.md](docs/PARITY.md)).

Stack: Node.js 24 + npm, NestJS 11 (Express), TypeScript strict, Prisma 7 (`@prisma/adapter-pg`), Better Auth with
`@thallesp/nestjs-better-auth`, PostgreSQL, class-validator, `@nestjs/throttler`, `@nestjs/terminus`, `@nestjs/swagger`,
Jest + Supertest, ESLint + Prettier. No Redis / BullMQ in v1.

## Golden rule: Laravel owns the schema until cut-over

- The Laravel migrations are the source of truth for every Laravel table. **Never** run `prisma migrate dev`,
  `prisma migrate reset` or `prisma db push` (this repo has no Prisma migrations folder on purpose), and never point
  `DATABASE_URL` at the Laravel dev database `safety360`. The app, the seed script and the tests refuse to start against it.
- `prisma/schema.prisma` is produced by `prisma db pull` against `safety360_nest` and committed. Re-run it whenever
  Laravel adds a migration, then commit the diff. Do not hand-edit the pulled models.
- Tables Nest adds itself live in `prisma/sql/nest-owned/*.sql` (idempotent): the four Better Auth tables
  (`auth_user`, `auth_session`, `auth_account`, `auth_verification`, separate from Laravel `users`) and `nest_rate_limits`
  (login throttle counters). They are applied by hand / by the compose init scripts, not by Prisma.
- At cut-over a one-off script copies Laravel `users` (ids and `$2y$` bcrypt hashes) into `auth_user` / `auth_account`,
  so `user_areas.user_id` and the `created_by`/`updated_by` FKs keep pointing at the same ids. Users re-login once.

## Create the database `safety360_nest` (PostgreSQL, e.g. Laragon)

Option A, from the committed schema snapshot (no Laravel needed):

```bash
createdb -U postgres safety360_nest
psql -U postgres -d safety360_nest -f prisma/sql/laravel-schema.sql
psql -U postgres -d safety360_nest -f prisma/sql/nest-owned/001_better_auth.sql
psql -U postgres -d safety360_nest -f prisma/sql/nest-owned/002_rate_limits.sql
# the nest-owned files are idempotent; apply them all, in order, with: npx ts-node scripts/apply-nest-sql.ts [--test]
# (003 .., 004_blame_fks.sql, 005_idempotency_keys.sql are required from M2 on)
```

Option B, a fresh copy from Laravel's **test** database (read-only on the source):

```bash
pg_dump -U postgres -d safety360_test --schema-only --no-owner --no-privileges -f schema.sql
createdb -U postgres safety360_nest && psql -U postgres -d safety360_nest -f schema.sql
# then the two nest-owned files as above
```

The tests use a second throwaway database `safety360_nest_test` created the same way. Then:

```bash
cp .env.example .env            # fill DATABASE_URL + BETTER_AUTH_SECRET
cp .env.example .env.test       # same, with DATABASE_URL pointing at safety360_nest_test (name must end in _nest_test)
npm install                     # also runs `prisma generate` (postinstall)
npm run db:seed                 # one owner; random password printed ONCE (re-run with -- --reset-password for a new one)
```

### Partial unique indexes (Laravel has 19 `WHERE deleted_at IS NULL` style indexes)

Prisma cannot model all of them (its `partialIndexes` preview models only 8 and `db pull` reports 67 check constraints it
ignores), so they are preserved by **never letting Prisma manage migrations** and by keeping the definitions in SQL:

- `prisma/sql/partial-indexes.sql`: the 19 index definitions (snapshot of Laravel's schema);
- `prisma/sql/laravel-schema.sql`: the full schema snapshot they come from;
- `npm run db:check-indexes`: lists the partial indexes of the connected DB and exits 1 if one is missing or differs.
  Run it against `safety360_nest` after every re-pull and in CI. In code, unique violations (Prisma `P2002` / pg `23505`)
  must be mapped to Laravel's 422 (`errors.<field>`), see the filter TODO in `all-exceptions.filter.ts`.

## Environment variables

| Variable                                                                                           | Meaning                                                                                                |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                                                                                         | `development` (default), `test`, `production`. Swagger is off in `production`.                         |
| `PORT`                                                                                             | HTTP port (default 8004; Laravel dev uses 8003).                                                       |
| `DATABASE_URL`                                                                                     | PostgreSQL URL of `safety360_nest` (never `safety360`).                                                |
| `BETTER_AUTH_SECRET`                                                                               | >= 32 chars; signs sessions and the CSRF token and the known-device cookie.                            |
| `BETTER_AUTH_URL`                                                                                  | Public base URL of this API.                                                                           |
| `FRONTEND_ORIGIN`                                                                                  | The single CORS-allowed origin (default `http://localhost:5173`).                                      |
| `TRUST_PROXY`                                                                                      | `true` behind a reverse proxy so the login throttle sees the real IP.                                  |
| `FRONTEND_URL`                                                                                     | React app URL used in the reset-password email link (default `http://localhost:5173`).                 |
| `THROTTLE_API_PER_MINUTE`                                                                          | Requests / minute / signed-in user on `/api/v1` (default 120, Laravel's `api` limiter).                |
| `THROTTLE_ACCOUNT_UPDATES_PER_MINUTE`                                                              | `PUT /me` + `PUT /me/password` budget per user (default 6).                                            |
| `THROTTLE_PASSWORD_RESET_PER_MINUTE`                                                               | `POST /forgot-password` + `/reset-password` budget per IP (default 6).                                 |
| `MAIL_MAILER`                                                                                      | `log` (default: render with Nodemailer, log it; the body is logged outside production only) or `smtp`. |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_ENCRYPTION` (`none`/`tls`/`ssl`), `MAIL_USERNAME`, `MAIL_PASSWORD` | SMTP transport (host required for `smtp`).                                                             |
| `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME`                                                              | Sender of every mail.                                                                                  |

## Commands

```bash
npm run start:dev       # watch mode on :8004
npm run build           # nest build -> dist/
npm run lint            # eslint (type-aware) incl. prettier
npm run typecheck       # tsc --noEmit
npm test                # jest (unit + e2e) against safety360_nest_test, runs in band
npm run db:seed         # dev owner
npm run db:check-indexes
npm run db:apply-nest-sql  # applies prisma/sql/nest-owned/*.sql to the DB in .env (add `-- --test` for .env.test); idempotent
docker compose up --build   # API + Postgres (see docker-compose.yml; needs POSTGRES_PASSWORD, BETTER_AUTH_SECRET)
```

`npm test` runs Jest with `--experimental-vm-modules` because Better Auth is ESM-only (Jest then uses Node's `require(esm)`;
needs Node >= 24.9). Docs: `http://localhost:8004/docs/api` (JSON at `/docs/api.json`), health: `/health`.

## Architecture notes

- **Routes**: the auth facade keeps Laravel's root paths (`GET /sanctum/csrf-cookie`, `POST /login`, `POST /logout`; later
  `/forgot-password`, `/reset-password`) and `/health`. Everything else is under `/api/v1` (`GET /api/v1/me` as in Laravel
  and the frontend's `api.ts`).
- **Better Auth** stores identity + sessions in its own tables with integer ids (`generateId: "serial"`). Its HTTP handler is
  **not mounted** (`disableControllers`); the facade calls `auth.api.*` server-side so Laravel's contract (and our throttle)
  cannot be bypassed. Authorization (permissions, area scoping) lives in our own guards, not in Better Auth.
- **Guard order** (Laravel middleware order): CSRF (419) -> SessionGuard (401) -> EnsureUserIsActiveGuard (401, signs out and
  deletes every session of a deactivated / soft-deleted account) -> AppThrottlerGuard (429 + Retry-After) -> PermissionsGuard
  (403); the validation pipe runs after the guards, so an unauthorised request gets 403 before 422, as in Laravel.
- **RBAC**: `src/auth/permissions.ts` mirrors `app/Support/Permissions.php` (13 modules x view/create/update/delete + `user.manage`,
  `techdoc.view`, `techdoc.manage` = 55; owner holds all 55 through its role, viewer every `*.view` except `user.view`). At boot
  `PermissionsService` syncs the spatie tables (`roles`, `permissions`, `role_has_permissions`, guard `web`), which are the source
  of truth for role -> permissions (60 s in-process cache). There is no owner bypass: an unknown permission is denied for everyone.
  Routes declare `@RequirePermission('x.y')` or `@RequireGate('update-profile')`; a test lists every registered route and fails when
  a non-public route declares neither (except the allow-listed own-account routes). The user -> role link is `auth_user.role`
  (`model_has_roles` is not written; the cut-over script must generate it).
- **Area scoping**: `AreaAccessService` (`areaIds`, `canAccess`, `authorize` -> 403, `visibleTo(user)` -> Prisma `where` fragment,
  `findVisibleOrFail` -> 404 with Laravel's model message). `test/architecture/area-scope.spec.ts` scans `src/` and fails when a file
  touches a table that has an `area_id` column without using these helpers (or an `@area-scope-exempt: reason` comment).
- **Limiters** (`src/common/http/limiters.ts`, in-memory, single process): `api` 120/min/user (all authenticated routes), `login`
  30/min/IP, `password-reset` 6/min/IP (forgot + reset share one bucket), `account-update` 6/min/user (PUT /me + PUT /me/password
  share one bucket). Opt in with `@Limiter('name')`. Behind several processes these need a shared store (see PARITY).
- **Mail**: `MailService` (Nodemailer). `MAIL_MAILER=log` renders the message and logs it (body only outside production);
  `smtp` sends. The reset link carries a 256-bit random token stored bcrypt-hashed in `password_reset_tokens` (60 min, one row
  per email, 60 s resend throttle, compare-and-delete inside the password transaction, only the owner account can reset).
- **List helpers**: `src/common/pagination/paginator.ts` (Laravel `LengthAwarePaginator` + UrlWindow, `{data,links,meta}`) and
  `src/common/query/list-query.ts` (`filter[x]`, `sort=-field`, `per_page` max 100, `page`, with allow-lists; unknown -> 400 with
  spatie's message). Express uses the `extended` query parser so `filter[search]` arrives as an object.
- **Unique violations**: Prisma P2002, P2010 (pg 23505) and raw pg 23505 become 422 `{message, errors}` (registry
  `UNIQUE_CONSTRAINTS` for custom wording, fallback "The <field> has already been taken.").
- **Sessions**: cookie `s360.session_token` (httpOnly, SameSite=Lax, secure in production), 120 min idle, sliding.
- **CSRF**: `GET /sanctum/csrf-cookie` sets a readable `XSRF-TOKEN` (signed double-submit token). Every non-GET must echo it
  in `X-XSRF-TOKEN` (axios `withXSRFToken` does) or the answer is `419 {"message":"CSRF token mismatch."}`.
- **Passwords**: bcrypt via `bcryptjs`, cost 12, written with the `$2y$` prefix; `$2y$`/`$2a$`/`$2b$` all verify, so Laravel
  hashes work unchanged and a Laravel rollback can still read new hashes.
- **Login throttle** (port of `LoginRequest`/`LoginThrottle`): 5 failures per email+IP => 429 with `retry_after` for 60 s;
  20 failures per account/hour => 15 min lock; the 180-day `s360_device` cookie skips the per-account lock; `POST /login`
  is also limited to 30/min per IP. Counters are in Postgres (`nest_rate_limits`; expired rows are purged at boot and every
  10 minutes). A successful password reset clears the account and email + IP counters and locks, like Laravel.
- **Errors**: one global filter + `ValidationPipe` factory produce Laravel bodies: 422 `{message, errors:{field:[..]}}` with
  dotted keys and "(and N more errors)", 401 `{message:"Unauthenticated."}`, 403, 404 `The route x could not be found.`,
  419, 429 (`Too Many Attempts.` or the lockout body + `Retry-After`), 500 `Server Error`.
- **Input normalisation**: a global interceptor does Laravel's `TrimStrings` + `ConvertEmptyStringsToNull` (not for passwords).
- **M2 data layer** (`src/prisma/extensions/model-extension.ts`, `prisma.db`): `PrismaService` stays the raw client (M1 code); `prisma.db`
  is the extended client. Reads of soft-deleted models add `deleted_at: null` unless the query names `deleted_at` itself
  (`WITH_TRASHED` = `{deleted_at: undefined}`, `ONLY_TRASHED`). Writes go through model helpers `store / modify / trash / restore /
forceDelete`, which set created_by / updated_by from the request context (AsyncLocalStorage) and write the `activity_log` row
  (spatie format) inside the caller's transaction. Raw `create/update/delete` on a soft-deleted or audited model THROWS, so no
  write can skip the audit trail. Registry of audited models: `audit-registry.ts` (a test compares it with the schema).
- **Master data** (`src/master`): one engine (`MasterService`), one definition per slug (`master.defs.ts`: allow-listed columns,
  validation spec + Laravel messages, filters, sorts, presenter) and one generated controller class per slug. Only columns listed in
  a def's `fields` can be written (no body spreading). Defs on tables with `area_id` must declare `areaScoped` (architecture test).
- **Idempotency** (`@Idempotent()` interceptor, table `nest_idempotency_keys`): UUID `Idempotency-Key`, 24 h, atomic claim by
  `INSERT .. ON CONFLICT`, replay returns the stored 2xx body with `Idempotent-Replayed: true`. No M2 endpoint uses it yet
  (Laravel applies it to later create routes); the first users are M4/M5 (activities, training records).
- **Security headers**: helmet (strict CSP for the API, relaxed only under `/docs/api`); CORS closed except `FRONTEND_ORIGIN`.

### Packages beyond the plan (written reasons)

| Package                                                                                                                | Reason                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `@nestjs/platform-express`, `reflect-metadata`, `rxjs`, `class-transformer`                                            | Nest core requirements / ValidationPipe `transform`.                                             |
| `@prisma/adapter-pg`, `pg`                                                                                             | Prisma 7 requires a driver adapter; `pg` also serves the index-check script.                     |
| `bcryptjs`                                                                                                             | Pure-JS bcrypt (no native build on Windows) that verifies Laravel `$2y$` hashes.                 |
| `helmet`, `cookie-parser`                                                                                              | Security headers; reading the XSRF / device cookies.                                             |
| `dotenv`                                                                                                               | Load `.env` / `.env.test` (Nest's ConfigModule was dropped: a small typed `loadEnv()` suffices). |
| `ts-node`, `ts-jest`, `typescript-eslint`, `eslint-config-prettier`, `eslint-plugin-prettier`, `globals`, `@eslint/js` | Scripts, Jest TS transform, lint toolchain.                                                      |

Version choices: NestJS **11** (not the newest 12) and Prisma **7.10** (the `latest` dist-tag of the CLI is already 8.0.1; the
plan says Prisma 7, and `@prisma/client` latest is 7.10.1). `@nestjs/swagger@11` and `@nestjs/terminus@11` match Nest 11.

## Parity-trap checklist (from the migration plan; tick off as milestones land)

- [x] 422 bodies `{message, errors:{field:[msgs]}}` with dotted nested keys; Laravel message wording per rule.
- [x] Success `{data}`; lists `{data, links:{first,last,prev,next}, meta:{current_page,from,last_page,links[],path,per_page,to,total}}`.
- [x] Query conventions `filter[x]`, `sort=-field`, `per_page`, `page` with per-endpoint allow-lists and `include` (+ `xCount`, `xExists`) (M2).
- [x] Out-of-area record => 404 (not 403); mutations by a viewer => 403; deactivated user rejected on every request.
- [x] 36 raw partial unique indexes (19 exist in the current schema, see above): map P2002/23505 to 422 (mapping done; per-index wording is added with each family).
- [ ] Soft deletes everywhere (restore / force) via one Prisma client extension, tested per model.
- [ ] `Idempotency-Key` (UUID, 24 h, atomic lock, replay header) on retried POSTs.
- [ ] `NumberService` with `document_counters` row lock (ACT, INS, INC, TBM).
- [ ] Time: DB UTC, "today"/month boundaries in Asia/Jakarta through one clock service. Dates serialize as `...000000Z`.
- [ ] Two man-hours labels (technical 532 vs total work 1,225) are never merged (K86); Aug 2026 reference case (111 tasks,
      PM 442 h, CM 90 h, YTD 6,810.5, TNA 63.9%, 9 TBM sessions).
- [ ] Exports: xlsx cap 20,000 rows; PDF cap 1,000 rows, shared browser, concurrency 2, 30 s timeout.
- [ ] Uploads on private storage with the same relative paths; magic-byte check; 3 images + 2 files per record.
- [ ] Throttles: login, password-reset 6/min, account-update, api (done, M1); exports, heavy-read, uploads 10/min, create (later milestones).
- [ ] Record real Laravel responses as golden fixtures before porting each family.
- [ ] Enums stay text columns + TS constants; no Prisma enums.
- [ ] 405 for a wrong method on a known route (Nest answers 404 today).
