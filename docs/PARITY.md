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
  area scoping, no shared master infrastructure -> M8 with the inspections.
- `StandaloneMasterSeederTest`, `PlantAreaLocationTest`: seeding and the free-text location snapshot belong to the milestones that own
  those tables (inspections / incidents); the master seeders are not ported (the Nest database is copied from Laravel).
- `test_lookups_master_is_gone`: there is no Laravel route to be absent from; covered by the route-permission enumeration test.
- Hard-deleting a user that is referenced by blame columns: the FK is dropped in Nest (see below), so there is nothing to test.
- Attachment FILES of a force-deleted worker / training / equipment: only the `attachments` rows are removed in M2; deleting the files
  from the storage disk comes with the Storage layer in M3 (orphan files are harmless until then).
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

## Still to port

| Milestone                                                  | Endpoint families (Laravel controllers)                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Laravel tests to port                                                                                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ~~M2 common infra + master data~~ (done, see below)        | query parser (filter/sort/include), paginator, soft-delete extension, Blameable, activity log (`ActivityLogController`), `NumberService`, idempotency middleware, `MetaController`, `SettingsController`, 13 master slugs (generic controller: `MasterDataController`, `CategoryMasterController`, `PositionController`, `ContractController`, `InstrumentTypeController`, `IncidentTypeController`, `ActivityCategoryController`, ...), `workers/available`, `PpeCheckTypeController` criteria | MasterDataCrudTest, ActivityLogTest, BlameableTest, NumberServiceTest, SettingsAndMetaTest, StandaloneMasterSeederTest, PlantAreaLocationTest, Phase14cRestoreTest, Phase14cSecurityTest |
| M3 attachments + storage                                   | `AttachmentController` (+ `GET api/v1/attachments/{id}/file` with session cookie), limits 3 images + 2 files, magic-byte check                                                                                                                                                                                                                                                                                                                                                                  | AttachmentTest, AttachmentLimitsTest                                                                                                                                                     |
| M4 technical activity                                      | `TechActivityController` (+Result, Notif), `TechAnalyticsController`, `PmiCoverageController`, `TagHistoryController`, `EquipmentController`                                                                                                                                                                                                                                                                                                                                                    | TechActivityTest, TechAnalyticsTest, TechActivitySeederTest                                                                                                                              |
| M5 training                                                | `TrainingController`, `TrainingRecordController`, requirements, TNA catalog, training report                                                                                                                                                                                                                                                                                                                                                                                                    | TrainingRecordTest, TrainingRequirementTest, TnaCatalogTest, TrainingReportTest, TrainingRecordSeederTest                                                                                |
| M6 PPE                                                     | `Ppe*Controller` (items, categories, stock, receipts, issues, distribution, inspections, observations, check types)                                                                                                                                                                                                                                                                                                                                                                             | PpeInventoryTest, PpeDistributionTest, PpeInspectionTest, PpeObservationTest, EquipmentPpeTest, RelatedEquipmentPpeSeederTest                                                            |
| M7 tools + shared equipment                                | `Tool*Controller` (catalog, templates, stock, receipts, issues, inspections), `SharedEquipment*Controller` (+ categories, submissions)                                                                                                                                                                                                                                                                                                                                                          | ToolCatalogTest, ToolStockTest, ToolInspectionTest, ToolSeederTest, SharedEquipment*Test                                                                                                 |
| M8 inspections, incidents, statistics, TBM, social-hr, SAP | `ChecklistTemplateController`, work inspections, `IncidentController`, `SafetyStatisticsController`, `TbmSessionController`, `SocialHrController`, SAP entries                                                                                                                                                                                                                                                                                                                                  | WorkInspectionTest, ChecklistTemplateTest, IncidentStatisticsTest, TbmSessionTest, SocialHrTest, RelatedPeopleTest                                                                       |
| M9 dashboard                                               | `DashboardController` (summary + charts), revision cache, query-count caps                                                                                                                                                                                                                                                                                                                                                                                                                      | DashboardSummaryTest, DashboardChartsTest, DashboardPermissionTest                                                                                                                       |
| M10 exports + Tech Docs                                    | `ExportController` (~23 entities, ExcelJS xlsx cap 20,000, Puppeteer PDF cap 1,000), `TechDocController`, `TechDocFolderController`, `TechDocFileController` (+ `GET api/v1/tech-docs/files/{id}/download\|preview`)                                                                                                                                                                                                                                                                            | ExportTest, TechDocTest                                                                                                                                                                  |
| M11 hardening                                              | golden-response diff against Laravel, load test, security review, runbook, cut-over script (users copy, cache/session cleanup)                                                                                                                                                                                                                                                                                                                                                                  | all                                                                                                                                                                                      |

## Verified facts used by M0 (Laravel `UserResource` / `MeResource`)

`UserResource`: `id, name, email, role ('owner'|'viewer'), is_active, must_change_password, last_login_at, areas[{id, code, name}]`
(owner: every area, viewer: assigned areas; both ordered by `code`). `MeResource` adds `permissions: string[]` (sorted names).
`last_login_at` is a Carbon date: `YYYY-MM-DDTHH:mm:ss.000000Z` or null. List endpoints use Laravel's paginator through resources:
`{data, links:{first,last,prev,next}, meta:{current_page, from, last_page, per_page, to, total, ...}}` (asserted by
`MasterDataCrudTest`, `UserManagementTest`; `meta.links[]` and `meta.path` are framework defaults, not asserted by a test).
