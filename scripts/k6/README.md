# k6 load script

`load.js`: every virtual user signs in (cookie flow: `GET /sanctum/csrf-cookie`, `POST /login`), then loops over the dashboard and the
main lists (about 10 GETs) and, one iteration in five, creates an incident twice with the same `Idempotency-Key` (the second answer
must be the first one replayed, header `Idempotent-Replayed: true`). The same script runs against Laravel and Nest.

**Status in M11b: written, syntax-checked with Node, NOT run.** k6 was not installed on the machine, so there are no latency or
throughput numbers and none are claimed. The incident body and the list routes were not exercised by this script; if a check fails
on a first run, fix the script before trusting any number.

## Rules

- Throwaway database only (a fresh `CREATE DATABASE ... TEMPLATE` copy, dropped afterwards). Never production, never the Laravel
  dev database `safety360`, never `safety360_nest` of someone else. The write part creates incidents.
- Raise the limiters on the server under test, or you measure the limiter: Nest `THROTTLE_API_PER_MINUTE=100000
  THROTTLE_CREATE_PER_MINUTE=100000`; Laravel the matching `RateLimiter` values. A 429 counts as a failure here on purpose.
- Stop only the servers you started.

## Run

```bash
# install k6: https://grafana.com/docs/k6/latest/set-up/install-k6/  (winget install k6 / brew install k6)
k6 run -e BASE_URL=http://127.0.0.1:8014 -e EMAIL=owner@example.test -e PASSWORD='...' scripts/k6/load.js            # Nest
k6 run -e BASE_URL=http://127.0.0.1:8013 -e EMAIL=owner@example.test -e PASSWORD='...' scripts/k6/load.js            # Laravel
# options: -e VUS=20 -e DURATION=2m -e WRITES=0 (read-only)
```

Compare the two runs on the same data and the same machine, one at a time (not in parallel): `http_req_duration{kind:read}` and
`{kind:write}` p95, `http_req_failed`, `checks`, `replay_wrong` (must be 0). Note the hardware, PHP server (`php -S` is single-threaded
and not a fair opponent for Octane/FrankenPHP) and Node version next to any number you publish.
