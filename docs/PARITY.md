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
| `GET /api/v1/me` (`MeController::show`) | same | `MeResource`; permissions from the role constant (not the spatie tables yet) |
| `GET /up` | `GET /health` | terminus + DB check |
| `/docs/api` (Scramble) | `/docs/api` (Swagger) | |

## Still to port

| Milestone | Endpoint families (Laravel controllers) | Laravel tests to port |
| --- | --- | --- |
| M1 users, roles, permissions, areas (14) | `PUT /me`, `PUT /me/password`, `/forgot-password`, `/reset-password`, `UserController` (CRUD, deactivate, reset password), `AreaController`, permissions guard (`@RequirePermission`), area scoping, device cookie clearing on reset, `SignInEmailChanged` mail, session idle/invalidations, spatie role/permission tables sync | AuthTest, SessionFlowTest, PasswordTest, UserManagementTest, ViewerAccessTest, AreaScopingTest, SecurityRound2/3Test |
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
