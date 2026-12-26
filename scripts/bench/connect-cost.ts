/**
 * Diagnostic for M11c: how long does ONE new Postgres connection cost on this machine (node-postgres and PHP PDO)?
 * A PHP request opens its own connection; a Nest process keeps a pool. Uses the benchmark database only.
 *
 *   npx ts-node scripts/bench/connect-cost.ts [--n=10] [--out=file.json]
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { Client } from 'pg';
import { LARAVEL_DB, adminUrl } from './setup-db';

const arg = (name: string, fallback: string): string =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const n = Number(arg('n', '10'));
const out = arg('out', '');

const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
const round = (x: number): number => Math.round(x * 10) / 10;

async function main(): Promise<void> {
  const url = adminUrl(LARAVEL_DB);
  const node: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = process.hrtime.bigint();
    const c = new Client({ connectionString: url });
    await c.connect();
    await c.query('SELECT 1');
    node.push(Number(process.hrtime.bigint() - t0) / 1e6);
    await c.end();
  }
  const u = new URL(url);
  const php = `$n=(int)getenv('N');$r=[];for($i=0;$i<$n;$i++){$t=microtime(true);$c=new PDO('pgsql:host='.getenv('H').';port='.getenv('P').';dbname='.getenv('D'),getenv('U'),getenv('W'));$c->query('select 1')->fetchAll();$r[]=(microtime(true)-$t)*1000;}echo json_encode($r);`;
  const raw = execFileSync('php', ['-r', php], {
    encoding: 'utf8',
    env: {
      ...process.env,
      N: String(n),
      H: u.hostname,
      P: u.port || '5432',
      D: LARAVEL_DB,
      U: decodeURIComponent(u.username),
      W: decodeURIComponent(u.password),
    },
  });
  const pdo = JSON.parse(raw) as number[];
  const result = { n, nodePgNewConnectionMsMedian: round(median(node)), phpPdoNewConnectionMsMedian: round(median(pdo)) };
  console.log(result);
  if (out) writeFileSync(out, JSON.stringify(result, null, 2));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
