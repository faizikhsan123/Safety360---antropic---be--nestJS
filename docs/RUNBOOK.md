# SAFETY360 API (NestJS): deploy and operations runbook

Audience: the person who deploys and operates the API. Everything marked **HUMAN** is done by a person, never by an automated
agent: the cut-over touches the production database and cannot be undone by a script alone.

What was and was not exercised when this runbook was written (M11b): the Node app, the SQL, the tests and the k6 script were
run on a developer machine (Windows, Node 24, PostgreSQL 18). The **Docker image, Caddy, Cloudflare, the seccomp profile and the
backup commands were not run** (no Docker daemon was available). Treat those sections as a reviewed checklist, test them on a
staging host first.

## 1. Prerequisites for a production deploy

1. Node 24.9 or newer (or the Docker image built from `Dockerfile`), PostgreSQL 15+ reachable from the API.
2. A reverse proxy that terminates TLS (Caddy) and, optionally, Cloudflare in front of it (section 2).
3. A **separate** database named `safety360_nest` for the Nest app (never the Laravel database).
4. Environment (the app refuses to start in production when a check fails; all problems are listed at once, no secret is printed):

| Variable                                             | Production value                                                                                                                                                  |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                           | `production` (also the default when unset)                                                                                                                        |
| `DATABASE_URL`                                       | `postgresql://<user>:<password>@<host>:5432/safety360_nest?schema=public` (a role with no superuser right)                                                        |
| `BETTER_AUTH_SECRET`                                 | random, 32 characters or more (`openssl rand -base64 48`); never `CHANGE_ME`; keep it in a secret store                                                           |
| `BETTER_AUTH_URL`, `FRONTEND_ORIGIN`, `FRONTEND_URL` | `https://...` (public API URL, the one allowed CORS origin, the URL put in reset mails)                                                                           |
| `TRUST_PROXY_HOPS`                                   | `2` for Cloudflare + Caddy, `1` for Caddy only. The API port must be reachable from the proxy only                                                                |
| `MAIL_MAILER`                                        | `smtp` (`log` is refused in production) with `MAIL_HOST`, `MAIL_PORT`, `MAIL_ENCRYPTION`, `MAIL_USERNAME`, `MAIL_PASSWORD`, `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME` |
| `STORAGE_ROOT`                                       | absolute path of the upload volume (the image uses `/data/storage`)                                                                                               |
| `CHROMIUM_PATH`                                      | `/usr/bin/chromium` in the image; without a browser every PDF export answers 503, xlsx keeps working                                                              |

Never commit `.env`; never print it in CI logs. The full list of variables is in section 11.

## 2. Reverse proxy

### Caddy

The API enforces its own limits, but Caddy must let the largest legal request through (otherwise the user sees the proxy's 413
instead of the API's JSON message):

- attachments: file 20 MB + form overhead, the API accepts up to 20 MB + 256 KB, so allow **at least 21 MB** on `POST /api/v1/attachments`;
- Tech Docs: file 10 MB + overhead (API ceiling 10 MB + 256 KB), so allow **at least 11 MB** on `POST /api/v1/tech-docs/files`;
- everything else is small JSON: keep a low default (1 MB).

```caddyfile
api.example.com {
    encode zstd gzip
    @attachments path /api/v1/attachments
    @techdocs    path /api/v1/tech-docs/files
    request_body @attachments { max_size 21MB }
    request_body @techdocs    { max_size 11MB }
    request_body              { max_size 1MB }
    reverse_proxy 127.0.0.1:8003 {
        # the API is 1 hop behind Caddy; Caddy appends the client address to X-Forwarded-For itself
        transport http { read_timeout 120s }   # exports (PDF) can take up to the 30 s render limit plus queueing
    }
}
```

(The `request_body` default block must come after the named matchers or be written with its own matcher; check with
`caddy validate` on the real host.)

### Cloudflare

- SSL/TLS mode **Full (strict)** with a valid certificate on Caddy (an origin certificate or Let's Encrypt). Never "Flexible": the
  API would see plain HTTP from Cloudflare and session cookies could leak on the first hop.
- Do not cache `/api/*` (the API sends `Cache-Control: no-store` on JSON, `private, no-store` on files). Disable "Always Online" and
  any HTML/JSON caching rule for the API host.
- Cloudflare's own limit (100 MB request on free plans) is above the 21 MB needed.
- Restrict the origin firewall so only Cloudflare ranges (or your proxy) reach Caddy, and only Caddy reaches port 8003. Otherwise a
  client can forge `X-Forwarded-For` and dodge the per-IP login throttle.

## 3. Chromium and the PDF export

- The Docker image installs Chromium (`apk add chromium font-noto ...`) and sets `CHROMIUM_PATH=/usr/bin/chromium`. On a bare host
  install Chromium or Chrome and set `CHROMIUM_PATH`.
- The renderer starts one headless Chromium on the first PDF, keeps it, runs at most `EXPORT_PDF_CONCURRENCY` (2) renders at once and
  stops any render at `EXPORT_PDF_TIMEOUT_MS` (30 s) with a 503. JavaScript is off, all network requests are blocked, the page
  carries a strict CSP.
- Chromium is started with a **minimal environment** (`PATH`, `HOME=/tmp`, `LANG`). `DATABASE_URL`, `BETTER_AUTH_SECRET` and the SMTP
  password are not inherited by the browser.
- Sandbox: by default Chromium keeps its own sandbox. A container without user namespaces (Docker's default seccomp profile blocks
  them) cannot start it; then set `CHROMIUM_NO_SANDBOX=true`. The API logs a warning at the first PDF in production when this is on.
  **If you run with `--no-sandbox` the container is the only barrier**, so apply every line of "Container hardening" below.
- Option to keep the sandbox: run with a seccomp profile that allows `clone`/`unshare` with `CLONE_NEWUSER` (the well-known
  "chrome.json" seccomp profile) and `--security-opt seccomp=chrome.json`, instead of `CHROMIUM_NO_SANDBOX=true`. Not tested here;
  test it on staging and verify a PDF export before relying on it.
- Fonts: `font-noto`, `font-noto-emoji`, `ttf-dejavu` are in the image; a PDF with Indonesian text needs no more.

## 4. Container hardening

`docker-compose.yml` (local use) and the `Dockerfile` already follow this; copy the same options into the production orchestrator:

```yaml
read_only: true # root filesystem is read-only
cap_drop: [ALL] # the API needs no Linux capability (port 8003 is above 1024)
security_opt:
  - no-new-privileges:true
tmpfs:
  - /tmp # Chromium profile (HOME=/tmp), multer is NOT here: uploads go to STORAGE_ROOT/.tmp
volumes:
  - storage:/data/storage # the only persistent writable path
user: node # the image already runs as the unprivileged `node` user
```

Notes:

- `STORAGE_ROOT=/data/storage` is created and owned by `node` in the image. A named volume inherits that ownership on first use; a
  **bind mount** must be `chown 1000:1000` (the `node` uid) on the host or the API cannot write.
- Uploads are written to `STORAGE_ROOT/.tmp` first and moved; keep `.tmp` on the same filesystem as the storage root.
- The image runs **no `prisma generate`** at start or build of the runtime stage. The generated client is compiled into
  `dist/generated`, its wasm engine comes from the pinned `@prisma/client` in `package-lock.json`.
- The image build was **not run** in M11b (no Docker daemon). First build on a machine with Docker, then run
  `docker compose up --build`, log in, upload an attachment (writes the volume), export a PDF (starts Chromium with the read-only root).

## 5. Storage volume, backup and restore

What must be backed up together (a database row without its file, or a file without its row, is a broken attachment):

1. the PostgreSQL database `safety360_nest` (`pg_dump -Fc`);
2. the whole `STORAGE_ROOT` (relative layout `{area|global}/{yyyy}/{mm}/{folder}/{uuid}.{ext}`, same as Laravel `storage/app/private`).

```bash
# backup (run from the host; take the file copy right after the dump, uploads in between are the only inconsistency window)
pg_dump -Fc -h <host> -U <role> safety360_nest -f safety360_nest_$(date +%F).dump
rsync -a --delete /var/lib/docker/volumes/<stack>_storage/_data/ /backup/storage/

# restore into an empty database
createdb -h <host> -U <admin> safety360_nest_restore
pg_restore -h <host> -U <admin> -d safety360_nest_restore --no-owner safety360_nest_YYYY-MM-DD.dump
rsync -a /backup/storage/ <STORAGE_ROOT>/
npx ts-node scripts/apply-nest-sql.ts    # idempotent, brings nest-owned tables up to date
npm run db:check-indexes                 # the 19 partial unique indexes must all be present
```

Test a restore on staging before you need it. Retention: keep daily dumps for 14 days and weekly for 8 weeks (suggested; set your own).
The `cache`, `nest_rate_limits` and `nest_idempotency_keys` tables are disposable; they may be left out of a restore.

## 6. Cut-over Laravel to Nest (HUMAN)

**This is done by a person, in a maintenance window, never by an agent or an unattended script.** Nothing in this repository runs
it. The steps below are the plan; read all of them first, rehearse on a copy of production data, and write down the time of each step.

Background: Nest keeps its logins in `auth_user` / `auth_account` (Better Auth), Laravel in `users`. The `user_id`, `created_by`,
`updated_by` (and similar) foreign keys that pointed at `users.id` were dropped on the Nest database
(`003_users_m1.sql`, `004_blame_fks.sql`) because the Nest identities carry the **same numeric ids**. The role is `auth_user.role`;
Nest does not write `model_has_roles`.

### 6.1 Before the window

1. Freeze: tell users the system is read-only from time T. Take a full backup of the Laravel database and `storage/app/private`
   (section 5 commands, on the Laravel host). Keep it until the Nest side has run for at least one reporting cycle.
2. Prepare the Nest database from a copy of the Laravel production data (never from the live Laravel database):
   `pg_dump -Fc` of Laravel production, `pg_restore` into a new database `safety360_nest` on the target cluster.
3. Collation: if Nest runs on a **different cluster or PostgreSQL build** than the dump came from, compare
   `SELECT datcollate, datctype FROM pg_database WHERE datname = current_database();` on both. A different collation changes
   `ORDER BY name` and the uniqueness of case-folded text. If it differs, recreate the database with the old collation
   (`CREATE DATABASE ... TEMPLATE template0 LOCALE_PROVIDER ... LC_COLLATE ...`) before restoring. Not verified across clusters in M11a/M11b (both ran on one server).
4. Copy `storage/app/private` to `STORAGE_ROOT` (same relative paths, no renaming).

### 6.2 In the window

1. Stop Laravel writes (maintenance mode or stop the PHP workers/scheduler). Confirm no queue or scheduler still runs.
2. Final incremental dump/restore of the Laravel data into `safety360_nest` (or re-run 6.1.2 from a fresh dump), and re-sync `STORAGE_ROOT`.
3. Apply the Nest-owned SQL in order: `npx ts-node scripts/apply-nest-sql.ts` (files `001`..`006`; all idempotent). It creates
   `auth_*`, `nest_rate_limits`, `nest_idempotency_keys`, adds the `auth_user` columns and drops the `users` foreign keys.
4. Users: copy `users` into `auth_user` + `auth_account` **with the same `id` values** and the `$2y$` bcrypt hashes, mapping the
   role (`model_has_roles` -> `auth_user.role`; three values since M12: `owner` = Super Admin, `admin` = SPV, `viewer`; Laravel only
   has `owner` and `viewer`, so a plain copy yields no admin: create Admins in Nest afterwards from the Users screen, and keep the
   internal name `owner`, never `super_admin`), `is_active`, `must_change_password`, `last_login_at`, `deleted_at` to `deletedAt`, `password_changed_at`
   to `passwordChangedAt`. Then set the id sequence: `SELECT setval(pg_get_serial_sequence('auth_user','id'), (SELECT max(id) FROM auth_user));`.
   `scripts/golden/setup-db.ts` contains a working version of this copy for the throwaway golden database; reuse its mapping, do
   not point it at production as is (it refuses names other than the golden ones on purpose).
5. Foreign keys: either (a) keep them dropped (the application enforces integrity; this is how Nest has run and been tested), or
   (b) restore them once `users` and `auth_user` hold the same ids: re-create the `users` foreign keys from the Laravel schema
   snapshot (`prisma/sql/laravel-schema.sql`) or point them at `auth_user(id)` after changing its id type. Pick (a) unless you have
   rehearsed (b); (b) is not scripted.
6. `model_has_roles`: needed **only for rollback to Laravel** (spatie reads it). Nest keeps the role in `auth_user.role`. If you want
   Laravel to be able to take over again after Nest has created users, generate the rows from `auth_user.role` before any rollback:
   `INSERT INTO model_has_roles (role_id, model_type, model_id) SELECT r.id, 'App\Models\User', u.id FROM auth_user u JOIN roles r ON r.name = u.role ON CONFLICT DO NOTHING;`
   (check the exact `model_type` string in your data first). **Laravel does not know the `admin` role.** Nest writes an `admin`
   row into `roles` and its permissions into `role_has_permissions` (shared spatie tables), so an account with that role would hold
   those permissions in Laravel, which has no Super Admin only gates (restore, force delete, shared master data, reopen) and shows
   the account as `viewer`. Before any
   rollback, decide per Admin: set `auth_user.role = 'viewer'` (read only, safe) or `'owner'` (full access), then generate the rows
   above; do not generate `model_has_roles` for `admin` and do not leave the `admin` role row in `roles` when Laravel takes over
   (`DELETE FROM role_has_permissions WHERE role_id IN (SELECT id FROM roles WHERE name = 'admin' AND guard_name = 'web');` and then
   `DELETE FROM roles WHERE name = 'admin' AND guard_name = 'web';`, both after the users were remapped; in one transaction).
   **Verify with SELECTs before Laravel starts** (an Admin left behind would hold up to 47 permissions in Laravel with none of the
   Super Admin only gates, a risk of too wide permissions):
   - `SELECT count(*) FROM auth_user WHERE role NOT IN ('owner', 'viewer') AND "deletedAt" IS NULL;` must be 0 (no `admin`, no custom role left).
   - `SELECT id, email, role FROM auth_user WHERE role = 'owner' AND "deletedAt" IS NULL;` must list only the accounts you decided to keep as full access.
   - `SELECT count(*) FROM roles WHERE name = 'admin';` must be 0.
   - `SELECT count(*) FROM role_has_permissions rp LEFT JOIN roles r ON r.id = rp.role_id WHERE r.id IS NULL;` must be 0 (no orphan rows).
   - `SELECT r.name, count(*) FROM model_has_roles m JOIN roles r ON r.id = m.role_id GROUP BY r.name;` must show only `owner` and `viewer`.
   If any check fails, do not start Laravel.
7. Clear Laravel-only leftovers that Nest does not read: PHP sessions, Sanctum tokens, `cache` rows that are not prefixed `nest:`
   are ignored by Nest and may stay.
8. Start Nest with the production environment (section 1). Check `GET /health` returns `{"status":"ok"}`, then run `npm run db:check-indexes`.
9. **Every user has to log in again once** (Laravel session cookies are not valid for Nest). Tell users beforehand. Owner passwords keep
   working (same bcrypt hash); a viewer flagged `must_change_password` is asked to change it as before.
10. Point the proxy and the React app (`VITE_API_BASE_URL` or equivalent) at the Nest URL. Smoke test, as the owner: login, dashboard,
    a list, create + edit + delete of a test record in a test area, upload an attachment and open it, xlsx and PDF export, logout.
11. Lift the freeze. Watch the logs and `/health` for the first hours (section 9).

### 6.3 After

Keep Laravel stopped but intact (database, code, storage) for the agreed fallback period. Do not run Laravel against the same
database as Nest at the same time.

## 7. Rollback (HUMAN)

Decide the rollback point before the window (for example "any failure of the smoke test, or more than N 5xx in the first hour").

- **Before users wrote anything in Nest**: stop Nest, start Laravel against its original database (untouched backup or the live
  database if you never wrote to it), point the proxy back. No data is lost.
- **After Nest accepted writes**: the Laravel database does not contain them. Either accept the loss of the window's writes, or
  carry them back by hand (the Nest database keeps the same table layout as Laravel for every business table, so a table-by-table
  copy of rows newer than T is possible; this is manual and was not rehearsed). Generate `model_has_roles` (6.2 step 6) first, and
  copy any user created in Nest back into `users`.
- **Roles on rollback (M12):** Laravel only knows `owner` and `viewer`. Accounts with the Nest-only `admin` role (SPV) must be mapped to
  `viewer` or `owner` first (see 6.2 step 6); an Admin's area assignments in `user_areas` stay valid for a viewer. Not rehearsed: how
  Laravel behaves with more than one `owner` account (its code was written for a single main account).
- Always keep the pre-cut-over backups until the decision to retire Laravel is final.

## 8. Monitoring and health

- `GET /health` (outside `/api/v1`, not rate limited): 200 when the process answers and `SELECT 1` works, 503 when the database is
  unreachable. Use it as the container `HEALTHCHECK` (already in the image) and as the proxy health probe.
- Logs: the API logs through Nest's logger to stdout (collect with the container runtime). 5xx errors are logged with the route and the
  error class; database error messages are reduced to the class and code (they would quote submitted values). No request body,
  password, token or reset link is logged (the log mailer is refused in production).
- Watch: 5xx rate, p95 latency, process memory (a PDF export holds a Chromium of a few hundred MB), database connections
  (`DB_POOL_MAX`, default 10 per process), disk use of `STORAGE_ROOT`, the age of the newest backup.
- Sentry/Pulse/Horizon of the Laravel stack do not exist in Nest; add an equivalent only if you need it.

## 9. Known operating limits

- **Stock writes are serialised.** PPE stock moves take one global transaction-level advisory lock; tool stock another (key 360200);
  Safety Sharing saves take one per area. Transactions have a 30 s timeout and wait at most 15 s for a connection; the PPE inspection
  start has a 60 s transaction. With the default pool (10 connections) a burst of stock writes queues behind the lock and the
  excess waits for a connection (then 5xx after `maxWait`). This is the same behaviour as Laravel, which was fine for the load of
  one plant. If you see "Unable to start a transaction in the given time" in the logs, raise `DB_POOL_MAX` (2..50; keep
  `PostgreSQL max_connections` above processes x pool) and, if needed, reduce the stock burst at the source. Behind PgBouncer
  in transaction mode the advisory locks used are `pg_advisory_xact_lock`, which are safe there.
- **Idempotency-Key**: the claim lasts 120 s (longer than the longest transaction), the answer 24 h; expired rows are swept every
  10 minutes. Known limit: if the process dies after the database commit but before the answer is stored, the claim expires and a
  retry with the same key runs the action again. A handler that must be exactly-once needs its own unique constraint (the stock and
  numbering handlers have them).
- Rate limiters and the login throttle counters in memory restart with the process; the login failure locks live in Postgres.
  Run **one** API process (the counters are per process); scale vertically or replace the limiter store before running two.
- `Cache-Control: no-store` is sent on every JSON answer.

## 10. Handling 429 and 503

| Status | Where                                                             | What to do                                                                                                                                    |
| ------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 429    | per-user/IP limiter (`Too Many Attempts.`, `Retry-After` seconds) | Normal for a burst. The SPA waits for `Retry-After`. Raise the `THROTTLE_*` variable only if real users hit it.                               |
| 429    | login lock (`retry_after` in the body)                            | Wait; the lock clears itself. An owner can unlock by deleting the row in the `login_*` counters of `nest_rate_limits` (human decision).       |
| 429    | export in progress (`EXPORT_LOCK_SECONDS`, default 60)            | One export per user at a time; retry after `Retry-After`.                                                                                     |
| 429    | `Idempotency-Key` request still running (`Retry-After: 2`)        | Retry the same request with the same key.                                                                                                     |
| 503    | PDF export: "The PDF could not be created right now"              | Chromium missing, crashed or over `EXPORT_PDF_TIMEOUT_MS`. Check `CHROMIUM_PATH`, memory, the log line `PDF render failed`. xlsx still works. |
| 503    | `/health`                                                         | Database unreachable: check PostgreSQL and `DATABASE_URL`. The proxy should stop sending traffic.                                             |
| 413    | body above the proxy limit or the API's JSON limit                | Check the Caddy `request_body` sizes (section 2).                                                                                             |

## 11. Environment variables

The authoritative list with meanings is the table in `README.md` ("Environment variables"). Added in M11b:

| Variable      | Meaning                                                                   |
| ------------- | ------------------------------------------------------------------------- |
| `DB_POOL_MAX` | Connections in the pg pool (default 10, clamped to 2..50). See section 9. |

Groups: runtime (`NODE_ENV`, `PORT`), database (`DATABASE_URL`, `DB_POOL_MAX`), auth (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`,
`FRONTEND_ORIGIN`, `FRONTEND_URL`, `TRUST_PROXY_HOPS` / `TRUST_PROXY_CIDRS`), limits (`THROTTLE_API_PER_MINUTE`,
`THROTTLE_ACCOUNT_UPDATES_PER_MINUTE`, `THROTTLE_PASSWORD_RESET_PER_MINUTE`, `THROTTLE_CREATE_PER_MINUTE`,
`THROTTLE_UPLOAD_PER_MINUTE`, `THROTTLE_HEAVY_PER_MINUTE`, `THROTTLE_EXPORT_PER_MINUTE`), exports (`EXPORT_MAX_ROWS`,
`EXPORT_PDF_MAX_ROWS`, `EXPORT_LOCK_SECONDS`, `EXPORT_PDF_CONCURRENCY`, `EXPORT_PDF_TIMEOUT_MS`, `CHROMIUM_PATH`,
`CHROMIUM_NO_SANDBOX`), storage (`STORAGE_ROOT`), mail (`MAIL_*`).

## 12. Load testing (k6)

`scripts/k6/` holds a k6 script that signs in, reads the dashboard and the main lists, and sends a few idempotent writes. See
`scripts/k6/README.md`. Run it only against a **throwaway** database and never against production or the Laravel dev database.
