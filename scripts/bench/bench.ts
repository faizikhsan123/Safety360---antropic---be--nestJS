/**
 * M11c response-time benchmark. Starts ONE backend itself (Laravel `php -S` or Nest `node dist/main.js`) against a throwaway
 * benchmark database, signs in like the SPA, measures, and stops only the processes it started.
 *
 *   BENCH_OWNER_PASSWORD=... npx ts-node scripts/bench/bench.ts --target=laravel|nest [--mode=time|queries]
 *       [--procs=1] [--seq=200] [--warm=20] [--seconds=15] [--out=file.json] [--only=substring]
 *
 * Secrets come from the environment / .env only; nothing secret is written to the output file. See README.md.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { SpaClient } from '../golden/lib/client';
import { LARAVEL_DB, NEST_DB, adminUrl } from './setup-db';

const arg = (name: string, fallback: string): string =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

const target = arg('target', '') as 'laravel' | 'nest';
if (target !== 'laravel' && target !== 'nest') throw new Error('Use --target=laravel or --target=nest');
const mode = arg('mode', 'time');
const procs = Number(arg('procs', '1'));
const seqCount = Number(arg('seq', '200'));
const warmCount = Number(arg('warm', '20'));
const seconds = Number(arg('seconds', '15'));
const only = arg('only', '');
/** --persistent: Laravel keeps its PDO connection between requests (what PgBouncer / Octane would give); see README. */
const persistent = process.argv.includes('--persistent');
const outFile = arg('out', join(tmpdir(), `bench-${target}-${mode}.json`));
const ownerEmail = process.env.BENCH_OWNER_EMAIL ?? 'owner@bench.test';
const ownerPassword = process.env.BENCH_OWNER_PASSWORD;
if (!ownerPassword) throw new Error('Set BENCH_OWNER_PASSWORD (the password the Laravel seeder gave the owner).');

const backendNest = resolve(__dirname, '..', '..');
const laravelDir = resolve(backendNest, '..', 'backend');
const basePort = target === 'laravel' ? 8031 : 8032;
const origin = target === 'nest' ? 'https://localhost:5173' : 'http://localhost:5173';
const db = target === 'laravel' ? LARAVEL_DB : NEST_DB;
const scratch = join(tmpdir(), `safety360-bench-${process.pid}`);

interface Endpoint {
  name: string;
  path: string;
  method?: 'GET' | 'PUT';
  /** Cache-backed endpoint: also measured with the cache table emptied before every request. */
  cold?: boolean;
  /** Also run the concurrency scenarios. */
  conc?: boolean;
  /** Exports hold a one-at-a-time lock per user; no concurrency run. */
}

const ENDPOINTS: Endpoint[] = [
  // Baseline: the health route of each framework (Laravel /up: boots the framework, no DB, no auth; Nest /health: see its controller).
  { name: 'GET health (baseline)', path: target === 'laravel' ? '/up' : '/health', conc: true },
  { name: 'GET /me', path: '/api/v1/me', conc: true },
  { name: 'GET dashboard/summary', path: '/api/v1/dashboard/summary', cold: true, conc: true },
  { name: 'GET dashboard/charts/technical', path: '/api/v1/dashboard/charts/technical', cold: true },
  { name: 'GET workers?per_page=15', path: '/api/v1/workers?per_page=15', conc: true },
  { name: 'GET tech-activities', path: '/api/v1/tech-activities', conc: true },
  { name: 'GET training/status-matrix', path: '/api/v1/training/status-matrix', conc: true },
  { name: 'GET ppe-stock', path: '/api/v1/ppe-stock' },
  { name: 'GET tool-stock', path: '/api/v1/tool-stock' },
  { name: 'GET tbm-sessions/summary', path: '/api/v1/tbm-sessions/summary' },
  { name: 'GET safety-statistics', path: '/api/v1/safety-statistics' },
  { name: 'GET exports/areas (xlsx)', path: '/api/v1/exports/areas?format=xlsx' },
  { name: 'PUT settings (same values)', path: '/api/v1/settings', method: 'PUT' },
];

// ---------------------------------------------------------------- helpers

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ms = (): number => Number(process.hrtime.bigint()) / 1e6;

interface Sample {
  status: number;
  ms: number;
  bytes: number;
  /** First bytes of a non-200 body, to see why. */
  snippet?: string;
}

function once(
  agent: http.Agent,
  base: string,
  path: string,
  headers: Record<string, string>,
  method: string,
  body?: string,
): Promise<Sample> {
  return new Promise((resolveSample) => {
    const t0 = ms();
    const url = new URL(base + path);
    const req = http.request(
      {
        agent,
        method,
        host: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        headers:
          body === undefined
            ? headers
            : { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
      },
      (res) => {
        let bytes = 0;
        let head = '';
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (head.length < 160) head += chunk.toString('utf8').slice(0, 160);
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          resolveSample({ status, ms: ms() - t0, bytes, snippet: status === 200 ? undefined : head.slice(0, 160) });
        });
        res.on('error', () => resolveSample({ status: 0, ms: ms() - t0, bytes }));
      },
    );
    req.on('error', () => resolveSample({ status: 0, ms: ms() - t0, bytes: 0 }));
    req.end(body);
  });
}

function stats(values: number[]): { n: number; mean: number; p50: number; p95: number; p99: number; max: number; min: number } {
  const v = [...values].sort((a, b) => a - b);
  const at = (p: number): number => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))] ?? 0;
  const mean = v.reduce((a, b) => a + b, 0) / (v.length || 1);
  const r = (x: number): number => Math.round(x * 100) / 100;
  return {
    n: v.length,
    mean: r(mean),
    p50: r(at(0.5)),
    p95: r(at(0.95)),
    p99: r(at(0.99)),
    max: r(v[v.length - 1] ?? 0),
    min: r(v[0] ?? 0),
  };
}

function rssMb(pids: number[]): number {
  let total = 0;
  for (const pid of pids) {
    try {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
      const kb = /"([\d.,]+) K"\s*$/m.exec(out.trim());
      if (kb) total += Number(kb[1].replace(/[.,]/g, '')) / 1024;
    } catch {
      /* process gone */
    }
  }
  return Math.round(total * 10) / 10;
}

// ---------------------------------------------------------------- server start

interface Server {
  bases: string[];
  children: ChildProcess[];
  startMs: number;
  firstHealthMs: number;
}

function dbParts(): { user: string; password: string; host: string; port: string } {
  const u = new URL(adminUrl(db));
  return { user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), host: u.hostname, port: u.port || '5432' };
}

/** Laravel only treats a path starting with / or \\ as absolute, so `C:\\x` becomes `\\x` (same drive). */
function driveRelative(path: string): string {
  return path.replace(/^[A-Za-z]:/, '');
}

function laravelEnv(): NodeJS.ProcessEnv {
  const d = dbParts();
  return {
    ...process.env,
    APP_ENV: 'production',
    APP_DEBUG: 'false',
    DB_CONNECTION: 'pgsql',
    DB_HOST: d.host,
    DB_PORT: d.port,
    DB_DATABASE: db,
    DB_USERNAME: d.user,
    DB_PASSWORD: d.password,
    CACHE_STORE: 'database',
    SESSION_DRIVER: 'database',
    QUEUE_CONNECTION: 'sync',
    LOG_CHANNEL: 'stderr',
    LOG_LEVEL: 'error',
    THROTTLE_API_PER_MINUTE: '10000000',
    THROTTLE_HEAVY_PER_MINUTE: '10000000',
    THROTTLE_CREATE_PER_MINUTE: '10000000',
    THROTTLE_EXPORT_PER_MINUTE: '10000000',
    APP_CONFIG_CACHE: driveRelative(join(scratch, 'config.php')),
    APP_ROUTES_CACHE: driveRelative(join(scratch, 'routes.php')),
  };
}

/**
 * Router + entry script in the scratch directory (same logic as Laravel's own server.php / public/index.php, minus the
 * per-request log line). With --persistent the entry sets PDO::ATTR_PERSISTENT on the pgsql connection; the repo is untouched.
 */
function writeLaravelEntry(): string {
  const root = laravelDir.replace(/\\/g, '/');
  const persist = persistent
    ? "$app->afterBootstrapping(\\Illuminate\\Foundation\\Bootstrap\\LoadConfiguration::class, fn ($app) => $app['config']->set('database.connections.pgsql.options', [PDO::ATTR_PERSISTENT => true]));\n"
    : '';
  const entry = `<?php
use Illuminate\\Http\\Request;
define('LARAVEL_START', microtime(true));
require '${root}/vendor/autoload.php';
$app = require_once '${root}/bootstrap/app.php';
${persist}$app->handleRequest(Request::capture());
`;
  const entryPath = join(scratch, 'index.php');
  writeFileSync(entryPath, entry);
  const routerPath = join(scratch, 'router.php');
  writeFileSync(
    routerPath,
    `<?php
$publicPath = getcwd();
$uri = urldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?? '');
if ($uri !== '/' && file_exists($publicPath.$uri)) { return false; }
require_once '${entryPath.replace(/\\/g, '/')}';
`,
  );
  return routerPath;
}

function nestEnv(port: number): NodeJS.ProcessEnv {
  const d = dbParts();
  return {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    DATABASE_URL: `postgresql://${encodeURIComponent(d.user)}:${encodeURIComponent(d.password)}@${d.host}:${d.port}/${db}?schema=public`,
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BETTER_AUTH_URL: `https://localhost:${port}`,
    FRONTEND_ORIGIN: 'https://localhost:5173',
    FRONTEND_URL: 'https://localhost:5173',
    TRUST_PROXY_HOPS: '1',
    MAIL_MAILER: 'smtp',
    MAIL_HOST: '127.0.0.1',
    MAIL_PORT: '1',
    THROTTLE_API_PER_MINUTE: '10000000',
    THROTTLE_HEAVY_PER_MINUTE: '10000000',
    THROTTLE_CREATE_PER_MINUTE: '10000000',
    THROTTLE_EXPORT_PER_MINUTE: '10000000',
    THROTTLE_ACCOUNT_UPDATES_PER_MINUTE: '10000000',
  };
}

async function waitHealthy(base: string, path: string): Promise<number> {
  const agent = new http.Agent({ keepAlive: false });
  const t0 = ms();
  for (;;) {
    const r = await once(agent, base, path, { Accept: 'application/json' }, 'GET');
    if (r.status === 200) return ms() - t0;
    if (ms() - t0 > 60_000) throw new Error(`${base}${path} did not become healthy`);
    await sleep(15);
  }
}

async function startServers(): Promise<Server> {
  mkdirSync(scratch, { recursive: true });
  const children: ChildProcess[] = [];
  const bases: string[] = [];
  let t0 = ms();
  if (target === 'laravel') {
    const env = laravelEnv();
    // Production-like Laravel without touching the repo: the caches go to a scratch directory (APP_*_CACHE overrides).
    execFileSync('php', ['artisan', 'config:cache'], { cwd: laravelDir, env, stdio: 'ignore' });
    // The export limiter (5/min) is hard-coded in config/safety360.php, not an env value: lift it in the cached copy (scratch dir only).
    const cachedConfig = join(scratch, 'config.php');
    writeFileSync(
      cachedConfig,
      readFileSync(cachedConfig, 'utf8').replace(/('exports' =>\s*array \([^)]*?'per_minute' => )5\b/s, '$110000000'),
    );
    execFileSync('php', ['artisan', 'route:cache'], { cwd: laravelDir, env, stdio: 'ignore' });
    const router = writeLaravelEntry();
    const ini = [
      'zend.assertions=-1',
      'opcache.enable_cli=1',
      'opcache.validate_timestamps=0',
      'opcache.memory_consumption=256',
      'opcache.max_accelerated_files=20000',
      'realpath_cache_size=4096K',
      'memory_limit=512M',
    ];
    const flags = ini.flatMap((v) => ['-d', v]);
    t0 = ms(); // start-up time excludes the artisan cache commands above
    for (let i = 0; i < procs; i++) {
      const port = basePort + i;
      children.push(spawn('php', [...flags, '-S', `127.0.0.1:${port}`, router], { cwd: join(laravelDir, 'public'), env, stdio: 'ignore' }));
      bases.push(`http://127.0.0.1:${port}`);
    }
    const first = await waitHealthy(bases[0], '/up');
    for (const b of bases.slice(1)) await waitHealthy(b, '/up');
    return { bases, children, startMs: ms() - t0, firstHealthMs: first };
  }
  const port = basePort;
  children.push(spawn(process.execPath, ['dist/main.js'], { cwd: backendNest, env: nestEnv(port), stdio: 'ignore' }));
  bases.push(`http://127.0.0.1:${port}`);
  const first = await waitHealthy(bases[0], '/health');
  return { bases, children, startMs: ms() - t0, firstHealthMs: first };
}

function stopServers(server: Server | null): void {
  for (const c of server?.children ?? []) {
    if (c.pid && c.exitCode === null) {
      try {
        execFileSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        /* already gone */
      }
    }
  }
  rmSync(scratch, { recursive: true, force: true });
}

// ---------------------------------------------------------------- sign in

async function signIn(base: string): Promise<{ cookie: string; headers: () => Record<string, string> }> {
  const client = new SpaClient(base, origin);
  const proxy: Record<string, string> = target === 'nest' ? { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '127.0.0.1' } : {};
  const c = await client.request('GET', '/sanctum/csrf-cookie', { headers: proxy });
  if (c.status !== 204) throw new Error(`csrf-cookie answered ${c.status}`);
  const l = await client.request('POST', '/login', { body: { email: ownerEmail, password: ownerPassword }, headers: proxy });
  if (l.status !== 200 && l.status !== 204) throw new Error(`login answered ${l.status}`);
  const cookie = client.cookieHeader();
  const xsrf = /XSRF-TOKEN=([^;]+)/.exec(cookie)?.[1];
  return {
    cookie,
    headers: () => ({
      Accept: 'application/json',
      Origin: origin,
      Referer: `${origin}/`,
      Cookie: cookie,
      ...(xsrf ? { 'X-XSRF-TOKEN': decodeURIComponent(xsrf) } : {}),
      ...proxy,
    }),
  };
}

// ---------------------------------------------------------------- query log (mode=queries)

async function admin(): Promise<Client> {
  const c = new Client({ connectionString: adminUrl('postgres') });
  await c.connect();
  return c;
}

async function setLogging(on: boolean): Promise<void> {
  const c = await admin();
  try {
    await c.query(on ? `ALTER DATABASE ${db} SET log_min_duration_statement = 0` : `ALTER DATABASE ${db} RESET log_min_duration_statement`);
  } finally {
    await c.end();
  }
}

async function logSize(c: Client): Promise<{ file: string; size: number }> {
  const f = await c.query<{ f: string }>('SELECT pg_current_logfile() AS f');
  const file = f.rows[0].f;
  const s = await c.query<{ size: string }>('SELECT (pg_stat_file($1)).size AS size', [file]);
  return { file, size: Number(s.rows[0].size) };
}

interface QueryStats {
  statements: number;
  dataStatements: number;
  dbMs: number;
  samples: string[];
}

function parseLog(text: string): QueryStats {
  let statements = 0;
  let dataStatements = 0;
  let dbMs = 0;
  const samples: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /LOG:\s+duration: ([\d.]+) ms\s+(statement|execute [^:]*): (.*)$/.exec(line);
    if (!m) continue;
    statements++;
    dbMs += Number(m[1]);
    const sql = m[3].trim();
    if (/^(select|insert|update|delete|with)\b/i.test(sql)) dataStatements++;
    samples.push(sql.replace(/\s+/g, ' ').slice(0, 110));
  }
  return { statements, dataStatements, dbMs: Math.round(dbMs * 100) / 100, samples };
}

// ---------------------------------------------------------------- main

async function clearCache(): Promise<void> {
  const c = new Client({ connectionString: adminUrl(db) });
  await c.connect();
  try {
    await c.query('DELETE FROM cache');
  } finally {
    await c.end();
  }
}

async function main(): Promise<void> {
  if (!['time', 'queries'].includes(mode)) throw new Error('--mode must be time or queries');
  let server: Server | null = null;
  if (mode === 'queries') await setLogging(true);
  const result: Record<string, unknown> = {
    target,
    mode,
    when: new Date().toISOString(),
    node: process.version,
    procs,
    persistentConnections: target === 'laravel' && persistent,
    config: { seq: seqCount, warm: warmCount, seconds },
  };
  try {
    server = await startServers();
    result.startMs = Math.round(server.startMs);
    result.firstHealthMs = Math.round(server.firstHealthMs);
    const bases = server.bases;
    const pids = server.children.map((c) => c.pid ?? 0);
    const session = await signIn(bases[0]);
    const headers = session.headers();
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    const first = await once(agent, bases[0], '/api/v1/me', headers, 'GET');
    result.firstAuthenticatedMs = Math.round(first.ms * 100) / 100;
    await sleep(2000);
    result.rssIdleMb = rssMb(pids);

    const list = ENDPOINTS.filter((e) => e.name.includes(only));
    let settingsBody: string | undefined;
    const rows: Record<string, unknown>[] = [];

    if (mode === 'queries') {
      const c = await admin();
      try {
        for (const e of list) {
          const body = await prepareBody(e, agent, bases[0], headers);
          for (const phase of e.cold ? (['cold', 'warm'] as const) : (['warm'] as const)) {
            if (phase === 'cold') await clearCache();
            else {
              await once(agent, bases[0], e.path, headers, e.method ?? 'GET', body);
              await once(agent, bases[0], e.path, headers, e.method ?? 'GET', body);
            }
            await sleep(300);
            const before = await logSize(c);
            const r = await once(agent, bases[0], e.path, headers, e.method ?? 'GET', body);
            await sleep(600);
            const after = await logSize(c);
            const text = await c.query<{ t: string }>('SELECT pg_read_file($1, $2, $3) AS t', [
              after.file,
              before.size,
              after.size - before.size,
            ]);
            rows.push({
              endpoint: e.name,
              phase,
              status: r.status,
              bytes: r.bytes,
              clientMs: Math.round(r.ms * 100) / 100,
              ...parseLog(text.rows[0].t),
            });
          }
        }
      } finally {
        await c.end();
      }
      result.queries = rows;
    } else {
      for (const e of list) {
        const method = e.method ?? 'GET';
        const body = await prepareBody(e, agent, bases[0], headers);
        if (e.method === 'PUT') settingsBody = body;
        let rr = 0;
        const pick = (): string => bases[rr++ % bases.length];
        for (let i = 0; i < warmCount; i++) await once(agent, pick(), e.path, headers, method, body);
        const lat: number[] = [];
        let bad = 0;
        let bytes = 0;
        let errorBody: string | undefined;
        const statuses = new Set<number>();
        for (let i = 0; i < seqCount; i++) {
          const r = await once(agent, pick(), e.path, headers, method, body);
          lat.push(r.ms);
          statuses.add(r.status);
          bytes = r.bytes;
          if (r.status !== 200) {
            bad++;
            errorBody ??= r.snippet;
          }
        }
        const row: Record<string, unknown> = {
          endpoint: e.name,
          status: [...statuses].join(','),
          bytes,
          nonOk: bad,
          errorBody,
          seq: stats(lat),
        };
        if (e.cold) {
          const cold: number[] = [];
          for (let i = 0; i < 30; i++) {
            await clearCache();
            const r = await once(agent, bases[0], e.path, headers, method, body);
            cold.push(r.status === 200 ? r.ms : NaN);
          }
          row.cold = stats(cold.filter((x) => !Number.isNaN(x)));
        }
        if (e.conc) {
          row.concurrency = {};
          for (const level of [10, 50]) {
            row.concurrency = { ...(row.concurrency as object), [level]: await loadScenario(bases, e, method, body, headers, level) };
          }
        }
        rows.push(row);
        console.log(
          `${target} ${e.name}: p50=${stats(lat).p50}ms p95=${stats(lat).p95}ms status=${[...statuses].join(',')} bytes=${bytes}`,
        );
      }
      void settingsBody;
      result.endpoints = rows;
      result.rssAfterLoadMb = rssMb(pids);
    }
  } finally {
    stopServers(server);
    if (mode === 'queries') await setLogging(false);
  }
  writeFileSync(outFile, JSON.stringify(result, null, 2));
  console.log(`Wrote ${outFile}`);
}

async function prepareBody(e: Endpoint, agent: http.Agent, base: string, headers: Record<string, string>): Promise<string | undefined> {
  if (e.method !== 'PUT') return undefined;
  const get = await new Promise<string>((res) => {
    const url = new URL(base + e.path);
    http.get({ agent, host: url.hostname, port: url.port, path: url.pathname, headers }, (r) => {
      let t = '';
      r.on('data', (c: Buffer) => (t += c.toString('utf8')));
      r.on('end', () => res(t));
    });
  });
  const parsed = JSON.parse(get) as { data: unknown };
  return JSON.stringify(parsed.data);
}

async function loadScenario(
  bases: string[],
  e: Endpoint,
  method: string,
  body: string | undefined,
  headers: Record<string, string>,
  level: number,
): Promise<Record<string, unknown>> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: level });
  const lat: number[] = [];
  let errors = 0;
  let nonOk = 0;
  let n = 0;
  const startedAt = ms();
  const end = startedAt + seconds * 1000;
  await Promise.all(
    Array.from({ length: level }, async () => {
      while (ms() < end) {
        const r = await once(agent, bases[n++ % bases.length], e.path, headers, method, body);
        if (r.status === 0) errors++;
        else {
          if (r.status !== 200) nonOk++;
          lat.push(r.ms);
        }
      }
    }),
  );
  const elapsed = (ms() - startedAt) / 1000;
  agent.destroy();
  const s = stats(lat);
  return {
    rps: Math.round((lat.length / elapsed) * 10) / 10,
    p50: s.p50,
    p95: s.p95,
    p99: s.p99,
    max: s.max,
    requests: lat.length,
    connectionErrors: errors,
    nonOkResponses: nonOk,
  };
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
