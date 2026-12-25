import { Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { parseListQuery } from '../common/query/list-query';
import { check, type Input, type Messages, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso } from '../master/master.casts';
import { MasterRules, asInput, normaliseIntegers } from '../master/master.rules';
import { keyedArray } from '../ppe/ppe.rules';
import { PrismaService } from '../prisma/prisma.service';
import { bigIds } from '../training/normalize-query';
import { CHECKLIST_TEMPLATE_MORPH, MIN_ITEMS, TEMPLATE_ARCHIVED, TEMPLATE_DRAFT, TEMPLATE_PUBLISHED } from './inspections.constants';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;

const INCLUDE = {
  areas: { select: { id: true, code: true, name: true } },
  checklist_items: { where: { deleted_at: null }, orderBy: [{ sort_order: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.checklist_templatesInclude;
type TemplateRow = Prisma.checklist_templatesGetPayload<{ include: typeof INCLUDE }>;

interface ItemInput {
  group_name: string;
  text: string;
  note_required_on_no: boolean;
}

const isUniqueViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown };
  return e.code === 'P2002' || (typeof e.message === 'string' && /\b23505\b/.test(e.message));
};

/**
 * Versioned checklist templates per area (Laravel `ChecklistTemplateController` + `ChecklistTemplateService`, INS-02).
 * Draft: edited in place; Published: a write creates version n+1 and archives n; Archived: read-only. The area row is locked
 * during every write so two requests cannot create the same version.
 */
@Injectable()
export class ChecklistTemplatesService {
  private readonly rules: MasterRules;

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
  ) {
    this.rules = new MasterRules(prisma);
  }

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [${CHECKLIST_TEMPLATE_MORPH}] ${String(id)}`);
  }

  // ---------- reading ----------

  private present(row: TemplateRow, withItems: boolean): Json {
    return {
      id: Number(row.id),
      name: row.name,
      version: row.version,
      status: row.status,
      area_id: Number(row.area_id),
      area: row.areas ? { id: Number(row.areas.id), code: row.areas.code, name: row.areas.name } : null,
      items_count: row.checklist_items.length,
      published_at: iso(row.published_at),
      created_by: row.created_by === null ? null : Number(row.created_by),
      updated_by: row.updated_by === null ? null : Number(row.updated_by),
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
      ...(withItems
        ? {
            items: row.checklist_items.map((item) => ({
              id: Number(item.id),
              group_name: item.group_name,
              text: item.text,
              sort_order: item.sort_order,
              note_required_on_no: item.note_required_on_no,
            })),
          }
        : {}),
    };
  }

  private async find(user: AreaUser, id: number | bigint): Promise<TemplateRow> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.checklist_templates.findFirst({ where: await this.areas.scopedWhere(user, { id: key }), include: INCLUDE });
    if (!row) throw this.notFound(id);
    return row;
  }

  async list(user: AreaUser, query: Row, path: string): Promise<Paginated<Json>> {
    const parsed = parseListQuery(query, {
      allowedFilters: ['area_id', 'status'],
      allowedSorts: ['version', 'name', 'status', 'area_id', 'published_at', 'created_at', 'updated_at', 'id'],
    });
    const and: Prisma.checklist_templatesWhereInput[] = [await this.areas.visibleTo(user)];
    if (parsed.filters.area_id) and.push({ area_id: { in: bigIds(parsed.filters.area_id) } });
    if (parsed.filters.status) and.push({ status: { in: parsed.filters.status } });
    const where: Prisma.checklist_templatesWhereInput = { AND: and };
    const orderBy: Prisma.checklist_templatesOrderByWithRelationInput[] =
      parsed.sorts.length > 0 ? parsed.sorts.map((s) => ({ [s.field]: s.direction })) : [{ area_id: 'asc' }, { version: 'desc' }];
    orderBy.push({ id: 'asc' });
    // @area-scope-exempt: `where` carries the area scope (visibleTo)
    const total = await this.prisma.db.checklist_templates.count({ where });
    const rows = await this.prisma.db.checklist_templates.findMany({
      where,
      orderBy,
      skip: (parsed.page - 1) * parsed.perPage,
      take: parsed.perPage,
      include: INCLUDE,
    });
    return paginate({
      items: rows.map((r) => this.present(r, false)),
      total,
      page: parsed.page,
      perPage: parsed.perPage,
      path,
      query: parsed.raw,
    });
  }

  async show(user: AreaUser, id: number): Promise<Json> {
    return this.present(await this.find(user, id), true);
  }

  // ---------- request ----------

  /** `ChecklistTemplateRequest` (area_id only on create; a PUT ignores it). */
  private async validated(body: unknown, creating: boolean): Promise<{ area_id: bigint | null; name: string; items: ItemInput[] }> {
    const input: Input = asInput(body);
    normaliseIntegers(input, ['area_id']);
    const spec: Spec = {
      ...(creating ? { area_id: ['required', 'integer', this.rules.exists('areas', { withoutTrashed: true })] } : {}),
      name: ['required', 'string', 'max:255'],
      items: ['required', 'array', `min:${MIN_ITEMS}`, 'max:200'],
      'items.*': [keyedArray],
      'items.*.group_name': ['nullable', 'string', 'max:100'],
      'items.*.text': ['required', 'string', 'max:500'],
      'items.*.note_required_on_no': ['sometimes', 'boolean'],
    };
    const messages: Messages = {
      'items.min': `A checklist needs at least ${MIN_ITEMS} items.`,
      'items.required': `A checklist needs at least ${MIN_ITEMS} items.`,
    };
    const errors = await check(input, spec, messages);
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const items = (input.items as Row[]).map((item) => ({
      group_name: (typeof item.group_name === 'string' ? item.group_name.trim() : '') || 'General',
      text: (item.text as string).trim(),
      note_required_on_no: item.note_required_on_no === undefined ? true : [true, 1, '1'].includes(item.note_required_on_no as never),
    }));
    return { area_id: creating ? toBigIntId(input.area_id) : null, name: input.name as string, items };
  }

  // ---------- writing ----------

  /** The area row is locked first; a unique violation (two writers) is a 422 on `version`. */
  private async inAreaLock<T>(areaId: bigint, write: (tx: PrismaService['db']) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.db.$transaction(
        async (tx) => {
          // @area-scope-exempt: row lock of the area the caller already authorised
          await tx.$queryRaw`SELECT id FROM areas WHERE id = ${areaId} FOR UPDATE`;
          return write(tx as unknown as PrismaService['db']);
        },
        { timeout: 60_000, maxWait: 15_000 },
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw validationException({ version: ['The template was changed at the same time. Reload and try again.'] });
      }
      throw error;
    }
  }

  private async nextVersion(tx: PrismaService['db'], areaId: bigint): Promise<number> {
    // @area-scope-exempt: version counter of an area the caller already authorised (the area row is locked)
    const max = await tx.checklist_templates.aggregate({ where: { area_id: areaId, deleted_at: undefined }, _max: { version: true } });
    return (max._max.version ?? 0) + 1;
  }

  private async draftOf(tx: PrismaService['db'], areaId: bigint) {
    // @area-scope-exempt: the area was authorised by the caller
    return tx.checklist_templates.findFirst({ where: { area_id: areaId, status: TEMPLATE_DRAFT } });
  }

  private async writeItems(tx: PrismaService['db'], templateId: bigint, items: ItemInput[]): Promise<void> {
    let order = 0;
    for (const item of items) {
      order += 1;
      await tx.checklist_items.store({ checklist_template_id: templateId, ...item, sort_order: order });
    }
  }

  async create(user: AreaUser, body: unknown): Promise<Json> {
    const input = await this.validated(body, true);
    await this.areas.authorize(user, input.area_id); // Gate access-area: 403
    const areaId = input.area_id as bigint;
    const id = await this.inAreaLock(areaId, async (tx) => {
      if (await this.draftOf(tx, areaId)) {
        throw validationException({ area_id: ['This area already has a draft template. Edit or publish it first.'] });
      }
      const template = await tx.checklist_templates.store({
        area_id: areaId,
        name: input.name,
        version: await this.nextVersion(tx, areaId),
        status: TEMPLATE_DRAFT,
      });
      await this.writeItems(tx, template.id as bigint, input.items);
      return template.id as bigint;
    });
    return this.show(user, Number(id));
  }

  /** Draft: edited in place. Published: version n+1 (Published) and n is archived; the answer is the NEW template. */
  async update(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const input = await this.validated(body, false); // the FormRequest answers first (422), then the scoped lookup (404)
    const current = await this.find(user, id);
    const savedId = await this.inAreaLock(current.area_id, async (tx) => {
      // @area-scope-exempt: row lock of the template found through the area scope just above
      await tx.$queryRaw`SELECT id FROM checklist_templates WHERE id = ${current.id} FOR UPDATE`;
      // @area-scope-exempt: the template was found through the area scope just above
      const template = await tx.checklist_templates.findFirst({ where: { id: current.id } });
      if (!template) throw this.notFound(id);
      if (template.status === TEMPLATE_ARCHIVED) throw validationException({ status: ['An archived template cannot be changed.'] });

      if (template.status === TEMPLATE_DRAFT) {
        await tx.checklist_templates.modify(template.id, { name: input.name });
        // a draft was never used by an inspection: the rows go without a trace (Laravel mass forceDelete)
        // @area-scope-exempt: the items of the template found through the area scope above
        await tx.$executeRaw`DELETE FROM checklist_items WHERE checklist_template_id = ${template.id}`;
        await this.writeItems(tx, template.id, input.items);
        await tx.checklist_templates.modify(template.id, { updated_at: this.clock.nowSeconds() });
        return template.id;
      }

      if (await this.draftOf(tx, template.area_id)) {
        throw validationException({ status: ['This area has a draft template. Publish or delete the draft first.'] });
      }
      await tx.checklist_templates.modify(template.id, { status: TEMPLATE_ARCHIVED });
      const created = await tx.checklist_templates.store({
        area_id: template.area_id,
        name: input.name,
        version: await this.nextVersion(tx, template.area_id),
        status: TEMPLATE_PUBLISHED,
        published_at: this.clock.nowSeconds(),
      });
      await this.writeItems(tx, created.id as bigint, input.items);
      return created.id as bigint;
    });
    return this.show(user, Number(savedId));
  }

  /** Draft -> Published; the previous Published version of the area becomes Archived. */
  async publish(user: AreaUser, id: number): Promise<Json> {
    const current = await this.find(user, id);
    await this.inAreaLock(current.area_id, async (tx) => {
      // @area-scope-exempt: row lock of the template found through the area scope just above
      await tx.$queryRaw`SELECT id FROM checklist_templates WHERE id = ${current.id} FOR UPDATE`;
      // @area-scope-exempt: the template was found through the area scope just above
      const template = await tx.checklist_templates.findFirst({ where: { id: current.id } });
      if (!template) throw this.notFound(id);
      if (template.status !== TEMPLATE_DRAFT) throw validationException({ status: ['Only a draft template can be published.'] });
      // @area-scope-exempt: the area was authorised through the template's own scope
      const published = await tx.checklist_templates.findMany({ where: { area_id: template.area_id, status: TEMPLATE_PUBLISHED } });
      for (const old of published) await tx.checklist_templates.modify(old.id, { status: TEMPLATE_ARCHIVED });
      await tx.checklist_templates.modify(template.id, { status: TEMPLATE_PUBLISHED, published_at: this.clock.nowSeconds() });
    });
    return this.show(user, id);
  }

  /** Only a Draft goes (permanently; the items cascade). */
  async destroy(user: AreaUser, id: number): Promise<void> {
    const current = await this.find(user, id);
    await this.inAreaLock(current.area_id, async (tx) => {
      // @area-scope-exempt: row lock of the template found through the area scope just above
      await tx.$queryRaw`SELECT id FROM checklist_templates WHERE id = ${current.id} FOR UPDATE`;
      // @area-scope-exempt: the template was found through the area scope just above
      const template = await tx.checklist_templates.findFirst({ where: { id: current.id } });
      if (!template) throw this.notFound(id);
      if (template.status !== TEMPLATE_DRAFT) throw validationException({ status: ['Only a draft template can be deleted.'] });
      await tx.checklist_templates.forceDelete(template.id); // the items cascade in the database
    });
  }
}
