/**
 * @area-scope-exempt: every query here is scoped by `visibleAreaIds()` (the two root areas GAS / IC intersected with the user's
 * area ids from AreaAccessService.areaIds), the exact rule of Laravel `TechDocService::visibleAreaIds`; a lookup by id outside
 * that set is a 404. Row locks (`FOR UPDATE`) only run after such a lookup.
 */
import { randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { RequestContext } from '../common/context/request-context';
import { uniqueViolationErrors } from '../common/filters/unique-violation';
import { toLaravelIso } from '../common/http/laravel-date';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { check, getPath, validate, type RuleFn } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma, type areas, type tech_doc_files, type tech_doc_folders } from '../generated/prisma/client';
import { normalizeQuery } from '../training/normalize-query';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import type { UploadedTemp } from '../attachments/upload.interceptor';
import { PDF_MIME, TECH_DOCS, TECH_DOC_FOLDER_MORPH } from './tech-docs.constants';

export type Json = Record<string, unknown>;
type Tx = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];
/** Anything that can run a raw query: the pool or a transaction. */
type Queryable = Pick<PrismaService, '$queryRaw'>;
type FolderRow = tech_doc_folders;
type FileRow = tech_doc_files;
type Kind = 'folder' | 'file';

const MAX_DEPTH_SCAN = 50;
const PDF_SIGNATURE = Buffer.from('%PDF-');
const UPLOAD_FAILED = `The file could not be uploaded. PDF files up to ${TECH_DOCS.maxFileMb} MB are allowed.`;

const notFound = (model: string, id: unknown): NotFoundException =>
  new NotFoundException(`No query results for model [App\\Models\\${model}] ${String(id)}`);

const isBlank = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0);

/** `required_without:<other>` (implicit): required when the other field is absent / blank. */
const requiredWithout = (other: string): RuleFn => {
  const rule: RuleFn = (value, ctx) => {
    if (!isBlank(value) || !isBlank(getPath(ctx.input, other).value)) return null;
    const label = (name: string) => name.replace(/_/g, ' ');
    return ctx.message('required_without', `The ${label(ctx.path)} field is required when ${label(other)} is not present.`);
  };
  rule.implicit = true;
  return rule;
};

/** `present`: the key must be sent (null is fine). */
const present: RuleFn = (_value, ctx) =>
  getPath(ctx.input, ctx.path).present ? null : ctx.message('present', `The ${ctx.path.replace(/_/g, ' ')} field must be present.`);
present.implicit = true;

const NAME_RULES = ['required', 'string', `max:${TECH_DOCS.maxNameLength}`];

/**
 * Tech Docs: a Drive-like PDF library with two virtual roots (areas GAS = "Gas" and IC = "ER"). Port of Laravel `TechDocService`.
 *
 *  - Access = the area of the root. A user only sees and changes the roots of their own areas (owner: both). Anything in another
 *    area behaves as missing (404, no IDOR). Permissions (techdoc.view / techdoc.manage) are checked by the route decorators.
 *  - Names are unique per parent, case-insensitively, among live rows (checked here, enforced by the partial unique indexes).
 *  - Folders nest up to `TECH_DOCS.maxDepth` levels; a move stays inside one root and never into its own subtree.
 *  - Delete is a soft delete. A folder delete soft-deletes its whole subtree with the SAME deleted_at. Bytes stay on disk.
 */
@Injectable()
export class TechDocsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly storage: StorageService,
    private readonly clock: ClockService,
  ) {}

  // ------------------------------------------------------------------ access

  /** The root areas (GAS, IC) this user may use, ordered by code. */
  async rootAreas(user: AreaUser): Promise<areas[]> {
    const ids = await this.areas.areaIds(user);
    if (ids.length === 0) return [];
    return this.prisma.db.areas.findMany({
      where: { code: { in: Object.keys(TECH_DOCS.roots) }, id: { in: ids } },
      orderBy: { code: 'asc' },
    });
  }

  private async visibleAreaIds(user: AreaUser): Promise<bigint[]> {
    return (await this.rootAreas(user)).map((a) => a.id);
  }

  rootLabel(area: Pick<areas, 'code' | 'name'>): string {
    return TECH_DOCS.roots[area.code] ?? area.name;
  }

  private async rootArea(user: AreaUser, areaId: bigint | null): Promise<areas> {
    const found = areaId === null ? undefined : (await this.rootAreas(user)).find((a) => a.id === areaId);
    if (!found) throw new NotFoundException();
    return found;
  }

  private async folder(user: AreaUser, id: unknown): Promise<FolderRow> {
    const key = toBigIntId(id);
    const ids = await this.visibleAreaIds(user);
    const row = key === null ? null : await this.prisma.db.tech_doc_folders.findFirst({ where: { id: key, area_id: { in: ids } } });
    if (!row) throw notFound('TechDocFolder', id);
    return row;
  }

  private async file(user: AreaUser, id: unknown): Promise<FileRow> {
    const key = toBigIntId(id);
    const ids = await this.visibleAreaIds(user);
    const row = key === null ? null : await this.prisma.db.tech_doc_files.findFirst({ where: { id: key, area_id: { in: ids } } });
    if (!row) throw notFound('TechDocFile', id);
    return row;
  }

  /** Where a new item goes: an existing folder (its area wins) or the root of an area. */
  private async target(user: AreaUser, areaId: unknown, folderId: unknown): Promise<[areas, FolderRow | null]> {
    if (!isBlank(folderId)) {
      const folder = await this.folder(user, folderId);
      if (!isBlank(areaId) && toBigIntId(areaId) !== folder.area_id) {
        throw validationException({ area_id: ['This folder belongs to another root folder.'] });
      }
      return [await this.rootArea(user, folder.area_id), folder];
    }
    if (isBlank(areaId)) throw new HttpException({ message: 'Give a folder_id or an area_id.' }, 422);
    return [await this.rootArea(user, toBigIntId(areaId)), null];
  }

  // ------------------------------------------------------------------ names

  /**
   * Display name made safe: no path parts, no control characters, no characters that are illegal in file names, trimmed, at most
   * `maxNameLength` characters. For a file the name always ends with ".pdf".
   */
  cleanName(raw: string, pdf: boolean, field = 'name'): string {
    const max = TECH_DOCS.maxNameLength;
    let name = Buffer.from(raw, 'utf8')
      .toString('utf8')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x1F\x7F]+/g, '');
    const parts = name.split(/[/\\]+/).filter((p: string) => p.trim() !== '');
    name = parts.length === 0 ? '' : parts[parts.length - 1]; // "../../etc/passwd" -> "passwd"
    name = name
      .replace(/[:*?"<>|]+/g, '')
      .replace(/\s+/gu, ' ')
      .trim();
    if (pdf) name = name.replace(/\.pdf$/i, ''); // the extension is added back below
    const dots = (text: string) => text.replace(/^[ .]+|[ .]+$/g, '');
    name = dots(name);
    name = dots([...name].slice(0, pdf ? max - 4 : max).join(''));
    if (name === '') {
      if (pdf && field === 'file') return 'document.pdf'; // an upload whose own name is unusable
      throw validationException({ [field]: ['Give a valid name.'] });
    }
    return pdf ? `${name}.pdf` : name;
  }

  private async nameTaken(
    db: Queryable,
    kind: Kind,
    areaId: bigint,
    parentId: bigint | null,
    name: string,
    ignoreId?: bigint,
  ): Promise<boolean> {
    const table = Prisma.raw(kind === 'folder' ? 'tech_doc_folders' : 'tech_doc_files');
    const column = Prisma.raw(kind === 'folder' ? 'parent_id' : 'folder_id');
    const rows = await db.$queryRaw<unknown[]>(Prisma.sql`
      SELECT 1 FROM ${table}
      WHERE area_id = ${areaId} AND deleted_at IS NULL AND lower(name) = lower(${name})
        AND ${parentId === null ? Prisma.sql`${column} IS NULL` : Prisma.sql`${column} = ${parentId}`}
        ${ignoreId === undefined ? Prisma.empty : Prisma.sql`AND id <> ${ignoreId}`}
      LIMIT 1`);
    return rows.length > 0;
  }

  private async assertFree(
    db: Queryable,
    kind: Kind,
    areaId: bigint,
    parentId: bigint | null,
    name: string,
    field: string,
    ignoreId?: bigint,
  ): Promise<void> {
    if (await this.nameTaken(db, kind, areaId, parentId, name, ignoreId)) {
      throw validationException({ [field]: [`A ${kind} named "${name}" already exists here.`] });
    }
  }

  /** Runs a write; the partial unique index is the last line of defence against two parallel requests. */
  private async guarded<T>(field: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (uniqueViolationErrors(error)) throw validationException({ [field]: ['An item with this name already exists here.'] });
      throw error;
    }
  }

  // ------------------------------------------------------------------ tree helpers (recursive CTE, one query each)

  /** Folders from the first level down to this folder, e.g. [Project A, Reports]. Its length is the folder's depth. */
  private async chain(db: Queryable, folderId: bigint): Promise<{ id: bigint; name: string }[]> {
    return db.$queryRaw<{ id: bigint; name: string }[]>`
      WITH RECURSIVE chain AS (
        SELECT id, parent_id, name, 1 AS lvl FROM tech_doc_folders WHERE id = ${folderId}
        UNION ALL
        SELECT f.id, f.parent_id, f.name, c.lvl + 1 FROM tech_doc_folders f JOIN chain c ON f.id = c.parent_id WHERE c.lvl < ${MAX_DEPTH_SCAN}
      ) SELECT id, name FROM chain ORDER BY lvl DESC`;
  }

  /** Names of the folders above each given folder (including itself), for the location text of search results. */
  private async chainNames(db: Queryable, folderIds: bigint[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (folderIds.length === 0) return map;
    const rows = await db.$queryRaw<{ start_id: bigint; name: string }[]>`
      WITH RECURSIVE chain AS (
        SELECT id AS start_id, parent_id, name, 1 AS lvl FROM tech_doc_folders WHERE id IN (${Prisma.join(folderIds)})
        UNION ALL
        SELECT c.start_id, f.parent_id, f.name, c.lvl + 1 FROM tech_doc_folders f JOIN chain c ON f.id = c.parent_id WHERE c.lvl < ${MAX_DEPTH_SCAN}
      ) SELECT start_id, name FROM chain ORDER BY start_id, lvl DESC`;
    for (const row of rows) {
      const key = String(row.start_id);
      map.set(key, [...(map.get(key) ?? []), row.name]);
    }
    return map;
  }

  /** Live folders below this folder with their level (1 = direct child). */
  private async descendants(db: Queryable, folderId: bigint): Promise<{ id: bigint; level: number }[]> {
    const rows = await db.$queryRaw<{ id: bigint; lvl: number }[]>`
      WITH RECURSIVE sub AS (
        SELECT id, 1 AS lvl FROM tech_doc_folders WHERE parent_id = ${folderId} AND deleted_at IS NULL
        UNION ALL
        SELECT f.id, s.lvl + 1 FROM tech_doc_folders f JOIN sub s ON f.parent_id = s.id WHERE f.deleted_at IS NULL AND s.lvl < ${MAX_DEPTH_SCAN}
      ) SELECT id, lvl FROM sub`;
    return rows.map((r) => ({ id: r.id, level: Number(r.lvl) }));
  }

  // ------------------------------------------------------------------ presentation

  private async creatorNames(rows: { created_by: bigint | null }[]): Promise<Map<string, string>> {
    const ids = [...new Set(rows.map((r) => (r.created_by === null ? null : Number(r.created_by))).filter((v): v is number => v !== null))];
    // Blameable creator(): accounts live in auth_user (ids = the Laravel user ids); the raw client, so a deleted account keeps its name
    const users =
      ids.length === 0 ? [] : await this.prisma.auth_user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [String(u.id), u.name]));
  }

  private creatorOf(row: { created_by: bigint | null }, names: Map<string, string>): { id: number; name: string } | null {
    return row.created_by !== null && names.has(String(row.created_by))
      ? { id: Number(row.created_by), name: names.get(String(row.created_by))! }
      : null;
  }

  private folderJson(row: FolderRow, names: Map<string, string>, counts?: { folders: number; files: number }, location?: string): Json {
    return {
      id: Number(row.id),
      type: 'folder',
      name: row.name,
      area_id: Number(row.area_id),
      parent_id: row.parent_id === null ? null : Number(row.parent_id),
      ...(counts ? { folders_count: counts.folders, files_count: counts.files } : {}),
      ...(location !== undefined ? { location } : {}),
      created_at: toLaravelIso(row.created_at),
      updated_at: toLaravelIso(row.updated_at),
      created_by: this.creatorOf(row, names),
    };
  }

  private fileJson(row: FileRow, names: Map<string, string>, location?: string): Json {
    return {
      id: Number(row.id),
      type: 'file',
      name: row.name,
      area_id: Number(row.area_id),
      folder_id: row.folder_id === null ? null : Number(row.folder_id),
      mime: row.mime,
      size: Number(row.size),
      sha256: row.sha256,
      download_url: `/api/v1/tech-docs/files/${row.id}/download`,
      preview_url: `/api/v1/tech-docs/files/${row.id}/preview`,
      ...(location !== undefined ? { location } : {}),
      created_at: toLaravelIso(row.created_at),
      updated_at: toLaravelIso(row.updated_at),
      created_by: this.creatorOf(row, names),
    };
  }

  /** Subfolder and file counts (live rows) for each folder id. */
  private async folderCounts(ids: bigint[]): Promise<Map<string, { folders: number; files: number }>> {
    const out = new Map<string, { folders: number; files: number }>(ids.map((id) => [String(id), { folders: 0, files: 0 }]));
    if (ids.length === 0) return out;
    const [children, files] = await Promise.all([
      this.prisma.db.tech_doc_folders.groupBy({ by: ['parent_id'], where: { parent_id: { in: ids } }, _count: { _all: true } }),
      this.prisma.db.tech_doc_files.groupBy({ by: ['folder_id'], where: { folder_id: { in: ids } }, _count: { _all: true } }),
    ]);
    for (const c of children) if (c.parent_id !== null) out.get(String(c.parent_id))!.folders = c._count._all;
    for (const f of files) if (f.folder_id !== null) out.get(String(f.folder_id))!.files = f._count._all;
    return out;
  }

  /** A folder as the folder endpoints answer it: counts + creator. */
  private async folderResource(row: FolderRow): Promise<{ data: Json }> {
    const [names, counts] = await Promise.all([this.creatorNames([row]), this.folderCounts([row.id])]);
    return { data: this.folderJson(row, names, counts.get(String(row.id))) };
  }

  private async fileResource(row: FileRow): Promise<{ data: Json }> {
    return { data: this.fileJson(row, await this.creatorNames([row])) };
  }

  // ------------------------------------------------------------------ reading

  async roots(user: AreaUser): Promise<{ data: Json[] }> {
    const roots = await this.rootAreas(user);
    return { data: roots.map((a) => ({ area_id: Number(a.id), code: a.code, name: this.rootLabel(a) })) };
  }

  /** Validation of `GET /tech-docs/browse` and `GET /tech-docs/search` (Laravel TechDocBrowseRequest). */
  private async browseQuery(query: Record<string, unknown>, search: boolean): Promise<Record<string, unknown>> {
    const input = normalizeQuery(query) as Record<string, unknown>;
    await validate(input, {
      folder_id: ['nullable', 'integer', 'min:1'],
      area_id: ['nullable', 'integer', 'min:1', ...(search ? [] : [requiredWithout('folder_id')])],
      q: [search ? 'required' : 'nullable', 'string', 'min:1', 'max:100'],
      page: ['nullable', 'integer', 'min:1'],
      per_page: ['nullable', 'integer', 'min:1', 'max:100'],
    });
    return input;
  }

  private intOr(value: unknown, fallback: number): number {
    return isBlank(value) ? fallback : Number(value);
  }

  /**
   * Contents of the root of an area or of one folder: all subfolders (name order) and one page of files, plus the breadcrumb.
   * `meta.files` is the pagination of `data.files`.
   */
  async browse(user: AreaUser, query: Record<string, unknown>): Promise<Json> {
    const input = await this.browseQuery(query, false);
    const perPage = this.intOr(input.per_page, 50);
    const page = this.intOr(input.page, 1);
    const [area, folder] = await this.target(user, input.area_id, input.folder_id);
    const label = this.rootLabel(area);
    const parentId = folder?.id ?? null;
    const parentIs = (column: string) =>
      parentId === null ? Prisma.sql`${Prisma.raw(column)} IS NULL` : Prisma.sql`${Prisma.raw(column)} = ${parentId}`;

    const folderIds = (
      await this.prisma.$queryRaw<{ id: bigint }[]>(
        Prisma.sql`SELECT id FROM tech_doc_folders WHERE area_id = ${area.id} AND deleted_at IS NULL AND ${parentIs('parent_id')} ORDER BY lower(name), id LIMIT 1000`,
      )
    ).map((r) => r.id);
    const fileIds = (
      await this.prisma.$queryRaw<{ id: bigint }[]>(
        Prisma.sql`SELECT id FROM tech_doc_files WHERE area_id = ${area.id} AND deleted_at IS NULL AND ${parentIs('folder_id')} ORDER BY lower(name), id LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`,
      )
    ).map((r) => r.id);
    const total = Number(
      (
        await this.prisma.$queryRaw<{ n: bigint }[]>(
          Prisma.sql`SELECT count(*) AS n FROM tech_doc_files WHERE area_id = ${area.id} AND deleted_at IS NULL AND ${parentIs('folder_id')}`,
        )
      )[0].n,
    );

    const byIds = <T extends { id: bigint }>(rows: T[], ids: bigint[]): T[] => {
      const map = new Map(rows.map((r) => [String(r.id), r]));
      return ids.map((id) => map.get(String(id))).filter((r): r is T => r !== undefined);
    };
    const folders = byIds(await this.prisma.db.tech_doc_folders.findMany({ where: { id: { in: folderIds } } }), folderIds);
    const files = byIds(await this.prisma.db.tech_doc_files.findMany({ where: { id: { in: fileIds } } }), fileIds);
    const names = await this.creatorNames([...folders, ...files, ...(folder ? [folder] : [])]);
    const counts = await this.folderCounts([...folderIds, ...(folder ? [folder.id] : [])]);

    const breadcrumb: Json[] = [{ id: null, area_id: Number(area.id), name: label }];
    if (folder) {
      for (const step of await this.chain(this.prisma, folder.id))
        breadcrumb.push({ id: Number(step.id), area_id: Number(area.id), name: step.name });
    }
    return {
      data: {
        root: { area_id: Number(area.id), code: area.code, name: label },
        folder: folder ? this.folderJson(folder, names, counts.get(String(folder.id))) : null,
        breadcrumb,
        folders: folders.map((f) => this.folderJson(f, names, counts.get(String(f.id)))),
        files: files.map((f) => this.fileJson(f, names)),
      },
      meta: { files: { current_page: page, per_page: perPage, total, last_page: Math.max(Math.ceil(total / perPage), 1) } },
    };
  }

  /**
   * Folders and files whose name contains the text (ILIKE), inside the roots the user may see, one mixed page ordered by name.
   * Each hit has a `location` such as "Gas / Project A / Reports".
   */
  async search(user: AreaUser, query: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const input = await this.browseQuery(query, true);
    const perPage = this.intOr(input.per_page, 20);
    const page = this.intOr(input.page, 1);
    let roots = await this.rootAreas(user);
    if (!isBlank(input.area_id)) {
      const wanted = toBigIntId(input.area_id);
      if (!roots.some((a) => a.id === wanted)) throw new NotFoundException();
      roots = roots.filter((a) => a.id === wanted);
    }
    const empty = paginate<Json>({ items: [], total: 0, page, perPage, path, query: {} });
    if (roots.length === 0) return empty;
    const ids = roots.map((a) => a.id);
    const like = `%${String(input.q).replace(/[\\%_]/g, '\\$&')}%`;

    const union = Prisma.sql`
      SELECT id, 'folder' AS type, name FROM tech_doc_folders WHERE area_id IN (${Prisma.join(ids)}) AND deleted_at IS NULL AND name ILIKE ${like}
      UNION ALL
      SELECT id, 'file' AS type, name FROM tech_doc_files WHERE area_id IN (${Prisma.join(ids)}) AND deleted_at IS NULL AND name ILIKE ${like}`;
    const total = Number((await this.prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM (${union}) r`))[0].n);
    const hits = await this.prisma.$queryRaw<{ id: bigint; type: Kind }[]>(
      Prisma.sql`SELECT id, type FROM (${union}) r ORDER BY lower(name), type, id LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`,
    );

    const folderIds = hits.filter((h) => h.type === 'folder').map((h) => h.id);
    const fileIds = hits.filter((h) => h.type === 'file').map((h) => h.id);
    const [folderRows, fileRows] = await Promise.all([
      folderIds.length ? this.prisma.db.tech_doc_folders.findMany({ where: { id: { in: folderIds } } }) : [],
      fileIds.length ? this.prisma.db.tech_doc_files.findMany({ where: { id: { in: fileIds } } }) : [],
    ]);
    const folderMap = new Map(folderRows.map((r) => [String(r.id), r]));
    const fileMap = new Map(fileRows.map((r) => [String(r.id), r]));
    const names = await this.creatorNames([...folderRows, ...fileRows]);
    const containers = [...folderRows.map((r) => r.parent_id), ...fileRows.map((r) => r.folder_id)].filter((v): v is bigint => v !== null);
    const chains = await this.chainNames(this.prisma, [...new Set(containers.map(String))].map(BigInt));
    const areaMap = new Map(roots.map((a) => [String(a.id), a]));

    const items: Json[] = [];
    for (const hit of hits) {
      const model = hit.type === 'folder' ? folderMap.get(String(hit.id)) : fileMap.get(String(hit.id));
      if (!model) continue; // deleted between the queries
      const container = 'parent_id' in model ? model.parent_id : model.folder_id;
      const location = [
        this.rootLabel(areaMap.get(String(model.area_id))!),
        ...(container === null ? [] : (chains.get(String(container)) ?? [])),
      ].join(' / ');
      items.push('parent_id' in model ? this.folderJson(model, names, undefined, location) : this.fileJson(model, names, location));
    }
    return paginate({ items, total, page, perPage, path, query: {} });
  }

  async showFile(user: AreaUser, id: unknown): Promise<{ data: Json }> {
    return this.fileResource(await this.file(user, id));
  }

  // ------------------------------------------------------------------ locks

  private async lockFolder(tx: Tx, id: bigint): Promise<FolderRow> {
    const rows = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM tech_doc_folders WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
    const row = rows.length === 0 ? null : await tx.tech_doc_folders.findFirst({ where: { id } });
    if (!row) throw notFound('TechDocFolder', id);
    return row;
  }

  private async lockFile(tx: Tx, id: bigint): Promise<FileRow> {
    const rows = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM tech_doc_files WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
    const row = rows.length === 0 ? null : await tx.tech_doc_files.findFirst({ where: { id } });
    if (!row) throw notFound('TechDocFile', id);
    return row;
  }

  // ------------------------------------------------------------------ folders

  async createFolder(user: AreaUser, body: Record<string, unknown>): Promise<{ data: Json }> {
    await validate(body, {
      name: NAME_RULES,
      parent_id: ['nullable', 'integer', 'min:1', requiredWithout('area_id')],
      area_id: ['nullable', 'integer', 'min:1', requiredWithout('parent_id')],
    });
    const [area, parent] = await this.target(user, body.area_id, body.parent_id);
    const name = this.cleanName(body.name as string, false);
    const maxDepth = TECH_DOCS.maxDepth;

    const created = await this.prisma.db.$transaction(async (tx) => {
      if (parent) {
        await this.lockFolder(tx, parent.id); // a parallel delete of the parent must not leave an orphan
        if ((await this.chain(tx, parent.id)).length + 1 > maxDepth) {
          throw validationException({ parent_id: [`Folders can be nested at most ${maxDepth} levels deep.`] });
        }
      }
      await this.assertFree(tx, 'folder', area.id, parent?.id ?? null, name, 'name');
      return this.guarded('name', () => tx.tech_doc_folders.store({ area_id: area.id, parent_id: parent?.id ?? null, name }));
    });
    return this.folderResource(created as unknown as FolderRow);
  }

  async renameFolder(user: AreaUser, id: unknown, body: Record<string, unknown>): Promise<{ data: Json }> {
    await validate(body, { name: NAME_RULES });
    const folder = await this.folder(user, id);
    const name = this.cleanName(body.name as string, false);
    const fresh = await this.prisma.db.$transaction(async (tx) => {
      const locked = await this.lockFolder(tx, folder.id);
      await this.assertFree(tx, 'folder', locked.area_id, locked.parent_id, name, 'name', locked.id);
      return (await this.guarded('name', () => tx.tech_doc_folders.modify(locked.id, { name }))) as FolderRow | null;
    });
    return this.folderResource(fresh ?? folder);
  }

  async moveFolder(user: AreaUser, id: unknown, body: Record<string, unknown>): Promise<{ data: Json }> {
    await validate(body, { target_folder_id: [present, 'nullable', 'integer', 'min:1'] });
    const folder = await this.folder(user, id);
    const target = isBlank(body.target_folder_id) ? null : await this.folder(user, body.target_folder_id);
    if (target && target.area_id !== folder.area_id) {
      throw validationException({ target_folder_id: ['Items can only be moved inside the same root folder.'] });
    }
    const maxDepth = TECH_DOCS.maxDepth;

    const moved = await this.prisma.db.$transaction(async (tx) => {
      // Lock in id order so two crossing moves cannot deadlock or build a cycle together.
      const lockIds = [folder.id, ...(target ? [target.id] : [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const locked = new Map<string, FolderRow>();
      for (const lockId of lockIds) locked.set(String(lockId), await this.lockFolder(tx, lockId));
      const current = locked.get(String(folder.id))!;
      const dest = target ? locked.get(String(target.id))! : null;

      const below = await this.descendants(tx, current.id);
      if (dest && (dest.id === current.id || below.some((d) => d.id === dest.id))) {
        throw validationException({ target_folder_id: ['A folder cannot be moved into itself or one of its own subfolders.'] });
      }
      const height = below.length === 0 ? 0 : Math.max(...below.map((d) => d.level));
      const targetDepth = dest ? (await this.chain(tx, dest.id)).length : 0;
      if (targetDepth + 1 + height > maxDepth) {
        throw validationException({ target_folder_id: [`Folders can be nested at most ${maxDepth} levels deep.`] });
      }
      if (current.parent_id === (dest?.id ?? null)) return current; // already there
      await this.assertFree(tx, 'folder', current.area_id, dest?.id ?? null, current.name, 'target_folder_id', current.id);
      return (await this.guarded('target_folder_id', () =>
        tx.tech_doc_folders.modify(current.id, { parent_id: dest?.id ?? null }),
      )) as FolderRow | null;
    });
    return this.folderResource(moved ?? folder);
  }

  /** Soft delete a folder and everything below it. Returns how many folders and files went with it. */
  async deleteFolder(user: AreaUser, id: unknown): Promise<{ data: { folders: number; files: number } }> {
    const folder = await this.folder(user, id);
    const userId = RequestContext.userId();
    const counts = await this.prisma.db.$transaction(async (tx) => {
      const locked = await this.lockFolder(tx, folder.id);
      const trashed = (await tx.tech_doc_folders.trash(locked.id)) as FolderRow | null;
      if (!trashed?.deleted_at) throw notFound('TechDocFolder', id);
      const stamp = trashed.deleted_at;
      const ids = (await this.descendants(tx, locked.id)).map((d) => d.id);
      // One deleted_at for the whole subtree (what a later restore needs); an Eloquent query update: no per-row history rows.
      const folders =
        ids.length === 0
          ? 0
          : await tx.$executeRaw`UPDATE tech_doc_folders SET deleted_at = ${stamp}::timestamp, updated_at = ${stamp}::timestamp WHERE id IN (${Prisma.join(ids)}) AND deleted_at IS NULL`;
      const files =
        await tx.$executeRaw`UPDATE tech_doc_files SET deleted_at = ${stamp}::timestamp, updated_at = ${stamp}::timestamp WHERE folder_id IN (${Prisma.join([locked.id, ...ids])}) AND deleted_at IS NULL`;
      if (folders + files > 0) {
        await tx.activity_log.create({
          data: {
            log_name: 'default',
            description: 'subtree_deleted',
            subject_type: TECH_DOC_FOLDER_MORPH,
            subject_id: locked.id,
            event: 'subtree_deleted',
            causer_type: userId === null ? null : 'App\\Models\\User',
            causer_id: userId === null ? null : BigInt(userId),
            properties: { folders, files },
            created_at: stamp,
            updated_at: stamp,
          },
        });
      }
      return { folders, files };
    });
    return { data: counts };
  }

  // ------------------------------------------------------------------ files

  /** Uploads one PDF (multipart `file`) into a folder (folder_id) or a root (area_id). */
  async upload(user: AreaUser, body: Record<string, unknown>, temp: UploadedTemp | undefined): Promise<{ data: Json }> {
    const errors = await check(body, {
      folder_id: ['nullable', 'integer', 'min:1', requiredWithout('area_id')],
      area_id: ['nullable', 'integer', 'min:1', requiredWithout('folder_id')],
    });
    const fileError = await this.fileError(temp);
    if (fileError) throw validationException({ file: [fileError], ...errors });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    if (!temp) throw new Error('unreachable'); // fileError reported the missing file

    const [area, folder] = await this.target(user, body.area_id, body.folder_id);
    const name = this.cleanName(temp.originalname, true, 'file');
    const sha256 = await this.hashOf(temp.path);
    const today = this.clock.today(); // Asia/Jakarta, like `now('Asia/Jakarta')`
    const stored = `tech-docs/${area.id}/${today.slice(0, 4)}/${today.slice(5, 7)}/${randomUUID()}.pdf`;
    let moved = false;
    try {
      const created = await this.prisma.db.$transaction(async (tx) => {
        if (folder) await this.lockFolder(tx, folder.id);
        await this.assertFree(tx, 'file', area.id, folder?.id ?? null, name, 'file');
        await this.storage.put(stored, temp.path);
        moved = true;
        return this.guarded('file', () =>
          tx.tech_doc_files.store({
            area_id: area.id,
            folder_id: folder?.id ?? null,
            name,
            disk: TECH_DOCS.disk,
            path: stored,
            mime: PDF_MIME,
            size: BigInt(temp.size),
            sha256,
          }),
        );
      });
      return await this.fileResource(created as unknown as FileRow);
    } catch (error) {
      if (moved) await this.storage.delete(stored);
      throw error;
    }
  }

  /** Real content check: presence, size cap and the "%PDF-" signature at offset 0. The client name and MIME are not trusted. */
  private async fileError(temp: UploadedTemp | undefined): Promise<string | null> {
    if (!temp) return 'Choose a PDF file to upload.';
    if (temp.size > TECH_DOCS.maxFileMb * 1024 * 1024) return `The file is too large. The maximum is ${TECH_DOCS.maxFileMb} MB.`;
    const handle = await open(temp.path, 'r').catch(() => null);
    if (!handle) return UPLOAD_FAILED;
    try {
      const head = Buffer.alloc(PDF_SIGNATURE.length);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      return bytesRead === head.length && head.equals(PDF_SIGNATURE) ? null : 'Only PDF files can be uploaded.';
    } finally {
      await handle.close();
    }
  }

  private async hashOf(path: string): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash.digest('hex');
  }

  async renameFile(user: AreaUser, id: unknown, body: Record<string, unknown>): Promise<{ data: Json }> {
    await validate(body, { name: NAME_RULES });
    const file = await this.file(user, id);
    const name = this.cleanName(body.name as string, true);
    const fresh = await this.prisma.db.$transaction(async (tx) => {
      const locked = await this.lockFile(tx, file.id);
      await this.assertFree(tx, 'file', locked.area_id, locked.folder_id, name, 'name', locked.id);
      return (await this.guarded('name', () => tx.tech_doc_files.modify(locked.id, { name }))) as FileRow | null;
    });
    return this.fileResource(fresh ?? file);
  }

  async moveFile(user: AreaUser, id: unknown, body: Record<string, unknown>): Promise<{ data: Json }> {
    await validate(body, { target_folder_id: [present, 'nullable', 'integer', 'min:1'] });
    const file = await this.file(user, id);
    const target = isBlank(body.target_folder_id) ? null : await this.folder(user, body.target_folder_id);
    if (target && target.area_id !== file.area_id) {
      throw validationException({ target_folder_id: ['Items can only be moved inside the same root folder.'] });
    }
    const moved = await this.prisma.db.$transaction(async (tx) => {
      if (target) await this.lockFolder(tx, target.id);
      const locked = await this.lockFile(tx, file.id);
      if (locked.folder_id === (target?.id ?? null)) return locked;
      await this.assertFree(tx, 'file', locked.area_id, target?.id ?? null, locked.name, 'target_folder_id', locked.id);
      return (await this.guarded('target_folder_id', () =>
        tx.tech_doc_files.modify(locked.id, { folder_id: target?.id ?? null }),
      )) as FileRow | null;
    });
    return this.fileResource(moved ?? file);
  }

  /** Soft delete: the bytes stay on disk. */
  async deleteFile(user: AreaUser, id: unknown): Promise<void> {
    const file = await this.file(user, id);
    await this.prisma.db.$transaction(async (tx) => {
      const locked = await this.lockFile(tx, file.id);
      await tx.tech_doc_files.trash(locked.id);
    });
  }

  /** The PDF to stream (permission is checked by the route, the file's area here). Missing bytes, another disk: 404. */
  async openFile(user: AreaUser, id: unknown): Promise<{ stream: NodeJS.ReadableStream; size: number; name: string }> {
    const file = await this.file(user, id);
    const opened = file.disk === TECH_DOCS.disk ? await this.storage.stream(file.path) : null;
    if (!opened) throw new NotFoundException();
    return { stream: opened.stream, size: opened.size, name: file.name };
  }
}
