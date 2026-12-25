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
  'findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|count|aggregate|groupBy|create|createMany|update|updateMany|upsert|delete|deleteMany';
const HELPERS = /\b(visibleTo|findVisibleOrFail|authorize|canAccess)\(|@area-scope-exempt:/;

/** The scoped models a source file touches without using a scope helper (empty when fine). */
export function scopeViolations(source: string, models: string[]): string[] {
  if (HELPERS.test(source)) return [];
  const hit = new Set<string>();
  for (const model of models) {
    const delegate = new RegExp(`\\b(?:prisma|tx|client|db)\\.${model}\\.(?:${OPERATIONS})\\(`);
    const raw = new RegExp(`\\b(?:FROM|JOIN|UPDATE|INTO)\\s+"?${model}"?\\b`, 'i');
    if (delegate.test(source) || (/\$(queryRaw|executeRaw)/.test(source) && raw.test(source))) hit.add(model);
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
    expect(scopeViolations('this.prisma.areas.findMany({})', models)).toEqual([]); // `areas` has no area_id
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
