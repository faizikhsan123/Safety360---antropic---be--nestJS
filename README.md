# SAFETY360 API (NestJS)

NestJS port of the Laravel `../backend` (the reference oracle). This repository is at **milestone M8**: M0 (scaffold, database
copy, Better Auth + a Laravel-compatible auth facade, health, Swagger, error shapes) plus users, roles / permissions, area
scoping, own account, forgot / reset password and the common list infrastructure (paginator, query parser), plus (M2) the
soft-delete / blame / audit-log layer, document numbering, idempotency keys, settings, meta lists, the 13 master-data families
and the change-history endpoint, plus (M3) attachments on private file storage, plus (M4) the technical activity log with its analytics, PMI coverage and tag history, plus (M5) training requirements, training records and the training pages, plus (M6) PPE (inspections, observations, stock, issues, receipts, cards), plus (M7) tools and shared equipment (catalog, stock, inspections, monthly checks, submissions), plus (M8) checklist templates, Daily Safety Inspection, incidents, monthly safety statistics, Safety Sharing (TBM), Social & HR and SAP entries, plus (M9) the dashboard, plus (M10a) Tech Docs, plus (M10b) the Excel (xlsx) and PDF exports of every list and report page. Everything else is still to port (see [docs/PARITY.md](docs/PARITY.md)).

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
npm run db:seed                 # one Super Admin (role "owner"); random password printed ONCE (re-run with -- --reset-password for a new one)
# local demo accounts: npm run db:seed -- --email=admin.gas@x.test --role=admin --areas=GAS   (role owner|admin|viewer; --areas needs area codes)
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

| Variable                                                                                           | Meaning                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                                         | `production` (DEFAULT when unset: fail closed), `development`, `test`. Swagger is off in `production`.                                                                                                      |
| `PORT`                                                                                             | HTTP port (default 8003; Laravel dev uses 8003).                                                                                                                                                            |
| `DATABASE_URL`                                                                                     | PostgreSQL URL of `safety360_nest` (never `safety360`).                                                                                                                                                     |
| `BETTER_AUTH_SECRET`                                                                               | >= 32 chars; signs sessions and the CSRF token and the known-device cookie.                                                                                                                                 |
| `BETTER_AUTH_URL`                                                                                  | Public base URL of this API (also the base of pagination links). `https://` in production.                                                                                                                  |
| `FRONTEND_ORIGIN`                                                                                  | The single CORS-allowed origin (default `http://localhost:5173`). `https://` in production.                                                                                                                 |
| `TRUST_PROXY_HOPS`                                                                                 | Number of reverse proxies in front of the API (0-5), e.g. `2` for Cloudflare + Caddy. REQUIRED in production.                                                                                               |
| `TRUST_PROXY_CIDRS`                                                                                | Alternative to hops: comma list of proxy IPs / CIDRs (`10.0.0.0/8,loopback`). Not together with hops.                                                                                                       |
| `TRUST_PROXY`                                                                                      | Deprecated: `true` = 1 hop. Ignored in production (set `TRUST_PROXY_HOPS`).                                                                                                                                 |
| `FRONTEND_URL`                                                                                     | React app URL used in the reset-password email link (default `http://localhost:5173`). `https://` in production.                                                                                            |
| `THROTTLE_API_PER_MINUTE`                                                                          | Requests / minute / signed-in user on `/api/v1` (default 120, Laravel's `api` limiter).                                                                                                                     |
| `THROTTLE_ACCOUNT_UPDATES_PER_MINUTE`                                                              | `PUT /me` + `PUT /me/password` budget per user (default 6).                                                                                                                                                 |
| `THROTTLE_PASSWORD_RESET_PER_MINUTE`                                                               | `POST /forgot-password` + `/reset-password` budget per IP (default 6).                                                                                                                                      |
| `STORAGE_ROOT`                                                                                     | Private upload root (default `<cwd>/storage/private`, git-ignored). Same relative layout as Laravel `storage/app/private`, so point it at that folder to keep existing files. Back it up with the database. |
| `DB_POOL_MAX`                                                                                      | Connections in the pg pool (default 10, clamped 2..50). Stock writes queue behind an advisory lock; see docs/RUNBOOK.md section 9.                                                                          |
| `THROTTLE_CREATE_PER_MINUTE`                                                                       | `POST /attachments` (and later create routes) per user and route (default 30, Laravel `create` limiter).                                                                                                    |
| `THROTTLE_UPLOAD_PER_MINUTE`                                                                       | Tech Docs uploads per user (default 10, Laravel `uploads`); used by the Tech Docs upload (M10a).                                                                                                            |
| `THROTTLE_EXPORT_PER_MINUTE`                                                                       | Exports per user per minute (default 5, Laravel `exports`); in-memory counter like the other limiters.                                                                                                      |
| `EXPORT_MAX_ROWS`, `EXPORT_PDF_MAX_ROWS`                                                           | Row caps of an export: xlsx 20,000, PDF 1,000 (422 on `filter` above the cap).                                                                                                                              |
| `EXPORT_LOCK_SECONDS`                                                                              | How long one running export of a user blocks the next (default 60; a `cache_locks` row, 429 while it exists).                                                                                               |
| `EXPORT_PDF_CONCURRENCY`, `EXPORT_PDF_TIMEOUT_MS`                                                  | PDFs rendered at once (default 2, the rest wait) and the hard limit of one PDF (default 30000 ms, then 503).                                                                                                |
| `CHROMIUM_PATH`                                                                                    | Chromium / Chrome / Edge executable for the PDF export (the Docker image sets `/usr/bin/chromium`). Without a browser every PDF answers 503; xlsx keeps working.                                            |
| `CHROMIUM_NO_SANDBOX`                                                                              | `true` adds `--no-sandbox`. Default off; only for a container that cannot create user namespaces (see Exports).                                                                                             |
| `MAIL_MAILER`                                                                                      | `log` (default: render with Nodemailer, log recipient + subject only; refused in production) or `smtp`.                                                                                                     |
| `MAIL_LOG_BODY`                                                                                    | `true` also logs the mail text (the reset link!) with the log mailer. Development only; refused in production.                                                                                              |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_ENCRYPTION` (`none`/`tls`/`ssl`), `MAIL_USERNAME`, `MAIL_PASSWORD` | SMTP transport (host required for `smtp`).                                                                                                                                                                  |
| `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME`                                                              | Sender of every mail.                                                                                                                                                                                       |

### Production start-up checks

`loadEnv()` refuses to boot (all problems listed at once, no secrets printed) when `NODE_ENV=production` (also the default
when `NODE_ENV` is missing) and any of these holds: `MAIL_MAILER=log`; `MAIL_LOG_BODY=true`; `BETTER_AUTH_SECRET` contains
`CHANGE_ME`; `BETTER_AUTH_URL`, `FRONTEND_ORIGIN` or `FRONTEND_URL` is not `https://`; neither `TRUST_PROXY_HOPS` nor
`TRUST_PROXY_CIDRS` is set (every client would share the proxy's IP, which breaks the per-IP login throttle); or
`TRUST_PROXY_HOPS=0` while the public URLs are https (the API speaks plain HTTP, so a proxy must be terminating TLS).

Reverse proxy cheat sheet: Express resolves `req.ip` by walking `X-Forwarded-For` from the right and skipping the trusted hops.
Cloudflare -> Caddy -> API is **2 hops** (`TRUST_PROXY_HOPS=2`: Caddy is the socket peer, Cloudflare's edge IP is the second
hop, the browser IP is what is left). With Caddy only: `1`. Direct (no proxy, dev): `0`. If the proxy addresses are stable,
`TRUST_PROXY_CIDRS` (e.g. Caddy's network plus Cloudflare's published ranges) is stricter than a hop count because a client can
never be mistaken for a proxy. Make sure the API port is reachable only from the proxy, otherwise a client can forge
`X-Forwarded-For` and dodge the login throttle.

## Operations (M11b)

- [docs/RUNBOOK.md](docs/RUNBOOK.md): production prerequisites, Caddy/Cloudflare, Chromium, container hardening (`read_only`, `cap_drop ALL`,
  `no-new-privileges`, tmpfs `/tmp`), storage volume (`/data/storage`), backup/restore, the Laravel to Nest cut-over (done by a person),
  rollback, health, limits, 429/503 handling.
- [scripts/k6/README.md](scripts/k6/README.md): k6 load script (written, not run: k6 was not installed).
- Docker: the runtime image no longer runs `prisma generate`; it owns `/data/storage` for the `node` user (`STORAGE_ROOT`). The image build was not run (no Docker daemon).

## Commands

```bash
npm run start:dev       # watch mode on :8003
npm run build           # nest build -> dist/
npm run lint            # eslint (type-aware) incl. prettier
npm run typecheck       # tsc --noEmit
npm test                # jest (unit + e2e) against safety360_nest_test, runs in band
npm run db:seed         # dev Super Admin; add --role=admin|viewer --areas=GAS,IC for a local Admin / Viewer
npm run db:check-indexes
npm run db:apply-nest-sql  # applies prisma/sql/nest-owned/*.sql to the DB in .env (add `-- --test` for .env.test); idempotent
docker compose up --build   # API + Postgres (see docker-compose.yml; needs POSTGRES_PASSWORD, BETTER_AUTH_SECRET)
```

`npm test` runs Jest with `--experimental-vm-modules` because Better Auth is ESM-only (Jest then uses Node's `require(esm)`;
needs Node >= 24.9). Docs: `http://localhost:8003/docs/api` (JSON at `/docs/api.json`), health: `/health`.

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
  Routes declare `@RequirePermission('x.y')` or `@RequireGate('update-profile')`; M12 adds `@OwnerOnly()` (gate `owner-only`, see "Roles (M12)" below); a test lists every registered route and fails when
  a non-public route declares neither (except the allow-listed own-account routes). The user -> role link is `auth_user.role`
  (`model_has_roles` is not written; the cut-over script must generate it).
- **Area scoping**: `AreaAccessService` (`areaIds`, `canAccess`, `authorize` -> 403, `visibleTo(user)` -> Prisma `where` fragment,
  `scopedWhere(user, where)` -> `{ AND: [where, scope] }`, `findVisibleOrFail` -> 404 with Laravel's model message). Prefer
  `scopedWhere` to spreading `...scope` (a spread lets a same-named key overwrite the scope). Ids from the client go through
  `toBigIntId()` (null = malformed / beyond bigint => 404 or an empty result, never a 500). `test/architecture/area-scope.spec.ts`
  scans `src/` PER CALL (the helper must be in the same class member as the query; delegates through any receiver, `table('x')`,
  `['x']` lookups and raw SQL count) and fails when a call touches a table with an `area_id` column without a helper, unless a
  file-level `@area-scope-exempt: reason` (first 40 lines) or a call-level one (within 6 lines above) says why.
- **Limiters** (`src/common/http/limiters.ts`, in-memory, single process): `api` 120/min/user (all authenticated routes), `login`
  30/min/IP, `password-reset` 6/min/IP (forgot + reset share one bucket), `account-update` 6/min/user (PUT /me + PUT /me/password
  share one bucket). Opt in with `@Limiter('name')`. Behind several processes these need a shared store (see PARITY).
- **Mail**: `MailService` (Nodemailer 11). `MAIL_MAILER=log` renders the message and logs recipient + subject only (never the body
  or the reset link; `MAIL_LOG_BODY=true` is an explicit development opt-in); `smtp` sends. The reset link carries a 256-bit random token stored bcrypt-hashed in `password_reset_tokens` (60 min, one row
  per email, 60 s resend throttle, compare-and-delete inside the password transaction, only the owner account can reset).
- **List helpers**: `src/common/pagination/paginator.ts` (Laravel `LengthAwarePaginator` + UrlWindow, `{data,links,meta}`) and
  `src/common/query/list-query.ts` (`filter[x]`, `sort=-field`, `per_page` max 100, `page`, with allow-lists; unknown -> 400 with
  spatie's message). Express uses the `extended` query parser so `filter[search]` arrives as an object.
- **Unique violations**: Prisma P2002, P2010 (pg 23505) and raw pg 23505 become 422 `{message, errors}` (registry
  `UNIQUE_CONSTRAINTS` for custom wording, fallback "The <field> has already been taken.").
- **Sessions**: cookie `s360.session_token` (httpOnly, SameSite=Lax, secure in production), 120 min idle, sliding.
- **CSRF**: `GET /sanctum/csrf-cookie` sets a readable `XSRF-TOKEN` (signed double-submit token). Every non-GET must echo it
  in `X-XSRF-TOKEN` (axios `withXSRFToken` does) or the answer is `419 {"message":"CSRF token mismatch."}`.
- **Passwords**: at most 72 BYTES (bcrypt ignores the rest; checked in bytes, so emoji / accents count more), bcrypt via `bcryptjs`, cost 12, written with the `$2y$` prefix; `$2y$`/`$2a$`/`$2b$` all verify, so Laravel
  hashes work unchanged and a Laravel rollback can still read new hashes.
- **Login throttle** (port of `LoginRequest`/`LoginThrottle`): 5 failures per email+IP => 429 with `retry_after` for 60 s;
  20 failures per account/hour => 15 min lock; the 180-day `s360_device` cookie skips the per-account lock; `POST /login`
  is also limited to 30/min per IP. Counters are in Postgres (`nest_rate_limits`; expired rows are purged at boot and every
  10 minutes). Counting is reserve-then-refund: an attempt takes its slot BEFORE the password check (so a parallel burst cannot
  run more than 5 checks per window) and gives it back for a deactivated account or an internal error. Keys hold a sha256 of the
  email, never the address (a 254 character email fits). The device cookie is `userId.expiry.passwordChangedAt.hmac`: it is bound to
  the user, expires with its 180 days and stops working when the password changes or is reset; it is cleared when a deactivated
  account tries to sign in or uses an open session. Logout keeps it on purpose (it protects the legitimate owner from being
  locked out by someone hammering the account). A successful password reset clears the account and email + IP counters and locks, like Laravel.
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
- **Forgot password** answers `200` before doing any account-dependent work (lookup, throttle check, one bcrypt hash, DB write, mail run
  after the response), so owner / viewer / unknown emails have the same latency. The reset flow also refuses deactivated accounts and
  tokens longer than 128 characters.
- **Pagination links** are built from `BETTER_AUTH_URL`, not from the `Host` header.
- **Security headers**: helmet (strict CSP for the API, relaxed only under `/docs/api`); CORS closed except `FRONTEND_ORIGIN`.

### Roles (M12): Super Admin, Admin, Viewer
- **Three roles**, stored in `auth_user.role` (free text on purpose: it names a spatie role; the Users API accepts only these three; `006_admin_role.sql` creates the `admin` role row): `owner` = **Super Admin**
  (the internal name never changes; only the label does; several allowed), `admin` = SPV, `viewer` = read only. `GET /api/v1/me` and
  the users endpoints return `role` as `"owner" | "admin" | "viewer"`.
- **Super Admin**: every area, all 55 permissions, the only role that manages accounts and that may restore, force delete, reopen
  and write shared master data / settings. **Admin**: 47 permissions (everything except `user.*` and the `settings.*` writes); writes
  work data **only in the areas assigned in `user_areas`** (one or more). **Viewer**: unchanged (`*.view`, own areas).
- **Admin scoping needs no special code**: `AreaAccessService` already treats every non-owner as "assigned areas only", so reads,
  lookups (`findVisibleOrFail` -> 404), body `area_id` checks (`authorize` -> 403) and the architecture test apply to an Admin exactly as to a Viewer.
  What M12 adds: (1) `@OwnerOnly()` on every restore, force delete, reopen route, on shared masters (all master slugs except
  `contracts`, `workers`, `equipment`; tools catalog, tool templates, shared-equipment / tool categories, PPE criteria, the position x training matrix) and
  a second check inside `MasterService`; (2) `MasterService.create/update` validate the body `area_id` against the Admin's areas (422) and look the
  existing record up through the area scope; (3) attachments on a shared master (`trainings`) are Super Admin only.
  `test/admin-matrix.e2e-spec.ts` sends every Admin-writable route against the Admin's own area (works) and another area (refused, and a hash of every table is unchanged) and
  fails when a new write route is neither in the matrix nor Super Admin only.
- **Accounts** (`/api/v1/users`, `user.manage` = Super Admin only): `role` (`owner|admin|viewer`, default `viewer`) and `area_ids` (min 1 for admin / viewer, ignored for owner)
  on create / update; You cannot change your own role (422 `role`), deactivate yourself (422 `is_active`), delete yourself (422 `user`);
  other edits of your own account answer 403 (use My account). The last active Super Admin cannot be demoted, deactivated or deleted (422, serialised with row locks).
  A changed role, changed areas or a deactivation ends that user's sessions.

### Technical activity (M4)

- **Routes** (`src/tech-activities/`; permission `activity.*`; writes also CSRF): `GET /api/v1/tech-activities` (filters, sorts incl. `notif` / `-notif` with empty last,
  search over number / issue / action / result / notif / tag), `GET /tech-activities/stats`, `POST`, `GET|PUT|DELETE /tech-activities/:id`, `POST /:id/restore`,
  `DELETE /:id/force` (body `{reason}`), `GET|PUT /:id/inspection` (needs `inspection.view` as well), `GET /api/v1/analytics/technical` (rate limit `heavy-read`),
  `GET /api/v1/pmi-coverage`, `GET /api/v1/equipment/:id/activity-summary`. Like Laravel, `POST /tech-activities` has no idempotency key and no `create` throttle.
- **Numbers** `ACT-YYYY-NNNNN` come from `NumberService` inside the write transaction (year of the activity date); a failed write gives the number back.
- **Cache** (`src/common/cache/`): the Laravel `Cache` facade on the Postgres `cache` table, JSON values, keys prefixed `nest:` so Laravel's own rows are never read
  or overwritten. The analytics report is cached 300 s under `sha256([revision, user id, owner flag, sorted area ids, role permissions, options, today in Asia/Jakarta])`.
  Every activity write (create, update, delete, restore, force, inspection link, tag / crew sync) bumps the revision (`Cache::forever` equivalent) after the
  transaction commits; a rolled back write does not. Two users, two area sets, two roles or two days never share an entry.
- **Env**: `THROTTLE_HEAVY_PER_MINUTE` (default 60) for `analytics/technical` (per user and route, in memory like the other limiters).
- **Two man-hours labels** stay separate (K86): the technical `man_hours` / `work_hours` (532 for Aug 2026 Gas Analyzer) vs the monthly-statistics total (1,225, M8, done).

### Training (M5)

- **Routes** (`src/training/`; permission module `training.*`; writes also CSRF): `GET /training-requirements/matrix`, `PUT /training-requirements/position`,
  `GET|POST /training-requirements/exceptions`, `PUT|DELETE /training-requirements/exceptions/:id`, `GET /workers/:id/required-trainings`, `GET|POST /training-records`,
  `GET|PUT|DELETE /training-records/:id`, `POST /:id/restore`, `DELETE /:id/force` (body `{reason}`), `GET /training/status-matrix`, `GET /training/compliance`,
  `GET /training/by-training/:id`, `GET /workers/:id/training-summary`. Like Laravel there is no idempotency key, no `create` throttle and no `heavy-read` limiter on these routes (possible hardening).
- **Report query keys are exactly Laravel's**: `filter[area_id]`, `filter[group]`, `filter[include_inactive]`, `filter[required_only]`, `filter[status]` (by-training only). There is no `?area=`; unknown keys are ignored.
- **No caching**: Laravel does not cache the training pages (only Dashboard and TechAnalytics), so there is no revision key here. `TrainingReportsService.attention()` is ported for the M9 dashboard.
- **Area scope** goes through the worker (training tables have no `area_id`): lists, reports, certificates (attachment registry hook `visibleWhere`) and the change history (`training-records` subject) all use the user's worker areas; deleted workers stay visible for history.
- Replace rule (a done / scheduled record soft-deletes older scheduled / waiting ones) runs in one transaction under a worker row lock. K83 (a training's validity change recomputes expiry dates) lives in `master.defs.ts` and is tested through the records API.
- **Env / migrations**: none. Only the unique-violation map gained `training_requirements_worker_unique`.

### PPE (M6)

- **Routes** (`src/ppe/`; permission module `ppe.*`; writes also CSRF; every list, stat, detail and write is area scoped, another area's record is a 404, a write for an area the user lacks is a 403):
  - Inspections: `GET /ppe-inspections` (`{data, meta}`, no `links`), `GET /ppe-inspections/results` (heavy-read limiter), `GET /ppe-inspections/options`, `POST /ppe-inspections` (create limiter, 201 + matrix, idempotent per area / month),
    `GET /ppe-inspections/:id[?compare=1]` (heavy-read limiter), `PATCH /:id/cells/:cellId` (optimistic `version`, 409 when stale), `POST /:id/all-good`, `POST /:id/complete` (422 with `errors.cells` + `pending_cells`), `POST /:id/reopen` (body `{reason}`).
  - Observations: `GET|POST /ppe-observations`, `GET /ppe-observations/stats`, `GET|PUT|DELETE /:id` (delete body `{reason}`, min 5), `POST /:id/restore`, `DELETE /:id/force` (body `{reason}`, 409 until soft-deleted). Only the owner sees deleted ones (`filter[trashed]=only|with`).
  - Stock: `GET /ppe-stock` (cards per item / size + top-level `summary`), `GET /ppe-ledger`; receipts `POST /ppe-receipts` (Idempotency-Key, no throttle), `GET|PUT|DELETE /:id`, `POST /:id/restore`, `DELETE /:id/force`;
    issues `GET /ppe-issues/context`, `POST /ppe-issues` (create limiter + Idempotency-Key), `GET|PUT|DELETE /ppe-issues/:id` (PUT = reason / note only, DELETE is always 422 "final").
  - Distribution: `GET /ppe-distribution`, `GET /workers/:id/ppe-card`, `PUT|DELETE /workers/:id/ppe-not-applicable/:itemId`.
  - Attachments registered: `ppe-observations`, `ppe-issues` (writes only while the worker is Active), `ppe-receipts`, `ppe-inspection-results` (writes only while the inspection is a Draft; the write shares the inspection row lock with Complete / Reopen through the new `lockForWrite` registry hook, 409 when it lost the race).
    Change history subjects: `ppe-observations`, `ppe-inspections` (+ `cell` children), `ppe-inspection-results`, `ppe-issues`, `ppe-receipts`, `ppe-not-applicable`.
- **Balance is never stored**: `received (not deleted) - issued` per area / item / size from one set-based query (`PpeStockService`). Receipts, issues and their edits run in one transaction holding `pg_advisory_xact_lock(360100)` (transaction-level, PgBouncer-safe) plus row locks on the worker and the item, so two parallel Outs cannot both pass the balance check.
  An Out above the balance needs an `excess_reason` (copied into the note); that is the only way a balance goes negative. Like Laravel, editing / deleting a receipt is NOT refused when it would push a balance negative.
- **Env / migrations**: none (existing `THROTTLE_CREATE_PER_MINUTE`, `THROTTLE_HEAVY_PER_MINUTE`). The 409 error body now keeps a machine `code` when the thrown error has one (`possible_duplicate` for a repeated PPE Out).
- Dashboard hooks ported for M9: `PpeObservationsService.monthlyTrend / rangeRates`, `PpeInspectionService.areasNotCompleted`.

### Tools and shared equipment (M7)

- **Routes** (`src/tools/`, `src/shared-equipment/`; permission modules `tools.*` and `shared_equipment.*`; writes also CSRF; viewers hold `*.view` only; lists, details and writes are area scoped where the table has an area, another area's record is a 404):
  - Catalog: `/tool-categories` and `/tools` (`GET`, `POST` (create limiter), `GET|PUT|DELETE /:id`, `POST /:id/restore`, `DELETE /:id/force` with body `{reason}`), `/tool-templates` (`GET|POST`, `GET|PUT|DELETE /:id`; PUT replaces all items, soft deleting the old ones). A category with live tools cannot be deleted (422).
  - Stock: `GET /tool-stock` (cards + top-level `summary`), `GET /tool-ledger`, `GET /tool-distribution`, `GET /workers/:id/tool-card`; receipts `/tool-receipts` (full CRUD + restore + force; `meta.balance` on writes), issues `GET /tool-issues/context`, `POST /tool-issues` (create limiter + Idempotency-Key + 30 s `possible_duplicate` 409), `GET|PUT|DELETE /tool-issues/:id` (PUT = reason / note only, DELETE is always 422 "final").
  - Inspections: `GET /tool-inspections` (history), `GET /tool-inspections/board`, `POST /tool-inspections` and `POST /tool-inspections/start` (idempotent per worker / month, 200), `GET|PUT /:id`, `PUT /:id/rows/:rowId`, `POST /:id/mark-all-available`, `POST /:id/submit` (idempotent; 422 with `errors.{inspected_on,inspected_by_worker_id,rows}` + `pending_rows`; stores `counts` + `snapshot`), `POST /:id/reopen` (body `{reason}`, min 5); a submitted inspection answers 409 to every write.
  - Shared equipment: `/shared-equipment-categories` (CRUD + restore + force), `/shared-equipment` units (CRUD + restore + force; code unique per area, ignoring case), `GET /shared-equipment/checks` (monthly view + summary + submission state per area), `PUT|DELETE /shared-equipment/:id/checks/:period` (201 on create, 200 on replace; period route 404 unless `YYYY-MM`), `GET|POST /shared-equipment/submissions`, `GET /submissions/:id`, `POST /submissions/:id/reopen`.
  - Change history subjects: `tool-categories`, `tools`, `tool-templates`, `tool-receipts`, `tool-issues`, `tool-inspections` (+ `row`), `shared-equipment-categories`, `shared-equipment` (+ `check`), `shared-equipment-submissions`. `snapshot` and `counts` are never logged.
- **Stock** is computed like PPE (received minus issued, set-based) and every receipt / issue write holds `pg_advisory_xact_lock(360200)` plus the worker / tool row locks. The catalog and receipts reuse the generic `MasterService` engine with their own definitions (`tools.defs.ts`); they are not part of the 13 master slugs.
- **Lock order** (submission, area, unit): a submit or reopen locks the month first, then the area, then the units; a unit area change locks both areas (lowest id first) and refuses when a check of the unit lies in a submitted month.
- **Env / migrations**: none. The unique-violation map gained the tool / shared equipment name and code indexes.
- Not ported in M7: the xlsx / pdf exports (M10), the Laravel seeders and migration tests. Laravel has no attachments for these tables, so nothing was added to the attachable registry.

### Inspections, incidents, statistics, TBM, Social & HR (M8)

- **Routes** (all area scoped: another area's record is a 404, a write for an unreachable area is a 403; viewers hold `*.view` only; writes also need CSRF):
  - `/checklist-templates` (`GET`, `POST`, `GET|PUT|DELETE /:id`, `POST /:id/publish`; permission module `inspection`). One Draft per area (partial unique index), a published template is versioned (the old one is archived), at least 3 items.
  - `/inspections` (`GET`, `GET /stats`, `GET /:id`, `POST` (create limiter + Idempotency-Key), `PUT /:id` (optimistic `version`), `PATCH /:id/answers/:answerId`, `POST /:id/submit`, `POST /:id/acknowledge`, `DELETE /:id` with `{reason}`, `POST /:id/restore`, `DELETE /:id/force`). Numbers `INS-yyyy-nnnnn` come from `NumberService` at submit.
  - `/incidents` (`GET`, `GET /options`, `GET /summary`, `GET /:id`, `POST` (Idempotency-Key), `PUT /:id`, `PATCH /:id/investigation` with `action` start / save / close, `DELETE`, `POST /:id/restore`, `DELETE /:id/force`; module `incident`). Number `INC-yyyy-nnnnn`; "Other" never counts as an accident.
  - `GET /safety-statistics` (heavy-read limiter; range, YTD, charts) and `PUT /safety-statistics` (hours of an area and month, capped by manpower x days x `max_hours_per_day`). FR / SR rates live in `src/incidents/safety-rates.ts`.
  - `/tbm-sessions` (`GET`, `GET /summary`, `GET /options`, `GET /repeat-check`, `GET /recap`, `GET /:id`, `POST` (create limiter + Idempotency-Key), `PUT`, `DELETE` with `{reason}`, `POST /:id/restore`, `DELETE /:id/force`; module `tbm`). `repeat-check` and `recap` are NOT wrapped in `data`, as in Laravel. A topic used in the same area within `tbm_repeat_days` (60, inclusive) needs `confirm_repeat`, enforced under `pg_advisory_xact_lock(15, area_id)`.
  - `GET /social-hr/options`, `GET /social-hr`, `PUT /social-hr/manpower-plan`, `DELETE /social-hr/manpower-plan/:id`, `POST|PUT|DELETE /sap-entries` (module `social`). Local hiring is counted with the same manpower rule as Monthly Statistics.
- **Attachables registered**: `inspection-answers` (images only, writes only while the inspection is a Draft; `imagesOnly` is new on the registry), `incidents`, `tbm-sessions`.
- **Audit**: new subjects `incidents`, `safety-statistics`, `inspections` (+ answers), `checklist-templates` (+ items), `tbm-sessions` (+ attendees), `manpower-plans`, `sap-entries`. The registry got a `times` option so a `time` column logs as `HH:MM:SS`; incident worker changes are written with `logUpdated` (`src/activity-log/log-change.ts`).
- **Env / migrations**: none (`THROTTLE_CREATE_PER_MINUTE` and `THROTTLE_HEAVY_PER_MINUTE` already exist). Exports of these modules are M10; the dashboard helpers were added in M9.

### Dashboard (M9)

- **Routes** (`src/dashboard/`; permission `dashboard.view` + the `heavy-read` limiter; owner and viewer both hold it): `GET /api/v1/dashboard/summary` (KPI tiles + "Needs attention" rows + meta), `GET /api/v1/dashboard/charts/technical` (C1 PM / CM trend, bucket day <= 31 days, week <= 120, month beyond; C2 split), `GET /api/v1/dashboard/charts/safety` (C5 six incident types, exact per day). Query on all three: `start` + `end` (Y-m-d, both or neither, default first of the month to today in Asia/Jakarta, end not in the future, <= 366 days) and `filter[area_id]` (must exist, 422; an area the user may not see is 403). A section the user has no module permission for is left out (summary: the tile / row; charts: only `meta`), never a 403.
- **One calculation layer**: the dashboard calls the module services (`TechAnalyticsService.rangeSummaries / rangeTrend`, `SafetyStatisticsService.report / rangeIncidentTypes / areasWithoutHours`, `PpeObservationsService.rangeRates`, `TrainingReportsService.attention`, `WorkInspectionsService.stats / awaitingAcknowledgement / areasWithoutInspectionOn`, `TbmService.summary`, `IncidentsService.summary`, `PpeStockService`, `ToolStockService`, `ToolInspectionService.board`, `PpeInspectionService.areasNotCompleted`, `SharedEquipmentSubmissionsService.areasNotSubmitted`), so a tile equals its own page. Semantics are the Laravel ones, including the Incidents tile counting the calendar months the range touches (`basis` says so) while the incident chart counts exact days.
- **Cache**: Postgres `cache` table through `CacheService`, 90 s. Key = sha256 of [dashboard revision (`dashboard:revision`), technical analytics revision, user id, owner flag, the user's sorted area ids, the permission flags that decide the sections, range + previous range + area filter, today]. Area ids and permissions are read fresh on every request, so the key never leaks between users or areas. `DashboardService.invalidate()` bumps the revision (Laravel never calls it either; a technical activity write bumps the analytics revision, which is part of the key).
- **Query caps** (tested, cold cache, owner / viewer): summary <= 65 queries (measured 58 / 61 in the worst reminder week), each chart <= 12 (measured 8 to 9). Counting uses `PrismaService`'s `query` log event.
- **Env / migrations**: none. `ToolsModule` now exports `ToolStockService` and `ToolInspectionService`.

### Tech Docs (M10a)

- **Routes** (`src/tech-docs/`, all behind the session; writes also CSRF): `GET /api/v1/tech-docs/roots`, `GET .../browse?folder_id|area_id&page&per_page`, `GET .../search?q&area_id&page&per_page` (`heavy-read` limiter),
  `GET .../files/:id`, `GET .../files/:id/download|preview` (the `file` limiter, 300/min, replaces `api`, like Laravel's `throttle:300,1`); `techdoc.view`.
  `POST .../folders`, `PUT .../folders/:id`, `POST .../folders/:id/move`, `DELETE .../folders/:id`, `POST .../files` (multipart `file` + `folder_id` or `area_id`;
  `uploads` limiter, 10/min per user, `THROTTLE_UPLOAD_PER_MINUTE`), `PUT .../files/:id`, `POST .../files/:id/move`, `DELETE .../files/:id`; `techdoc.manage` (the owner; a viewer only reads).
- **Roots** are the areas with code `GAS` ("Gas") and `IC` ("ER"), not rows. A user sees the roots of their own areas; anything in another area is 404 (never 403). Folders nest 5 deep; names are unique per place, case-insensitively, among live rows
  (checked in the service and by the two partial unique indexes, a race answers 422 too); a move stays inside one root, never into its own subtree, and keeps the depth limit; every write locks its rows (`FOR UPDATE`, ids in order).
- **Upload**: Multer disk storage into `STORAGE_ROOT/.tmp`, one `file`, 10 MB; a Content-Length above 10 MB + 256 KB is a JSON 413 before reading. The content decides: `%PDF-` at offset 0 (client name and mime type are ignored). The display name is cleaned
  (no path parts, control or illegal characters, 150 chars, always ends with `.pdf`) and the bytes go to `tech-docs/{area_id}/{yyyy}/{mm}/{uuid}.pdf` (same layout as Laravel; the DB keeps the relative path, the SHA-256 and size). The file is removed again if the insert fails.
- **Download / preview**: `Content-Type: application/pdf` is a constant, `Content-Disposition` attachment / inline with an escaped name (`filename` + `filename*=utf-8''`), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`,
  `Cross-Origin-Resource-Policy: same-origin`. Permission and area are checked on every request; a stored path goes through `StorageService.resolvePath` (no `..`, no leading dot, stays inside the root); a row of another disk, or missing bytes, is 404.
- **Delete** is soft: a folder delete gives the folder and its whole subtree the SAME `deleted_at` (a later restore can find them) and writes one `subtree_deleted` history row; bytes stay on disk. Both models are audited (`created / updated / deleted`; the storage path, disk and hash stay out of the history).
- **Proxy**: the reverse proxy must accept request bodies of at least 21 MB on `POST /api/v1/attachments` (20 MB file + framing; Caddy `request_body max_size 21MB`, nginx `client_max_body_size 21m`), and 11 MB on `POST /api/v1/tech-docs/files`. The API answers 413 itself above its own ceilings.
- **Env / migrations**: none (`THROTTLE_UPLOAD_PER_MINUTE` already existed). The `AttachableRegistry` is complete: all 12 parents of Laravel's `safety360.attachables` are registered (Laravel has no `tools` parent either).

### Exports (M10b)

- **Routes** (`src/exports/`): `GET /api/v1/exports/:entity?format=xlsx|pdf` plus the same `filter[...]` / `sort` as the screen of that entity. One route per entity (an unknown name, `/exports/users` too, is a plain 404), each with the view permission of its screen (`master.view`, `ppe.view`, `tools.view`, `inspection.view`, `incident.view`, `tbm.view`, `social.view`, `activity.view`, `training.view`, `shared_equipment.view`) and the `exports` limiter. 24 list entities (the masters, checklist templates, training records, PPE observations, inspections, incidents, TBM sessions, tech activities, shared equipment and its categories, tools and tool categories) and 25 report pages (training status / compliance / by training / requirements, PMI coverage, technical analytics, PPE stock / ledger / distribution / card / inspections / results, inspection detail, safety statistics, shared equipment checks / submissions, tool stock / ledger / distribution / card / inspections / form, TBM recap, local hiring, SAP data). The Reports 17a/b/c exports do not exist on this branch (K181).
- **Same data as the screen**: a list builder calls the page service (`MasterService.list`, `TbmService`, ...) with the screen's query at `per_page=100` and walks the pages, so filters, sort, soft delete and area scoping are the screen's own; there is no second query layer. `meta.total` of page 1 is the row count, so the cap error (422 `errors.filter.0`) comes before any byte is written. Report pages reuse the report service (`max + 1` rows) and port Laravel's `exportTable`.
- **xlsx**: ExcelJS streaming writer straight to the response (no temp file, flat memory at 20,000 rows). File name `<entity>-YYYYmmdd-HHMMSS.xlsx` (Asia/Jakarta). Every text cell and heading goes through `safeCell` (Laravel `ExportColumns::safe`: a leading `= + - @`, tab or CR gets a `'`; real numbers and a lone `-` are left alone); a cell is cut at Excel's 32,767 characters. Column widths follow the headings and the first 200 rows.
- **PDF**: Puppeteer renders an HTML table (A4 landscape, repeating headings, header with title / area / readable filters / generated by and time / row count, page numbers in the footer, smaller font above 16 columns) built by `src/exports/pdf-html.ts`. Every value passes `escapeHtml`; the page has a CSP of `default-src 'none'`, JavaScript is off, request interception aborts everything that is not `data:`, and no URL from the user is loaded (the HTML is set with `setContent`). One shared browser, at most `EXPORT_PDF_CONCURRENCY` pages at a time, `EXPORT_PDF_TIMEOUT_MS` per PDF (the browser is recycled on a timeout); any browser failure is a 503 with a plain message. File name `<entity>-YYYYmmdd.pdf`. PDF cells are shown as typed (no formula quote).
- **Headers**: `Content-Disposition: attachment; filename="..."; filename*=UTF-8''...` (built from a fixed slug, a number and a date), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.
- **One export at a time per user**: a row of `cache_locks` (key `nest:export:<user id>`, `EXPORT_LOCK_SECONDS`) taken with one atomic upsert, so it also holds across processes; a second export answers 429 "Another export is still running. Please wait.". The lock is released just before the last byte is written.
- **Chromium dependency / deploy**: the Docker image installs `chromium` plus fonts (`apk add`) and sets `CHROMIUM_PATH=/usr/bin/chromium`; `puppeteer` downloads no browser (`PUPPETEER_SKIP_DOWNLOAD=1`, and the image installs with `--ignore-scripts`). Outside Docker install Chrome / Chromium / Edge and set `CHROMIUM_PATH`. The sandbox stays ON by default; only if Chromium refuses to start in a container ("No usable sandbox", user namespaces disabled) set `CHROMIUM_NO_SANDBOX=true` and keep the container locked down (non-root user, no extra capabilities). The PDF is always built from our own template, never from a URL or from HTML supplied by a user, which is what makes `--no-sandbox` an acceptable fallback. `--disable-dev-shm-usage` is set, so a small /dev/shm is fine. Reserve about 300 MB of RAM per PDF in flight.
- **Env / migrations**: the new env vars above; no migration. New packages `exceljs` and `puppeteer`, with `overrides` `unzipper 0.12.5` and `uuid 11.1.1` (exceljs pulls in vulnerable ranges of both; `npm audit --omit=dev` is clean with them; the `effect` and `mysql2` overrides stay).

### Attachments and private storage (M3)

- **Routes** (all behind the session; `POST/PUT/DELETE` also CSRF): `GET /api/v1/attachments?filter[attachable_type]&filter[attachable_id]`,
  `POST /api/v1/attachments` (multipart: `attachable_type`, `attachable_id`, `file`, `caption?`, `include_in_report?`),
  `PUT /api/v1/attachments/:id`, `DELETE /api/v1/attachments/:id` (soft), `GET /api/v1/attachments/:id/file` (stream). The session cookie
  authenticates the stream, so a plain `<img src>` works; there is no signed URL (Laravel K62).
- **Registry** (`src/attachments/attachable.registry.ts`): alias -> morph class (`App\Models\Equipment`, kept so Laravel rows work), table, permission
  module, storage folder, area scoping, optional `areaIdOf` / `canEdit`. Wired today: `equipment`, `workers`, `trainings`, `tech-activities` (M4), `training-records` (M5), `ppe-observations`, `ppe-issues`, `ppe-receipts`, `ppe-inspection-results` (M6). A later milestone calls
  `registry.register({...})` (or adds a line to `BUILT_IN`) for its parent: incidents, inspection-answers, ppe-*, training-records, tech-activities,
  tbm-sessions. Attachments of a type that is not registered yet are invisible (404 / not listable) until then.
- **Access**: always through the parent. view = `<module>.view` + parent visible, write = `<module>.update` + parent visible and not deleted; other
  area / missing parent = 404, missing permission = 403; the owner may read attachments of a soft-deleted parent, a viewer may not. The file route
  repeats all checks on every request (an area removed from a user applies at once). Route gate `manage-attachments` (any registered module's
  `.update`) runs before Multer, so a viewer / guest / throttled request writes no byte.
- **Upload pipeline**: Multer disk storage into `STORAGE_ROOT/.tmp` with a random name; one file only, 20 MB hard cap, 8 small fields, Content-Length
  above 20 MB + 256 KB is 413 before reading. After the upload: magic bytes decide the type (JPEG, PNG, WebP, `%PDF-` at offset 0); the client mime type
  and extension are ignored; the stored name, extension, mime and the served Content-Type all come from the detected type (`evil.html` holding a PNG is
  `evil.png`). Then per-kind size (image 10 MB, PDF 20 MB) and per-record caps (3 images + 2 files, deleted ones not counted, parent row locked
  `FOR UPDATE` so parallel uploads cannot overshoot). Temp files are always removed (also on error) and stale ones swept hourly.
- **Storage** (`StorageService`: `put / stream / exists / delete`): relative paths only `{areaCode|global}/{yyyy}/{mm}/{folder}/{uuid}.{ext}`; every path (also
  from the database) is checked: no `..`, absolute, backslash, colon, NUL, dot-leading segment (blocks `.tmp`), must stay inside the root. Only the
  `local` disk exists; a row of another disk is 404. Swapping in an S3-compatible store later means replacing this one class.
- **Serving**: `Content-Type` from a constant map by stored extension (never the row), `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`,
  `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: private, no-store`; images add `Content-Security-Policy: default-src 'none'; sandbox`; PDFs omit
  the CSP (the browser PDF viewer needs that, same as Laravel). Own throttle bucket `file` (300/min, replaces the 120/min `api` bucket, like Laravel's web group).
- **Purge**: permanently deleting a worker / training / equipment (`DELETE /:id/force`) deletes its attachment rows (soft-deleted ones too, each with a
  `force_deleted` activity-log entry) AND their files, only after the parent delete succeeded (a blocked 409 delete keeps everything).
- **Blame + audit + soft delete**: `attachments` is registered in the audited-model registry (created_by / updated_by, activity log `App\Models\Attachment`,
  soft delete; the file stays until the parent is purged).
- **Images are stored byte-for-byte**: Laravel does not resize, re-encode, strip EXIF or generate thumbnails (`putFileAs` of the upload), so neither does Nest
  and `sharp` is NOT added (no justification: no behaviour to port, a native dependency, and re-encoding would change stored bytes). Consequence kept from
  Laravel: EXIF (including GPS) stays in the stored photo; private files are only served to authorised sessions. A later hardening could strip EXIF.
- **Idempotency**: Laravel does not put `idempotent` on `POST /attachments` (only the `create` throttle), so Nest does not either (the key fingerprint
  could not cover the file bytes anyway).

### Packages beyond the plan (written reasons)

| Package                                                                                                                | Reason                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@nestjs/platform-express`, `reflect-metadata`, `rxjs`, `class-transformer`                                            | Nest core requirements / ValidationPipe `transform`.                                                                                                             |
| `@prisma/adapter-pg`, `pg`                                                                                             | Prisma 7 requires a driver adapter; `pg` also serves the index-check script.                                                                                     |
| `bcryptjs`                                                                                                             | Pure-JS bcrypt (no native build on Windows) that verifies Laravel `$2y$` hashes.                                                                                 |
| `helmet`, `cookie-parser`                                                                                              | Security headers; reading the XSRF / device cookies.                                                                                                             |
| `multer`, `@types/multer`                                                                                              | Disk-storage multipart intake of attachments (already the engine of `@nestjs/platform-express`; now a direct dependency because the upload interceptor uses it). |
| `dotenv`                                                                                                               | Load `.env` / `.env.test` (Nest's ConfigModule was dropped: a small typed `loadEnv()` suffices).                                                                 |
| `ts-node`, `ts-jest`, `typescript-eslint`, `eslint-config-prettier`, `eslint-plugin-prettier`, `globals`, `@eslint/js` | Scripts, Jest TS transform, lint toolchain.                                                                                                                      |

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
- [x] Two man-hours labels (technical 532 vs total work 1,225) are never merged (K86): technical side done and tested in M4 (golden Aug 2026 numbers on a synthetic fixture); Aug 2026 reference case (111 tasks,
      PM 442 h, CM 90 h, YTD 6,810.5, TNA 63.9%, 9 TBM sessions).
- [ ] Exports: xlsx cap 20,000 rows; PDF cap 1,000 rows, shared browser, concurrency 2, 30 s timeout.
- [x] Uploads on private storage with the same relative paths; magic-byte check; 3 images + 2 files per record (M3, for the parents that exist: equipment, workers, trainings).
- [ ] Throttles: login, password-reset 6/min, account-update, api (done, M1); `create` 30/min and the attachment `file` stream 300/min (done, M3); `uploads` 10/min on the Tech Docs upload (done, M10a); `heavy-read` 60/min on `analytics/technical` (done, M4); `exports` 5/min per user (done, M10b).
- [ ] Record real Laravel responses as golden fixtures before porting each family.
- [ ] Enums stay text columns + TS constants; no Prisma enums.
- [ ] 405 for a wrong method on a known route (Nest answers 404 today).
