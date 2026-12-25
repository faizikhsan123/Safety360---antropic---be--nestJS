import { Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { dateYmd, inList, validate, type Input, type Messages, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { MasterRules, asInput, normaliseIntegers } from '../master/master.rules';
import { ACTIVITY_PRIORITY, ACTIVITY_STATUS, MAINTENANCE_CLASS } from '../master/master-options';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { STATUS_PLANNED } from './tech-activity.constants';

type Row = Record<string, unknown>;

/** The validated body of POST / PUT /tech-activities, typed (Laravel `$request->validated()`; only keys that were sent). */
export interface ActivityInput {
  date: string;
  area_id: number;
  plant_area_id?: number | null;
  plant_note?: string | null;
  issue: string;
  notif?: number | null;
  action: string;
  result?: string | null;
  activity_category_id: number;
  maintenance_class: string;
  priority: string;
  duration_hours: number | string;
  manpower: number;
  status: string;
  notes?: string | null;
  equipment_ids: number[];
  worker_ids: number[];
}

const WRITABLE = [
  'date',
  'area_id',
  'plant_area_id',
  'plant_note',
  'issue',
  'notif',
  'action',
  'result',
  'activity_category_id',
  'maintenance_class',
  'priority',
  'duration_hours',
  'manpower',
  'status',
  'notes',
  'equipment_ids',
  'worker_ids',
] as const;

const isoDate = (value: unknown): string => (value instanceof Date ? value.toISOString().slice(0, 10) : '');

/**
 * `TechActivityRequest`: normalisation (`prepareForValidation`), the rules with Laravel's messages, then the cross-checks of
 * `after()`: date vs today, active area, access to the area, tags and technicians of the area. 422 on any failure.
 *  - duration 0.5 - 24 in steps of 0.5; manpower 1 - 50; notif a whole number 1 - 999,999,999,999;
 *  - tags (min 1) and technicians (min 1) of the activity's area; NEW tags must be Active (K85), NEW technicians Active and
 *    joined on or before the date; ones already on the activity may stay even if deleted / resigned since;
 *  - plant_area_id optional: the server takes the first tag's plant area (BR-19).
 */
@Injectable()
export class TechActivityRequests {
  private readonly rules: MasterRules;

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
  ) {
    this.rules = new MasterRules(prisma);
  }

  /** `existing` = the stored, non-deleted record when updating (Laravel `TechActivity::find($id)`), else null. */
  async validated(body: unknown, existing: Row | null, user: AreaUser): Promise<ActivityInput> {
    const input = this.prepare(body);
    const { spec, messages } = this.spec(input, existing);
    await validate(input, spec, messages);

    const errors: Record<string, string[]> = {};
    await this.after(input as unknown as ActivityInput, existing, user, errors);
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const out: Row = {};
    for (const key of WRITABLE) if (Object.prototype.hasOwnProperty.call(input, key)) out[key] = input[key];
    return out as unknown as ActivityInput;
  }

  /** prepareForValidation(): "12" -> 12 for ids and manpower, notif digits -> int, id arrays digits -> int. */
  private prepare(body: unknown): Input {
    const input = asInput(body);
    normaliseIntegers(input, ['area_id', 'plant_area_id', 'activity_category_id', 'manpower']);
    const notif = input.notif;
    if (typeof notif === 'string') {
      const trimmed = notif.trim();
      input.notif = trimmed === '' ? null : /^\d{1,12}$/.test(trimmed) ? Number(trimmed) : trimmed;
    }
    for (const field of ['equipment_ids', 'worker_ids']) {
      const value = input[field];
      if (Array.isArray(value)) input[field] = value.map((v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v));
    }
    if (input.plant_area_id === '') input.plant_area_id = null;
    return input;
  }

  private spec(input: Input, existing: Row | null): { spec: Spec; messages: Messages } {
    const reference = (table: string, field: string) => this.rules.reference(table, field, existing, input);
    const spec: Spec = {
      date: ['required', dateYmd()],
      area_id: ['required', 'integer', reference('areas', 'area_id')],
      plant_area_id: ['nullable', 'integer', reference('plant_areas', 'plant_area_id')],
      plant_note: ['nullable', 'string', 'max:255'],
      wo_number: ['prohibited'],
      issue: ['required', 'string', 'max:500'],
      notif: ['nullable', 'integer', 'min:1', 'max:999999999999'],
      action: ['required', 'string', 'max:2000'],
      result: ['nullable', 'string', 'max:2000'],
      activity_category_id: ['required', 'integer', reference('activity_categories', 'activity_category_id')],
      maintenance_class: ['required', 'string', inList(MAINTENANCE_CLASS)],
      priority: ['required', 'string', inList(ACTIVITY_PRIORITY)],
      duration_hours: ['required', 'numeric', 'min:0.5', 'max:24', 'multiple_of:0.5'],
      manpower: ['required', 'integer', 'min:1', 'max:50'],
      status: ['required', 'string', inList(ACTIVITY_STATUS)],
      notes: ['nullable', 'string', 'max:2000'],
      equipment_ids: ['required', 'array', 'min:1', 'max:50'],
      'equipment_ids.*': ['integer', 'distinct'],
      worker_ids: ['required', 'array', 'min:1', 'max:50'],
      'worker_ids.*': ['integer', 'distinct'],
      mo_ptw: ['prohibited'],
    };
    const messages: Messages = {
      'equipment_ids.required': 'Pick at least one equipment tag.',
      'equipment_ids.min': 'Pick at least one equipment tag.',
      'worker_ids.required': 'Pick at least one technician.',
      'worker_ids.min': 'Pick at least one technician.',
      'duration_hours.multiple_of': 'The duration must be in steps of 0.5 hours.',
      'duration_hours.min': 'The duration must be at least 0.5 hours.',
      'duration_hours.max': 'The duration cannot be more than 24 hours.',
      'notif.integer': 'Notif must be a whole number (digits only).',
      'notif.min': 'Notif must be a whole number (digits only).',
      'notif.max': 'Notif can have at most 12 digits.',
      'maintenance_class.in': 'Choose PM or CM.',
    };
    return { spec, messages };
  }

  private async after(input: ActivityInput, existing: Row | null, user: AreaUser, errors: Record<string, string[]>): Promise<void> {
    const add = (field: string, message: string) => (errors[field] ??= []).push(message);
    const date = String(input.date);
    const areaId = Number(input.area_id);

    if (input.status !== STATUS_PLANNED && date > this.clock.today()) {
      add('date', 'The date cannot be in the future. Only a Planned activity can have a future date.');
    }

    const areaUnchanged = existing !== null && Number(existing.area_id) === areaId;
    const areaKey = toBigIntId(areaId);
    if (!areaUnchanged && (areaKey === null || (await this.prisma.db.areas.count({ where: { id: areaKey, is_active: true } })) === 0)) {
      add('area_id', 'Choose an active area.');
    }
    if (!(await this.areas.canAccess(user, areaId))) add('area_id', 'You cannot record activities for this area.');

    await this.checkEquipment(input, existing, areaId, add);
    await this.checkWorkers(input, existing, areaId, date, add);
  }

  private async checkEquipment(
    input: ActivityInput,
    existing: Row | null,
    areaId: number,
    add: (f: string, m: string) => void,
  ): Promise<void> {
    const ids = input.equipment_ids.map(Number);
    const keys = ids.map((id) => toBigIntId(id));
    const kept = existing === null ? [] : await this.keptIds('tech_activity_equipment', 'equipment_id', existing.id as bigint);
    // @area-scope-exempt: each tag is compared with the activity's area below (area_id must equal the chosen, access-checked area)
    const rows = await this.prisma.db.equipment.findMany({
      where: { id: { in: keys.filter((k): k is bigint => k !== null) }, ...WITH_TRASHED },
      select: { id: true, tag: true, area_id: true, status: true, deleted_at: true },
    });
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    for (const id of ids) {
      const row = byId.get(id);
      if (!row || Number(row.area_id) !== areaId)
        return add('equipment_ids', 'Pick equipment tags of the selected area from the equipment master.');
      if (kept.includes(id)) continue; // already on this activity: may stay even after it was dismantled / deleted (K85)
      if (row.deleted_at !== null || row.status !== 'Active') return add('equipment_ids', `${row.tag} is not active equipment.`);
    }
  }

  private async checkWorkers(
    input: ActivityInput,
    existing: Row | null,
    areaId: number,
    date: string,
    add: (f: string, m: string) => void,
  ): Promise<void> {
    const ids = input.worker_ids.map(Number);
    const keys = ids.map((id) => toBigIntId(id));
    const kept = existing === null ? [] : await this.keptIds('tech_activity_crew', 'worker_id', existing.id as bigint);
    // @area-scope-exempt: each worker is compared with the activity's area below (area_id must equal the chosen, access-checked area)
    const rows = await this.prisma.db.workers.findMany({
      where: { id: { in: keys.filter((k): k is bigint => k !== null) }, ...WITH_TRASHED },
      select: { id: true, name: true, area_id: true, status: true, join_date: true, deleted_at: true },
    });
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    for (const id of ids) {
      const row = byId.get(id);
      if (!row || Number(row.area_id) !== areaId) return add('worker_ids', 'Pick technicians of the selected area.');
      const joinedAfter = row.join_date !== null && isoDate(row.join_date) > date;
      if (kept.includes(id)) {
        // A historical worker may stay, but moving the activity before their join date is invalid.
        if (joinedAfter) return add('worker_ids', `${row.name} joined after the activity date.`);
        continue;
      }
      if (row.deleted_at !== null || row.status !== 'Active') return add('worker_ids', `${row.name} is not an active worker.`);
      if (joinedAfter) return add('worker_ids', `${row.name} joined after the activity date.`);
    }
  }

  /** Ids already attached to the activity (pivot rows), as numbers. */
  private async keptIds(
    table: 'tech_activity_equipment' | 'tech_activity_crew',
    column: 'equipment_id' | 'worker_id',
    activityId: bigint,
  ): Promise<number[]> {
    const rows: Row[] =
      table === 'tech_activity_equipment'
        ? await this.prisma.tech_activity_equipment.findMany({ where: { tech_activity_id: activityId }, select: { equipment_id: true } })
        : await this.prisma.tech_activity_crew.findMany({ where: { tech_activity_id: activityId }, select: { worker_id: true } });
    return rows.map((r) => Number(r[column]));
  }
}
