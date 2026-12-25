import { IncidentsService } from '../../incidents/incidents.service';
import { ChecklistTemplatesService } from '../../inspections/checklist-templates.service';
import { WorkInspectionsService } from '../../inspections/work-inspections.service';
import { MasterService } from '../../master/master.service';
import { PpeObservationsService } from '../../ppe/ppe-observations.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SharedEquipmentCategoriesService } from '../../shared-equipment/shared-equipment-categories.service';
import { SharedEquipmentService } from '../../shared-equipment/shared-equipment.service';
import { TbmService } from '../../tbm/tbm.service';
import { TechActivitiesService } from '../../tech-activities/tech-activities.service';
import { ToolCategoriesService } from '../../tools/tool-categories.service';
import { buildToolDefs } from '../../tools/tools.defs';
import { TrainingRecordsService } from '../../training/training-records.service';
import { dmy, dmyHm, str, ucfirst, yesNo, type Cell } from '../export-cells';
import type { ExportBuilder, ExportContext, Json } from '../export-types';
import { areaCodes, at, col, listSource, service, type PageResult } from './list-support';

/** Column definitions are `heading -> value of one JSON row`, in Laravel's order (ExportColumns::for). */
type Columns = [heading: string, value: (row: Json) => Cell][];

const text = (path: string) => col(path);
const date =
  (path: string) =>
  (row: Json): Cell =>
    dmy(at(row, path));
const names =
  (path: string, key = 'name') =>
  (row: Json): Cell => {
    const list = at(row, path);
    return Array.isArray(list) ? list.map((item) => str((item as Json)[key])).join(', ') : '';
  };
const flag =
  (path: string) =>
  (row: Json): Cell =>
    yesNo(at(row, path));

function from(ctx: ExportContext, columns: Columns, fetch: (query: Record<string, unknown>) => Promise<PageResult>) {
  return listSource(
    ctx,
    fetch,
    columns.map(([heading]) => heading),
    (row) => columns.map(([, value]) => value(row)),
  );
}

/** One of the 13 master slugs (+ the tool catalog) through the generic master list. */
const master = (slug: string, columns: (areaCode: (id: unknown) => Cell) => Columns): ExportBuilder => {
  return async (ctx) => {
    const engine = service(ctx, MasterService);
    const def = slug === 'tools' ? buildToolDefs(service(ctx, PrismaService)).tools : engine.def(slug);
    const codes = await areaCodes(ctx);
    const build = columns((id) => codes.get(String(id)) ?? null);
    return from(ctx, build, (query) => engine.list(def, ctx.user, query, ctx.path));
  };
};

export const LIST_BUILDERS: Record<string, ExportBuilder> = {
  areas: master('areas', () => [
    ['Code', text('code')],
    ['Name', text('name')],
    ['Active', flag('is_active')],
  ]),
  positions: master('positions', () => [
    ['Name', text('name')],
    ['Statistics group', text('stat_group')],
    ['TNA group', text('tna_group')],
    ['SHR group', text('shr_group')],
  ]),
  'plant-areas': master('plant-areas', () => [
    ['Name', text('name')],
    ['Description', text('description')],
    ['Sort order', text('sort_order')],
  ]),
  'instrument-types': master('instrument-types', () => [['Name', text('name')]]),
  'activity-categories': master('activity-categories', () => [['Name', text('name')]]),
  'incident-types': master('incident-types', () => [
    ['Name', text('name')],
    ['Counts as accident', flag('counts_as_accident')],
    ['Requires description', flag('requires_description')],
    ['Sort order', text('sort_order')],
  ]),
  'ppe-categories': master('ppe-categories', () => [
    ['Name', text('name')],
    ['Sort order', text('sort_order')],
  ]),
  trainings: master('trainings', () => [
    ['Code', text('code')],
    ['Name', text('name')],
    ['Group', text('group')],
    ['Sort order', text('sort_order')],
    ['Validity (months)', text('validity_months')],
    ['Note', text('note')],
  ]),
  workers: master('workers', (areaCode) => [
    ['UID', text('uid')],
    ['Name', text('name')],
    ['Short name', text('short_name')],
    ['Position', text('position.name')],
    ['Area', (r) => areaCode(r.area_id)],
    ['Gender', text('gender')],
    ['Domicile ring', text('domicile_ring')],
    ['Address', text('address')],
    ['Join date', date('join_date')],
    ['Induction date', date('induction_date')],
    ['Status', text('status')],
    ['End date', date('end_date')],
  ]),
  contracts: master('contracts', (areaCode) => [
    ['Number', text('number')],
    ['Description', text('description')],
    ['Client', text('client')],
    ['Owner department', text('owner_department')],
    ['Area', (r) => areaCode(r.area_id)],
    ['Start date', date('start_date')],
    ['End date', date('end_date')],
    ['Manpower plan', text('manpower_plan')],
    ['IUJP holder', flag('is_iujp_holder')],
    ['CRP', text('crp')],
    ['PJO name', text('pjo_name')],
    ['Contractor number', text('contractor_number')],
    ['IUJP number', text('iujp_number')],
    ['Work section', text('work_section')],
    ['SAP department', text('sap_department')],
    ['Scope of work', text('scope_of_work')],
  ]),
  equipment: master('equipment', () => [
    ['Tag', text('tag')],
    ['Component name', text('component_name')],
    ['Service description', text('service_description')],
    ['Location', text('location')],
    ['Status', text('status')],
    ['Instrument type', text('instrument_type.name')],
    ['Plant area', text('plant_area.name')],
    ['Area', text('area.code')],
    ['Photos', (r) => Number(at(r, 'photos_count') ?? 0)],
  ]),
  'ppe-items': master('ppe-items', () => [
    ['Name', text('name')],
    ['Category', text('ppe_category.name')],
    ['Specification', text('specification')],
    ['Unit', text('unit')],
    ['Sizes', (r) => (Array.isArray(r.sizes) ? r.sizes.map(String).join(', ') : '')],
    ['Min stock', text('min_stock')],
    ['Check type', text('ppe_check_type.name')],
    ['Active', flag('is_active')],
  ]),
  'ppe-check-types': master('ppe-check-types', () => [
    ['Name', text('name')],
    ['Criteria', (r) => Number(at(r, 'criteria_count') ?? 0)],
    ['PPE items', (r) => Number(at(r, 'ppe_items_count') ?? 0)],
  ]),
  tools: master('tools', () => [
    ['Category', text('category.name')],
    ['Tool', text('name')],
    ['Code', text('code')],
    ['Unit', text('unit')],
    ['Minimum stock', text('min_stock')],
    ['Status', text('status')],
    ['Notes', text('notes')],
  ]),

  'checklist-templates': (ctx) =>
    from(
      ctx,
      [
        ['Area', text('area.code')],
        ['Name', text('name')],
        ['Version', text('version')],
        ['Status', text('status')],
        ['Published at', (r) => dmyHm(at(r, 'published_at'))],
        ['Items', (r) => Number(at(r, 'items_count') ?? 0)],
      ],
      (query) => service(ctx, ChecklistTemplatesService).list(ctx.user, query, ctx.path),
    ),

  'training-records': (ctx) =>
    from(
      ctx,
      [
        ['Worker', text('worker.name')],
        ['UID', text('worker.uid')],
        ['Area', text('worker.area.code')],
        ['Position', text('worker.position.name')],
        ['Code', text('training.code')],
        ['Training', text('training.name')],
        ['Group', text('training.group')],
        ['Status', (r) => ucfirst(str(at(r, 'status')))],
        ['Date', date('date')],
        ['Result', (r) => (at(r, 'result') ? ucfirst(String(at(r, 'result'))) : null)],
        ['Scheduled date', date('scheduled_date')],
        ['Expiry date', date('expiry_date')],
        ['Validity', (r) => (at(r, 'validity') ? ucfirst(String(at(r, 'validity'))) : null)],
        ['Provider', text('provider')],
        ['Note', text('note')],
        ['Certificates', (r) => Number(at(r, 'certificates_count') ?? 0)],
      ],
      (query) => service(ctx, TrainingRecordsService).list(ctx.user, query, ctx.path),
    ),

  'ppe-observations': (ctx) =>
    from(
      ctx,
      [
        ['Date', date('date')],
        ['Area', text('area')],
        ['Worker', text('worker.name')],
        ['Job', text('job')],
        ['Location', text('location')],
        [
          'Required PPE',
          (r) =>
            Array.isArray(r.items)
              ? r.items.map((i: Json) => `${String(i.ppe_name)}${i.worn ? '' : ' (not worn correctly)'}`).join(', ')
              : '',
        ],
        ['Compliant', flag('is_compliant')],
        ['Unsafe action', flag('is_unsafe_action')],
        ['Unsafe action description', text('unsafe_description')],
        ['Observer', text('observer')],
        ['Note', text('note')],
      ],
      (query) => service(ctx, PpeObservationsService).list(ctx.user, query, ctx.path),
    ),

  inspections: (ctx) =>
    from(
      ctx,
      [
        ['No.', text('number')],
        ['Date', date('date')],
        ['Area', text('area')],
        ['Location', text('location')],
        ['Job', text('job_description')],
        ['Tags', (r) => (Array.isArray(r.equipment) ? r.equipment.map((e: Json) => String(e.tag)).join(', ') : '')],
        ['Workers', text('worker_count')],
        ['Inspector', text('inspector')],
        ['YES', text('counts.yes')],
        ['NO', text('counts.no')],
        ['N/A', text('counts.na')],
        ['Status', text('status')],
      ],
      (query) => service(ctx, WorkInspectionsService).list(ctx.user, query, ctx.path),
    ),

  incidents: (ctx) =>
    from(
      ctx,
      [
        ['No.', text('number')],
        ['Date', date('date')],
        ['Time', (r) => str(at(r, 'time')).slice(0, 5)],
        ['Area', text('area')],
        ['Location', text('location')],
        ['Type', text('type')],
        ['Type description', text('type_other')],
        ['Severity', text('severity')],
        ['Status', text('status')],
        ['Lost workdays', text('lost_workdays')],
        ['People involved', names('workers')],
        ['Description', text('description')],
        ['Immediate action', text('immediate_action')],
        ['Root cause', text('root_cause')],
        ['Corrective action', text('corrective_action')],
      ],
      (query) => service(ctx, IncidentsService).list(ctx.user, query, ctx.path),
    ),

  'tbm-sessions': (ctx) =>
    from(
      ctx,
      [
        ['No.', text('number')],
        ['Date', date('date')],
        ['Area', text('area')],
        ['Topic', text('topic')],
        ['Facilitator', text('facilitator')],
        ['Attendees', text('attendee_count')],
        // Laravel `->sort()`: plain string order of the names
        [
          'Attendee names',
          (r) =>
            Array.isArray(r.attendees)
              ? r.attendees
                  .map((a: Json) => String(a.name))
                  .sort()
                  .join(', ')
              : '',
        ],
        ['Photos', (r) => Number(at(r, 'attachments_count') ?? 0)],
        ['Summary', text('summary')],
      ],
      (query) => service(ctx, TbmService).list(ctx.user, query, ctx.path),
    ),

  'tech-activities': (ctx) =>
    from(
      ctx,
      [
        ['No.', text('number')],
        ['Date', date('date')],
        ['Area', text('area.code')],
        ['Tag', names('equipment', 'tag')],
        ['Plant area', text('plant_area.name')],
        ['Area note', text('plant_note')],
        ['Issue', text('issue')],
        ['Notif', text('notif')],
        ['Action', text('action')],
        ['Result', text('result')],
        ['Category', text('activity_category.name')],
        ['Class', text('maintenance_class')],
        ['Priority', text('priority')],
        ['Duration (h)', (r) => Number(at(r, 'duration_hours') ?? 0)],
        ['MP', (r) => Number(at(r, 'manpower') ?? 0)],
        ['Work hours', text('work_hours')],
        ['Status', text('status')],
        ['Technicians', names('crew')],
        ['Notes', text('notes')],
        ['Photos', (r) => Number(at(r, 'photos_count') ?? 0)],
      ],
      (query) => service(ctx, TechActivitiesService).list(ctx.user, query, ctx.path),
    ),

  'shared-equipment-items': (ctx) =>
    from(
      ctx,
      [
        ['Area', text('area.code')],
        ['Category', text('category.name')],
        ['Name', text('name')],
        ['Code', text('code')],
        ['Status', text('status')],
        ['Notes', text('notes')],
      ],
      (query) => service(ctx, SharedEquipmentService).list(ctx.user, query, ctx.path),
    ),

  'shared-equipment-categories': (ctx) =>
    from(
      ctx,
      [
        ['Name', text('name')],
        ['Status', text('status')],
        ['Sort order', text('sort_order')],
        ['Units', (r) => Number(at(r, 'units_count') ?? 0)],
        ['Notes', text('notes')],
      ],
      (query) => service(ctx, SharedEquipmentCategoriesService).list(ctx.user, query, ctx.path),
    ),

  'tool-categories': (ctx) =>
    from(
      ctx,
      [
        ['Name', text('name')],
        ['Status', text('status')],
        ['Sort order', text('sort_order')],
        ['Tools', (r) => Number(at(r, 'units_count') ?? 0)],
        ['Notes', text('notes')],
      ],
      (query) => service(ctx, ToolCategoriesService).list(ctx.user, query, ctx.path),
    ),
};
