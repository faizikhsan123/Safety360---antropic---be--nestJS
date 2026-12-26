# Response-time benchmark (M11c): Laravel (old) vs Nest (new)

Measures the same endpoints on identical data, on one machine, one Postgres, one server at a time. Nothing here touches the dev
databases (`safety360`, `safety360_nest`, `safety360_nest_test`): it creates two throwaway databases
`safety360_bench_laravel` and `safety360_bench_nest` (the scripts refuse any other name) and drops them at the end. No `.env` is
changed (everything is an environment override); the Laravel repo is read-only (its config/route caches go to a temp directory).
Credentials come from the environment / `backend-nest/.env` only and are never written to the output.

Read `docs/BENCHMARK.md` before quoting any number: it lists what the numbers do and do not mean.

## Repeat it

```bash
cd backend-nest
export BENCH_ADMIN_URL=postgresql://postgres:<password>@127.0.0.1:5432/postgres   # or rely on DATABASE_URL in .env (only host/user/password are used)
export BENCH_OWNER_PASSWORD='<any password, used for the seeded owner>'
npm run build

# 1. empty Laravel DB, then migrate + seed with the Laravel code (environment overrides only)
npx ts-node scripts/bench/setup-db.ts --create
(cd ../backend && DB_DATABASE=safety360_bench_laravel DB_HOST=127.0.0.1 DB_USERNAME=postgres DB_PASSWORD=<password> \
   APP_ENV=local CACHE_STORE=array SESSION_DRIVER=array QUEUE_CONNECTION=sync OWNER_INITIAL_PASSWORD="$BENCH_OWNER_PASSWORD" \
   php artisan migrate --force && php artisan db:seed --force)
# 2. enrich (same decimals as the golden diff), clone to safety360_bench_nest, copy the users (owner@bench.test)
npx ts-node scripts/bench/setup-db.ts --clone

# 3. one run per configuration (each starts its own server, signs in, measures, stops it)
npx ts-node scripts/bench/bench.ts --target=nest --out=res/nest.json
npx ts-node scripts/bench/bench.ts --target=laravel --out=res/laravel.json
npx ts-node scripts/bench/bench.ts --target=laravel --persistent --out=res/laravel-persistent.json
npx ts-node scripts/bench/bench.ts --target=laravel --procs=4 --seq=100 --out=res/laravel-4proc.json            # optional
npx ts-node scripts/bench/bench.ts --target=laravel --persistent --procs=4 --seq=100 --out=res/laravel-persistent-4proc.json  # optional
# 4. database work per request (turns Postgres statement logging on for the two bench DBs only, then off again)
npx ts-node scripts/bench/bench.ts --target=nest --mode=queries --out=res/nest-queries.json
npx ts-node scripts/bench/bench.ts --target=laravel --mode=queries --out=res/laravel-queries.json
npx ts-node scripts/bench/bench.ts --target=laravel --persistent --mode=queries --out=res/laravel-persistent-queries.json
npx ts-node scripts/bench/connect-cost.ts --n=20 --out=res/connect.json     # cost of one new Postgres connection
npx ts-node scripts/bench/report.ts res                                      # markdown tables

# 5. clean up
npx ts-node scripts/bench/setup-db.ts --drop
```

Options of `bench.ts`: `--seq` (sequential requests per endpoint, default 200), `--warm` (discarded warm-up, 20), `--seconds`
(per concurrency scenario, 15; levels 10 and 50), `--procs` (number of Laravel `php -S` processes, requests round-robin),
`--persistent` (Laravel keeps its PDO connection between requests), `--only=<substring of endpoint name>`.

## What each configuration is

- **Nest**: `NODE_ENV=production node dist/main.js`, one process. Production start-up checks need safe values, so the runner sets
  `BETTER_AUTH_URL`/`FRONTEND_ORIGIN`/`FRONTEND_URL` to `https://localhost...`, `TRUST_PROXY_HOPS=1`, `MAIL_MAILER=smtp` (never
  contacted) and a random `BETTER_AUTH_SECRET`; the client sends `X-Forwarded-Proto: https` like a proxy would.
- **Laravel**: `APP_ENV=production APP_DEBUG=false`, `config:cache` and `route:cache` (written to a temp directory through
  `APP_CONFIG_CACHE` / `APP_ROUTES_CACHE`), OPcache on (`opcache.enable_cli=1`, no timestamp validation), `zend.assertions=-1`,
  `CACHE_STORE=database`, `SESSION_DRIVER=database` (like the dev `.env`). Served by `php -S` (PHP's built-in single-process
  development server). This is NOT Octane/FrankenPHP and not PHP-FPM. `PHP_CLI_SERVER_WORKERS` does not exist on Windows, so
  `--procs=4` starts four `php -S` processes on four ports instead and the load generator round-robins over them.
- **Laravel `--persistent`**: identical, but a small entry script in the temp directory sets `PDO::ATTR_PERSISTENT` on the pgsql
  connection, so a request reuses the database connection of the previous one. This approximates what Octane, PgBouncer or
  persistent connections give in production, and exists to separate "PHP boots per request" from "a new Postgres connection per
  request" (see the report).
- Rate limits are raised to 10,000,000/min on both sides so the limiters do not answer 429.

## What is measured

Per endpoint: 20 warm-up requests (discarded), then `--seq` sequential requests (concurrency 1) over one keep-alive connection
(p50, p95, p99, mean, max, status, body size); dashboard endpoints also with the `cache` table emptied before every request
(cold, 30 samples); then 10 and 50 concurrent connections for 15 s (requests per second, latencies, connection errors,
non-200 answers). Also server start-up time, first request, and process RSS (Windows working set) idle and after the load.
`--mode=queries` turns on `log_min_duration_statement=0` for the two bench databases only, makes one warm request per endpoint
and counts the statements (and their summed execution time) in the Postgres log.
