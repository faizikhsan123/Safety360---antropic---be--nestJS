# Benchmark: Laravel (old) vs Nest (new), M11c

Run 2026-12-26 on one Windows 11 machine (PHP 8.4.25 NTS with OPcache, Node v24.20.0, PostgreSQL 18.6, all local). Scripts:
`scripts/bench/` (README there repeats it). Raw JSON files are not committed.

## What was measured, in plain words

The same requests were sent to the old Laravel backend and to the new Nest backend, one backend at a time, on identical data
(seeded by the Laravel seeders, same decimal enrichment as the golden diff; small demo data set). Every number is the time from
sending the request to receiving the whole answer, on the same computer (no internet in between). Each endpoint: 20 warm-up
requests thrown away, then 200 requests one after another (100 for the 4-process variants), then 10 and 50 simultaneous
connections for 15 seconds. Answers were checked: status 200 and a similar body size everywhere (sizes differ by a few bytes
because the golden diff allows e.g. timestamp spelling; the health route is a different page on each side and is only a baseline).

Four server set-ups:

| Name | What it is |
|---|---|
| **Laravel** | `php -S` (PHP's built-in single-process dev server), production env, config+route cache, OPcache on, database cache and sessions. One PHP process, one request at a time. It opens a NEW Postgres connection on every request (PHP's normal behaviour without a pooler). |
| **Laravel+persistent** | Same, but the Postgres connection is kept between requests (what Octane, PgBouncer or persistent connections give). Added to separate "new database connection per request" from the rest of PHP's cost. |
| **Laravel 4 procs** | Four `php -S` processes, requests spread round-robin (PHP_CLI_SERVER_WORKERS does not exist on Windows). Also with persistent connections. |
| **Nest** | `NODE_ENV=production node dist/main.js`, one Node process with a connection pool. |

## Validity limits (read before quoting)

1. **Laravel was NOT run the way production would run it.** Production plans use Octane/FrankenPHP (a persistent Laravel). `php -S` boots the framework on every request and is a development server; Octane/FrankenPHP is not installed here. The "Laravel+persistent" and "4 procs" columns are closer, but still not Octane (Octane would also keep the booted framework in memory, which removes the per-request boot cost that remains in those columns). The honest production-like Laravel number therefore lies somewhere between "Laravel+persistent" and Nest, and was not measured.
2. **Windows.** Starting a Postgres backend process is slow on Windows (about 100 ms per new connection here, measured below); on Linux a new connection is typically a few ms. The big headline gap of the plain Laravel column is largely this Windows/new-connection effect, so it will be much smaller on the Linux server.
3. One machine for client, server and database: they compete for CPU. The machine was not idle (CPU 20-30% from other programs at the start, other node processes of the user running); numbers carry noise of some tens of percent for single runs. Each endpoint has 200 samples, but each configuration was run once.
4. Small data (demo seed: a few hundred rows per table). Production lists/aggregates are larger, so database time will weigh more and the gap in percent will shrink; queries per request will not change.
5. Cache: both sides use the same Postgres `cache` table. "Warm" = normal run after warm-up (cache filled, entries live 90 s so a few samples fall on an expiry); "cold" = cache table emptied before every request (this also forces the permission lists to reload).
6. Throttles were lifted on both sides (env override; for the Laravel export limiter, which is hard-coded at 5/min, in the temporary config cache copy). No repo or `.env` was changed.
7. Load generator is a small Node script (keep-alive HTTP). It runs on the same CPU as the server under test; at 2,500 req/s (health on Nest) it is itself close to its limit.
8. The `PUT settings` row writes the same values back (idempotent, but it still does the database write and activity logging as the app does).
9. Memory = Windows working set of the server processes. Node's number depends on garbage-collector timing.

## Results


### 1. Sequential (concurrency 1), ms

| Endpoint | Laravel p50 | Laravel p95 | Laravel+persistent-DB p50 | Nest p50 | Nest p95 | Laravel/Nest p50 | Laravel+persistent/Nest p50 | status L/Lp/N | bytes L/N |
|---|---|---|---|---|---|---|---|---|---|
| GET health (baseline) | 7.41 | 10.8 | 8.23 | 1.41 | 2.34 | 5.3x | 5.8x | 200/200/200 | 1829/101 |
| GET /me | 133.42 | 187.08 | 22.92 | 4.5 | 6.15 | 29.6x | 5.1x | 200/200/200 | 1185/1185 |
| GET dashboard/summary | 131.19 | 179.42 | 24.3 | 4.68 | 6.38 | 28.0x | 5.2x | 200/200/200 | 5165/5131 |
| GET dashboard/charts/technical | 158.38 | 227.33 | 22.06 | 5.35 | 7.36 | 29.6x | 4.1x | 200/200/200 | 3000/2999 |
| GET workers?per_page=15 | 162.48 | 203.36 | 22.23 | 5.21 | 8.9 | 31.2x | 4.3x | 200/200/200 | 8149/8132 |
| GET tech-activities | 164.55 | 225.4 | 27.96 | 6.14 | 8.23 | 26.8x | 4.6x | 200/200/200 | 2915/2899 |
| GET training/status-matrix | 152.24 | 189.56 | 30.55 | 10.25 | 14.57 | 14.9x | 3.0x | 200/200/200 | 11206/11206 |
| GET ppe-stock | 159.17 | 208.81 | 22.14 | 7.92 | 11.71 | 20.1x | 2.8x | 200/200/200 | 7351/7322 |
| GET tool-stock | 142.54 | 189.96 | 19.75 | 5.41 | 7.9 | 26.3x | 3.7x | 200/200/200 | 6983/6944 |
| GET tbm-sessions/summary | 139.55 | 181.91 | 20.48 | 3.47 | 5.05 | 40.2x | 5.9x | 200/200/200 | 67/67 |
| GET safety-statistics | 164.89 | 224.78 | 35.97 | 9.76 | 12.12 | 16.9x | 3.7x | 200/200/200 | 13190/13190 |
| GET exports/areas (xlsx) | 172.81 | 199.13 | 46.86 | 9.31 | 13.95 | 18.6x | 5.0x | 200/200/200 | 6257/6041 |
| PUT settings (same values) | 145.72 | 179.89 | 16.78 | 5.57 | 7.79 | 26.2x | 3.0x | 200/200/200 | 54/54 |

### 2. Cold cache (cache table emptied before every request, 30 samples), ms

| Endpoint | Laravel p50 | Laravel+persistent p50 | Nest p50 | warm Laravel p50 | warm Nest p50 |
|---|---|---|---|---|---|
| GET dashboard/summary | 314.56 | 96.82 | 35.18 | 131.19 | 4.68 |
| GET dashboard/charts/technical | 226.95 | 39.43 | 7.15 | 158.38 | 5.35 |

#### Percentiles, all endpoints (ms): p50 / p95 / p99 / mean / max

| Endpoint | Laravel | Laravel+persistent | Nest |
|---|---|---|---|
| GET health (baseline) | 7.41 / 10.8 / 11.89 / 7.84 / 13.69 | 8.23 / 13.12 / 15.79 / 8.86 / 17.97 | 1.41 / 2.34 / 2.53 / 1.52 / 3.04 |
| GET /me | 133.42 / 187.08 / 246.45 / 136.81 / 266.24 | 22.92 / 43.28 / 51.32 / 25.94 / 55.48 | 4.5 / 6.15 / 7.7 / 4.49 / 13.44 |
| GET dashboard/summary | 131.19 / 179.42 / 216.47 / 132.81 / 232.05 | 24.3 / 32.17 / 36.13 / 25.19 / 42.6 | 4.68 / 6.38 / 7.86 / 4.73 / 9.24 |
| GET dashboard/charts/technical | 158.38 / 227.33 / 250.53 / 162.57 / 288.74 | 22.06 / 28.71 / 34.65 / 22.78 / 35.6 | 5.35 / 7.36 / 8.4 / 5.44 / 11.07 |
| GET workers?per_page=15 | 162.48 / 203.36 / 253.96 / 166.47 / 298.88 | 22.23 / 31.93 / 36.37 / 23.11 / 37.49 | 5.21 / 8.9 / 16.2 / 5.79 / 51.11 |
| GET tech-activities | 164.55 / 225.4 / 274.71 / 168.89 / 293.56 | 27.96 / 38.29 / 45.33 / 29.44 / 49.1 | 6.14 / 8.23 / 9.46 / 6.31 / 10.44 |
| GET training/status-matrix | 152.24 / 189.56 / 237.57 / 143.22 / 289.68 | 30.55 / 87.33 / 100.92 / 47.23 / 106.03 | 10.25 / 14.57 / 15.7 / 10.59 / 16.47 |
| GET ppe-stock | 159.17 / 208.81 / 255.31 / 163.86 / 337.58 | 22.14 / 34.29 / 54.18 / 24.53 / 55.3 | 7.92 / 11.71 / 15.31 / 8.02 / 18.72 |
| GET tool-stock | 142.54 / 189.96 / 301.94 / 139.32 / 567.03 | 19.75 / 23.96 / 27.4 / 20.26 / 39.81 | 5.41 / 7.9 / 13.41 / 5.59 / 15.33 |
| GET tbm-sessions/summary | 139.55 / 181.91 / 240.69 / 145.46 / 246.44 | 20.48 / 25.98 / 31.03 / 21.57 / 54.6 | 3.47 / 5.05 / 5.7 / 3.58 / 7.42 |
| GET safety-statistics | 164.89 / 224.78 / 279.37 / 163.78 / 289.87 | 35.97 / 44.51 / 59.87 / 37.06 / 61.13 | 9.76 / 12.12 / 15.8 / 9.98 / 19.24 |
| GET exports/areas (xlsx) | 172.81 / 199.13 / 268.16 / 177.4 / 388.32 | 46.86 / 54.04 / 61.2 / 47.54 / 70.49 | 9.31 / 13.95 / 21.97 / 10.03 / 46.54 |
| PUT settings (same values) | 145.72 / 179.89 / 216.56 / 148.93 / 231.46 | 16.78 / 18.9 / 20.09 / 16.67 / 21.33 | 5.57 / 7.79 / 8.4 / 5.64 / 9.73 |

### 3. Concurrency, req/s (p95 ms, errors+non-200)


Concurrency 10

| Endpoint | Laravel 1 proc | Laravel+persistent 1 proc | Laravel 4 procs | Laravel+persistent 4 procs | Nest |
|---|---|---|---|---|---|
| GET health (baseline) | 117 (129.41; 0+0) | 149.1 (93.74; 0+0) | 462.4 (36.08; 0+0) | 503.5 (31.86; 0+0) | 2479 (6.41; 0+0) |
| GET /me | 7.5 (1615.48; 0+0) | 46.6 (312.46; 0+0) | 15 (1094.59; 0+0) | 176.3 (71.83; 0+0) | 642.9 (22.11; 0+0) |
| GET dashboard/summary | 7.1 (1742.46; 0+0) | 36.5 (356.03; 0+0) | 16.8 (776.12; 0+0) | 127.3 (132.74; 0+0) | 373.2 (35.53; 0+0) |
| GET workers?per_page=15 | 5.9 (2004.37; 0+0) | 27.4 (656.32; 0+0) | 16.9 (765.33; 0+0) | 140.8 (109.6; 0+0) | 349.7 (40.74; 0+0) |
| GET tech-activities | 6.1 (1931.42; 0+0) | 32.6 (404.13; 0+0) | 17.5 (964.01; 0+0) | 121.2 (109.05; 0+0) | 273.3 (50.65; 0+0) |
| GET training/status-matrix | 6.2 (1801.85; 0+0) | 32.9 (420.12; 0+0) | 15.4 (1100.1; 0+0) | 110 (120.65; 0+0) | 202 (63.68; 0+0) |

Concurrency 50

| Endpoint | Laravel 1 proc | Laravel+persistent 1 proc | Laravel 4 procs | Laravel+persistent 4 procs | Nest |
|---|---|---|---|---|---|
| GET health (baseline) | 132.1 (507.54; 0+0) | 130.7 (568.04; 0+0) | 451.6 (143.56; 0+0) | 494.1 (162.31; 0+0) | 2508 (31.65; 0+0) |
| GET /me | 7.3 (7273.62; 0+0) | 55.9 (1039.03; 0+0) | 16.4 (3321.71; 0+0) | 140 (575.37; 0+0) | 602.1 (116.5; 0+0) |
| GET dashboard/summary | 7.5 (7066.4; 0+0) | 36.8 (2093.23; 0+0) | 16.4 (3435.16; 0+0) | 125.1 (587.5; 0+0) | 308.3 (201.44; 0+0) |
| GET workers?per_page=15 | 6.2 (8306.34; 0+0) | 35.1 (1734.27; 0+0) | 16.3 (3392.37; 0+0) | 138.5 (416.5; 0+0) | 327.6 (200.75; 0+0) |
| GET tech-activities | 6 (9231.43; 0+0) | 32.4 (2290.01; 0+0) | 14.3 (4111.6; 0+0) | 110.8 (544.53; 0+0) | 264.1 (239.21; 0+0) |
| GET training/status-matrix | 5.8 (8720.54; 0+0) | 35.5 (1568.47; 0+0) | 15.2 (3750.39; 0+0) | 107.2 (531.25; 0+0) | 233.8 (286.7; 0+0) |


### 4. Start-up and memory

| | time until it answers (ms, 3 runs) | first authenticated request (ms) | RSS idle (MB) | RSS after the full load (MB) |
|---|---|---|---|---|
| Laravel `php -S` | 443-680 (plus the artisan cache commands, not counted) | 178-204 | 62 | 60 (1 proc) |
| Laravel+persistent | 465-559 | 35-53 | 62 | 69 |
| Laravel 4 procs (total of 4) | about 1,400 | 144 | 203 | 232 |
| Nest | 4,410-6,788 | 13-19 | 238-245 | 580 |

Nest takes 4-7 s to be ready (Node boot, Nest module graph, Prisma client and pool), PHP under 1 s; but Nest then keeps its warm
state, so its first authenticated request is already fast. Nest's memory is about 4x one PHP process at idle and grew to ~580 MB under
load (V8 heap not yet collected, not necessarily a leak; a long soak was not run).

### 5. Database work per request (one warm request; statements counted in the Postgres log)

| Endpoint | phase | Laravel data stmts (total) | Laravel DB ms | Nest data stmts (total) | Nest DB ms |
|---|---|---|---|---|---|
| GET health (baseline) | warm | 0 (0) | 0 | 1 (1) | 0.07 |
| GET /me | warm | 13 (30) | 1.84 | 4 (4) | 0.06 |
| GET dashboard/summary | cold | 87 (182) | 12.1 | 56 (62) | 57.85 |
| GET dashboard/summary | warm | 22 (50) | 2.54 | 3 (6) | 0.08 |
| GET dashboard/charts/technical | cold | 31 (68) | 3.86 | 4 (8) | 0.16 |
| GET dashboard/charts/technical | warm | 22 (50) | 5.13 | 3 (6) | 0.09 |
| GET workers?per_page=15 | warm | 16 (36) | 1.79 | 6 (6) | 0.11 |
| GET tech-activities | warm | 19 (42) | 2.71 | 12 (12) | 0.27 |
| GET training/status-matrix | warm | 21 (46) | 2.8 | 9 (11) | 2.52 |
| GET ppe-stock | warm | 12 (31) | 4.41 | 5 (5) | 2.25 |
| GET tool-stock | warm | 15 (34) | 3.38 | 5 (5) | 1.88 |
| GET tbm-sessions/summary | warm | 21 (48) | 2.01 | 4 (4) | 0.07 |
| GET safety-statistics | warm | 30 (66) | 4.82 | 14 (14) | 0.25 |
| GET exports/areas (xlsx) | warm | 22 (50) | 6.11 | 6 (7) | 0.17 |
| PUT settings (same values) | warm | 15 (36) | 1.91 | 7 (9) | 0.15 |


New Postgres connection, median of 20 on this machine: node-postgres 98.5 ms, PHP PDO 99.2 ms (separate 10-run check: 51 / 86 ms; the machine is noisy).
Counts are from the Postgres log (statements; "data" = SELECT/INSERT/UPDATE/DELETE/WITH, the total also contains BEGIN/COMMIT/SET and
PHP's `DEALLOCATE` of prepared statements). DB ms is the summed server-side execution time (statements that run in parallel add up
to more than the request time; the dashboard cold row of Nest is such a case).

## Analysis: what is PROVEN by a measurement and what is only a guess

**Proven (measured here)**

* *Plain Laravel is dominated by the new database connection on every request.* A new Postgres connection costs about 100 ms from PHP
  here (measured two ways). Plain Laravel p50 on `/me` is 133 ms; with the connection kept (same code, only
  `PDO::ATTR_PERSISTENT` added) p50 is 23 ms. The difference (110 ms) is the connection cost. The same drop appears on every endpoint
  (130-165 ms to 15-36 ms). Nest keeps a pool, so it pays this once, not per request.
* *Framework boot per request is small here, not 100 ms.* Laravel's `/up` route (boots the framework, no database, no login) answers in
  7.4 ms p50 with OPcache vs 1.4 ms for Nest's `/health` (which does one `SELECT 1`). So per-request boot is about 6 ms more, not the main cost on this set-up.
  This only holds with OPcache on; the result with OPcache off was not measured.
* *Laravel does more database round-trips per request.* Warm `GET /me`: 13 data statements (30 incl. begin/commit/deallocate) vs 4. Warm dashboard summary
  (cached): 22 vs 3. Reasons visible in the statement log: Laravel reads the session row, the user, three cache reads, cache lock
  `BEGIN ... FOR UPDATE / UPDATE / COMMIT` (throttle counter in the database cache), permission/role tables, areas, and writes the session back on each request; Nest's log for `/me` shows only session, user (twice) and areas reads; no cache-table or role/permission statements appeared for it on a warm request. Fewer statements per request holds for every endpoint measured (see table 5; e.g. tech-activities 19 vs 12,
  safety-statistics 30 vs 14, workers list 16 vs 6).
* *The database itself is not the bottleneck on either side with this data.* Summed Postgres execution time per request is 2-6 ms for Laravel and
  0.1-2.5 ms for Nest. The 20-150 ms difference is therefore application/connection time, not slow SQL. Exception: dashboard summary with cold cache costs Nest
  56 statements / 58 ms of summed DB time (some in parallel), more SQL time than Laravel's 12 ms; Nest is still faster in wall-clock
  (35 vs 97 ms Laravel+persistent, 315 ms plain Laravel) but its cold dashboard SQL looks worth a look (a finding, not part of this task).
* *Concurrency:* a single `php -S` process serves one request at a time, so at 10/50 simultaneous users it delivers ~6-7 requests/s (1 / 0.14 s) and p95 of 1.6-9 s.
  This is a property of the dev server plus the 100 ms connection, and is not what Octane would do. With persistent connections and 4 processes Laravel reaches 107-176 req/s;
  Nest (one process) reaches 202-643 req/s with p95 22-287 ms. No connection errors and no non-200 answers anywhere (except the throttle issue that was fixed before the final numbers).

**Not proven (hypotheses; not isolated by any measurement)**

* The remaining gap between Laravel+persistent (15-36 ms) and Nest (3-10 ms), i.e. 3-6x. Plausible contributors: ~3x more statements (each costs a network round-trip plus Eloquent model hydration),
  PHP rebuilding the framework, middleware, container and route objects every request (about 6 ms measured via `/up`, which does not cover Sanctum/session/permission middleware),
  and Eloquent vs Prisma hydration. How these split was not measured; "Eloquent is slower than Prisma" is NOT shown here (Nest used far fewer queries, so the ORM cost per query was not compared like for like).
* JSON serialisation cost: not measured separately (bodies are 1-13 KB, so probably small).
* The explanation for Nest's memory growth (garbage collection timing vs. leak) and Nest's `workers` max of 51 ms (one outlier at p99 16 ms): not investigated.
* Whether the ratios hold on Linux/production hardware: not measured (limit 2).

## Short answer for the "does the stack matter that much" question

On this machine plain Laravel is ~15-40x slower sequentially, but most of that (about 110 of 133 ms on `/me`) is a development-server set-up cost, not Laravel as such: one
new Postgres connection per request, which is slow on Windows and which production setups avoid (Octane, pooler). With that removed, Laravel is 3-6x slower than Nest on the same data, and the part of
that gap that is proven is "more database statements per request"; the rest is plausible but unmeasured. A real production-like Laravel (Octane/FrankenPHP on Linux) was not measured and would probably land between the two.
