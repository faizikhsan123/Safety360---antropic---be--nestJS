import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { PermissionsService } from '../auth/permissions.service';
import { ROLE_OWNER } from '../auth/permissions';
import { ClockService } from '../common/clock/clock.service';
import { toLaravelIso } from '../common/http/laravel-date';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { boolInput, check, validate, type Errors, type RuleFn } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { ATTACHMENT_LIMITS } from '../meta/attachment-limits';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { StorageService } from '../storage/storage.service';
import { AttachableRegistry, type Attachable, type AttachableTx } from './attachable.registry';
import { CONTENT_TYPES, IMAGE_MIMES, SNIFF_BYTES, sniff } from './sniff';
import type { UploadedTemp } from './upload.interceptor';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;

const MB = 1024 * 1024;
const TYPE_MESSAGE = 'Only JPEG, PNG or WebP photos and PDF documents can be uploaded.';
const SINGLE_DISK = 'local';

/** Laravel `array` also accepts an associative array (`filter[x]=y` arrives as an object). */
const keyed: RuleFn = (value, ctx) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? null : ctx.message('array', 'The filter field must be an array.');

interface AttachmentRow {
  id: bigint;
  attachable_type: string;
  attachable_id: bigint;
  disk: string;
  path: string;
  file_name: string;
  mime: string;
  size: bigint;
  caption: string | null;
  include_in_report: boolean;
  kind: string;
  created_by: bigint | null;
  created_at: Date | null;
}

/**
 * Attachments of a registered record (Laravel AttachmentService + AttachmentController). Access ALWAYS goes through the
 * parent: view = `<module>.view` + parent visible (area), write = `<module>.update` + parent visible and not deleted.
 * Missing / other-area parent => 404 (never 403), missing permission => 403. Every call re-checks; nothing is cached.
 */
@Injectable()
export class AttachmentsService {
  private readonly logger = new Logger('Attachments');

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly permissions: PermissionsService,
    private readonly registry: AttachableRegistry,
    private readonly storage: StorageService,
    private readonly clock: ClockService,
  ) {}

  limits(): typeof ATTACHMENT_LIMITS {
    return ATTACHMENT_LIMITS;
  }

  // ---------- access ----------

  private type(alias: string): Attachable {
    const def = this.registry.find(alias);
    if (!def) throw new NotFoundException();
    return def;
  }

  private notFound(model: string, id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [App\\Models\\${model}] ${String(id)}`);
  }

  /** The parent record after the permission and area checks (Laravel `AttachmentService::parent`). */
  async parent(user: AreaUser, alias: string, id: number | bigint, write: boolean): Promise<{ def: Attachable; row: Row }> {
    const def = this.type(alias);
    if (!(await this.permissions.can(user.role, `${def.module}.${write ? 'update' : 'view'}`))) throw new ForbiddenException();
    if (write && def.superAdminWriteOnly && user.role !== ROLE_OWNER) throw new ForbiddenException(); // M12: shared master data
    // Fail closed (M12 review): a parent without any area rule (neither areaScoped nor visibleWhere) is writable by the Super Admin only,
    // so a parent registered later without area scoping can never be written across areas by an Admin.
    if (write && !def.areaScoped && !def.visibleWhere && user.role !== ROLE_OWNER) throw new ForbiddenException();

    // L2: only the owner may read attachments of a soft-deleted parent (trashed view); a viewer gets 404.
    const withTrashed = !write && user.role === ROLE_OWNER;
    const key = toBigIntId(id);
    const delegate = (this.prisma.db as unknown as Record<string, { findFirst(a: { where: Row }): Promise<Row | null> }>)[def.table];
    const trashed = withTrashed ? WITH_TRASHED : {};
    const row =
      key === null
        ? null
        : await delegate.findFirst({
            where: def.visibleWhere
              ? { ...trashed, AND: [{ id: key }, await def.visibleWhere(user)] }
              : def.areaScoped
                ? { ...trashed, AND: [{ id: key }, await this.areas.visibleTo(user)] }
                : { ...trashed, id: key },
          });
    if (!row) throw this.notFound(def.morphClass.split('\\').pop() ?? def.table, id);
    if (write && def.canEdit && !(await def.canEdit(row))) throw new HttpException({ message: 'This record is read-only.' }, 422);
    return { def, row };
  }

  /** Access to an existing attachment through its parent. An attachment whose parent type is not registered (yet) is invisible: 404. */
  private async authorize(user: AreaUser, attachment: AttachmentRow, write: boolean): Promise<{ def: Attachable; row: Row }> {
    const def = this.registry.findByMorph(attachment.attachable_type);
    if (!def) throw new NotFoundException();
    return this.parent(user, def.alias, attachment.attachable_id, write);
  }

  private async findAttachment(id: number): Promise<AttachmentRow> {
    const key = toBigIntId(id);
    const row = key === null ? null : ((await this.prisma.db.attachments.findFirst({ where: { id: key } })) as AttachmentRow | null);
    if (!row) throw this.notFound('Attachment', id);
    return row;
  }

  // ---------- presentation ----------

  async present(rows: AttachmentRow[]): Promise<Json[]> {
    const ids = [...new Set(rows.map((r) => (r.created_by === null ? null : Number(r.created_by))).filter((v): v is number => v !== null))];
    // Blameable creator()->withTrashed(): accounts live in auth_user (ids = the Laravel user ids); the raw client, so deleted users keep their name
    const users =
      ids.length === 0 ? [] : await this.prisma.auth_user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const names = new Map(users.map((u) => [String(u.id), u.name]));
    return rows.map((r) => ({
      id: Number(r.id),
      kind: r.kind,
      file_name: r.file_name,
      mime: r.mime,
      size: Number(r.size),
      caption: r.caption,
      include_in_report: r.include_in_report,
      url: `/api/v1/attachments/${r.id}/file`,
      created_at: toLaravelIso(r.created_at),
      created_by:
        r.created_by !== null && names.has(String(r.created_by))
          ? { id: Number(r.created_by), name: names.get(String(r.created_by)) }
          : null,
    }));
  }

  // ---------- list ----------

  /** Newest first, not paginated. `filter[attachable_type]` + `filter[attachable_id]` required. */
  async list(user: AreaUser, query: Record<string, unknown>): Promise<{ data: Json[] }> {
    await validate(
      query,
      {
        filter: ['required', keyed],
        'filter.attachable_type': ['required', this.typeRule()],
        'filter.attachable_id': ['required', 'integer', 'min:1'],
      },
      { 'filter.attachable_type.in': 'This record type does not accept attachments.' },
    );
    const filter = query.filter as Record<string, string>;
    const { def, row } = await this.parent(user, filter.attachable_type, BigInt(filter.attachable_id), false);
    const rows = (await this.prisma.db.attachments.findMany({
      where: { attachable_type: def.morphClass, attachable_id: row.id as bigint },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    })) as AttachmentRow[];
    return { data: await this.present(rows) };
  }

  /** `string` + `Rule::in(aliases)` with Laravel's bail: one message per failure. */
  private typeRule(): RuleFn {
    return (value, ctx) => {
      if (typeof value !== 'string')
        return ctx.message('string', `The ${ctx.path.split('.').pop()?.replace(/_/g, ' ')} field must be a string.`);
      return this.registry.find(value)
        ? null
        : ctx.message('in', `The selected ${ctx.path.split('.').pop()?.replace(/_/g, ' ')} is invalid.`);
    };
  }

  // ---------- store ----------

  /**
   * POST /attachments. `body` = the multipart text fields (already trimmed / empty -> null), `file` = the Multer temp file.
   * Order like Laravel: type permission (403) -> validation incl. content sniffing and sizes (422) -> parent (404 / 403 / 422)
   * -> per-record caps under a row lock -> move into place -> insert (the file is deleted again if the insert fails).
   */
  async store(user: AreaUser, body: Row, file: UploadedTemp | undefined): Promise<Json> {
    // FormRequest::authorize: an unknown / non-string type falls back to the master module here; validation answers 422 below
    const known = typeof body.attachable_type === 'string' ? this.registry.find(body.attachable_type) : undefined;
    if (!(await this.permissions.can(user.role, `${known?.module ?? 'master'}.update`))) throw new ForbiddenException();

    const errors: Errors = await check(
      body,
      {
        attachable_type: ['required', this.typeRule()],
        attachable_id: ['required', 'integer', 'min:1'],
        caption: ['nullable', 'string', 'max:255'],
        include_in_report: ['sometimes', 'boolean'],
      },
      { 'attachable_type.in': 'This record type does not accept attachments.' },
    );
    const detected = await this.inspectFile(file, errors);
    // AttachmentStoreRequest: some parents (an inspection answer) take photos only
    if (known?.imagesOnly && detected && detected.kind !== 'photo' && !errors.file) {
      errors.file = [known.imagesOnlyMessage ?? 'Attach a JPEG, PNG or WebP photo.'];
    }
    if (Object.keys(errors).length > 0) throw validationException(errors);
    if (!file || !detected) throw new Error('unreachable'); // inspectFile reported an error above

    const alias = body.attachable_type as string;
    const { def, row } = await this.parent(user, alias, BigInt(body.attachable_id as string | number), true);
    const isImage = detected.kind === 'photo';
    const max = isImage ? ATTACHMENT_LIMITS.max_images : ATTACHMENT_LIMITS.max_files;
    const directory = await this.directory(def, row);
    const stored = `${directory}/${randomUUID()}.${detected.ext}`;
    let moved = false;
    try {
      const created = await this.prisma.db.$transaction(async (tx) => {
        await def.lockForWrite?.(tx, user, row); // the owner module's lock first (e.g. the PPE inspection), then the parent row
        // lock the parent row: two parallel uploads cannot both pass the count (Laravel lockForUpdate)
        if (!/^[a-z_][a-z0-9_]*$/.test(def.table)) throw new Error(`Unsafe SQL identifier "${def.table}"`); // registry names come from code
        await tx.$queryRawUnsafe(`SELECT id FROM "${def.table}" WHERE id = $1 FOR UPDATE`, row.id as bigint);
        await this.recheckEditable(def, row, tx);
        const count = await tx.attachments.count({
          where: { attachable_type: def.morphClass, attachable_id: row.id as bigint, kind: detected.kind },
        });
        if (count >= max) {
          const message = isImage
            ? `Maximum ${max} images per record. Delete one first.`
            : `Maximum ${max} files per record. Delete one first.`;
          throw validationException({ file: [message] });
        }
        await this.storage.put(stored, file.path);
        moved = true;
        return tx.attachments.store({
          attachable_type: def.morphClass,
          attachable_id: row.id,
          disk: SINGLE_DISK,
          path: stored,
          file_name: this.cleanName(file.originalname, detected.ext),
          mime: CONTENT_TYPES[detected.ext],
          size: BigInt(file.size),
          caption: (body.caption as string | null | undefined) ?? null,
          include_in_report: boolInput(body.include_in_report, true),
          kind: detected.kind,
        });
      });
      return (await this.present([created as unknown as AttachmentRow]))[0];
    } catch (error) {
      if (moved) await this.storage.delete(stored);
      throw error;
    }
  }

  /** Reads the real type from the first bytes and checks the per-kind size; adds `file` errors, returns the detected type. */
  private async inspectFile(file: UploadedTemp | undefined, errors: Errors) {
    if (!file) {
      errors.file = ['The file field is required.'];
      return null;
    }
    const head = Buffer.alloc(SNIFF_BYTES);
    const handle = await open(file.path, 'r');
    try {
      const { bytesRead } = await handle.read(head, 0, SNIFF_BYTES, 0);
      const detected = sniff(head.subarray(0, bytesRead));
      if (!detected) {
        errors.file = [TYPE_MESSAGE]; // client mime and name are ignored: a renamed script / html / svg / gif is refused here
        return null;
      }
      const isImage = IMAGE_MIMES.includes(detected.mime);
      if (isImage && file.size > ATTACHMENT_LIMITS.max_image_mb * MB)
        errors.file = [`Image must be ${ATTACHMENT_LIMITS.max_image_mb} MB or smaller.`];
      else if (!isImage && file.size > ATTACHMENT_LIMITS.max_file_mb * MB)
        errors.file = [`File must be ${ATTACHMENT_LIMITS.max_file_mb} MB or smaller.`];
      return detected;
    } finally {
      await handle.close();
    }
  }

  /** `{areaCode or 'global'}/{yyyy}/{mm}/{folder}` relative to the root. */
  private async directory(def: Attachable, row: Row): Promise<string> {
    let areaId: bigint | null = null;
    if (def.areaIdOf) areaId = await def.areaIdOf(row);
    else if (Object.prototype.hasOwnProperty.call(row, 'area_id')) areaId = (row.area_id as bigint | null) ?? null;
    let area = 'global';
    if (areaId !== null) {
      const found = await this.prisma.db.areas.findFirst({ where: { id: areaId, ...WITH_TRASHED }, select: { code: true } });
      const code = found?.code.replace(/[^A-Za-z0-9_-]/g, '') ?? '';
      if (code !== '') area = code;
    }
    const day = this.clock.today(); // Asia/Jakarta
    return `${area}/${day.slice(0, 4)}/${day.slice(5, 7)}/${def.folder}`;
  }

  /**
   * Original name without path parts / control characters, max 200 chars; the extension always comes from the detected
   * type ("evil.html" holding a PNG is stored and served as "evil.png").
   */
  cleanName(name: string, extension: string): string {
    const base = (typeof name === 'string' ? name : '').split(/[\\/]/).pop() ?? '';
    // eslint-disable-next-line no-control-regex
    let stem = base.replace(/[\x00-\x1F\x7F/\\]+/g, '').trim();
    const dot = stem.lastIndexOf('.');
    stem = (dot === -1 ? stem : stem.slice(0, dot)).trim();
    if (stem === '') stem = 'file';
    return `${[...stem]
      .slice(0, 200 - extension.length - 1)
      .join('')
      .trimEnd()}.${extension}`;
  }

  /** `canEdit` again inside the write transaction (the first answer came from before it began, and the state may have changed since). */
  private async recheckEditable(def: Attachable, row: Row, tx: AttachableTx): Promise<void> {
    if (def.canEdit && !(await def.canEdit(row, tx))) throw new HttpException({ message: 'This record is read-only.' }, 422);
  }

  // ---------- update / delete ----------

  async update(user: AreaUser, id: number, body: Row): Promise<Json> {
    await validate(body, { caption: ['sometimes', 'nullable', 'string', 'max:255'], include_in_report: ['sometimes', 'boolean'] });
    const attachment = await this.findAttachment(id);
    const { def, row } = await this.authorize(user, attachment, true);
    const data: Row = {};
    if (Object.prototype.hasOwnProperty.call(body, 'caption')) data.caption = body.caption;
    if (Object.prototype.hasOwnProperty.call(body, 'include_in_report')) data.include_in_report = boolInput(body.include_in_report, true);
    const fresh = await this.prisma.db.$transaction(async (tx) => {
      await def.lockForWrite?.(tx, user, row);
      await this.recheckEditable(def, row, tx);
      return tx.attachments.modify(attachment.id, data);
    });
    return (await this.present([(fresh ?? attachment) as unknown as AttachmentRow]))[0];
  }

  /** Soft delete; the file stays on disk until the parent is permanently deleted. */
  async destroy(user: AreaUser, id: number): Promise<void> {
    const attachment = await this.findAttachment(id);
    const { def, row } = await this.authorize(user, attachment, true);
    await this.prisma.db.$transaction(async (tx) => {
      await def.lockForWrite?.(tx, user, row);
      await this.recheckEditable(def, row, tx);
      await tx.attachments.trash(attachment.id);
    });
  }

  // ---------- file stream ----------

  /** Authorizes (parent view permission + area, re-checked on every request) and opens the file. */
  async openFile(user: AreaUser, id: number) {
    const attachment = await this.findAttachment(id);
    await this.authorize(user, attachment, false);
    if (attachment.disk !== SINGLE_DISK) throw new NotFoundException();
    // Content-Type comes from a constant map by the stored extension, never from the row (a tampered `mime` cannot change it)
    const extension = attachment.path.split('.').pop()?.toLowerCase() ?? '';
    const contentType = Object.prototype.hasOwnProperty.call(CONTENT_TYPES, extension) ? CONTENT_TYPES[extension] : null;
    if (contentType === null) throw new NotFoundException();
    const opened = await this.storage.stream(attachment.path);
    if (!opened) throw new NotFoundException();
    return { ...opened, contentType, fileName: attachment.file_name, isImage: IMAGE_MIMES.includes(contentType) };
  }

  // ---------- purge ----------

  /**
   * Permanently deletes every attachment (soft deleted ones too) of a parent that was force-deleted, rows AND files
   * (Laravel `attachments()->withTrashed()->each->forceDelete()` + the model's forceDeleted event). Call it AFTER the parent
   * delete succeeded; a failed file delete is logged, never thrown (the row is gone either way).
   */
  async purgeFor(morphClass: string, parentId: number | bigint): Promise<number> {
    const rows = (await this.prisma.db.attachments.findMany({
      where: { ...WITH_TRASHED, attachable_type: morphClass, attachable_id: BigInt(parentId) },
    })) as AttachmentRow[];
    for (const row of rows) {
      await this.prisma.db.$transaction((tx) => tx.attachments.forceDelete(row.id));
      if (row.disk === SINGLE_DISK) await this.storage.delete(row.path);
      else this.logger.warn(`Attachment ${row.id} is on disk "${row.disk}": file not deleted`);
    }
    return rows.length;
  }
}
