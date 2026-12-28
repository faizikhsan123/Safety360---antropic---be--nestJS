# Parity map: what is ported, what is still to port

Source of truth for behaviour: the Laravel app in `../backend` (221 routes in `routes/api.php`, 8 in `routes/web.php`, 55
migrations, 40 services, 62 test files). Reports engine 17a/17b/17c is out of scope (dropped). Tests of each family are ported
from the Laravel test of the same name. After M2, M4/M5/M6/M7 are independent.

## Done in M0

| Laravel                                                           | Nest                  | Notes                                                     |
| ----------------------------------------------------------------- | --------------------- | --------------------------------------------------------- |
| `GET /sanctum/csrf-cookie`                                        | same                  | signed double-submit token, 204                           |
| `POST /login` (`AuthController`, `LoginRequest`, `LoginThrottle`) | same                  | `{data: Me}`; 422/429 strings identical; device cookie    |
| `POST /logout`                                                    | same                  | 204                                                       |
| `GET /api/v1/me` (`MeController::show`)                           | same                  | `MeResource`; permissions from the spatie tables since M1 |
| `GET /up`                                                         | `GET /health`         | terminus + DB check                                       |
| `/docs/api` (Scramble)                                            | `/docs/api` (Swagger) |                                                           |

## Done in M1

| Laravel                                                          | Nest                                                                               | Notes                                                                                                        |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `Permissions.php`, spatie tables, `can:` middleware              | `permissions.ts`, `PermissionsService`, `@RequirePermission`, `PermissionsGuard`   | 55 permissions; synced at boot; no owner bypass; 403 `{message:"This action is unauthorized."}`              |
| `EnsureUserIsActive`                                             | `EnsureUserIsActiveGuard`                                                          | 401 and every session of the account deleted                                                                 |
| `UserController` (index, store, show, update, destroy)           | `GET/POST /api/v1/users`, `GET/PUT/DELETE /api/v1/users/:id`                       | `user.manage`; filters `search`, `role`... as Laravel; viewer-only targets (an owner id is 404); soft delete |
| `UserController::resetPassword`                                  | `POST /api/v1/users/:id/reset-password`                                            | sessions of the viewer ended, must_change_password set                                                       |
| `MeController::update` / `updatePassword`                        | `PUT /api/v1/me` (owner only via gate `update-profile`), `PUT /api/v1/me/password` | 6/min shared limiter; `SignInEmailChanged` mail to the old address                                           |
| `PasswordResetController`                                        | `POST /forgot-password`, `POST /reset-password`                                    | only the owner account; 6/min/IP; clears the login locks; Nodemailer                                         |
| `AreaScoped::visibleTo`, gate `access-area`, `ModelNotFound` 404 | `AreaAccessService` + architecture test                                            | helpers ready; the first scoped controllers arrive in M2+                                                    |
| `LengthAwarePaginator`, spatie query builder                     | `paginator.ts`, `list-query.ts`                                                    |                                                                                                              |
| unique index violation -> 422                                    | exception filter                                                                   |                                                                                                              |

### M1 deviations and open items

- `user_areas.user_id` FK to `users` is dropped on the Nest database (`003_users_m1.sql`): Prisma cannot relate a bigint column to
  `auth_user.id` (int). Integrity is enforced in the application (areas validated with `exists`, pivot rows replaced inside a
  transaction). The cut-over script must restore the FK or migrate the ids.
- `auth_user` got `deletedAt` and `passwordChangedAt`. Deleting a viewer replaces the email by a tombstone
  (`deleted+<id>.<ts>@deleted.invalid`) and removes the credential; the original email is not kept.
- `model_has_roles` is not written; `auth_user.role` is the user -> role link. Direct per-user permissions are not supported.
- `api`, `login`, `password-reset`, `account-update` limiters are in-memory (one process); Laravel used the cache store. Login failure
  counters stay in Postgres.
- An invalid `filter[is_active]` value returns an empty list (Laravel would answer 500).
- Email format uses validator.js `isEmail` (needs a TLD); Laravel's `email` rule is RFC based and a little more lenient.
- 405 for a wrong method is still 404. The `Idempotent` interceptor was not needed by the users endpoints and is left for M2.
- `AreaController` is master-data CRUD and moves to M2 with the master slugs. No roles-listing endpoint exists in Laravel, so none was added.
- Lock / expiry tests move the clock by shifting `nest_rate_limits.expires_at`; the "OK again after 61 s" cases of the per-minute
  limiters are not covered.

## Done in M2

| Area                                                            | Nest                                                     | Laravel oracle                                                  |
| --------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| Soft delete, blame, audit                                       | `src/prisma/extensions/*`, `prisma.db`                   | `SoftDeletes`, `Blameable`, `Audited` (spatie activitylog v5)   |
| Numbering, clock, idempotency                                   | `common/numbering`, `common/clock`, `common/idempotency` | `NumberService`, `now('Asia/Jakarta')`, `Idempotent` middleware |
| Meta, settings                                                  | `GET meta/enums`, `GET meta/attachment-limits`, `GET     | PUT settings`                                                   | `MetaController`, `SettingsController` |
| 13 master slugs x 7 routes                                      | `src/master`                                             | `MasterDataController` + per-slug requests / resources          |
| `workers/available`, `ppe-check-types/{id}/criteria` (GET, PUT) | `master.controllers.ts`, `ppe-criteria.service.ts`       | `WorkerController::available`, `PpeCheckTypeController`         |
| Change history                                                  | `GET activity-log` (14 subjects)                         | `ActivityLogController`                                         |

Test mapping (Laravel case -> Nest test):

| Laravel                                                                                   | Nest                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MasterDataCrudTest (per entity CRUD, validation, duplicates, soft delete, restore, force) | `test/master-data.e2e-spec.ts` (`describe.each` over 9 simple slugs + specific cases for areas, trainings, contracts, workers, equipment, ppe-items, ppe-check-types) |
| ViewerAccessTest / area scoping of masters                                                | `master-data.e2e-spec.ts` "viewer" block + `test/architecture/area-scope.spec.ts`                                                                                     |
| BlameableTest                                                                             | `test/platform.e2e-spec.ts` "Blameable"                                                                                                                               |
| ActivityLogTest                                                                           | "Activity log"                                                                                                                                                        |
| NumberServiceTest                                                                         | "NumberService" (incl. 25 parallel callers, rollback gives the number back)                                                                                           |
| SettingsAndMetaTest                                                                       | "Settings and meta"                                                                                                                                                   |
| Phase14cRestoreTest                                                                       | "Phase14cRestore" + trainings restore code collision in master-data                                                                                                   |
| Idempotent middleware tests                                                               | "Idempotency-Key" (throw-away probe controller; parallel, replay, mismatch, failure, expiry)                                                                          |
| Partial unique index (trainings.code)                                                     | master-data "partial unique index" + `db:check-indexes`                                                                                                               |
| Soft-delete per model                                                                     | "soft-delete extension" (8 models + schema-vs-registry check)                                                                                                         |

Not ported in M2, with the reason:

- Checklist templates (`ChecklistTemplateController`, 6 routes incl. publish): separate controller with `inspection.*` permissions and
  area scoping, no shared master infrastructure -> ported in M8 with the inspections (see "Done in M8").
- `StandaloneMasterSeederTest`, `PlantAreaLocationTest`: seeding and the free-text location snapshot belong to the milestones that own
  those tables (inspections / incidents); the master seeders are not ported (the Nest database is copied from Laravel).
- `test_lookups_master_is_gone`: there is no Laravel route to be absent from; covered by the route-permission enumeration test.
- Hard-deleting a user that is referenced by blame columns: the FK is dropped in Nest (see below), so there is nothing to test.
- Attachment FILES of a force-deleted worker / training / equipment: only the `attachments` rows were removed in M2; the files are now deleted too (M3, see below).
- Phase14cSecurityTest: the master-data parts (mass assignment, IDOR, 409 on referenced records) are covered in master-data; the
  upload / export parts belong to M3 / M10.

### M2 deviations and open items

- **Blame foreign keys dropped** (`nest-owned/004_blame_fks.sql`): Laravel's `created_by / updated_by` point at `users`, Nest identities
  live in `auth_user` (different ids). Every FK to `public.users` is dropped; the columns keep the actor id. The cut-over script
  must either copy users with the same ids or restore the FKs.
- **Trainings unique race**: the DB index that fires on a concurrent duplicate is mapped to field `code` (Laravel reports it on `name`).
- `activity_log` rows are written for the 13 slugs + settings only. M1 user changes (create / update user) do not write audit rows yet, so
  `activity-log?filter[subject_type]=users` is empty for them (it is wired and permission-checked, `user.manage`).
- The audit-subject registry (`activity-log/audit-subjects.ts`) lists only the families that exist in Nest; later milestones add theirs.
- A training validity change recomputes expiry dates of `done` training records (K83); the `training_records` model has no endpoint yet.
- `filter[search]` treats `%`, `_` and `\` literally (Laravel's ILIKE did not escape them; this is the safer reading, flagged for a golden diff).
- `GET /trainings` `group` sort and the default catalog order are done in SQL on ids, then paged (2 queries).

### M2 unverified serialization (needs the golden-response diff of M11)

- Order and presence of every resource key (copied from the Laravel resources by reading, not by diffing live responses).
- `group_label` on trainings, `activity_count` / `photos_count` on equipment (semantics read from code, no live comparison).
- Whether Laravel's spatie "allowed sorts" message lists `group` last (trainings) as Nest does.
- Timestamps of `activity_log.created_at` (whole seconds in Nest, like the `timestamp(0)` column).
- Decimal columns: none of the M2 resources emits a decimal.

## Security hardening round 3 (after the M0+M1 review)

Done (details in README, "Production start-up checks" and the Architecture notes):

- **Forgot-password timing**: the endpoint answers before any account-dependent work; lookup, throttle check, one bcrypt hash,
  the upsert and the mail run after the response (same body, same latency for owner / viewer / unknown email).
- **Fail-closed environment**: a missing `NODE_ENV` is `production`; production refuses to boot with `MAIL_MAILER=log`,
  `MAIL_LOG_BODY=true`, a `CHANGE_ME` secret, non-https `BETTER_AUTH_URL` / `FRONTEND_ORIGIN` / `FRONTEND_URL`, or no explicit
  proxy configuration. Mail bodies / reset links are never logged unless `MAIL_LOG_BODY=true` (development).
- **Dependencies**: `nodemailer` 7 -> 11.2.0 (all advisories gone; `jsonTransport` / SMTP API unchanged for our use).
  `npm audit --omit=dev` is 0 after two `overrides` (`effect` 3.22.6, `mysql2` ^3.27.0) on the Prisma CLI's transitive pins; see the report
  below for why they are not runtime-reachable and why Prisma 8 is not taken.
- **Device cookie** `s360_device` is `userId.expiry.passwordChangedAt.hmac` (v2): bound to the user, expires, dies on password change.
  Old v1 cookies (plain HMAC of the id) no longer validate: users simply lose the "known device" shortcut once, at their next sign-in a
  new cookie is issued. Cleared when a deactivated account signs in or uses an open session.
- **Login lock race**: reserve-then-refund counting; a 16-way parallel burst runs exactly 5 password checks.
- **Throttle keys** hash the email (`sha256` hex), so 254-character emails fit `varchar(255)`; no schema change.
- **Proxy trust**: `TRUST_PROXY_HOPS` (0-5) or `TRUST_PROXY_CIDRS`; `TRUST_PROXY=true` stays as a development alias for 1 hop.
- **Area scope**: `scopedWhere()`, `toBigIntId()` (404 instead of 500 for malformed / out-of-range ids), per-call architecture test.
- **Strict test** that Better Auth's native routes answer exactly 404 (GET `/api/auth/ok`, `/api/auth/get-session`, POST
  `/api/auth/sign-in/email` with a valid CSRF cookie + header).
- Info items: reset `token` max 128, password limit counted in bytes (72), pagination links from `BETTER_AUTH_URL`, the reset flow
  rejects inactive accounts.

Deviations from Laravel (intentional, security): passwords longer than 72 bytes are refused (Laravel's `max:255` would silently
truncate in bcrypt); pagination `path` / links use the configured public URL instead of the request host; `token` max 128.

Not done, documented only: CSRF token session binding (the double-submit token is signed but not tied to the session id),
`must_change_password` enforcement on every route (it is only reported to the SPA, as in Laravel), image digest pinning in the
Dockerfile / compose, an absolute (non-sliding) session lifetime, and the L3 lockout design (an attacker who knows the email can
lock the account for 15 minutes; this is Laravel's behaviour and the known-device cookie is the mitigation).

## Done in M3 (attachments + private storage)

| Laravel                                                                                     | Nest                                                                                             |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `AttachmentController` index / store / update / destroy, `file` (web group, session cookie) | `AttachmentsController` + `AttachmentsService` (`src/attachments/`)                              |
| `config('safety360.attachables')`                                                           | `AttachableRegistry` (equipment, workers, trainings today; later milestones register theirs)     |
| `AttachmentService::store` (finfo, caps under lock, folder layout, `cleanName`)             | `AttachmentsService.store` + `sniff.ts` (magic bytes) + `AttachmentUploadInterceptor` (Multer)   |
| `Storage::disk('local')` (`storage/app/private`)                                            | `StorageService` (`STORAGE_ROOT`, same relative layout)                                          |
| `Attachment::forceDeleted` + `MasterDataService::forceDelete` attachment cleanup            | `AttachmentsService.purgeFor`, called by `MasterService.forceDestroy` (rows + files)             |
| `Gate manage-attachments`, `throttle:create`, `throttle:300,1` on the file route            | gate `manage-attachments` in `PermissionsGuard`, limiters `create` (30/min) and `file` (300/min) |

Laravel case -> Nest test (`test/attachments.e2e-spec.ts`, 28 tests):

| Laravel test case                                                                    | Nest test                                                                                                                                                                       |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AttachmentTest `permanent_equipment_deletion_removes_active_and_deleted_photo_files` | "permanent parent deletion purges attachment rows AND files"; + workers / trainings variant                                                                                     |
| `referenced_equipment_keeps_its_photos_when_permanent_deletion_is_blocked`           | "a referenced parent keeps its attachments and files when the permanent delete is blocked (409)"                                                                                |
| `equipment_photo_upload_list_view_edit_delete`                                       | "equipment photo: upload, list, stream, edit, delete (soft) ..." (headers, photos_count, newest first)                                                                          |
| `file_rules`                                                                         | "file rules: sizes, types, unknown parent type, missing / deleted parent"                                                                                                       |
| `global_records_use_the_global_folder`                                               | "global parents use the global folder, area parents their area code"                                                                                                            |
| `viewer_reads_in_own_area_only_and_never_writes`                                     | "viewer: reads own area only ..., never writes (403), even before validation"                                                                                                   |
| `file_needs_a_session_and_the_parents_area`                                          | "file route: session needed, parent area re-checked on every request, deactivated account 401"                                                                                  |
| `guest_cannot_open_a_file`                                                           | "guest gets JSON 401 on every attachment route and nothing is written"                                                                                                          |
| `stored_name_takes_the_extension_of_the_detected_type`                               | same name                                                                                                                                                                       |
| `non_string_attachable_type_is_a_validation_error`                                   | "a non-string / unknown attachable_type is a 422, not a 500 (I8)"                                                                                                               |
| AttachmentLimitsTest (5 cases)                                                       | "limits endpoint ...", "capped separately per record", "deleted attachments do not count; above the cap", "size boundaries", config-follow case is not applicable (constants)   |
| Phase14cSecurityTest L1 (html payload refused, tampered row mime / extension)        | "content is sniffed ...", "a tampered stored path / extension / disk is never streamed"                                                                                         |
| Phase14cSecurityTest L2 (viewer / deleted parent)                                    | "file rules" (deleted parent), "viewer ..." ; owner reads attachments of a deleted parent (`file rules`)                                                                        |
| Security rounds 2 / 3 upload parts (extension spoofing, polyglot, CORP / nosniff)    | "mime / name mismatch", "polyglot ...", "path traversal in the client file name ..."                                                                                            |
| (new in Nest)                                                                        | parallel uploads vs cap, CSRF 419 writes nothing, request ceilings, registry, StorageService round trip, temp sweep, `create` throttle 429, unregistered parent types invisible |

Not ported / differences:

- **Throttle on `POST /attachments` is `create` (30/min per user and route), not `uploads` (10/min)**: that is what Laravel's route uses; the
  `uploads` limiter belongs to Tech Docs uploads (M10). Both buckets exist in `limiters.ts` (env `THROTTLE_CREATE_PER_MINUTE`, `THROTTLE_UPLOAD_PER_MINUTE`).
  If a stricter limit on attachments is wanted, add `@Limiter('uploads')` to `AttachmentsController.store` (one line).
- Parents wired in M8: `incidents`, `inspection-answers` (images only + inspection draft lock), `tbm-sessions`. Not wired yet: `ppe-observations`,
  `ppe-inspection-results` (+ PPE inspection lock), `ppe-issues`, `ppe-receipts`, `training-records` (area through the worker), `tech-activities`.
  `AttachableRegistry` has the hooks for them (`areaIdOf`, `canEdit`); the Laravel `mutate` locks come with those milestones. Their existing `attachments`
  rows are invisible (404) until the parent is registered. Laravel tests that upload to those parents move with their milestone.
- `equipment` detail / list `photos_count` was already done in M2 and is covered again here.
- Only the `local` disk is supported (Laravel config also names `s3`, unused); rows with another disk are 404.
- Image content is not re-validated beyond the magic bytes (finfo does the same); no EXIF stripping / resize / thumbnails (Laravel does none).
- The `Content-Disposition` filename is built by hand (ASCII fallback + RFC 5987), equivalent to Symfony's but not byte-identical for exotic names.
- Laravel returns `Cache-Control: no-store, private`; Nest sends `private, no-store` (same directives, different order).
- Not verified: behaviour with files > 20 MB on a slow link through Cloudflare / Caddy body limits (set `request_body max_size` >= 21 MB for `/api/v1/attachments`).

### M2 fix found by the M3 tests

- `findRecord(..., withTrashed)` wrapped the soft-delete marker inside `AND` together with the area scope, so deleted rows of the area-scoped masters
  (workers, equipment, contracts) were invisible to `show`, `restore` and `force` (404). The marker is now at the top level of the `where`. The attachment tests exercise
  restore / force of equipment and workers.

## Done in M4 (technical activity + analytics)

| Laravel                                                                                     | Nest                                                                                                    |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `TechActivityController` index / store / show / update / destroy / restore / force / stats  | `TechActivitiesController` + `TechActivitiesService` (`src/tech-activities/`)                           |
| `TechActivityRequest` (+ `prepareForValidation`, Phase 18 `notif`, Result)                  | `TechActivityRequests.validated` (`tech-activity.request.ts`)                                           |
| `TechActivityStatsService::summarize`                                                       | `summarize()` in `tech-activity-stats.ts` (pure)                                                        |
| `TechAnalyticsService` (report, cache, `invalidate`, dashboard range helpers)               | `TechAnalyticsService` + pure `summarizeHistory()`; `rangeSummaries` / `rangeTrend` ported early for M9 |
| `TechAnalyticsController` + `TechnicalAnalyticsRequest` (`throttle:heavy-read`)             | `TechReportsController.technical` + `TechReportsService.options`; limiter `heavy-read`                  |
| `PmiCoverageController`, `TagHistoryController`                                             | `TechReportsController` / `TechReportsService.pmiCoverage`, `tagHistory`                                |
| `WorkInspectionService::activityOptions / setActivityLink` (inspection link of an activity) | `TechActivitiesService.activityOptions / setActivityLink` (`GET                                         | PUT /tech-activities/:id/inspection`) |
| `Cache::forever` revision + `Cache::remember`                                               | `CacheService` on the Postgres `cache` table (`nest:` prefix)                                           |
| `TechActivity` attachables config, audit subject `tech-activities`                          | `AttachableRegistry` entry, `AUDIT_SUBJECTS['tech-activities']`, audit registry (decimal scale 1)       |

Laravel case -> Nest test:

| Laravel test case                                                                                                          | Nest test                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| TechActivityTest tag date bounds / history summary / PMI coverage                                                          | `tech-activities.e2e-spec.ts` "tag date bounds ..."; "PMI coverage validates ..."                                                         |
| removed permit payload, `mo_ptw` / `wo_number` prohibited, retired routes                                                  | "retired permit routes stay unavailable", "the removed permit payload is rejected ...", "text limits ..."                                 |
| retained crew join date, resigned technician may stay, Mark Done keeps inactive (K85)                                      | "a retained technician cannot move before their join date", "a resigned technician may stay ...", "Mark Done keeps ..."                   |
| create with number / work hours / plant-area default / year, update keeps number + history                                 | "owner creates an activity ...", "update keeps the number, syncs tags and crew ..."                                                       |
| validation rules                                                                                                           | "validation rules (required, steps, ranges, future dates, area of tags ...)"                                                              |
| Result field (Revision 02)                                                                                                 | "Result is optional, searchable and part of the history"                                                                                  |
| Notif tests (Phase 18: valid / invalid, sort, search, history, viewer scope)                                               | "Notif is optional, validated, sortable (empty last), searchable and audited"                                                             |
| filters / sorts / search / soft delete / restore / force / number never reused                                             | "filters, sorts and search; soft delete, restore and permanent delete ..."                                                                |
| area scoping, viewer read-only                                                                                             | "area scoping: a viewer sees only their areas ...", "IDOR on writes ..."                                                                  |
| stats endpoint                                                                                                             | "stats endpoint (period, ranges, year to date, areas)"                                                                                    |
| photos_count + equipment activity_count                                                                                    | "photos_count and equipment activity_count follow the activity ..."                                                                       |
| inspection link (+-7 days, area, status, deleted)                                                                          | "inspection link: area, date (+-7 days) and status scoped ...", "inspection endpoints need ..."                                           |
| TechActivitySeederTest golden Aug 2026 numbers                                                                             | `tech-analytics.e2e-spec.ts` "golden August 2026 Gas Analyzer numbers ..." (synthetic fixture)                                            |
| TechAnalyticsTest (shape, 16 months, cancelled, boundaries, multi tag, scope, validation, cache, revision bumps, throttle) | the other tests of `tech-analytics.e2e-spec.ts`                                                                                           |
| TechActivityStatsServiceTest / TechAnalyticsServiceTest                                                                    | `tech-activity-stats.spec.ts`                                                                                                             |
| TagTest                                                                                                                    | `equipment-tag.spec.ts`                                                                                                                   |
| (new in Nest)                                                                                                              | rollback leaves no row / number / revision bump, 25 parallel creates, CSRF 419, cache key leakage, cache service expiry, `heavy-read` 429 |

Not ported / differences:

- **`TechActivitySeeder`** (1,605 prototype rows) is not ported; the golden August 2026 numbers are asserted on a synthetic fixture with the same totals
  (111 tasks, PM 95 / CM 16, hours 162 / 30, work hours 442 / 90, priorities 2 / 27 / 63 / 19, YTD 4,094, trend point 95 / 16 / 192 / 532). The seeder-continuation
  cases (`ACT-2026-01076` next number ...) depend on that seeder and are not ported.
- **Excel / PDF exports** of activities and analytics, and the Notif column in the Excel export, come with M10 (`TechAnalyticsService.exportTable` already builds the rows).
- **Cache key** is a superset of Laravel's (adds the role's permissions and today in Asia/Jakarta) as requested; entries live 300 s, the revision is bumped after commit.
- **Search by notif** uses an id pre-lookup (BigInt cannot be `LIKE`d through Prisma) capped at 20,000 matches.
- `plant_missing` / `category_missing` match nothing (the columns are NOT NULL, Laravel's `whereNull` returns 0 rows too).
- `heavy-read` limiter is in memory per process (same as the other limiters).
- `rangeSummaries` / `rangeTrend` are ported now for the M9 dashboard and only covered through the shared summarize tests.

Unverified serialization (golden diff in M11): key order of the activity resource, `duration_hours` as a JSON number (Laravel `(float)`), audit log value `"2.0"`,
analytics `hours` / `work_hours` rounding (`round1`), percentages (half up with integer math, PHP `round` edge cases), `YYYY-MM-DD` dates.

## Done in M5 (training)

Endpoints and behaviour: see README "Training (M5)". Tests: `test/training-status.spec.ts` (unit) and `test/training.e2e-spec.ts` (36 e2e cases, golden numbers included).

| Laravel test                           | Nest test                                                                                                                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TrainingStatusServiceTest (5)          | training-status.spec.ts: validity boundaries, 30-day window, latest pass, codes, stats / totals, percent half-up                                                  |
| TrainingRequirementResolveTest (6)     | training-status.spec.ts: "Required trainings resolution" (7 cases)                                                                                                |
| TrainingRecordTest (7)                 | e2e "training records": expiry / validity, date rules per status, overdue edit, replace rule, delete / restore / force + certificates, filters, viewer scope, K83 |
| TrainingRequirementTest (7)            | e2e "training requirements": matrix, idempotent toggle, exceptions CRUD + dedupe, DB check, viewer scope, validation, parallel creation                           |
| TrainingReportTest                     | e2e "training pages": status matrix, compliance, by-training + status filter, worker summary, viewer scoping, attention                                           |
| TnaCatalogTest (API parts)             | e2e "TNA catalog": optional / unique code, group enum + meta, order / filter / search / sort, records by group and code, reference shape                          |
| TrainingRecordSeederTest               | e2e "reference case": 256 records (205 / 27 / 24), Gas 85/133, I&C 62/97, overall 147/230 = 63.9, later-year drop, viewer share                                   |
| Visibility parts of the security tests | viewer cases (IDOR for records, certificates, history, exceptions)                                                                                                |

Not ported: the seeders themselves (`TnaTrainingSeeder`, `TnaExceptionSeeder`, `TrainingRecordSeeder`: the database is copied from Laravel; the tests rebuild the same data in `test/helpers/training.ts` and `test/fixtures/tna-matrix.ts`), and the TNA matrix / report exports (M10).

Deviations: the brief's `?area` is `filter[area_id]` in Laravel (kept). Training routes keep Laravel's lack of idempotency / create throttle / heavy-read limiter.

Unverified serialization (golden diff in M11): JSON key order of `cells` objects keyed by integer ids (JS sorts numerically), percent as `50` vs PHP `50.0`, `meta.updated_at` microsecond format, the replaced record's `deletion_reason` audit row.

## Done in M6 (PPE)

Endpoints and behaviour: see README "PPE (M6)". Code: `src/ppe/`. Tests: `test/ppe-rates.spec.ts` (unit), `test/ppe-inspections.e2e-spec.ts`, `test/ppe-observations.e2e-spec.ts`, `test/ppe-stock.e2e-spec.ts`, `test/ppe-security.e2e-spec.ts`; helper `test/helpers/ppe.ts`. The route matrix in `test/permissions.e2e-spec.ts` now counts 110 viewer-403 write routes (20 new PPE writes) and the test client gained `patch()`.

| Laravel test                                                                 | Nest test                                                                                                                                                                          |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PpeInspectionTest::start_is_idempotent_and_snapshots_survive...              | inspections e2e "start snapshots the roster and criteria..." (+ "start validates the period, the date, the area and the matrix content")                                           |
| PpeInspectionTest::cell_validation_versions_scoped_ids_and_bulk_good...      | inspections e2e "cells validate, version-lock, are scoped to their inspection and all-good only fills blanks"                                                                      |
| PpeInspectionTest::completion_and_reopen_guard_cells_notes_and_private_...   | inspections e2e "complete and reopen guard the cells, the notes and the cell photos" (also upload / caption edit on a Completed inspection = 422)                                  |
| PpeInspectionTest::complete_names_the_cells_without_result_or_note...        | inspections e2e "complete names the cells without a result or a note; a cell saves without a note" (incl. "; and N more")                                                          |
| PpeInspectionTest::monthly_fixture_search_exports_and_compare...             | inspections e2e "results search groups by worker and PPE type, filters and compares with the previous month" (search, filters, options, compare; fixture + exports not ported)     |
| PpeInspectionTest::viewer_and_area_scope_cover_lists_matrix_search_...       | inspections e2e "a viewer is limited to their areas ..." (lists, matrix, search, options, cell write, photo file, history) + deleted inspection + parallel Complete (204 / 409)    |
| PpeObservationTest::derives_compliance_records_independent_safety_flag...    | observations e2e "derives compliance, records the safety flag independently and audits item edits"                                                                                 |
| PpeObservationTest::validates_worker_date_required_items_and_unsafe_...      | observations e2e "validates the worker, the date, the required items and the unsafe description" (+ area fixed, plant-area snapshot, 404s)                                         |
| PpeObservationTest::prototype_seed_and_monthly_rates_weight_each_observation | observations e2e "weights each observation equally ..." (37 / 35 / 1 = 94.6 / 2.7, worker 83.3 / 16.7 built in the test; monthlyTrend / rangeRates); the 126-row seeder not ported |
| PpeObservationTest::viewer_area_scope_covers_lists_stats_exports_and_...     | observations e2e "limits a viewer to their areas ..." (exports not ported)                                                                                                         |
| Phase14cRestoreTest::ppe_observation_restore_force_delete_and_rates          | observations e2e "soft delete, restore and permanent delete ..." (+ photo file removed, history events)                                                                            |
| PpeObservationRatesTest (2), PpeStockServiceTest (1)                         | `ppe-rates.spec.ts` (+ PHP round() half-away-from-zero and LIKE escaping)                                                                                                          |
| PpeInventoryTest::in_ignores_removed_metadata_in_records_and_ledger          | stock e2e "In ignores removed metadata ..."                                                                                                                                        |
| PpeInventoryTest::every_item_and_size_matches_the_prototype_backup_fixture   | stock e2e "stock cards come from receipts and issues in one aggregate ..." (rebuilt with built data; the 65-receipt / 210-issue backup fixture not ported)                         |
| PpeInventoryTest::receipt_crud_recalculates_balance...                       | stock e2e "receipt CRUD recalculates the balance and preserves history and files"                                                                                                  |
| PpeInventoryTest::receipt_validation_and_historical_sizes_remain_visible     | stock e2e "receipt validation, the receiver snapshot and historical sizes that remain visible"                                                                                     |
| PpeInventoryTest::viewers_are_read_only_and_cannot_widen_their_area...       | stock e2e "viewers are read-only and cannot widen their area ..."                                                                                                                  |
| PpeInventoryTest::ledger_filters_pagination_stock_status_and_resignation     | stock e2e "the ledger filters, pages, shows Out after resignation and the deleted receipts"                                                                                        |
| PpeInventoryTest::empty_sizes_and_negative_balances...                       | stock e2e "empty sizes and negative balances keep their own stock card"                                                                                                            |
| PpeDistributionTest::issue_is_final_and_only_reason_and_note_can_change      | stock e2e "an issue is final and only reason and note can change" (the Eloquent `updating` model hook has no Prisma equivalent: see deviations)                                    |
| PpeDistributionTest::over_balance_requires_a_reason_and_context...           | stock e2e "an Out above the balance needs a reason; the context shows ..." (+ "an Out validates worker, area, item, size, date and quantity")                                      |
| PpeDistributionTest::archive_preserves_stock_and_blocks_...                  | stock e2e "an archived worker keeps the stock but blocks notes, new Outs, applicability and attachment writes"                                                                     |
| PpeDistributionTest::applicability_has_a_reason_and_toggles...               | stock e2e "applicability has a reason and toggles without touching the issue history"                                                                                              |
| PpeDistributionTest::full_card_has_unlimited_history_no_lifetime...          | stock e2e "the full card has unlimited history, no lifetime and scoped counts" (+ distribution status filters)                                                                     |
| PpeDistributionTest::viewer_scope_validation_and_exports                     | stock e2e "a viewer sees only their areas and cannot write ..." (exports not ported)                                                                                               |
| PpeDistributionTest::two_parallel_workers_cannot_both_issue_above_...        | stock e2e "two parallel Outs cannot both issue above the shared balance ..." (two parallel HTTP requests: 8 + 8 of 10 = one 201, one 422 `excess_reason`; + a mixed parallel case) |
| Phase14cSecurityTest (heavy-read, create limiter)                            | security e2e "heavy reads and creates have their own stricter limits"                                                                                                              |
| Phase14cSecurityTest (Out replay, uuid, scope, rejected not stored, In)      | security e2e (5 cases) incl. a viewer with a key                                                                                                                                   |
| Phase14cSecurityTest::identical_ppe_out_within_30_seconds...                 | stock e2e "an identical Out within 30 seconds needs a confirmation"                                                                                                                |
| ViewerAccessTest (`ppe-issues/context`)                                      | stock e2e viewer cases + the 403 / 401 route matrix                                                                                                                                |
| EquipmentPpeTest                                                             | already ported in M2 (`test/master-data.e2e-spec.ts`: equipment, ppe-check-types, ppe-items, criteria CRUD); nothing new in M6                                                     |

Not ported: the exports (`/exports/ppe-*`, M10), the seeders and fixture-based cases (`PpeInspectionSeeder`, `PpeObservationSeeder`, `PpeInventorySeeder`, `PpeApplicabilitySeeder`, `RelatedEquipmentPpeSeederTest`: the database is copied from Laravel; the tests build equivalent data), `ActivityLogTest` seed-size counts.

### M6 deviations and open items

- **"Never negative" does not hold, by Laravel's design**: an Out above the balance is allowed with a written `excess_reason`, and a receipt can be edited / deleted below the issued total. Both are copied as is (Laravel tests assert balances of -1 and -9). `PpeStockService.write` keeps the advisory lock so the check itself cannot be raced.
- **No model-level "issue is final" hook**: Laravel throws from the Eloquent `updating` / `deleting` / `restoring` events. Prisma extensions have no per-model hooks here, so the rule lives in `PpeIssuesService` (it only ever calls `modify` with `reason` / `note`; DELETE answers 422; there is no restore route). A future code path that edits issue rows directly would not be stopped.
- The real PPE damage action-plan wording is still the open owner decision: Laravel's behaviour (Unfit / Needs follow-up needs a note at Complete only) is copied.
- Query-string keys count as "extra fields" in `PUT /ppe-issues/:id` (Laravel `$this->all()` merges query and body); only `reason` and `note` are accepted.
- `PATCH /ppe-inspections/:id/cells/:cellId`, `all-good` and `complete` take the inspection row lock (`SELECT ... FOR UPDATE` after the area check); attachment writes on cells take the same lock through the new registry hook `lockForWrite`; `canEdit` is now allowed to be async.
- The 409 body keeps `code` (`possible_duplicate`); other 409 bodies are still `{message}` only.
- Transactions that write stock use `timeout 30 s / maxWait 15 s` (Prisma's 5 s default is too short while waiting for the advisory lock); starting an inspection uses 60 s (up to 30,000 cells are bulk-inserted with `unnest`, no per-cell audit rows, as in Laravel).

### M6 unverified serialization (needs the golden-response diff of M11)

- Rates `compliance_pct` / `unsafe_pct`: PHP renders `100.0` / `0.0`, JS renders `100` / `0` (same JSON number value); `round()` half-away-from-zero is emulated with a 15-digit pre-rounding.
- `PUT|DELETE workers/:id/ppe-not-applicable/:itemId` returns the Eloquent model JSON: key set and order of a freshly created model (no `deleted_at`) vs a loaded one are reproduced from reading the code, not from a captured response.
- Stock rows: `item_deleted_at` is rendered as `YYYY-MM-DD HH:MM:SS` (raw PDO string in Laravel), ledger `date` as `YYYY-MM-DD`, `last_received` as the raw `MAX(date)` text; column order of the raw rows follows the Laravel select lists.
- The exact text of the `filter.month_to` after_or_equal message (`filter.month to` / `filter.month from`), and `meta`-only pagination of the inspection lists (no `links`) are taken from the controller code.
- Activity-log text for the item replacement of an observation: `old` / `new` are the item labels joined by `, ` (the generic list formatting), `Chinstrap (not worn correctly)` for a not-worn item.

### Security self-review (M6)

- Authorization: every route carries `@RequirePermission('ppe.*')` (checked by the route matrix: viewer 403 on 20 write routes before validation / 404; guest 401 everywhere). A viewer holds `ppe.view` only.
- IDOR / area scope: every read and write resolves the record through `AreaAccessService` (`visibleTo` / `scopedWhere`); raw SQL (stock, ledger, results, observation stats) takes the visible area ids from the same service and is covered by the area-scope architecture test (the few row locks carry an `@area-scope-exempt` reason and re-read through the scope). Out-of-area ids answer 404 (writes by a viewer without the area: 403). History (`ppe-inspection-results`, `ppe-not-applicable`) follows its inspection / worker area.
- Stock race: all receipt / issue writes serialise on `pg_advisory_xact_lock(360100)` (transaction level, PgBouncer safe) and lock the worker and item rows; tested with parallel HTTP requests.
- Input: every body and filter is validated with Laravel-shaped rules; filters outside the validated list are dropped; LIKE terms are escaped; no SQL is built from input (identifiers in raw fragments are constants).
- To review by security-reviewer: `lockForWrite` hook in `attachments.service.ts` (attachment writes on inspection cells), the 409 `code` passthrough in `all-exceptions.filter.ts`, and the raw `unnest` bulk insert in `ppe-inspection.service.ts`.

## Done in M7 (tools + shared equipment)

Endpoints and behaviour: see README "Tools and shared equipment (M7)". Code: `src/tools/`, `src/shared-equipment/`. Tests: `test/tools-catalog.e2e-spec.ts`, `test/tools-stock.e2e-spec.ts`, `test/tools-inspections.e2e-spec.ts`, `test/shared-equipment.e2e-spec.ts`; helper `test/helpers/tools.ts`. The route matrix in `test/permissions.e2e-spec.ts` now counts 152 viewer-403 write routes (42 new). The area-scope architecture test needed `@area-scope-exempt` reasons on the raw SQL of the shared equipment services and two worker lookups.

### Laravel case to Nest test

| Laravel test                                              | Nest test (file: test name)                                                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| ToolCatalogTest categories / delete guard / trash         | tools-catalog: categories CRUD, delete guard, restore, force                                                          |
| ToolCatalogTest tool CRUD, filters, viewer, guests        | tools-catalog: tools create / validation, list filters, viewer reads and cannot write (guest 401 in permissions spec) |
| ToolCatalogTest templates                                 | tools-catalog: templates replace all items, viewer                                                                    |
| ToolCatalogTest audit / meta                              | tools-catalog: audit history (meta enums are not a separate route in Nest)                                            |
| ToolCatalogTest exports                                   | ported in M10b (report-page cases in `test/exports.e2e-spec.ts`)                                                      |
| ToolStockTest doc_ref gone / receipts CRUD                | tools-stock: records an In...; validates an In...                                                                     |
| ToolStockTest Out rules, negative guard, duplicate, final | tools-stock: an Out: balance warning...; two parallel Outs; idempotent Out                                            |
| ToolStockTest context, ledger, distribution, card         | tools-stock: stock card + ledger; context; distribution and tool card                                                 |
| ToolStockTest viewer scoped                               | tools-stock: area scope                                                                                               |
| ToolStockTest exports                                     | ported in M10b (report-page cases in `test/exports.e2e-spec.ts`)                                                      |
| ToolInspectionTest start / templates / swap / viewer swap | tools-inspections: start is idempotent...; a template is swapped only on an untouched draft                           |
| ToolInspectionTest header, rows, mark all                 | tools-inspections: header and row rules...                                                                            |
| ToolInspectionTest submit, lock, reopen                   | tools-inspections: submit names everything...; parallel double submit                                                 |
| ToolInspectionTest board / history / viewer / audit       | tools-inspections: board + history; viewer; audit                                                                     |
| ToolInspectionTest exports                                | ported in M10b (report-page cases in `test/exports.e2e-spec.ts`)                                                      |
| SharedEquipmentCategoryTest (9 of 11)                     | shared-equipment: categories (two tests), units with an Active category, inactive category in checks and submit       |
| SharedEquipmentTest (11 of 14)                            | shared-equipment: units, area scope, monthly view / upsert / clear, check validation, area move, audit                |
| SharedEquipmentSubmissionTest (18 of 24)                  | shared-equipment: submit, validation, reopen, history, area move guards, parallel submit                              |
| exports, migration backfill, demo seeders                 | not ported                                                                                                            |

### M7 deviations and open items

- **No attachables**: the task asked for new AttachableRegistry parents, but Laravel's attachable config has none for tools or shared equipment, so none were added (parity over the instruction).
- `filter[trashed]` on tools and tool receipts is not owner-gated (as in Laravel); on categories and shared equipment units it is owner-only.
- Shared equipment: an unreachable `area_id` on a write is a 422 on `area_id` (Laravel), not a 403 or 404; the category must be Active (`category_id`), which can appear next to other errors.
- Ordering that SQL does in Laravel (board by area then name, history) is reproduced in JS or SQL; collation differences for non-ASCII names are not verified.
- A tool "issue is final" rule lives in the service (same limitation as PPE issues).
- Start / submit / reopen / mark-all answer 200 (they are idempotent), `PUT checks` 201 on create and 200 on replace, as in Laravel.

### M7 unverified serialization (needs the golden-response diff of M11)

- Key order of the stock cards, ledger rows, distribution rows and the tool-card items follows the Laravel select lists / resources read from code, not a captured response.
- `received_at`-style timestamps and `date` columns: dates are `YYYY-MM-DD`, timestamps whole-second ISO; the raw PDO strings of Laravel's raw queries are assumed to match.
- Wording of composed submit messages (`pending_rows`, `pending_units`, the combined 422 message) is copied from the Laravel source.

### Security self-review (M7)

- Authorization: every route has `@RequirePermission('tools.*' | 'shared_equipment.*')`; the route matrix checks viewer 403 before validation / 404 and guest 401.
- IDOR / area scope: tools data is scoped through the worker or area; out-of-area ids are 404; raw SQL carries `@area-scope-exempt` reasons that point at the scoped input. Tool catalog tables have no area (global, as in Laravel).
- Races: stock writes serialise on `pg_advisory_xact_lock(360200)`; submit / reopen / check writes lock the submission month row (and the area) first; tested with parallel requests (Out race, double submit).
- Input: Laravel-shaped validation everywhere; ids parsed with `NumericIdPipe` / `toBigIntId`; `period` route param restricted to `[0-9]{4}-[0-9]{2}`; no SQL built from input.
- For security-reviewer: the raw `FOR UPDATE` locks and `@area-scope-exempt` comments in `src/shared-equipment/*.service.ts` and `src/tools/tool-inspection.service.ts`, and the 422-not-403 area check on shared equipment writes.

## Done in M8 (inspections, incidents, statistics, TBM, social-hr, SAP)

Endpoints and behaviour: see README "Inspections, incidents, statistics, TBM, Social & HR (M8)". Code: `src/inspections/`, `src/incidents/`, `src/tbm/`, `src/social-hr/`. Tests: `test/inspections.e2e-spec.ts`, `test/incidents.e2e-spec.ts`, `test/safety-rates.spec.ts`, `test/tbm.e2e-spec.ts`, `test/social-hr.e2e-spec.ts`; helpers `test/helpers/people.ts` (workers, positions, contracts, incident types) and the `seedTemplate` / `seedInspection` helpers in `test/helpers/tech.ts`. The route matrix in `test/permissions.e2e-spec.ts` now counts 181 viewer-403 write routes (29 new). The Laravel demo seeders (August 2026 fixtures) are not ported: the tests rebuild equivalent data and assert the reference numbers (FR = SR = 0, manpower 7 of 9, plan 1 / 8 / 0 = 78 %, YTD 6,810.5 h, 9 TBM sessions).

### Case-to-test mapping

| Laravel test                              | Nest test (file: case)                                                                                                                                                                                                              |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChecklistTemplateTest, WorkInspectionTest | `inspections.e2e-spec.ts` (13 cases: template draft / publish / version / scope, start, submit, acknowledge, versions, stats, delete / restore / force, photos, idempotency)                                                        |
| IncidentStatisticsTest (10 cases)         | `incidents.e2e-spec.ts` (other-type + investigation, August snapshot + hours cap, combined / viewer, range, single date, YTD, three-month charts, missing hours, 36-month cap, reference) + `safety-rates.spec.ts` (SafetyRateTest) |
| Phase14cRestoreTest (incident part)       | `incidents.e2e-spec.ts`: list / filters / viewer scope, soft delete, restore, force delete with the 409 rule, photos                                                                                                                |
| TbmSessionTest                            | `tbm.e2e-spec.ts` (create + messages, repeat check + `confirm_repeat`, unchanged edit + attendee sync, parallel saves, list / summary / filters, options, recap with 9 sessions, delete / restore / force, idempotency)             |
| SocialHrTest (17 cases)                   | `social-hr.e2e-spec.ts` (12 cases; the 3 export cases and the demo-seeder / migration case are not ported)                                                                                                                          |

### M8 deviations and open items

- **Audit of `incidents.time`**: Laravel logs `HH:MM` on create and a spurious `09:30:00` -> `09:30` change on every update. Nest logs `HH:MM:SS` (new `times` audit option) and never logs an unchanged time.
- `abort(403)` in Laravel has an empty message; Nest answers `This action is unauthorized.` like every other 403.
- `filter[trashed]` on TBM and incidents is owner only (a viewer's value is ignored); Laravel behaves the same through `TrashedView`.
- `GET /tbm-sessions/repeat-check` and `/recap` are unwrapped (no `data`), as in Laravel; `options` is wrapped.
- Blank strings become `null` before validation (Laravel `ConvertEmptyStringsToNull`), so a blank TBM topic answers `The topic field is required.`; the `Enter the topic.` regex message is unreachable, as in Laravel.
- `confirm_repeat` accepts `true|false|1|0|"1"|"0"` only (Laravel `boolean`).
- Incident `incident_workers` is a non-audited pivot: worker changes are written to the history by hand (`logUpdated`), as Laravel's `activity()` call does.
- Exports (Excel / PDF of these modules) are M10. Dashboard helpers (`awaitingAcknowledgement`, `areasWithoutInspectionOn`, `rangeIncidentTypes`, `areasWithoutHours`) were ported in M9.

### M8 unverified (needs the golden-response diff of M11)

- Key order and number formatting of the statistics `selected` / `months` / `charts` payload follow the Laravel source, not a captured response (`man_hours` entry is a string `"1225.00"` on PUT, a number on GET).
- Collation of `ORDER BY name` for worker lists (attendees, options, incident workers) assumes the same database collation as Laravel.
- The recap percent uses `Math.round` (half up for positives), equal to PHP `round()` for the values that occur.
- A quirk kept on purpose: the `time` of an incident is returned as `HH:MM`.

### Security self-review (M8)

- Authorization: every route has `@RequirePermission` (`inspection.*`, `incident.*`, `tbm.*`, `social.*`); the route matrix tests viewer 403 before validation / 404 and guest 401.
- IDOR / area scope: every read goes through `visibleTo` / `scopedWhere`, writes `authorize` the area (403), out-of-area ids are 404; `inspection-answers` attachments inherit the inspection's area. The architecture test (`area-scope.spec.ts`) passes; raw SQL carries `@area-scope-exempt` reasons that point at the scoped input.
- Races: template drafts and saves lock the area row; TBM saves take `pg_advisory_xact_lock(15, area_id)` (transaction level, PgBouncer safe); SAP and manpower plan saves lock the contract row; number allocation uses `NumberService` inside the transaction.
- Input: Laravel-shaped validation everywhere (422 body), ids through `NumericIdPipe` / `toBigIntId`, no SQL built from input (`Prisma.sql` / tagged templates only), `LIKE` input escaped, uploads on `inspection-answers` limited to JPEG / PNG / WebP by magic bytes.
- For security-reviewer: the `FOR UPDATE` raw locks and `@area-scope-exempt` comments in `src/inspections/*.service.ts`, `src/incidents/*.service.ts`, `src/tbm/tbm.service.ts`, `src/social-hr/social-hr.service.ts`; the `imagesOnly` check in `AttachmentsService.store`.

## Done in M9 (dashboard)

Code: `src/dashboard/` (controller, request, summary service, charts service, dates). Helpers added to existing services: `WorkInspectionsService.awaitingAcknowledgement / areasWithoutInspectionOn`, `SafetyStatisticsService.rangeIncidentTypes / areasWithoutHours`, `SharedEquipmentSubmissionsService.areasNotSubmitted`, `PpeStockService.exampleNames`, `ToolStockService.exampleNames`. Tests: `test/dashboard.e2e-spec.ts` (29 cases).

### Case-to-test mapping

| Laravel case                                                                                            | Nest test (`dashboard.e2e-spec.ts`)                                                                                                                           |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DashboardPermissionTest: seeded owner and viewer pass `can:dashboard.view`                              | permission: both pass; 401 without session, 403 without the permission (all three routes)                                                                     |
| DashboardPermissionTest: ProductionSeeder re-grants the permission                                      | not applicable: `PermissionsService.sync()` runs at boot and the test restores roles after each case (covered by the M1 permission tests)                     |
| test_august_gas_numbers_for_the_owner                                                                   | summary: August Gas numbers, fixed tile order (synthetic fixture, not the 1,605-row seeder; 111 / 95 / 16 and 63.9 are covered by the M4 and M5 golden tests) |
| test_each_tile_equals_its_own_module_endpoint                                                           | summary: each tile equals its own module endpoint (tasks, statistics, TBM, training, PPE, inspections, incidents)                                             |
| test_owner_all_areas_is_the_sum_of_the_areas                                                            | summary: owner all-areas is the sum of the areas                                                                                                              |
| test_a_gas_only_viewer_never_sees_ic                                                                    | summary: Gas-only viewer (equal to Gas, I&C filter 403 on all three routes, no I&C example leaks)                                                             |
| test_a_month_without_hours_is_not_entered_never_zero                                                    | summary: not entered, never zero                                                                                                                              |
| test_a_missing_previous_month_is_null_not_zero                                                          | summary: meta + previous (tasks previous null, tbm previous 1)                                                                                                |
| test_sections_without_the_module_permission_are_omitted                                                 | summary: omits a section the role may not view                                                                                                                |
| test_it_requires_a_session_and_validates_the_filters                                                    | summary: validation (area, order, future end, 367 / 366 days, one-sided range, format, impossible date, defaults) + permission 401                            |
| test_attention_rows_follow_the_rules                                                                    | needs attention: red first, <= 3 examples, count > 0                                                                                                          |
| test_monthly_reminders_show_only_in_the_last_seven_days                                                 | needs attention: reminders last 7 days, current month not range                                                                                               |
| test_ppe_inspection_reminder_is_for_the_last_fourteen_days                                              | needs attention: PPE inspection reminder 14 days                                                                                                              |
| test_todays_inspection_row_is_for_weekdays_only                                                         | needs attention: weekday + published template                                                                                                                 |
| test_the_cache_key_varies_per_user_area_and_period                                                      | cache: keys differ per user, area set, range, area filter; revision bump                                                                                      |
| test_daily_tiles_count_exactly_the_days...                                                              | summary: daily tiles exact per day, incidents per month touched                                                                                               |
| test_tasks_inspections_and_ppe_follow_the_days_of_the_range                                             | covered by the daily / equals-endpoint cases (PPE and inspections only through the empty-data path)                                                           |
| test_monthly_tiles_use_the_months_touched_and_say_so_in_basis                                           | summary: monthly basis (exact true / false)                                                                                                                   |
| test_the_default_range_is_the_month_so_far_and_links_say_when_they_are_approximate                      | summary: approximate links                                                                                                                                    |
| test_two_ranges_do_not_share_a_cache_entry / test_the_response_is_cached_for_a_short_time               | cache: two ranges; repeated request served from cache until revision change or 90 s expiry                                                                    |
| test_the_query_count_stays_small (65 / 12)                                                              | query count (summary owner + viewer <= 65; three charts <= 12)                                                                                                |
| DashboardChartsTest: technical boundaries, bucket thresholds, month clipping, split equals trend + tile | charts: boundaries and zero fill; bucket day / week / month; split equals trend and tile                                                                      |
| DashboardChartsTest: safety six types, equals monthly statistics, deleted not counted                   | charts: six types with boundaries and soft delete; equals the monthly statistics chart                                                                        |
| DashboardChartsTest: sections follow permissions, Gas viewer, validation, cache refresh                 | charts: only `meta` without permission; Gas viewer; validation; technical write refreshes through the analytics revision                                      |

### M9 deviations and open items

- The 63.9 % training figure, the 111-task August numbers and the 1,605-row seeders are not rebuilt in the dashboard spec (synthetic fixture); the equality tile = module endpoint is tested, and the module goldens live in the M4 / M5 specs.
- Tests that need a role without one permission delete the role's `role_has_permissions` row and reset the in-process permission cache (Laravel gave direct permissions to a user; Nest has none by design). `PermissionsService.sync()` restores them after each case.
- `PrismaService` now passes `log: [{ emit: 'event', level: 'query' }]` so tests can count queries; with no listener it costs nothing.
- `generated_at` is built as `YYYY-MM-DDTHH:mm:ss+07:00` (Carbon `toIso8601String()` in Asia/Jakarta).
- Examples of "PPE below / out of stock" and "tools below minimum" are ordered by the database (`ORDER BY name, size`), as in Laravel.
- Needs-attention "tool inspection not submitted" runs the whole tool-inspection board (about 8 queries) in the last 7 days of the month, like Laravel; the cap still holds (61 for a viewer in that week).

### M9 unverified (needs the golden-response diff of M11)

- Key order and exact numeric typing (e.g. `delta` rounding, `percent` floats) of the summary payload follow the Laravel source, not a captured response.
- `link.query` is an empty JSON object `{}` like PHP's `(object) []`; not diffed against a live response.
- Collation of the example ordering assumes the same database collation as Laravel.

### Security self-review (M9)

- Authorization: all three routes have `@RequirePermission('dashboard.view')` and the heavy-read limiter; each section is additionally gated by its module permission (read from the role, 60 s process cache) and left out, not 403.
- Area scope: every composed service scopes through `visibleTo` / `scopedWhere`; the dashboard's own area list is `visibleTo(user, 'id')`; `filter[area_id]` of an unreachable area is 403 before any data is read; examples never include another area (tested).
- Cache: the key holds the user id, the owner flag, the sorted area ids and the permission flags, read fresh per request; no request data is stored besides the keyed result. Cached JSON holds no secrets.
- Input: a strict validator (422), ids through `existsIn` + integer rules, ranges capped at 366 days, raw SQL only through tagged templates.
- For security-reviewer: `src/dashboard/dashboard.service.ts` (cache key and `build`), the `exampleNames` raw SQL in the two stock services, and `areasNotSubmitted`.

## Done in M10a

| Laravel                                                                 | Nest                                                                                                              | Notes                                                                                                                                                                            |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TechDocController` (`roots`, `browse`, `search`)                       | `GET /api/v1/tech-docs/roots`, `/browse`, `/search`                                                               | `techdoc.view`; search has the `heavy-read` limiter; `TechDocBrowseRequest` rules and messages                                                                                   |
| `TechDocFolderController`                                               | `POST /tech-docs/folders`, `PUT /folders/:id`, `POST /folders/:id/move`, `DELETE /folders/:id`                    | `techdoc.manage`; depth 5, case-insensitive unique names, cycle / depth check on move, subtree soft delete with one `deleted_at`                                                 |
| `TechDocFileController`                                                 | `GET /files/:id`, `POST /files` (`uploads` 10/min), `PUT /files/:id`, `POST /files/:id/move`, `DELETE /files/:id` | PDF only, 10 MB, `%PDF-` at offset 0                                                                                                                                             |
| `routes/web.php` stream routes                                          | `GET /api/v1/tech-docs/files/:id/download` and `/preview`                                                         | session cookie, `file` limiter (300/min), `Content-Type` constant, nosniff, `private, no-store`, CORP same-origin                                                                |
| `TechDocService`                                                        | `src/tech-docs/tech-docs.service.ts`                                                                              | recursive CTEs for chain / descendants / location, `FOR UPDATE` on every write                                                                                                   |
| `TechDocFile` / `TechDocFolder` (`Audited`, `Blameable`, `SoftDeletes`) | `audit-registry.ts` (`tech_doc_files` except `disk`, `path`, `sha256`; `tech_doc_folders`)                        | history events as Laravel                                                                                                                                                        |
| `config attachables`                                                    | `AttachableRegistry`                                                                                              | complete: 12 of 12 (incidents, inspection-answers, ppe x4, equipment, workers, trainings, training-records, tech-activities, tbm-sessions). Laravel has no `tools` parent either |

Test mapping: `TechDocTest` (31 cases) -> `test/tech-docs.e2e-spec.ts` (36 cases: the same ones plus path-traversal on a stored path, another disk, SQL-looking search text, parallel creates, the 413 ceiling) and `test/tech-docs-throttle.e2e-spec.ts` (the `uploads` limiter).

### M10a deviations and open items

- "Manager of Gas" (a viewer with `techdoc.manage` given directly) is a role of its own in the tests (`techdoc-manager`); Nest supports no per-user permissions (M1).
- No PHP `post_max_size` / `upload_max_filesize` exists: the 413 comes from the Content-Length ceiling (10 MB + 256 KB), the 422 "too large" from Multer's 10 MB cap. A multipart body whose file is too large reports only the file error (Laravel could add the missing `area_id` / `folder_id` errors too).
- The 413 is tested at the interceptor (a real client is reset while still sending the oversized body).
- Content check is the `%PDF-` signature (no libmagic `finfo`); a file that starts with `%PDF-` but is not a valid PDF is accepted, in Laravel as well.
- A folder delete locks the folder but not its descendants (as in Laravel); a parallel upload into a subfolder that is deleted a moment later survives in a deleted tree (invisible, 404 everywhere).
- `Tech Docs restore / force delete` do not exist in Laravel's API either; not added.
- Unverified: key order of the resources was copied from the Laravel resources, not diffed against live responses (M11 golden diff); `meta` / `links` of `search` carry only `page` in their URLs like Laravel (no `withQueryString`).

### Security self-review (M10a)

- Authorization: every route has `@RequirePermission` (`techdoc.view` / `techdoc.manage`); the route-permission enumeration test covers them. Area scope: every lookup is limited to the roots (GAS / IC) of the user's areas, so another area's id is 404 on all 17 paths tested.
- Upload: temp files outside any served path, random names, always removed; type from content only; size capped twice; the stored name is a UUID, the display name is cleaned and escaped in headers; `Content-Type` is a constant.
- Traversal: no user text reaches a path; `StorageService.resolvePath` also guards stored paths (tested with `../.env`).
- For security-reviewer: `src/tech-docs/tech-docs.service.ts` (`target`, `upload`, `deleteFolder` raw SQL), `tech-docs-upload.interceptor.ts`, `tech-docs.controller.ts` (`stream`), `common/http/content-disposition.ts`.

## Done in M10b

| Laravel                                                                           | Nest                                                                                                                | Notes                                                                                                               |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ExportController::show` (`GET exports/{entity}`, list entities and report pages) | `GET /api/v1/exports/:entity` (one handler per entity: `src/exports/exports.controller.ts` + `exports.registry.ts`) | permission of the entity screen, `exports` limiter 5/min per user, `format=xlsx\|pdf` (default xlsx), 422 otherwise |
| `ExportService` (lock, caps, file names, headers)                                 | `src/exports/exports.service.ts`, `export-lock.service.ts`                                                          | caps 20,000 / 1,000 and the Laravel messages, lock row in `cache_locks`, 429 while busy, Jakarta file names         |
| `ExportColumns` (columns, titles, `safe`)                                         | `builders/lists.ts`, `builders/reports.ts`, `export-cells.ts`                                                       | same columns and order; Notif after Issue; the two man-hours labels stay separate; formula quote as Laravel         |
| `maatwebsite/excel`                                                               | ExcelJS streaming writer (`xlsx-writer.ts`)                                                                         | see deviations                                                                                                      |
| `barryvdh/laravel-dompdf` view `exports.list-pdf`                                 | Puppeteer + `pdf-html.ts`, `pdf-renderer.service.ts`                                                                | needs Chromium (`CHROMIUM_PATH`)                                                                                    |
| `ExportService::readableFilters / areaLabel`                                      | `export-labels.service.ts`                                                                                          | same labels, area scoped                                                                                            |

Test mapping: `ExportTest` (9 cases) -> `test/exports.e2e-spec.ts` (the same cases plus the lock, every list entity, the report pages, a real PDF render when a browser is found) and `test/exports.spec.ts` (formula safety, escaping, xlsx writer); the `exports` limiter -> `test/exports-throttle.e2e-spec.ts`. The export cases of the module tests (ToolCatalog / ToolStock / ToolInspection, TNA, PPE) are covered by the report-page cases (headings, scope, validation), not case by case.

### M10b deviations and open items

- Throttle: the instruction said `heavy-read`; Laravel uses its own named limiter `exports` (5/min per user), so Nest has the same (`THROTTLE_EXPORT_PER_MINUTE`). `heavy-read` is untouched.
- The permission is a guard, so a user without the entity permission gets 403 before the `format` 422 (Laravel validated the format first).
- xlsx column widths use the headings and the first 200 rows. A cell is cut at 32,767 characters. A failure after the first byte can only cut the connection; failures before it are normal JSON errors.
- The lock is a `cache_locks` row (multi-process safe), released just before the response ends. Limiter counters are in memory like the other limiters.
- The safety statistics export needs the per-month chart type counts that Laravel's `typeCounts` gave: `SafetyStatisticsService.reportWithTypeCounts` was added (the screen payload is unchanged).
- The PDF engine is Chromium, so fonts, page breaks and widths differ from dompdf (the Laravel test asserted the DejaVu font in the bytes: not applicable). Not compared visually with Laravel PDFs.
- A PDF answers 503 "The PDF could not be created right now. Please try again, or export to Excel." when Chromium is missing or hangs.
- Unverified: the PDF look and the Chromium sandbox in the Docker (Alpine) image (the code ran with Microsoft Edge on Windows); the largest xlsx (20,000 rows) and parallel PDFs were not load tested (M11).

### Security self-review (M10b)

- Authorization: every export route has `@RequirePermission` (the screen permission) and the route-permission enumeration test covers them. Area scope comes from the page services (`scopedWhere` / `visibleTo`), so a filter cannot widen it; card / form / recap pages answer 404 or 403 for another area.
- Formula injection: `safeCell` on every xlsx cell and heading. PDF: HTML escaping of every value, CSP `default-src 'none'`, JavaScript disabled, all network requests aborted, `setContent` only (no URL from input), sandbox on unless `CHROMIUM_NO_SANDBOX=true`.
- Header injection: the file name is a constant slug + digits; no user text reaches a header. Caps, one export per user at a time, the `exports` limiter.
- For security-reviewer: `src/exports/pdf-renderer.service.ts`, `pdf-html.ts`, `exports.service.ts`, `export-lock.service.ts` (raw SQL, parameterised), `builders/reports.ts` (`ppe-card`, `tool-card`, `tbm-recap`, `local-hiring` scope checks).

## Still to port

| Milestone                                                                        | Endpoint families (Laravel controllers)                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Laravel tests to port                                                                                                                                                                    |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ~~M2 common infra + master data~~ (done, see below)                              | query parser (filter/sort/include), paginator, soft-delete extension, Blameable, activity log (`ActivityLogController`), `NumberService`, idempotency middleware, `MetaController`, `SettingsController`, 13 master slugs (generic controller: `MasterDataController`, `CategoryMasterController`, `PositionController`, `ContractController`, `InstrumentTypeController`, `IncidentTypeController`, `ActivityCategoryController`, ...), `workers/available`, `PpeCheckTypeController` criteria | MasterDataCrudTest, ActivityLogTest, BlameableTest, NumberServiceTest, SettingsAndMetaTest, StandaloneMasterSeederTest, PlantAreaLocationTest, Phase14cRestoreTest, Phase14cSecurityTest |
| ~~M3 attachments + storage~~ (done, see below)                                   | `AttachmentController` (+ `GET api/v1/attachments/{id}/file` with session cookie), limits 3 images + 2 files, magic-byte check                                                                                                                                                                                                                                                                                                                                                                  | AttachmentTest, AttachmentLimitsTest                                                                                                                                                     |
| ~~M4 technical activity~~ (done, see below)                                      | `TechActivityController` (+Result, Notif), `TechAnalyticsController`, `PmiCoverageController`, `TagHistoryController`, `EquipmentController`                                                                                                                                                                                                                                                                                                                                                    | TechActivityTest, TechAnalyticsTest, TechActivitySeederTest                                                                                                                              |
| ~~M5 training~~ (done, see below)                                                | `TrainingController`, `TrainingRecordController`, requirements, TNA catalog, training report                                                                                                                                                                                                                                                                                                                                                                                                    | TrainingRecordTest, TrainingRequirementTest, TnaCatalogTest, TrainingReportTest, TrainingRecordSeederTest                                                                                |
| ~~M6 PPE~~ (done, see below)                                                     | `Ppe*Controller` (items, categories, stock, receipts, issues, distribution, inspections, observations, check types)                                                                                                                                                                                                                                                                                                                                                                             | PpeInventoryTest, PpeDistributionTest, PpeInspectionTest, PpeObservationTest, EquipmentPpeTest, RelatedEquipmentPpeSeederTest                                                            |
| ~~M7 tools + shared equipment~~ (done, see above)                                | `Tool*Controller` (catalog, templates, stock, receipts, issues, inspections), `SharedEquipment*Controller` (+ categories, submissions)                                                                                                                                                                                                                                                                                                                                                          | ToolCatalogTest, ToolStockTest, ToolInspectionTest, ToolSeederTest, SharedEquipment*Test                                                                                                 |
| ~~M8 inspections, incidents, statistics, TBM, social-hr, SAP~~ (done, see above) | `ChecklistTemplateController`, work inspections, `IncidentController`, `SafetyStatisticsController`, `TbmSessionController`, `SocialHrController`, SAP entries                                                                                                                                                                                                                                                                                                                                  | WorkInspectionTest, ChecklistTemplateTest, IncidentStatisticsTest, TbmSessionTest, SocialHrTest, RelatedPeopleTest                                                                       |
| ~~M9 dashboard~~ (done, see above)                                               | `DashboardController` (summary + charts), revision cache, query-count caps                                                                                                                                                                                                                                                                                                                                                                                                                      | DashboardSummaryTest, DashboardChartsTest, DashboardPermissionTest                                                                                                                       |
| ~~M10 exports + Tech Docs~~ (done, M10a and M10b, see above)                     | `ExportController` (~23 entities, ExcelJS xlsx cap 20,000, Puppeteer PDF cap 1,000), `TechDocController`, `TechDocFolderController`, `TechDocFileController` (+ `GET api/v1/tech-docs/files/{id}/download\|preview`)                                                                                                                                                                                                                                                                            | ExportTest, TechDocTest                                                                                                                                                                  |
| M11 hardening (M11a golden diff and M11b review fixes + runbook + k6 script done)                                            | golden-response diff against Laravel, load test, security review, runbook, cut-over script (users copy, cache/session cleanup)                                                                                                                                                                                                                                                                                                                                                                  | all                                                                                                                                                                                      |

## Verified facts used by M0 (Laravel `UserResource` / `MeResource`)

`UserResource`: `id, name, email, role ('owner'|'viewer'), is_active, must_change_password, last_login_at, areas[{id, code, name}]`
(owner: every area, viewer: assigned areas; both ordered by `code`). `MeResource` adds `permissions: string[]` (sorted names).
`last_login_at` is a Carbon date: `YYYY-MM-DDTHH:mm:ss.000000Z` or null. List endpoints use Laravel's paginator through resources:
`{data, links:{first,last,prev,next}, meta:{current_page, from, last_page, per_page, to, total, ...}}` (asserted by
`MasterDataCrudTest`, `UserManagementTest`; `meta.links[]` and `meta.path` are framework defaults, not asserted by a test).

## M11a golden diff (Laravel oracle vs Nest, live responses)

Tooling: `scripts/golden/` (README there). Laravel (`phase-18-dashboard`, `php -S` on the built-in server) and Nest ran side by side on
**identical data**: a throwaway `safety360_golden_laravel` (migrated + `db:seed`: ProductionSeeder + DemoSeeder, plus a viewer, plus
`enrich.sql` for decimal values) cloned with `CREATE DATABASE ... TEMPLATE` into `safety360_golden_nest`. Both were dropped afterwards;
the Laravel dev database was never connected. Sign-in goes through the real flow of both (`GET /sanctum/csrf-cookie`, `POST /login`
with the `X-XSRF-TOKEN` header; owner, a one-area viewer and a guest). The comparison parses JSON with a parser that keeps key order and
number spelling, so `50` vs `50.0`, `"12.50"` vs `12.5`, key order, timestamp spelling, array lengths, status, content type and the
`Allow` header are all checked.

| Numbers                                                                 |                                                               |
| ----------------------------------------------------------------------- | ------------------------------------------------------------- |
| Requests compared (each sent to both servers)                           | 1,876                                                         |
| Distinct endpoint templates (incl. write routes probed with bad bodies) | 149                                                           |
| xlsx exports compared (sheet names, header row, row count, first row)   | 43 (38 answered 200 on both; 5 answered the same 422 on both) |
| Differences found by the first run                                      | 364 raw, 48 distinct shapes after host normalisation          |
| Fixed (regression tests in `test/golden-fixes.e2e-spec.ts`)             | 6                                                             |
| Left on purpose                                                         | 2 (plus 2 volatile fields ignored by name)                    |
| Open differences in the last run                                        | 2 requests, 5 shapes, all of the two "left on purpose" items  |

Covered: all 13 master slugs (list with 14 query variants each, detail, 404, non-numeric id), tech-activities (+ stats, inspection link),
training records / reports / requirements, PPE stock + ledger + distribution + inspections + observations, tools stock + ledger +
distribution + inspections + board, shared equipment, inspections, incidents (+ summary, options), safety statistics, TBM (summary,
recap, options, repeat-check), social-hr + options, dashboard summary + both chart endpoints over several date ranges and areas,
analytics, PMI coverage, Tech Docs roots / browse / search / file, activity log, attachments, users, settings, meta, error probes
(401, 403, 404, 405, 419, 422, malformed JSON, out-of-range id) and 43 xlsx exports. All GET responses carried the same key order,
the same number spelling (decimals included: `duration_hours` 1.5 / 12.5 / 3.0, man hours 1225.50) and the same timestamp format.
That resolves the "unverified serialization" bullets of M2, M6, M7, M8 and M9 for everything the data and probes reached.

**Fixed** (all affected the contract or Laravel-shaped errors):

1. A known path with the wrong method answered 404; Laravel answers **405** with an `Allow` header and
   `The POST method is not supported for route api/v1/me. Supported methods: GET, HEAD, PUT.` (also for a guest, because routing
   precedes authentication). Nest now derives the allowed methods from its router (`common/http/allowed-methods.ts`); non-numeric ids and
   unknown paths stay 404.
2. Unknown `include` on a resource without includes: Laravel says `There are no allowed includes.`, Nest said `Allowed include(s) are `.``.
3. `between` (and, by the same rule, `min` / `max`) of a field that also has `integer` / `numeric` said `... characters` for a non-numeric value
   (`filter.year=abc`); Laravel names the type by the rule set and omits "characters".
4. A malformed JSON body: Laravel reads it as no input (422 with the required-field errors), Nest answered 400 `Malformed request body.`
   A tolerant `express.json()` in front of Nest's parser now leaves an empty body for `entity.parse.failed` only.
5. `last_login_at` carried milliseconds (`...31.850000Z`); the column is `timestamp(0)` in Laravel (`...31.000000Z`). Whole seconds now.
6. The local-hiring and SAP-entries exports did not require `filter[period]` (Laravel `SocialHrFilters::read($request, true)`): the 422
   listed only `filter.contract_id`. Now both errors, `Choose a month.` included.

**Left on purpose**

- `GET /areas/99999999999999999999` (an id beyond bigint): Laravel answers **500** (integer overflow in the query), Nest answers 404 (the
  `[0-9]+` route intent; same choice as `toBigIntId`). A Laravel bug, not copied.
- `GET /tbm-sessions?area_id=1` (a flat `area_id`, not the documented `filter[area_id]`): the Laravel paginator adds `filter[area_id]=1` to
  `links` / `meta.links`; Nest keeps the query as sent. The SPA uses `filter[area_id]` and is unaffected.
- Ignored by name in `scripts/golden/ignore.ts`: `data.meta.generated_at` of the dashboard (wall clock, the two servers answer a second
  apart) and `last_login_at` (the two sign-ins happen a second apart; its spelling is asserted by the regression test).
- Link origin (`http://127.0.0.1:8013` vs `:8014`) is normalised away before comparing; `meta.links[].url` and `links.*` are otherwise equal.

**Not reached by this run (still unverified)**

- Data the seeders do not produce: no activity of a month with `duration_hours` fractions other than .0 / .5 (the check constraint allows
  only halves), no negative stock, no soft-deleted rows in most tables, no decimal incident lost days, no SAP rows on every level.
  Percent values like `50` vs `50.0` were compared where the data had them (rates, compliance, dashboard deltas): all equal.
- `GET` of ids that need a created record: `ppe-receipts/{id}`, `ppe-issues/{id}`, `tool-issues/{id}`, file download / preview bodies
  (binary), PDF output (Chromium vs dompdf look different by design, see M10b).
- Write responses (201 / 200 bodies of POST / PUT / DELETE): the run sends only invalid bodies (422) and wrong methods; valid writes would
  change the golden data and stay covered by the ported Laravel feature tests.
- Activity-log `description` / `properties` text after writes, `Retry-After` timing, and the rate limiter counts: Laravel's array cache is
  per request on `php -S`, so Laravel throttling was effectively off in this run.
- Collation of `ORDER BY name`: both ran on the same Postgres server and database template, so the question stays open for a cut-over to a
  different cluster (M11 runbook).

## M11b security review fixes, runbook, load script

Fixes from the security review (each has a regression test):

| Finding   | Change                                                                                                                                                                                  | Test                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| MEDIUM-1  | Idempotency claim `LOCK_SECONDS` 15 -> 120 (longer than the 60 s PPE inspection start and 30 s + 15 s stock transactions); `store()` only updates a row still `processing`.              | `platform.e2e-spec.ts` (claim >= 90 s, TTL 24 h)      |
| MEDIUM-2  | Dockerfile: no `prisma generate` in the runtime stage (build stage uses `--no-install`), `STORAGE_ROOT=/data/storage` created and owned by `node`, `VOLUME`; compose adds hardening.     | not tested: no Docker daemon                          |
| LOW-1     | Chromium launched with a minimal env (`PATH`, `HOME=/tmp`, `LANG`; Windows adds profile/temp folders); warning when `CHROMIUM_NO_SANDBOX=true` in production; seccomp option in the runbook. | `exports.spec.ts` (`chromiumEnv`)                     |
| LOW-2     | Idempotency fingerprint covers body + route params + query.                                                                                                                             | `platform.e2e-spec.ts`                                |
| LOW-3     | `IdempotencySweeper` deletes expired / abandoned `nest_idempotency_keys` rows every 10 min. Limit documented: crash between commit and store means a retry after the claim expires runs again. | `platform.e2e-spec.ts`                                |
| LOW-5     | `canEdit(row, db)` is asked again inside the write transaction (store after the parent `FOR UPDATE`, update, delete). Affects ppe-issues and inspection answers; ppe results also have `lockForWrite`. | `attachments.e2e-spec.ts`                             |
| LOW-6     | `assertIdent` / `assertOrderSql` guard the raw SQL identifiers in the master list ordering (and the attachment parent lock). Other raw identifiers come from code constants and were left. | exercised by the master tests                         |
| LOW-7     | Global `Cache-Control: no-store` on `/api/v1/*` and the root auth routes; file handlers keep `private, no-store`.                                                                       | `golden-fixes.e2e-spec.ts`                            |
| LOW-8     | Documented (advisory locks are global, pool small); `DB_POOL_MAX` env (default 10). Concurrency of stock routes not limited.                                                            | docs only                                             |
| LOW-9     | 5xx log lines of Prisma / pg errors keep class and code only (no quoted values, no stack).                                                                                              | `src/common/filters/log-line.spec.ts`                 |
| Review    | The JSON-tolerant middleware swallows only `entity.parse.failed`; verified. Found on the way: an oversized JSON body answered 400, now 413 `Payload Too Large.`                          | `golden-fixes.e2e-spec.ts`                            |

**Open decision (Faiz): LOW-4.** A viewer can see a soft-deleted master record (for example in a detail view reached by id). Not changed: it needs a
product decision on what viewers may see of deleted masters. Laravel's behaviour was not re-checked here.

Not verified in M11b: the Docker build and run, Caddy/Cloudflare settings, the seccomp profile, backup/restore commands, collation across
clusters, a Laravel vs Nest load comparison (k6 not installed; `scripts/k6/` is written but never ran), the cut-over itself (a human step).

## Roles M12: Super Admin, Admin, Viewer

Not a Laravel port: a product change asked for after the M0-M11 migration (Faiz, final decisions). Laravel stays the oracle for everything that
already existed; the golden diff of M11a is unchanged for owner and viewer.

### Decisions

| Topic            | Decision                                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roles            | `owner` (display: Super Admin, the stored name never changes), `admin` (SPV, new), `viewer` (as before). `GET /me` and the users resources return `role` as `owner`, `admin` or `viewer`.   |
| Super Admin      | Every area, all 55 permissions. **Several** may exist. Only role that manages accounts (create, edit, deactivate, delete, reset password for Super Admin, Admin, Viewer; set the areas).       |
| Admin            | 47 permissions: all module actions and `techdoc.view/manage`, no `user.*`, no `settings.create/update/delete`. Writes work data only in the areas assigned in `user_areas` (one or more).    |
| Master data      | An Admin writes only master data that belongs to an area: `contracts`, `workers`, `equipment`. Shared masters (areas, positions, plant areas, instrument types, activity categories, incident types, PPE categories / items / check types + criteria, trainings, tool catalog, tool templates, tool and shared-equipment categories, the position x training matrix) are Super Admin only. |
| Tech Docs        | An Admin manages folders and files in the root of the assigned areas (already how a non-owner with `techdoc.manage` behaved).                                                                |
| Viewer           | Unchanged.                                                                                                                                                                                    |
| Accounts         | Admin and Viewer need at least one area; a Super Admin needs none (and keeps no `user_areas` rows). Not yourself: no role change, no deactivation, no delete (422 with a message), other self edits and own password reset on `/users` are 403 (use My account). The last active Super Admin cannot be demoted, deactivated or deleted (422); the check locks all active Super Admin rows, so two Super Admins demoting each other cannot leave none. A changed role, changed areas or a deactivation ends that user's sessions (the role itself is read fresh on every request anyway). |

**[ASUMSI]** (my defaults, not asked): destructive and recovery actions stay Super Admin only even inside an Admin's own area: restore, force delete,
reopen of a completed / submitted record (PPE inspection, tool inspection, shared-equipment submission), `filter[trashed]` and every view of a
soft-deleted record (an Admin sees exactly what a Viewer sees; `MasterService.show` still lets a Viewer / Admin open a deleted master by id, the open decision LOW-4 above, unchanged), and
everything that was already gated for the owner only (`PUT /me`, the password-reset e-mail flow: an Admin, like a Viewer, has no reset flow; a Super Admin resets their password).
Soft delete (`DELETE`) of work data in the own area IS allowed for an Admin. `PUT /settings` (app-wide hours / TBM repeat days) is Super Admin only; an Admin can read it.
**[ASUMSI]** a Super Admin may reset the password of another Super Admin.

### What had to change in code (everything else was already area safe)

Every non-owner is resolved through `AreaAccessService` (assigned areas only), and the M2-M10 services were written with `scopedWhere` / `authorize` /
`findVisibleOrFail` on the write paths too (ported from Laravel, where a Viewer's area is the same concept), so an Admin inherits that. The audit of all write routes
found these gaps, all fixed:

| Finding                                                                                                                                                              | Fix                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `MasterService.create/update` never checked the body `area_id` (only the owner wrote before): an Admin could create a worker / contract / equipment in any area or move one.   | `assertAreaInScope`: 422 `area_id` unless the area is one of the Admin's. The record a validation rule compares with is now read through the scope too (no hint about another area's row). |
| Shared masters rode on the `master.*` permissions that an Admin needs for workers.                                                                                    | `@OwnerOnly()` gate on every write of a shared master (route table) plus `MasterService.assertMayWrite` (also covers the tools catalog that reuses the engine). |
| `restore` / `force` / `reopen` used the plain `*.delete` / `*.update` permission names.                                                                              | `@OwnerOnly()` on all 40 such routes; `MasterService.restore/forceDestroy` re-check.                       |
| Attachments of `trainings` (shared master, no area) would be writable with `master.update`.                                                                          | `Attachable.superAdminWriteOnly` (403 on write).                                                            |
| `PUT /training-requirements/position` (the matrix is shared by every area), `PUT /ppe-check-types/:id/criteria`, tool templates, categories.                         | `@OwnerOnly()`.                                                                                             |
| `auth_user.role` mapping in `roleNameOf` collapsed everything but `owner` to `viewer`.                                                                               | `admin` is its own value (the account without a role still shows as `viewer`).                              |

### Case-to-test mapping

| Rule                                                                                                                                           | Test                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Admin permission set, `admin` role rows, no owner bypass                                                                                       | `permissions.e2e-spec.ts` (catalogue and spatie tables)                                        |
| Every Admin-writable write route: works in the own area, refused (403 / 404 / 422) in another area, hash of every business table unchanged; body `area_id` move refused | `admin-matrix.e2e-spec.ts` (one test per route, route list read from the controllers)          |
| A new write route that is neither in the matrix nor Super Admin only fails the build                                                          | `admin-matrix.e2e-spec.ts` (route coverage)                                                    |
| Every Super Admin only / no-permission route answers an Admin 403 before validation and before the 404                                         | `admin-matrix.e2e-spec.ts`                                                                     |
| Cross-area references inside an own-area write (worker, equipment, inspection link, area) are refused                                          | `admin-matrix.e2e-spec.ts` (references to another area)                                        |
| Viewer stays 403 on every write                                                                                                                | `admin-matrix.e2e-spec.ts` + `permissions.e2e-spec.ts` (189 write routes, unchanged)          |
| Create / edit accounts of every role, area rules, `filter[role]`, `/me` of an Admin, Admin cannot use `/users`, sessions end, self rules, several Super Admins, concurrent demotion | `users.e2e-spec.ts` ("Roles: Super Admin, Admin, Viewer (M12)")                                |
| Architecture: no table with an `area_id` touched without the area helpers                                                                      | `test/architecture/area-scope.spec.ts` (each `@area-scope-exempt` re-read for an Admin below)  |

### `@area-scope-exempt` re-read for an Admin

The exemptions say either "the row came through the scope just above", "row lock only, re-read through the scope on the next line", "the caller passes ids it already
scoped" or "global master". None assumed "the writer is the owner": the writes were already scoped by user. Re-checked and unchanged: incidents, checklist templates, work
inspections, PPE (inspection, issues, observations, receipts, card), shared equipment, TBM, social-hr, tech activities, tools, training. Three places check `role === owner`
and read correctly for an Admin (it falls to the scoped branch): `inspections.module.ts` (attachable visibility), `training-scope.ts`, `safety-statistics.service.ts`.

### M12 deviations and open items

- **`filter[trashed]` is Super Admin only everywhere (review fix).** Master lists (this includes the tools catalog), technical activities, training records, the PPE and
  tool ledgers (receipts) now ignore `filter[trashed]=only|with` for anyone but the Super Admin, like incidents, inspections, PPE observations, TBM, shared equipment and
  the tool / shared-equipment categories already did. This applies to the **Viewer too**, which is a small deviation from Laravel (there a Viewer could pass the filter on
  those lists; the golden diff only covers the owner and a viewer without the filter, so it is unchanged). `MasterService.show` by id is untouched (LOW-4 stays an open decision).
- **Account management history (review fix).** Create, edit (name, email, role, areas, active: before -> after), password reset (the fact and the flag only, never a password
  or hash), deactivate (an edit of the active flag) and delete of an account write an `activity_log` row (subject `users`, causer = the acting Super Admin) in the same
  transaction as the change. Only a Super Admin can read it (`user.manage`). `PUT /users/:id` without a `role` no longer writes the role column (a custom role is kept).
- **Attachments fail closed.** A parent registered without `areaScoped` / `visibleWhere` can be written by the Super Admin only; a registry test lists every parent.
- **Better Auth plugin rights.** The `admin` role has no Better Auth admin-plugin rights and `adminRoles` stays `['owner']` (its HTTP handler is not mounted; a test pins both).
- **Not changed, decided to skip:** a database CHECK constraint on `auth_user.role` (the three values are enforced by the Users API; a custom role is kept on purpose, see the
  Tech Docs tests); the global `numbering` cache (no change: it holds counters, not data of one area); `PUT /me` for an Admin (403 today, like a Viewer). The last one is an
  **open product decision**: should an Admin be allowed to change their own name / email? Today only a Super Admin can (`PUT /me`); an Admin can change their own
  password (`PUT /me/password`, any account).
- **Rollback to Laravel does not know `admin`** (`docs/RUNBOOK.md` 6.2 step 6 and section 7): map Admins to `viewer` or `owner` first and drop the `admin` role row.
- `auth_user.role` has no database CHECK (an earlier draft had one; it broke the Tech Docs tests that give an account a role of its own). The three values are enforced by the Users API.
- The dashboard cache key already holds the owner flag, the user's sorted area ids and the permission flags, so an Admin never shares an entry with another role or area.
- An Admin's `GET /users`-like surfaces (activity-log of `auth_user`) need `user.view`, which an Admin lacks.
- A uid / number / tag that is globally unique (workers, contracts, equipment) answers "Already exists" to an Admin even when the other record is in an area they cannot see (Laravel behaves the same for a Viewer-visible uid: the unique rule is global).
- Not tested: the Admin flows through a browser (the React app has not been changed in this repo), Octane-style load, and a manual review of every service for a path the matrix does not reach (the matrix sends one valid body per route; invalid bodies, stale versions and idempotency replays of another user are covered by the older per-module tests, not re-run as an Admin).
