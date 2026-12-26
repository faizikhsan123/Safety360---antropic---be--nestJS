/**
 * Turns the JSON files of bench.ts into markdown tables.
 *
 *   npx ts-node scripts/bench/report.ts <dir with nest.json laravel.json laravel-persistent.json [laravel-4proc.json ...]>
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Seq {
  n: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}
interface Conc {
  rps: number;
  p50: number;
  p95: number;
  p99: number;
  connectionErrors: number;
  nonOkResponses: number;
}
interface Row {
  endpoint: string;
  status: string;
  bytes: number;
  nonOk: number;
  seq: Seq;
  cold?: Seq;
  concurrency?: Record<string, Conc>;
}
interface Run {
  startMs: number;
  firstHealthMs: number;
  firstAuthenticatedMs: number;
  rssIdleMb: number;
  rssAfterLoadMb: number;
  endpoints: Row[];
}
interface QueryRow {
  endpoint: string;
  phase: string;
  statements: number;
  dataStatements: number;
  dbMs: number;
  clientMs: number;
}

const dir = process.argv[2];
if (!dir) throw new Error('Usage: report.ts <dir>');
const load = <T>(name: string): T | null => (existsSync(join(dir, name)) ? (JSON.parse(readFileSync(join(dir, name), 'utf8')) as T) : null);
const nest = load<Run>('nest.json');
const lv = load<Run>('laravel.json');
const lvp = load<Run>('laravel-persistent.json');
const ratio = (a: number, b: number): string => (b > 0 ? `${(a / b).toFixed(1)}x` : '-');
const find = (run: Run | null, name: string): Row | undefined => run?.endpoints.find((e) => e.endpoint === name);

if (nest && lv) {
  console.log('\n### Sequential (concurrency 1), ms\n');
  console.log(
    '| Endpoint | Laravel p50 | Laravel p95 | Laravel+persistent-DB p50 | Nest p50 | Nest p95 | Laravel/Nest p50 | Laravel+persistent/Nest p50 | status L/Lp/N | bytes L/N |',
  );
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const n of nest.endpoints) {
    const l = find(lv, n.endpoint);
    const p = find(lvp, n.endpoint);
    if (!l) continue;
    console.log(
      `| ${n.endpoint} | ${l.seq.p50} | ${l.seq.p95} | ${p?.seq.p50 ?? '-'} | ${n.seq.p50} | ${n.seq.p95} | ${ratio(l.seq.p50, n.seq.p50)} | ${p ? ratio(p.seq.p50, n.seq.p50) : '-'} | ${l.status}/${p?.status ?? '-'}/${n.status} | ${l.bytes}/${n.bytes} |`,
    );
  }
  console.log('\n### Cold cache (cache table emptied before every request, 30 samples), ms\n');
  console.log('| Endpoint | Laravel p50 | Laravel+persistent p50 | Nest p50 | warm Laravel p50 | warm Nest p50 |');
  console.log('|---|---|---|---|---|---|');
  for (const n of nest.endpoints.filter((e) => e.cold)) {
    const l = find(lv, n.endpoint);
    const p = find(lvp, n.endpoint);
    console.log(`| ${n.endpoint} | ${l?.cold?.p50 ?? '-'} | ${p?.cold?.p50 ?? '-'} | ${n.cold?.p50} | ${l?.seq.p50} | ${n.seq.p50} |`);
  }
  console.log('\n### Percentiles, all endpoints (ms): p50 / p95 / p99 / mean / max\n');
  console.log('| Endpoint | Laravel | Laravel+persistent | Nest |');
  console.log('|---|---|---|---|');
  const f = (s?: Seq): string => (s ? `${s.p50} / ${s.p95} / ${s.p99} / ${s.mean} / ${s.max}` : '-');
  for (const n of nest.endpoints)
    console.log(`| ${n.endpoint} | ${f(find(lv, n.endpoint)?.seq)} | ${f(find(lvp, n.endpoint)?.seq)} | ${f(n.seq)} |`);

  console.log('\n### Concurrency, req/s (p95 ms, errors+non-200)\n');
  const variants: Array<[string, Run | null]> = [
    ['Laravel 1 proc', lv],
    ['Laravel+persistent 1 proc', lvp],
    ['Laravel 4 procs', load<Run>('laravel-4proc.json')],
    ['Laravel+persistent 4 procs', load<Run>('laravel-persistent-4proc.json')],
    ['Nest', nest],
  ];
  for (const level of ['10', '50']) {
    console.log(`\nConcurrency ${level}\n`);
    console.log(`| Endpoint | ${variants.map(([n]) => n).join(' | ')} |`);
    console.log(`|---|${variants.map(() => '---').join('|')}|`);
    for (const n of nest.endpoints.filter((e) => e.concurrency)) {
      const cells = variants.map(([, run]) => {
        const c = find(run, n.endpoint)?.concurrency?.[level];
        return c ? `${c.rps} (${c.p95}; ${c.connectionErrors}+${c.nonOkResponses})` : '-';
      });
      console.log(`| ${n.endpoint} | ${cells.join(' | ')} |`);
    }
  }
  console.log('\n### Start-up and memory\n');
  console.log(
    '| | time until listening/healthy (ms) | first /health request (ms) | first authenticated /me (ms) | RSS idle (MB) | RSS after load (MB) |',
  );
  console.log('|---|---|---|---|---|---|');
  for (const [name, run] of variants) {
    if (run)
      console.log(
        `| ${name} | ${run.startMs} | ${run.firstHealthMs} | ${run.firstAuthenticatedMs} | ${run.rssIdleMb} | ${run.rssAfterLoadMb} |`,
      );
  }
}

const qn = load<{ queries: QueryRow[] }>('nest-queries.json');
const ql = load<{ queries: QueryRow[] }>('laravel-queries.json');
if (qn && ql) {
  console.log('\n### Database work per request (one warm request; statements counted in the Postgres log)\n');
  console.log('| Endpoint | phase | Laravel data stmts (total) | Laravel DB ms | Nest data stmts (total) | Nest DB ms |');
  console.log('|---|---|---|---|---|---|');
  for (const n of qn.queries) {
    const l = ql.queries.find((q) => q.endpoint === n.endpoint && q.phase === n.phase);
    if (l)
      console.log(
        `| ${n.endpoint} | ${n.phase} | ${l.dataStatements} (${l.statements}) | ${l.dbMs} | ${n.dataStatements} (${n.statements}) | ${n.dbMs} |`,
      );
  }
}
const cc = load<Record<string, number>>('connect.json');
if (cc)
  console.log(
    `\nNew Postgres connection (median of ${cc.n}): node-postgres ${cc.nodePgNewConnectionMsMedian} ms, PHP PDO ${cc.phpPdoNewConnectionMsMedian} ms`,
  );
