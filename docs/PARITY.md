# Parity map: what is ported, what is still to port

Source of truth for behaviour: the Laravel app in `../backend` (221 routes in `routes/api.php`, 8 in `routes/web.php`, 55
migrations, 40 services, 62 test files). Reports engine 17a/17b/17c is out of scope (dropped). Tests of each family are ported
from the Laravel test of the same name. After M2, M4/M5/M6/M7 are independent.

## Done in M0

| Laravel | Nest | Notes |
| --- | --- | --- |
| `GET /sanctum/csrf-cookie` | same | signed double-submit token, 204 |
| `POST /login` (`AuthController`, `LoginRequest`, `LoginThrottle`) | same | `{data: Me}`; 422/429 strings identical; device cookie |
| `POST /logout` | same | 204 |
| `GET /api/v1/me` (`MeController::show`) | same | `MeResource`; permissions from the spatie tables since M1 |
| `GET /up` | `GET /health` | terminus + DB check |
| `/docs/api` (Scramble) | `/docs/api` (Swagger) | |

## Done in M1

| Laravel | Nest | Notes |
| --- | --- | --- |
| `Permissions.php`, spatie tables, `can:` middleware | `permissions.ts`, `PermissionsService`, `@RequirePermission`, `PermissionsGuard` | 55 permissions; synced at boot; no owner bypass; 403 `{message:"This action is unauthorized."}` |
| `EnsureUserIsActive` | `EnsureUserIsActiveGuard` | 401 and every session of the account deleted |
| `UserController` (index, store, show, update, destroy) | `GET/POST /api/v1/users`, `GET/PUT/DELETE /api/v1/users/:id` | `user.manage`; filters `search`, `role`... as Laravel; viewer-only targets (an owner id is 404); soft delete |
| `UserController::resetPassword` | `POST /api/v1/users/:id/reset-password` | sessions of the viewer ended, must_change_password set |
| `MeController::update` / `updatePassword` | `PUT /api/v1/me` (owner only via gate `update-profile`), `PUT /api/v1/me/password` | 6/min shared limiter; `SignInEmailChanged` mail to the old address |
| `PasswordResetController` | `POST /forgot-password`, `POST /reset-password` | only the owner account; 6/min/IP; clears the login locks; Nodemailer |
| `AreaScoped::visibleTo`, gate `access-area`, `ModelNotFound` 404 | `AreaAccessService` + architecture test | helpers ready; the first scoped controllers arrive in M2+ |
| `LengthAwarePaginator`, spatie query builder | `paginator.ts`, `list-query.ts` | |
| unique index violation -> 422 | exception filter | |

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

## Still to port

| Milestone | Endpoint families (Laravel controllers) | Laravel tests to port |
| --- | --- | --- |
| M2 common infra + master data | query parser (filter/sort/include), paginator, soft-delete extension, Blameable, activity log (`ActivityLogController`), `NumberService`, idempotency middleware, `MetaController`, `SettingsController`, 13 master slugs (generic controller: `MasterDataController`, `CategoryMasterController`, `PositionController`, `ContractController`, `InstrumentTypeController`, `IncidentTypeController`, `ActivityCategoryController`, ...), `workers/available`, `PpeCheckTypeController` criteria | MasterDataCrudTest, ActivityLogTest, BlameableTest, NumberServiceTest, SettingsAndMetaTest, StandaloneMasterSeederTest, PlantAreaLocationTest, Phase14cRestoreTest, Phase14cSecurityTest |
| M3 attachments + storage | `AttachmentController` (+ `GET api/v1/attachments/{id}/file` with session cookie), limits 3 images + 2 files, magic-byte check | AttachmentTest, AttachmentLimitsTest |
| M4 technical activity | `TechActivityController` (+Result, Notif), `TechAnalyticsController`, `PmiCoverageController`, `TagHistoryController`, `EquipmentController` | TechActivityTest, TechAnalyticsTest, TechActivitySeederTest |
| M5 training | `TrainingController`, `TrainingRecordController`, requirements, TNA catalog, training report | TrainingRecordTest, TrainingRequirementTest, TnaCatalogTest, TrainingReportTest, TrainingRecordSeederTest |
| M6 PPE | `Ppe*Controller` (items, categories, stock, receipts, issues, distribution, inspections, observations, check types) | PpeInventoryTest, PpeDistributionTest, PpeInspectionTest, PpeObservationTest, EquipmentPpeTest, RelatedEquipmentPpeSeederTest |
| M7 tools + shared equipment | `Tool*Controller` (catalog, templates, stock, receipts, issues, inspections), `SharedEquipment*Controller` (+ categories, submissions) | ToolCatalogTest, ToolStockTest, ToolInspectionTest, ToolSeederTest, SharedEquipment*Test |
| M8 inspections, incidents, statistics, TBM, social-hr, SAP | `ChecklistTemplateController`, work inspections, `IncidentController`, `SafetyStatisticsController`, `TbmSessionController`, `SocialHrController`, SAP entries | WorkInspectionTest, ChecklistTemplateTest, IncidentStatisticsTest, TbmSessionTest, SocialHrTest, RelatedPeopleTest |
| M9 dashboard | `DashboardController` (summary + charts), revision cache, query-count caps | DashboardSummaryTest, DashboardChartsTest, DashboardPermissionTest |
| M10 exports + Tech Docs | `ExportController` (~23 entities, ExcelJS xlsx cap 20,000, Puppeteer PDF cap 1,000), `TechDocController`, `TechDocFolderController`, `TechDocFileController` (+ `GET api/v1/tech-docs/files/{id}/download\|preview`) | ExportTest, TechDocTest |
| M11 hardening | golden-response diff against Laravel, load test, security review, runbook, cut-over script (users copy, cache/session cleanup) | all |

## Verified facts used by M0 (Laravel `UserResource` / `MeResource`)

`UserResource`: `id, name, email, role ('owner'|'viewer'), is_active, must_change_password, last_login_at, areas[{id, code, name}]`
(owner: every area, viewer: assigned areas; both ordered by `code`). `MeResource` adds `permissions: string[]` (sorted names).
`last_login_at` is a Carbon date: `YYYY-MM-DDTHH:mm:ss.000000Z` or null. List endpoints use Laravel's paginator through resources:
`{data, links:{first,last,prev,next}, meta:{current_page, from, last_page, per_page, to, total, ...}}` (asserted by
`MasterDataCrudTest`, `UserManagementTest`; `meta.links[]` and `meta.path` are framework defaults, not asserted by a test).
