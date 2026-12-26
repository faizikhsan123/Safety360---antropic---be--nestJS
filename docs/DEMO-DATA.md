# Demo data for the dev database

`npm run db:seed-demo -- --yes` replaces the data of the database in `DATABASE_URL` (normally `safety360_nest`) with the full
Laravel demo set: `ProductionSeeder` plus every demo seeder in full (1,605 technical activities, TNA training records, TBM,
tools, PPE, incidents, Social and HR, ...), about 14,000 rows.

Needs: PostgreSQL admin access through `DATABASE_URL`, PHP and the Laravel `backend/` folder with `vendor/` installed
(`LARAVEL_DIR`, default `../backend`; `PHP_BIN`, default `php`).

What it does: builds the throwaway database `safety360_demo_tmp`, migrates and seeds it with Laravel through environment
overrides (the Laravel `.env` and the Laravel dev database are not touched), applies `prisma/sql/nest-owned`, copies the
data over (same ids), moves the users into `auth_user` / `auth_account`, resets all sequences, and drops the throwaway database
(`--keep-tmp` keeps it for comparing row counts).

Accounts: the seeder's only user (the owner) becomes `owner@safety360.local` and keeps the password of the existing account of
that email. When the target has no such account yet, set `DEMO_PASSWORD` (local databases only). Run
`npm run db:seed` first if you want a random password instead.

Not copied: uploaded files (storage), sessions, rate limits, idempotency keys. Refuses `safety360`, `safety360_nest_test` and
`safety360_bench_*`.

Note: training compliance is computed against today's date; the documented 63.9 % (85 / 133) is for the demo date 2026-10-21,
so on another day the dashboard shows a different training percentage. Everything else of the August 2026 Gas Analyzer
reference set does not depend on the date.
