import { ClockService } from '../common/clock/clock.service';
import {
  afterOrEqual,
  dateYmd,
  inList,
  prohibitedIf,
  present,
  regex,
  requiredUnless,
  validate,
  type Input,
  type RuleFn,
  type Messages,
} from '../common/validation/rules';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { TAG_FORMAT_MESSAGE, TAG_MAX, TAG_PATTERN, normalizeTag } from './equipment-tag';
import { castField, iso, num, trail, ymd } from './master.casts';
import { MasterRules, asInput, assertIdent, normaliseIntegers } from './master.rules';
import type { Json, MasterDef, RequestContext, Row } from './master.types';
import { AREA_GAS, EQUIPMENT_STATUSES, SHR_GROUP, STAT_GROUP, TNA_GROUP, TRAINING_GROUP } from './master-options';
import { validationException } from '../common/validation/validation-factory';

/** The 13 slugs, in the order Laravel's routes/api.php lists them. */
export const MASTER_SLUGS = [
  'contracts',
  'workers',
  'areas',
  'positions',
  'plant-areas',
  'instrument-types',
  'activity-categories',
  'incident-types',
  'ppe-categories',
  'trainings',
  'equipment',
  'ppe-check-types',
  'ppe-items',
] as const;

/**
 * M12: the masters that belong to an area (their rows carry `area_id`): an Admin manages these inside the assigned areas.
 * Every other slug is shared master data (areas, positions, categories, trainings, ...): Super Admin only.
 */
export const AREA_MASTER_SLUGS: readonly string[] = ['contracts', 'workers', 'equipment'];

type NamedRow = { id: number; name: string } | null;

/** Builds the 13 definitions. Everything slug specific is here; the generic engine (master.service.ts) knows none of it. */
export function buildMasterDefs(prisma: PrismaService, _clock?: ClockService): MasterDef[] {
  const rules = new MasterRules(prisma);
  const table = (name: string) => (prisma.db as unknown as Record<string, { findMany(a: unknown): Promise<Row[]> }>)[name];

  /** `belongsTo(...)->withTrashed()` for a page of rows, one query per relation. */
  async function related(name: string, ids: unknown[], select: string[]): Promise<Map<number, Row>> {
    const unique = [...new Set(ids.filter((id) => id !== null && id !== undefined).map((id) => BigInt(id as bigint)))];
    if (unique.length === 0) return new Map();
    const rows = await table(name).findMany({
      where: { id: { in: unique }, ...WITH_TRASHED },
      select: Object.fromEntries(select.map((c) => [c, true])),
    });
    return new Map(rows.map((r) => [Number(r.id), r]));
  }
  const pick = (map: Map<number, Row>, id: unknown, cols: string[]): Json | null => {
    const row = id === null || id === undefined ? undefined : map.get(Number(id));
    return row ? Object.fromEntries(cols.map((c) => [c, c === 'id' ? Number(row[c]) : row[c]])) : null;
  };
  const named = (map: Map<number, Row>, id: unknown): NamedRow => pick(map, id, ['id', 'name']) as NamedRow;

  const nameOnly = (
    slug: string,
    model: string,
    subject: string,
  ): Pick<MasterDef, 'slug' | 'model' | 'subject' | 'uniqueField' | 'fields'> => ({
    slug,
    model,
    subject,
    uniqueField: 'name',
    fields: { name: 'string' },
  });
  const uniqueName = (model: string, ctx: RequestContext) => rules.uniqueCi(model, 'name', ctx.id);

  // ---- areas ----
  const areas: MasterDef = {
    slug: 'areas',
    model: 'areas',
    subject: 'Area',
    uniqueField: 'code',
    fields: { code: 'string', name: 'string', is_active: 'bool' },
    searchable: ['code', 'name'],
    sortable: ['code', 'name', 'is_active'],
    defaultSort: [{ field: 'code', dir: 'asc' }],
    exactFilters: {},
    includes: [],
    request: (body, ctx) => {
      const input = asInput(body);
      // Area codes are stored uppercase without spaces, e.g. "gas" -> "GAS"
      if (typeof input.code === 'string') input.code = input.code.replace(/\s+/g, '').replace(/[a-z]/g, (c) => c.toUpperCase());
      return {
        input,
        spec: {
          code: ['required', 'string', 'max:30', regex(/^[A-Z0-9_-]+$/), rules.uniqueCi('areas', 'code', ctx.id)],
          name: ['required', 'string', 'max:255'],
          is_active: ['sometimes', 'boolean'],
        },
        messages: { 'code.regex': 'Use only letters, numbers, "-" or "_".' },
      };
    },
    present: (items) =>
      Promise.resolve(items.map((r) => ({ id: num(r.id), code: r.code, name: r.name, is_active: r.is_active, ...trail(r) }))),
  };

  // ---- contracts ----
  const contracts: MasterDef = {
    slug: 'contracts',
    model: 'contracts',
    subject: 'Contract',
    uniqueField: 'number',
    fields: {
      number: 'string',
      description: 'string',
      client: 'string',
      owner_department: 'string',
      crp: 'string',
      pjo_name: 'string',
      contractor_number: 'string',
      iujp_number: 'string',
      is_iujp_holder: 'bool',
      start_date: 'date',
      end_date: 'date',
      manpower_plan: 'int',
      scope_of_work: 'string',
      work_section: 'string',
      sap_department: 'string',
      area_id: 'id',
    },
    searchable: ['number', 'description', 'client'],
    sortable: ['number', 'description', 'start_date', 'end_date'],
    defaultSort: [{ field: 'number', dir: 'asc' }],
    exactFilters: { area_id: 'id' },
    extraFilters: ['period_from', 'period_to'],
    includes: ['area'],
    areaScoped: true,
    // K48: filter[period_from] / filter[period_to] (Y-m-d); the end must not be before the start
    validateList: async (query) => {
      const filter = query.filter !== null && typeof query.filter === 'object' ? (query.filter as Record<string, unknown>) : {};
      const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
      const from = text(filter.period_from);
      const to = text(filter.period_to);
      // only the filters that were sent are checked
      const input: Input = { filter: { ...(from ? { period_from: from } : {}), ...(to ? { period_to: to } : {}) } };
      const spec: Record<string, RuleFn[]> = {};
      if (from) spec['filter.period_from'] = [dateYmd()];
      if (to) spec['filter.period_to'] = [dateYmd(), ...(from ? [afterOrEqual('filter.period_from')] : [])];
      await validate(input, spec);
    },
    extraWhere: (filters) => {
      const and: Row[] = [];
      const from = filters.period_from?.[0];
      const to = filters.period_to?.[0];
      if (from) and.push({ end_date: { gte: new Date(`${from}T00:00:00Z`) } });
      if (to) and.push({ start_date: { lte: new Date(`${to}T00:00:00Z`) } });
      return and.length > 0 ? { AND: and } : {};
    },
    request: (body, ctx) => {
      const input = asInput(body);
      const optionalText = ['crp', 'pjo_name', 'contractor_number', 'iujp_number', 'work_section', 'sap_department'];
      return {
        input,
        spec: {
          number: ['required', 'string', 'max:255', rules.uniqueCi('contracts', 'number', ctx.id)],
          description: ['required', 'string', 'max:255'],
          client: ['required', 'string', 'max:255'],
          owner_department: ['required', 'string', 'max:255'],
          area_id: ['required', 'integer', rules.reference('areas', 'area_id', ctx.existing, input)],
          start_date: ['required', dateYmd()],
          end_date: ['required', dateYmd(), afterOrEqual('start_date')],
          manpower_plan: ['required', 'integer', 'min:0', 'max:100000'],
          is_iujp_holder: ['sometimes', 'boolean'],
          ...Object.fromEntries(optionalText.map((f) => [f, ['nullable', 'string', 'max:255']])),
          scope_of_work: ['nullable', 'string', 'max:5000'],
        },
      };
    },
    present: async (items) => {
      const areaMap = await related(
        'areas',
        items.map((r) => r.area_id),
        ['id', 'name'],
      );
      return items.map((r) => ({
        id: num(r.id),
        number: r.number,
        description: r.description,
        client: r.client,
        owner_department: r.owner_department,
        crp: r.crp,
        pjo_name: r.pjo_name,
        contractor_number: r.contractor_number,
        iujp_number: r.iujp_number,
        is_iujp_holder: r.is_iujp_holder,
        start_date: ymd(r.start_date),
        end_date: ymd(r.end_date),
        manpower_plan: r.manpower_plan,
        scope_of_work: r.scope_of_work,
        work_section: r.work_section,
        sap_department: r.sap_department,
        area_id: num(r.area_id),
        ...trail(r),
        area: named(areaMap, r.area_id),
      }));
    },
  };

  // ---- workers ----
  const workers: MasterDef = {
    slug: 'workers',
    model: 'workers',
    subject: 'Worker',
    uniqueField: 'uid',
    fields: {
      uid: 'string',
      name: 'string',
      short_name: 'string',
      gender: 'string',
      domicile_ring: 'string',
      address: 'string',
      join_date: 'date',
      induction_date: 'date',
      status: 'string',
      end_date: 'date',
      position_id: 'id',
      area_id: 'id',
    },
    searchable: ['name', 'uid', 'address'],
    sortable: ['uid', 'name', 'status', 'join_date'],
    defaultSort: [{ field: 'name', dir: 'asc' }],
    exactFilters: { position_id: 'id', status: 'string', area_id: 'id' },
    includes: ['area', 'position'],
    areaScoped: true,
    request: (body, ctx) => {
      const input = asInput(body);
      return {
        input,
        spec: {
          uid: ['required', 'string', 'max:255', rules.uniqueCi('workers', 'uid', ctx.id)],
          name: ['required', 'string', 'max:255'],
          short_name: ['required', 'string', 'max:255'],
          gender: ['required', inList(['M', 'F'])],
          domicile_ring: ['required', inList(['Ring 1', 'Ring 2', 'Ring 3', 'Ring 4', 'Expat'])],
          address: ['required', 'string', 'max:2000'],
          position_id: ['required', 'integer', rules.reference('positions', 'position_id', ctx.existing, input)],
          area_id: ['required', 'integer', rules.reference('areas', 'area_id', ctx.existing, input)],
          join_date: ['required', dateYmd()],
          induction_date: ['nullable', dateYmd()],
          status: ['required', inList(['Active', 'Resigned', 'Inactive'])],
          end_date: [
            'nullable',
            requiredUnless('status', ['Active']),
            prohibitedIf('status', ['Active']),
            dateYmd(),
            afterOrEqual('join_date'),
          ],
        },
      };
    },
    present: async (items) => {
      const [areaMap, positionMap] = await Promise.all([
        related(
          'areas',
          items.map((r) => r.area_id),
          ['id', 'name'],
        ),
        related(
          'positions',
          items.map((r) => r.position_id),
          ['id', 'name'],
        ),
      ]);
      return items.map((r) => ({
        id: num(r.id),
        uid: r.uid,
        name: r.name,
        short_name: r.short_name,
        gender: r.gender,
        domicile_ring: r.domicile_ring,
        address: r.address,
        join_date: ymd(r.join_date),
        induction_date: ymd(r.induction_date),
        status: r.status,
        end_date: ymd(r.end_date),
        position_id: num(r.position_id),
        area_id: num(r.area_id),
        ...trail(r),
        area: named(areaMap, r.area_id),
        position: named(positionMap, r.position_id),
      }));
    },
  };

  // ---- positions ----
  const positions: MasterDef = {
    ...nameOnly('positions', 'positions', 'Position'),
    fields: { name: 'string', stat_group: 'string', tna_group: 'string', shr_group: 'string' },
    searchable: ['name', 'stat_group', 'tna_group', 'shr_group'],
    sortable: ['name', 'stat_group', 'tna_group', 'shr_group'],
    defaultSort: [{ field: 'name', dir: 'asc' }],
    exactFilters: {},
    includes: [],
    request: (body, ctx) => ({
      input: asInput(body),
      spec: {
        name: ['required', 'string', 'max:255', uniqueName('positions', ctx)],
        stat_group: ['required', inList(STAT_GROUP)],
        tna_group: ['required', inList(TNA_GROUP)],
        shr_group: ['required', inList(SHR_GROUP)],
      },
    }),
    present: (items) =>
      Promise.resolve(
        items.map((r) => ({
          id: num(r.id),
          name: r.name,
          stat_group: r.stat_group,
          tna_group: r.tna_group,
          shr_group: r.shr_group,
          ...trail(r),
        })),
      ),
  };

  // ---- plant-areas ----
  const plantAreas: MasterDef = {
    ...nameOnly('plant-areas', 'plant_areas', 'PlantArea'),
    fields: { name: 'string', description: 'string', sort_order: 'int' },
    searchable: ['name', 'description'],
    sortable: ['name', 'sort_order'],
    defaultSort: [
      { field: 'sort_order', dir: 'asc' },
      { field: 'name', dir: 'asc' },
    ],
    exactFilters: {},
    includes: [],
    request: (body, ctx) => ({
      input: asInput(body),
      spec: {
        name: ['required', 'string', 'max:255', uniqueName('plant_areas', ctx)],
        description: ['nullable', 'string', 'max:2000'],
        sort_order: ['sometimes', 'integer', 'min:0', 'max:100000'],
      },
    }),
    present: (items) =>
      Promise.resolve(
        items.map((r) => ({ id: num(r.id), name: r.name, description: r.description, sort_order: r.sort_order, ...trail(r) })),
      ),
  };

  const simpleName = (slug: string, model: string, subject: string): MasterDef => ({
    ...nameOnly(slug, model, subject),
    searchable: ['name'],
    sortable: ['name'],
    defaultSort: [{ field: 'name', dir: 'asc' }],
    exactFilters: {},
    includes: [],
    request: (body, ctx) => ({
      input: asInput(body),
      spec: { name: ['required', 'string', 'max:255', uniqueName(model, ctx)] },
    }),
    present: (items) => Promise.resolve(items.map((r) => ({ id: num(r.id), name: r.name, ...trail(r) }))),
  });
  const instrumentTypes = simpleName('instrument-types', 'instrument_types', 'InstrumentType');
  const activityCategories = simpleName('activity-categories', 'activity_categories', 'ActivityCategory');

  // ---- incident-types ----
  const incidentTypes: MasterDef = {
    ...nameOnly('incident-types', 'incident_types', 'IncidentType'),
    fields: { name: 'string', counts_as_accident: 'bool', requires_description: 'bool', sort_order: 'int' },
    searchable: ['name'],
    sortable: ['name', 'sort_order', 'counts_as_accident', 'requires_description'],
    defaultSort: [
      { field: 'sort_order', dir: 'asc' },
      { field: 'name', dir: 'asc' },
    ],
    exactFilters: {},
    includes: [],
    request: (body, ctx) => ({
      input: asInput(body),
      spec: {
        name: ['required', 'string', 'max:255', uniqueName('incident_types', ctx)],
        counts_as_accident: ['sometimes', 'boolean'],
        requires_description: ['sometimes', 'boolean'],
        sort_order: ['sometimes', 'integer', 'min:0', 'max:100000'],
      },
    }),
    present: (items) =>
      Promise.resolve(
        items.map((r) => ({
          id: num(r.id),
          name: r.name,
          counts_as_accident: r.counts_as_accident,
          requires_description: r.requires_description,
          sort_order: r.sort_order,
          ...trail(r),
        })),
      ),
  };

  // ---- ppe-categories ----
  const ppeCategories: MasterDef = {
    ...nameOnly('ppe-categories', 'ppe_categories', 'PpeCategory'),
    fields: { name: 'string', sort_order: 'int' },
    searchable: ['name'],
    sortable: ['name', 'sort_order'],
    defaultSort: [
      { field: 'sort_order', dir: 'asc' },
      { field: 'name', dir: 'asc' },
    ],
    exactFilters: {},
    includes: [],
    request: (body, ctx) => ({
      input: asInput(body),
      spec: {
        name: ['required', 'string', 'max:255', uniqueName('ppe_categories', ctx)],
        sort_order: ['sometimes', 'integer', 'min:0', 'max:100000'],
      },
    }),
    present: (items) => Promise.resolve(items.map((r) => ({ id: num(r.id), name: r.name, sort_order: r.sort_order, ...trail(r) }))),
  };

  // ---- trainings ----
  const rankSql = (column = '"group"'): string =>
    `case ${column}${TRAINING_GROUP.map((title, i) => ` when '${title.replace(/'/g, "''")}' then ${i + 1}`).join('')} else 99 end`;
  const trainings: MasterDef = {
    ...nameOnly('trainings', 'trainings', 'Training'),
    fields: { code: 'string', name: 'string', group: 'string', sort_order: 'int', validity_months: 'int', note: 'string' },
    searchable: ['code', 'name', 'group', 'note'],
    sortable: ['code', 'name', 'sort_order', 'validity_months'],
    extraSorts: ['group'],
    defaultSort: [],
    exactFilters: { group: 'string' },
    includes: [],
    // `group` sorts in the TNA group order; without ?sort= the catalog order applies: group order, sort_order, name, id
    customOrder: (sorts) => {
      if (sorts.length === 0) return `${rankSql()}, "sort_order", lower("name"), "id"`;
      if (!sorts.some((s) => s.field === 'group')) return null;
      const dir = (s: { dir: string }) => (s.dir === 'desc' ? 'desc' : 'asc');
      const cols = sorts.map((s) => (s.field === 'group' ? `${rankSql()} ${dir(s)}` : `"${assertIdent(s.field)}" ${dir(s)}`));
      return `${cols.join(', ')}, "id"`;
    },
    request: (body, ctx) => ({
      input: asInput(body),
      spec: {
        // K134: the code (GHS001, ...) is optional; unique ignoring case among the trainings that are not deleted
        code: ['nullable', 'string', 'max:30', rules.uniqueCi('trainings', 'code', ctx.id, { liveOnly: true })],
        name: ['required', 'string', 'max:255', uniqueName('trainings', ctx)],
        group: ['required', inList(TRAINING_GROUP)],
        sort_order: ['sometimes', 'integer', 'min:0', 'max:9999'],
        validity_months: ['nullable', 'integer', 'min:1', 'max:600'],
        note: ['nullable', 'string', 'max:2000'],
      },
    }),
    // a new training goes to the end of the catalog
    beforeCreate: async (data, tables) => {
      if (data.sort_order === null || data.sort_order === undefined) {
        const { _max } = await tables.table('trainings').aggregate({ _max: { sort_order: true }, where: { deleted_at: undefined } });
        data.sort_order = Number(_max.sort_order ?? 0) + 1;
      }
    },
    // K83: a changed validity_months recomputes the expiry date of every record of the training (same transaction)
    afterUpdate: async (before, after, tables) => {
      if (before.validity_months === after.validity_months) return;
      const validity = after.validity_months === null ? null : Number(after.validity_months);
      const records = await tables.table('training_records').findMany({
        where: { training_id: after.id, status: 'done', deleted_at: undefined },
        orderBy: { id: 'asc' },
      });
      for (const record of records) {
        const expiry = expiryFor(ymd(record.date), validity);
        if (ymd(record.expiry_date) !== expiry) {
          await tables
            .table('training_records')
            .modify(record.id as bigint, { expiry_date: expiry === null ? null : castField('date', expiry) }, { trashed: true });
        }
      }
    },
    // a deleted training may share its code with a newer one: restoring it then needs a new code first
    beforeRestore: async (row) => {
      if (typeof row.code !== 'string' || row.code === '') return;
      const clash = await prisma.$queryRaw<
        unknown[]
      >`SELECT 1 FROM trainings WHERE lower(code) = lower(${row.code}) AND id <> ${row.id as bigint} LIMIT 1`;
      if (clash.length > 0) throw validationException({ code: ['Another training uses this code. Change its code first.'] });
    },
    present: (items) =>
      Promise.resolve(
        items.map((r) => ({
          id: num(r.id),
          code: r.code,
          name: r.name,
          group: r.group,
          group_label: r.group,
          sort_order: r.sort_order,
          validity_months: r.validity_months,
          note: r.note,
          ...trail(r),
        })),
      ),
  };

  // ---- equipment ----
  const equipment: MasterDef = {
    slug: 'equipment',
    model: 'equipment',
    subject: 'Equipment',
    uniqueField: 'tag',
    fields: {
      tag: 'string',
      component_name: 'string',
      service_description: 'string',
      location: 'string',
      status: 'string',
      area_id: 'id',
      instrument_type_id: 'id',
      plant_area_id: 'id',
    },
    searchable: ['tag', 'component_name', 'location'],
    sortable: ['tag', 'component_name', 'location', 'status'],
    defaultSort: [{ field: 'tag', dir: 'asc' }],
    exactFilters: { area_id: 'id', plant_area_id: 'id', instrument_type_id: 'id', status: 'string' },
    includes: ['area', 'instrumentType', 'plantArea'],
    areaScoped: true,
    request: async (body, ctx) => {
      const input = asInput(body);
      normaliseIntegers(input, ['area_id', 'instrument_type_id', 'plant_area_id']);
      // K69: Gas Analyzer (code GAS) tags follow NNNN-AIT-NNNN; other areas are free text
      const areaId = input.area_id;
      const gas =
        typeof areaId === 'number' && Number.isInteger(areaId)
          ? (await prisma.areas.findFirst({ where: { id: BigInt(areaId) }, select: { code: true } }))?.code === AREA_GAS
          : false;
      if (typeof input.tag === 'string') input.tag = gas ? normalizeTag(input.tag) : input.tag.trim();
      const existing = ctx.existing;
      // a new area must exist, not be deleted and be active; an unchanged area of an existing tag is kept
      const areaUnchanged = existing !== null && String(existing.area_id) === String(input.area_id);
      const areaRule = rules.reference('areas', 'area_id', existing, input, areaUnchanged ? {} : { is_active: true });
      return {
        input,
        spec: {
          tag: [
            'required',
            'string',
            ...(gas ? ['max:30', regex(TAG_PATTERN)] : [`max:${TAG_MAX}`]),
            rules.uniqueCi('equipment', 'tag', ctx.id),
          ],
          component_name: ['required', 'string', 'max:255'],
          service_description: ['nullable', 'string', 'max:255'],
          location: ['required', 'string', 'max:255'],
          status: ['required', inList(EQUIPMENT_STATUSES)],
          area_id: ['required', 'integer', areaRule],
          instrument_type_id: ['required', 'integer', rules.reference('instrument_types', 'instrument_type_id', existing, input)],
          plant_area_id: ['required', 'integer', rules.reference('plant_areas', 'plant_area_id', existing, input)],
        } as const,
        messages: { 'tag.regex': TAG_FORMAT_MESSAGE, 'area_id.exists': 'Choose an active area.' } satisfies Messages,
      };
    },
    present: async (items) => {
      const ids = items.map((r) => r.id as bigint);
      const [areaMap, typeMap, plantMap] = await Promise.all([
        related(
          'areas',
          items.map((r) => r.area_id),
          ['id', 'code', 'name'],
        ),
        related(
          'instrument_types',
          items.map((r) => r.instrument_type_id),
          ['id', 'name'],
        ),
        related(
          'plant_areas',
          items.map((r) => r.plant_area_id),
          ['id', 'name'],
        ),
      ]);
      const photos = new Map<number, number>();
      const activities = new Map<number, number>();
      if (ids.length > 0) {
        const photoRows = await prisma.$queryRaw<
          { id: bigint; n: number }[]
        >`SELECT attachable_id AS id, count(*)::int AS n FROM attachments
          WHERE attachable_type = 'App\\Models\\Equipment' AND kind = 'photo' AND deleted_at IS NULL AND attachable_id IN (${Prisma.join(ids)})
          GROUP BY attachable_id`;
        photoRows.forEach((r) => photos.set(Number(r.id), r.n));
        // @area-scope-exempt: counts per equipment row the caller already got through the area-scoped list; a number, not tech_activities rows
        const activityRows = await prisma.$queryRaw<{ id: bigint; n: number }[]>`SELECT tae.equipment_id AS id, count(*)::int AS n
          FROM tech_activity_equipment tae JOIN tech_activities ta ON ta.id = tae.tech_activity_id AND ta.deleted_at IS NULL
          WHERE tae.equipment_id IN (${Prisma.join(ids)}) GROUP BY tae.equipment_id`;
        activityRows.forEach((r) => activities.set(Number(r.id), r.n));
      }
      return items.map((r) => ({
        id: num(r.id),
        tag: r.tag,
        component_name: r.component_name,
        service_description: r.service_description,
        location: r.location,
        status: r.status,
        area_id: num(r.area_id),
        instrument_type_id: num(r.instrument_type_id),
        plant_area_id: num(r.plant_area_id),
        activity_count: activities.get(Number(r.id)) ?? 0,
        photos_count: photos.get(Number(r.id)) ?? 0,
        ...trail(r),
        area: pick(areaMap, r.area_id, ['id', 'code', 'name']),
        instrument_type: named(typeMap, r.instrument_type_id),
        plant_area: named(plantMap, r.plant_area_id),
      }));
    },
  };

  // ---- ppe-check-types ----
  const ppeCheckTypes: MasterDef = {
    ...nameOnly('ppe-check-types', 'ppe_check_types', 'PpeCheckType'),
    searchable: ['name'],
    sortable: ['name'],
    defaultSort: [{ field: 'name', dir: 'asc' }],
    exactFilters: {},
    includes: [],
    request: (body, ctx) => ({
      input: asInput(body),
      spec: { name: ['required', 'string', 'max:255', uniqueName('ppe_check_types', ctx)] },
    }),
    present: async (items) => {
      const ids = items.map((r) => r.id as bigint);
      const criteria = new Map<number, number>();
      const itemCounts = new Map<number, number>();
      if (ids.length > 0) {
        const c = await prisma.$queryRaw<{ id: bigint; n: number }[]>`SELECT ppe_check_type_id AS id, count(*)::int AS n FROM ppe_criteria
          WHERE deleted_at IS NULL AND ppe_check_type_id IN (${Prisma.join(ids)}) GROUP BY ppe_check_type_id`;
        c.forEach((r) => criteria.set(Number(r.id), r.n));
        const p = await prisma.$queryRaw<{ id: bigint; n: number }[]>`SELECT ppe_check_type_id AS id, count(*)::int AS n FROM ppe_items
          WHERE deleted_at IS NULL AND ppe_check_type_id IN (${Prisma.join(ids)}) GROUP BY ppe_check_type_id`;
        p.forEach((r) => itemCounts.set(Number(r.id), r.n));
      }
      return items.map((r) => ({
        id: num(r.id),
        name: r.name,
        criteria_count: criteria.get(Number(r.id)) ?? 0,
        ppe_items_count: itemCounts.get(Number(r.id)) ?? 0,
        ...trail(r),
      }));
    },
  };

  // ---- ppe-items ----
  const ppeItems: MasterDef = {
    slug: 'ppe-items',
    model: 'ppe_items',
    subject: 'PpeItem',
    uniqueField: 'name',
    fields: {
      name: 'string',
      specification: 'string',
      unit: 'string',
      sizes: 'strings',
      min_stock: 'int',
      is_active: 'bool',
      ppe_category_id: 'id',
      ppe_check_type_id: 'id',
    },
    searchable: ['name', 'specification'],
    sortable: ['name', 'unit', 'min_stock', 'is_active'],
    defaultSort: [{ field: 'name', dir: 'asc' }],
    exactFilters: { ppe_category_id: 'id', ppe_check_type_id: 'id', is_active: 'bool' },
    includes: ['ppeCategory', 'ppeCheckType'],
    request: (body, ctx) => {
      const input = asInput(body);
      normaliseIntegers(input, ['ppe_category_id', 'ppe_check_type_id', 'min_stock']);
      // sizes: trim each entry and drop empty ones; null / missing = no sizes
      if (input.sizes === null) input.sizes = [];
      else if (Array.isArray(input.sizes)) {
        input.sizes = (input.sizes as unknown[]).map((s) => (typeof s === 'string' ? s.trim() : s)).filter((s) => s !== '' && s !== null);
      }
      return {
        input,
        spec: {
          name: ['required', 'string', 'max:255', uniqueName('ppe_items', ctx)],
          specification: ['nullable', 'string', 'max:2000'],
          unit: ['required', 'string', 'max:30'],
          sizes: [present(), 'array', 'max:50'],
          'sizes.*': ['string', 'max:30', 'distinct:ignore_case'],
          min_stock: ['nullable', 'integer', 'min:0', 'max:1000000'],
          is_active: ['sometimes', 'boolean'],
          ppe_category_id: ['required', 'integer', rules.reference('ppe_categories', 'ppe_category_id', ctx.existing, input)],
          ppe_check_type_id: ['nullable', 'integer', rules.reference('ppe_check_types', 'ppe_check_type_id', ctx.existing, input)],
        },
      };
    },
    present: async (items) => {
      const [categories, types] = await Promise.all([
        related(
          'ppe_categories',
          items.map((r) => r.ppe_category_id),
          ['id', 'name'],
        ),
        related(
          'ppe_check_types',
          items.map((r) => r.ppe_check_type_id),
          ['id', 'name'],
        ),
      ]);
      return items.map((r) => ({
        id: num(r.id),
        name: r.name,
        specification: r.specification,
        unit: r.unit,
        sizes: Array.isArray(r.sizes) ? (r.sizes as unknown[]) : [],
        min_stock: r.min_stock,
        is_active: r.is_active,
        ppe_category_id: num(r.ppe_category_id),
        ppe_check_type_id: num(r.ppe_check_type_id),
        ...trail(r),
        ppe_category: named(categories, r.ppe_category_id),
        ppe_check_type: named(types, r.ppe_check_type_id),
      }));
    },
  };

  void iso;
  return [
    contracts,
    workers,
    areas,
    positions,
    plantAreas,
    instrumentTypes,
    activityCategories,
    incidentTypes,
    ppeCategories,
    trainings,
    equipment,
    ppeCheckTypes,
    ppeItems,
  ];
}

/** TrainingRecordService::expiryFor: same calendar day N months later, clamped to the month end (31-Jan + 1 month = 28/29-Feb). */
export function expiryFor(date: string | null, validityMonths: number | null): string | null {
  if (!date || !validityMonths) return null;
  const [y, m, d] = date.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + validityMonths, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

export type { Input };
