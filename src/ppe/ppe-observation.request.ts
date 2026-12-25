import { Injectable } from '@nestjs/common';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { boolInput, check, dateYmd, inList, present, requiredIf, type Input, type Messages, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { REQUIRED_PPE } from '../master/master-options';
import { MasterRules, asInput } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { list, onOrAfter, onOrBefore, requiredWithout } from './ppe.rules';

/** The validated body of POST / PUT /ppe-observations (Laravel `$request->validated()` + ResolvesPlantArea). */
export interface ObservationInput {
  date: string;
  area_id: number | string;
  worker_id: number | string;
  job: string;
  location: string;
  plant_area_id: number | null;
  required_ppe: string[];
  not_worn: string[];
  is_unsafe_action: boolean;
  unsafe_description: string | null;
  note: string | null;
}

/** `PpeObservationRequest`: the rules with Laravel's messages, the `after()` check, then the plant-area snapshot of `location`. */
@Injectable()
export class PpeObservationRequests {
  private readonly rules: MasterRules;

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {
    this.rules = new MasterRules(prisma);
  }

  async validated(body: unknown): Promise<ObservationInput> {
    const input: Input = asInput(body);
    const unsafe = boolInput(input.is_unsafe_action, false); // `$this->boolean('is_unsafe_action')` when rules() is built
    const spec: Spec = {
      date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
      area_id: ['required', 'integer', 'min:1'],
      worker_id: ['required', 'integer', 'min:1'],
      job: ['required', 'string', 'max:255'],
      plant_area_id: ['nullable', 'integer', this.rules.exists('plant_areas', { withoutTrashed: true })],
      location: [requiredWithout('plant_area_id'), 'nullable', 'string', 'max:255'],
      required_ppe: ['required', 'array', list(), 'min:1', 'max:10'],
      'required_ppe.*': ['required', 'string', 'distinct', inList(REQUIRED_PPE)],
      not_worn: [present(), 'array', list(), 'max:10'],
      'not_worn.*': ['required', 'string', 'distinct', inList(REQUIRED_PPE)],
      is_unsafe_action: ['required', 'boolean'],
      unsafe_description: ['nullable', ...(unsafe ? [requiredIf(() => true)] : []), 'string', 'max:2000'],
      note: ['nullable', 'string', 'max:2000'],
    };
    const messages: Messages = {};
    const errors = await check(input, spec, messages);
    if (Object.keys(errors).length === 0) {
      const required = input.required_ppe as string[];
      if ((input.not_worn as string[]).some((name) => !required.includes(name))) {
        errors.not_worn = ['Select only PPE required for this observation.'];
      }
    }
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const plantKey = toBigIntId(input.plant_area_id);
    let location = (input.location as string | null | undefined) ?? null;
    let plantAreaId: number | null = null;
    if (plantKey !== null) {
      // @area-scope-exempt: plant areas are a global master
      const plant = await this.prisma.db.plant_areas.findFirst({ where: { id: plantKey }, select: { name: true } });
      plantAreaId = Number(plantKey);
      if (plant) location = plant.name;
    }
    return {
      date: input.date as string,
      area_id: input.area_id as number | string,
      worker_id: input.worker_id as number | string,
      job: input.job as string,
      location: location as string,
      plant_area_id: plantAreaId,
      required_ppe: input.required_ppe as string[],
      not_worn: input.not_worn as string[],
      is_unsafe_action: boolInput(input.is_unsafe_action, false),
      unsafe_description: (input.unsafe_description as string | null | undefined) ?? null,
      note: (input.note as string | null | undefined) ?? null,
    };
  }
}
