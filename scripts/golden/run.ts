/**
 * M11a golden diff runner: signs in to the Laravel oracle and to Nest (same data), calls every probe on both and reports
 * every structural difference (key order, number vs string, number spelling, timestamp spelling, status codes, error shapes).
 *
 *   GOLDEN_OWNER_EMAIL=.. GOLDEN_OWNER_PASSWORD=.. GOLDEN_VIEWER_EMAIL=.. GOLDEN_VIEWER_PASSWORD=.. \
 *   npx ts-node scripts/golden/run.ts [--laravel=http://127.0.0.1:8013] [--nest=http://127.0.0.1:8014] [--out=report.json] [--only=substring]
 *
 * Needs both servers running on the same data (scripts/golden/README.md). Credentials come from the environment only.
 */
import { writeFileSync } from 'node:fs';
import { compareJson, shape, type Diff } from './lib/compare';
import { SpaClient, type Reply } from './lib/client';
import { parseRawJson, RawObject, toPlain, type RawValue } from './lib/raw-json';
import { summariseXlsx } from './lib/xlsx';
import { DETAIL_LISTS, SUB_RESOURCES, staticProbes, type Actor, type Probe } from './endpoints';
import { IGNORED_PATHS } from './ignore';

const arg = (name: string, fallback: string): string =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in the environment.`);
  return value;
};

interface Result {
  probe: Probe;
  bytes: number;
  laravelStatus: number;
  nestStatus: number;
  diffs: Diff[];
}

function parseJson(reply: Reply): RawValue | undefined {
  if (!reply.text.trim()) return undefined;
  try {
    return parseRawJson(reply.text);
  } catch {
    return undefined;
  }
}

/** First `id` of a list payload (`data[0].id`, `[0].id`, or the first `files[0].id` of a browse payload). */
function firstId(reply: Reply): string | null {
  const plain = parseJson(reply) ? toPlain(parseJson(reply) as RawValue) : null;
  const take = (list: unknown): string | null => {
    if (Array.isArray(list) && list[0] && typeof list[0] === 'object' && 'id' in list[0]) return String((list[0] as { id: unknown }).id);
    return null;
  };
  if (Array.isArray(plain)) return take(plain);
  if (plain && typeof plain === 'object') {
    const record = plain as Record<string, unknown>;
    return take(record.data) ?? take(record.files) ?? take((record.data as Record<string, unknown> | undefined)?.files);
  }
  return null;
}

async function compareReplies(probe: Probe, a: Reply, b: Reply): Promise<Diff[]> {
  const diffs: Diff[] = [];
  const meta = (kind: Diff['kind'], path: string, left: string, right: string): void =>
    void diffs.push({ kind, path, laravel: left, nest: right });
  if (a.status !== b.status) meta('value', '$status', String(a.status), String(b.status));
  if (a.contentType !== b.contentType) meta('value', '$content-type', a.contentType || '(none)', b.contentType || '(none)');
  if (a.status === 405 || b.status === 405) {
    if (a.allow.split(/,\s*/).sort().join(',') !== b.allow.split(/,\s*/).sort().join(','))
      meta('value', '$allow', a.allow || '(none)', b.allow || '(none)');
  }
  if (probe.kind === 'xlsx' && a.status === 200 && b.status === 200) {
    const norm = (d: string): string => d.replace(/\d{8}(-\d{6})?/g, 'YYYYMMDD');
    if (norm(a.disposition) !== norm(b.disposition)) meta('value', '$content-disposition', a.disposition, b.disposition);
    const [sa, sb] = [await summariseXlsx(a.body), await summariseXlsx(b.body)];
    const text = (s: unknown): string => JSON.stringify(s);
    if (sa.map((s) => s.name).join('|') !== sb.map((s) => s.name).join('|'))
      meta('value', '$sheets', text(sa.map((s) => s.name)), text(sb.map((s) => s.name)));
    sa.forEach((s, n) => {
      const t = sb[n];
      if (!t) return;
      if (s.header.join('|') !== t.header.join('|')) meta('value', `$sheet[${n}].header`, text(s.header), text(t.header));
      if (s.rows !== t.rows) meta('array_length', `$sheet[${n}].rows`, String(s.rows), String(t.rows));
      if (s.firstRow.join('|') !== t.firstRow.join('|')) meta('value', `$sheet[${n}].firstRow`, text(s.firstRow), text(t.firstRow));
    });
    return diffs;
  }
  const ja = parseJson(a);
  const jb = parseJson(b);
  if (ja !== undefined && jb !== undefined) {
    diffs.push(...compareJson(ja, jb, { ignore: IGNORED_PATHS }));
  } else if (a.text !== b.text && a.contentType !== 'text/html') {
    meta('value', '$body', a.text.slice(0, 120) || '(empty)', b.text.slice(0, 120) || '(empty)');
  }
  return diffs;
}

/** The two servers listen on different ports; links in the bodies are compared without the origin. */
function hostless(text: string, base: string): string {
  return text.split(base).join('http://golden.local').split(base.replace(/\//g, '\\/')).join('http://golden.local');
}

async function main(): Promise<void> {
  const laravelBase = arg('laravel', 'http://127.0.0.1:8013');
  const nestBase = arg('nest', 'http://127.0.0.1:8014');
  const only = arg('only', '');
  const out = arg('out', '');

  const pair = async (as: Actor): Promise<[SpaClient, SpaClient]> => {
    const clients: [SpaClient, SpaClient] = [new SpaClient(laravelBase), new SpaClient(nestBase)];
    for (const client of clients) {
      if (as === 'guest') await client.csrf();
      else if (as === 'owner') await client.login(need('GOLDEN_OWNER_EMAIL'), need('GOLDEN_OWNER_PASSWORD'));
      else await client.login(need('GOLDEN_VIEWER_EMAIL'), need('GOLDEN_VIEWER_PASSWORD'));
    }
    return clients;
  };
  const sessions: Record<Actor, [SpaClient, SpaClient]> = {
    owner: await pair('owner'),
    viewer: await pair('viewer'),
    guest: await pair('guest'),
  };

  const results: Result[] = [];
  const replies = new Map<string, Reply>();
  const run = async (probe: Probe): Promise<void> => {
    const [l, n] = sessions[probe.as];
    const options = { body: probe.body, xsrf: probe.noXsrf ? false : undefined };
    const a = await l.request(probe.method, probe.path, options);
    const b = await n.request(probe.method, probe.path, options);
    a.text = hostless(a.text, laravelBase);
    b.text = hostless(b.text, nestBase);
    if (probe.method === 'GET') replies.set(`${probe.as}:${probe.path}`, a);
    results.push({ probe, bytes: a.body.length, laravelStatus: a.status, nestStatus: b.status, diffs: await compareReplies(probe, a, b) });
  };

  const phase1 = staticProbes().filter((p) => p.path.includes(only));
  for (const probe of phase1) await run(probe);

  // phase 2: details and sub-resources of the first row of each list (ids from the Laravel list)
  const idOf = (base: string): string | null => {
    const reply = replies.get(`owner:/api/v1/${base}`);
    return reply ? firstId(reply) : null;
  };
  const derived: Probe[] = [];
  const addGet = (group: string, path: string, as: Actor = 'owner'): void => void derived.push({ group, method: 'GET', path, as });
  for (const base of DETAIL_LISTS) {
    const id = idOf(base);
    if (id) {
      addGet(`/api/v1/${base}/{id}`, `/api/v1/${base}/${id}`);
      if (['workers', 'tech-activities', 'incidents'].includes(base)) addGet(`/api/v1/${base}/{id}`, `/api/v1/${base}/${id}`, 'viewer');
    }
    addGet(`/api/v1/${base}/{id}`, `/api/v1/${base}/999999`);
    addGet(`/api/v1/${base}/{id}`, `/api/v1/${base}/abc`);
  }
  for (const [base, tpl] of SUB_RESOURCES) {
    const id = idOf(base);
    if (id) addGet(`/api/v1/${tpl}`, `/api/v1/${tpl.replace('{id}', id)}`);
    addGet(`/api/v1/${tpl}`, `/api/v1/${tpl.replace('{id}', '999999')}`);
  }
  const browse = replies.get('owner:/api/v1/tech-docs/browse');
  const fileId = browse ? firstId(browse) : null;
  if (fileId) {
    for (const tail of ['', '/download', '/preview'])
      addGet(`/api/v1/tech-docs/files/{id}${tail}`, `/api/v1/tech-docs/files/${fileId}${tail}`);
  }
  for (const probe of derived.filter((p) => p.path.includes(only))) await run(probe);

  // sign-in error shapes (fresh guest sessions, so the signed-in ones stay valid)
  const loginProbes: Array<[string, unknown, boolean]> = [
    ['empty body', {}, true],
    ['bad email', { email: 'nope', password: 'x' }, true],
    ['wrong password', { email: need('GOLDEN_OWNER_EMAIL'), password: 'definitely-wrong-1' }, true],
    ['unknown user', { email: 'nobody@golden.test', password: 'definitely-wrong-1' }, true],
    ['no CSRF header', { email: need('GOLDEN_OWNER_EMAIL'), password: 'definitely-wrong-1' }, false],
  ];
  if (!only) {
    for (const [label, body, xsrf] of loginProbes) {
      const l = new SpaClient(laravelBase);
      const n = new SpaClient(nestBase);
      await l.csrf();
      await n.csrf();
      const a = await l.request('POST', '/login', { body, xsrf });
      const b = await n.request('POST', '/login', { body, xsrf });
      a.text = hostless(a.text, laravelBase);
      b.text = hostless(b.text, nestBase);
      results.push({
        bytes: a.body.length,
        probe: { group: `POST /login (${label})`, method: 'POST', path: '/login', as: 'guest' },
        laravelStatus: a.status,
        nestStatus: b.status,
        diffs: await compareReplies({ group: '', method: 'POST', path: '/login', as: 'guest' }, a, b),
      });
    }
  }

  // report
  const grouped = new Map<string, { count: number; endpoints: Set<string>; example: Diff }>();
  for (const result of results) {
    for (const diff of result.diffs) {
      const key = `${diff.kind}\u0000${result.probe.group}\u0000${shape(diff.path)}`;
      const entry = grouped.get(key) ?? { count: 0, endpoints: new Set<string>(), example: diff };
      entry.count++;
      entry.endpoints.add(result.probe.path);
      grouped.set(key, entry);
    }
  }
  const differing = results.filter((r) => r.diffs.length > 0);
  console.log(
    `Probes compared: ${results.length}; probes with at least one difference: ${differing.length}; distinct difference shapes: ${grouped.size}`,
  );
  const statusPairs = new Map<string, number>();
  for (const r of results)
    statusPairs.set(`${r.laravelStatus}->${r.nestStatus}`, (statusPairs.get(`${r.laravelStatus}->${r.nestStatus}`) ?? 0) + 1);
  console.log(`Status pairs (laravel->nest): ${[...statusPairs.entries()].map(([k, v]) => `${k} x${v}`).join(', ')}`);
  for (const [key, entry] of [...grouped.entries()].sort()) {
    const [kind, group, path] = key.split('\u0000');
    console.log(
      `\n[${kind}] ${group} :: ${path}  (x${entry.count}, e.g. ${[...entry.endpoints][0]})\n   laravel: ${entry.example.laravel}\n   nest:    ${entry.example.nest}`,
    );
  }
  if (out) {
    writeFileSync(
      out,
      JSON.stringify(
        {
          compared: results.length,
          differing: differing.length,
          shapes: grouped.size,
          results: results.map((r) => ({
            group: r.probe.group,
            method: r.probe.method,
            path: r.probe.path,
            as: r.probe.as,
            bytes: r.bytes,
            laravel: r.laravelStatus,
            nest: r.nestStatus,
            diffs: r.diffs,
          })),
        },
        null,
        1,
      ),
    );
    console.log(`\nFull report: ${out}`);
  }
  void RawObject;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
