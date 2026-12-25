/**
 * Architecture check: code that reads or writes an AREA-SCOPED table must go through AreaAccessService (visibleTo /
 * findVisibleOrFail / authorize), otherwise a viewer could see another area's records (Laravel: AreaScoped::visibleTo).
 *
 * "Area scoped" = a model of prisma/schema.prisma with an `area_id` column (read from the schema, so a table added by a
 * later re-pull is covered automatically). A file that touches such a model must either mention one of the helpers or carry
 * `@area-scope-exempt: <reason>` (owner-only / global reads). Raw SQL on those tables counts too.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');

/** Models with an area_id column. `user_areas` is the pivot that DEFINES the scope, not a scoped record. */
export function areaScopedModels(schema: string): string[] {
  const models: string[] = [];
  for (const match of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    if (/^\s+area_id\s/m.test(match[2]) && match[1] !== 'user_areas') models.push(match[1]);
  }
  return models;
}

const OPERATIONS =
  'findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|count|aggregate|groupBy|create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany|findRaw';
const HELPERS = /\b(visibleTo|scopedWhere|findVisibleOrFail|authorize|canAccess)\(/;
const FILE_EXEMPT = /@area-scope-exempt:/;
/** A comment right above (or on) a single call exempts just that call: `// @area-scope-exempt: reason`. */
const CALL_EXEMPT = /@area-scope-exempt:/;

/** Index of the `)` that closes the `(` at `open` (string / template aware enough for source code; -1 if unbalanced). */
function closingParen(source: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Start of the class member / top-level function that contains `index`: the nearest previous line at indentation 0 or 2 that
 * opens a block (ends with `{` or `=> {`) and is not a closing line, a decorator or a comment. Scope variables
 * (`const scope = await this.areas.visibleTo(user)`) live in that member, above the query.
 */
function memberStart(source: string, index: number): number {
  const lines = source.slice(0, index).split('\n');
  let offset = source.slice(0, index).length;
  for (let i = lines.length - 1; i >= 0; i--) {
    offset -= lines[i].length + 1;
    if (
      /^( {0,2})[A-Za-z_$@]/.test(lines[i]) &&
      /[{(]\s*$|=>\s*\{?\s*$/.test(lines[i].replace(/\r$/, '')) &&
      !/^\s*(@|\/\/|\*)/.test(lines[i])
    ) {
      return Math.max(offset, 0);
    }
  }
  return 0;
}

interface ScopeCall {
  model: string;
  index: number;
  end: number;
}

/** Every access to a scoped model: Prisma delegates through any receiver, `table('model')` lookups and raw SQL. */
function scopedCalls(source: string, models: string[]): ScopeCall[] {
  const calls: ScopeCall[] = [];
  const raw = /\$(?:queryRaw|executeRaw)(?:Unsafe)?|Prisma\.(?:sql|raw)\b/.test(source);
  for (const model of models) {
    const patterns = [
      new RegExp(`\\.${model}\\.(?:${OPERATIONS})\\(`, 'g'), // this.prisma.model.find..(  this.prisma.db.model.  tx.model.  ctx.model.
      new RegExp(`\\b(?:prisma|tx|client|db)\\.${model}\\.(?:${OPERATIONS})\\(`, 'g'),
      new RegExp(`table\\(\\s*['"]${model}['"]\\s*\\)`, 'g'), // tables.table('model')
      new RegExp(`\\[\\s*['"]${model}['"]\\s*\\]`, 'g'), // delegates['model']
    ];
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        const open = source.indexOf('(', match.index);
        const close = match[0].endsWith('(') ? closingParen(source, open) : match.index + match[0].length;
        calls.push({ model, index: match.index, end: close === -1 ? source.length : close });
      }
    }
    if (raw) {
      for (const match of source.matchAll(new RegExp(`\\b(?:FROM|JOIN|UPDATE|INTO)\\s+"?${model}"?\\b`, 'gi'))) {
        calls.push({ model, index: match.index, end: match.index + match[0].length });
      }
    }
  }
  return calls;
}

/**
 * The scoped models a source file touches without a scope helper (empty when fine). Checked PER CALL: the helper must appear
 * in the same class member / function as the query (a second, unscoped method in a file that scopes another one is flagged).
 * A file-level `@area-scope-exempt: reason` comment exempts the whole file (owner-only / global reads), a comment within 6 lines
 * above a call exempts that call only.
 */
export function scopeViolations(source: string, models: string[]): string[] {
  if (FILE_EXEMPT.test(source.split('\n').slice(0, 40).join('\n'))) return [];
  const hit = new Set<string>();
  for (const call of scopedCalls(source, models)) {
    const unit = source.slice(memberStart(source, call.index), call.end + 1);
    const above = source.slice(0, call.index).split('\n').slice(-7).join('\n'); // the call's line and the 6 above it
    if (HELPERS.test(unit) || CALL_EXEMPT.test(above)) continue;
    hit.add(call.model);
  }
  return [...hit];
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : [];
  });
}

import { MASTER_SLUGS, buildMasterDefs } from '../../src/master/master.defs';
import type { ClockService } from '../../src/common/clock/clock.service';
import type { PrismaService } from '../../src/prisma/prisma.service';

describe('area scoping is applied by every repository / service that touches an area-scoped table', () => {
  const models = areaScopedModels(readFileSync(join(ROOT, 'prisma', 'schema.prisma'), 'utf8'));

  it('reads the scoped models from the schema', () => {
    expect(models).toEqual(
      expect.arrayContaining(['equipment', 'incidents', 'workers', 'tbm_sessions', 'tech_activities', 'tech_doc_folders']),
    );
    expect(models).not.toContain('user_areas');
    expect(models).not.toContain('areas');
  });

  it('the detector flags unscoped access and accepts the helpers (self-test)', () => {
    expect(scopeViolations('await this.prisma.equipment.findMany({})', models)).toEqual(['equipment']);
    expect(scopeViolations('await tx.incidents.update({})', models)).toEqual(['incidents']);
    expect(scopeViolations('this.prisma.$queryRaw`SELECT * FROM tbm_sessions`', models)).toEqual(['tbm_sessions']);
    expect(scopeViolations('this.prisma.equipment.findMany({ where: await this.areas.visibleTo(user) })', models)).toEqual([]);
    expect(scopeViolations('// @area-scope-exempt: owner-only export\nthis.prisma.equipment.count()', models)).toEqual([]);
    // more receivers / forms
    expect(scopeViolations('await this.prisma.db.workers.findMany({})', models)).toEqual(['workers']);
    expect(scopeViolations('await this.repo.workers.updateMany({})', models)).toEqual(['workers']);
    expect(scopeViolations("tables.table('equipment').findFirst({})", models)).toEqual(['equipment']);
    expect(scopeViolations('const d = this.prisma.db["incidents"];', models)).toEqual(['incidents']);
    expect(scopeViolations('await this.prisma.$queryRawUnsafe(`DELETE FROM workers`)', models)).toEqual(['workers']);
    expect(scopeViolations('this.prisma.areas.findMany({})', models)).toEqual([]); // `areas` has no area_id

    // per call, not per file: one scoped method does not excuse an unscoped one in the same file
    const mixed = [
      'class A {',
      '  async ok(user: U) {',
      '    return this.prisma.equipment.findMany({ where: await this.areas.visibleTo(user) });',
      '  }',
      '',
      '  async leak() {',
      '    return this.prisma.equipment.findMany({});',
      '  }',
      '}',
    ].join('\n');
    expect(scopeViolations(mixed, models)).toEqual(['equipment']);
    expect(
      scopeViolations(
        mixed.replace('leak()', 'ok2()').replace('findMany({})', 'findMany({ where: await this.areas.scopedWhere(u, {}) })'),
        models,
      ),
    ).toEqual([]);
    const scopeAbove =
      '  async list(user: U) {\n    const scope = await this.areas.visibleTo(user);\n    return this.prisma.equipment.findMany({ where: scope });\n  }';
    expect(scopeViolations(scopeAbove, models)).toEqual([]); // the scope variable lives in the same method
    expect(
      scopeViolations('  async x() {\n    // @area-scope-exempt: owner dashboard\n    return this.prisma.equipment.count();\n  }', models),
    ).toEqual([]);
  });

  it('no file in src/ touches a scoped table without the area helpers', () => {
    const offenders = sourceFiles(SRC)
      .map((file) => ({ file: relative(ROOT, file).replace(/\\/g, '/'), hit: scopeViolations(readFileSync(file, 'utf8'), models) }))
      .filter((entry) => entry.hit.length > 0);
    expect(offenders).toEqual([]);
  });
});

describe('generic master definitions (dynamic delegates evade the source scan above)', () => {
  const models = areaScopedModels(readFileSync(join(ROOT, 'prisma', 'schema.prisma'), 'utf8'));
  const defs = buildMasterDefs({} as PrismaService, {} as ClockService);

  it('defines every slug exactly once', () => {
    expect(defs.map((d) => d.slug).sort()).toEqual([...MASTER_SLUGS].sort());
  });

  it('every definition whose table has an area_id declares areaScoped (and no other one does)', () => {
    for (const def of defs) expect([def.slug, def.areaScoped === true]).toEqual([def.slug, models.includes(def.model)]);
  });
});
