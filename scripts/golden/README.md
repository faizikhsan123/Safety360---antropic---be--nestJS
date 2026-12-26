# Golden contract diff (M11a): Laravel oracle vs Nest

Compares the JSON (key order, number spelling, string vs number, timestamps, error bodies, status codes, Allow headers) and the
xlsx export headers of ~1,900 read-only probes, on identical data. Nothing here ever touches the Laravel dev database `safety360`:
it uses two throwaway databases named `safety360_golden_laravel` and `safety360_golden_nest` (the scripts refuse other names).
Credentials come from the environment only; nothing secret is committed.

```bash
export PGPASSWORD=...                      # postgres admin of the local server
createdb -h 127.0.0.1 -U postgres safety360_golden_laravel

# 1. Laravel (read-only oracle code; every setting is an environment override, .env is not changed)
cd ../backend
export DB_DATABASE=safety360_golden_laravel DB_HOST=127.0.0.1 DB_USERNAME=postgres DB_PASSWORD=... APP_ENV=local \
       CACHE_STORE=array OWNER_INITIAL_PASSWORD=<owner password>
php artisan migrate --force && php artisan db:seed --force          # ProductionSeeder + DemoSeeder
php artisan tinker --execute='...'   # a viewer with one area, see "Users" below
psql -d safety360_golden_laravel -c "update users set email='owner@golden.test', must_change_password=false"

# 2. Nest golden database: enrich.sql (decimals), CREATE DATABASE ... TEMPLATE, nest-owned SQL, users -> auth_user (same ids, same hashes)
cd ../backend-nest && npx ts-node scripts/golden/setup-db.ts

# 3. Two servers on different ports (same env overrides; Laravel: `cd public && php -S 127.0.0.1:8013 ../vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php`)
#    Nest: NODE_ENV=development PORT=8014 DATABASE_URL=.../safety360_golden_nest BETTER_AUTH_URL=http://127.0.0.1:8014 \
#          FRONTEND_ORIGIN=http://localhost:5173 THROTTLE_API_PER_MINUTE=100000 THROTTLE_HEAVY_PER_MINUTE=100000 \
#          THROTTLE_EXPORT_PER_MINUTE=100000 node dist/main.js

# 4. Diff
GOLDEN_OWNER_EMAIL=owner@golden.test GOLDEN_OWNER_PASSWORD=... GOLDEN_VIEWER_EMAIL=viewer@golden.test GOLDEN_VIEWER_PASSWORD=... \
  npx ts-node scripts/golden/run.ts --out=report.json [--only=substring]

# 5. Clean up: stop only the two servers you started, then
npx ts-node scripts/golden/setup-db.ts --drop
```

Files: `endpoints.ts` (the probes), `run.ts` (login of both servers, requests, report), `lib/raw-json.ts` (parser that keeps key
order and number spelling), `lib/compare.ts` (difference kinds), `lib/xlsx.ts` (sheet / header / row count), `ignore.ts`
(volatile paths, each with a reason), `enrich.sql`, `setup-db.ts`. Unit tests: `test/golden-compare.spec.ts`.
Regression tests for what the diff found: `test/golden-fixes.e2e-spec.ts`.

Users: the viewer is created with Laravel's own model (`User::create([... 'password' => 'Secret123'])`, `assignRole('viewer')`,
`areas()->attach(<first area id>)`); setup-db.ts copies users into `auth_user` with the same ids and `$2y$` hashes.
