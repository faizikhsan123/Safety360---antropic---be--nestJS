import type { Errors } from '../validation/rules';

/**
 * Database unique violations (Prisma P2002, the same on raw queries as P2010 with pg code 23505, or a plain pg
 * DatabaseError 23505) become Laravel's 422 `{message, errors:{field:[...]}}`. Laravel guards uniqueness with Rule::unique
 * in the Form Request; this is the answer for the race the pre-check cannot close and for the 36 raw partial indexes
 * (`WHERE deleted_at IS NULL`) Prisma cannot model.
 *
 * Add an entry to UNIQUE_CONSTRAINTS when a request has its own wording; otherwise the field is read from the error and the
 * message is Laravel's `The <field> has already been taken.`
 */
/** `MasterDataService::saving`: the unique index that fires in a race answers `<field> => Already exists`. */
function masterUniqueConstraints(): Record<string, { field: string; message: string }> {
  const entries: [string, string][] = [
    ['areas_code_unique', 'code'],
    ['positions_name_unique', 'name'],
    ['plant_areas_name_unique', 'name'],
    ['instrument_types_name_unique', 'name'],
    ['activity_categories_name_unique', 'name'],
    ['incident_types_name_unique', 'name'],
    ['ppe_categories_name_unique', 'name'],
    ['ppe_check_types_name_unique', 'name'],
    ['ppe_items_name_unique', 'name'],
    ['contracts_number_unique', 'number'],
    ['workers_uid_unique', 'uid'],
    ['equipment_tag_unique', 'tag'],
    ['trainings_name_unique', 'name'],
    // Laravel reports a code race on `name` (the controller default); the field that really collided is more useful
    ['trainings_code_unique', 'code'],
    ['users_email_lower_unique', 'email'],
    // M7
    ['tools_name_unique', 'name'],
    ['tools_code_unique', 'code'],
    ['tool_categories_name_unique', 'name'],
    ['tool_templates_name_unique', 'name'],
    ['shared_equipment_categories_name_unique', 'name'],
    ['shared_equipment_area_code_unique', 'code'],
  ];
  return Object.fromEntries(
    entries.map(([name, field]) => [
      name,
      { field, message: field === 'email' ? 'Email already used by another account' : 'Already exists' },
    ]),
  );
}

export const UNIQUE_CONSTRAINTS: Readonly<Record<string, { field: string; message: string }>> = {
  auth_user_email_lower_unique: { field: 'email', message: 'Email already used by another account' },
  auth_user_pkey: { field: 'id', message: 'The id has already been taken.' },
  ...masterUniqueConstraints(),
  // M5: two parallel requests adding the same worker exception (Laravel `storeException` answers the same text on `training_id`)
  training_requirements_worker_unique: { field: 'training_id', message: 'This worker already has an exception for this training.' },
};

interface Found {
  constraint?: string;
  columns: string[];
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;

/** Pulls the constraint name and column names out of the several shapes the Prisma + pg stack throws. */
function inspect(exception: unknown): Found | null {
  const error = asRecord(exception);
  if (!error) return null;
  const meta = asRecord(error.meta);
  const code = error.code;

  // plain pg error (e.g. through the pool directly)
  if (code === '23505') return fromPg(error);

  const cause = asRecord(asRecord(meta?.driverAdapterError)?.cause);
  if (code === 'P2002' || (code === 'P2010' && (meta?.code === '23505' || cause?.originalCode === '23505'))) {
    const constraint = asRecord(cause?.constraint);
    const columns: string[] = [];
    if (Array.isArray(meta?.target)) columns.push(...meta.target.map(String));
    else if (typeof meta?.target === 'string') columns.push(meta.target);
    if (Array.isArray(constraint?.fields)) columns.push(...constraint.fields.map(String));
    const index = typeof constraint?.index === 'string' ? constraint.index : undefined;
    const name = index ?? (typeof cause?.constraint === 'string' ? cause.constraint : undefined);
    const detail = typeof cause?.detail === 'string' ? cause.detail : typeof meta?.message === 'string' ? meta.message : undefined;
    const fromDetail = detail ? /Key \((.+?)\)=\(/.exec(detail)?.[1] : undefined;
    if (columns.length === 0 && fromDetail) columns.push(...fromDetail.split(',').map((c) => c.trim()));
    return { constraint: name, columns };
  }
  return null;
}

function fromPg(error: Record<string, unknown>): Found {
  const detail = typeof error.detail === 'string' ? error.detail : '';
  const key = /Key \((.+?)\)=\(/.exec(detail)?.[1];
  return {
    constraint: typeof error.constraint === 'string' ? error.constraint : undefined,
    columns: key ? key.split(',').map((c) => c.trim()) : [],
  };
}

const unquote = (column: string): string =>
  column
    .replace(/^lower\((.*)\)$/i, '$1')
    .replace(/::\w+/g, '')
    .replace(/"/g, '');

/** `null` when the exception is not a unique violation. */
export function uniqueViolationErrors(exception: unknown): Errors | null {
  const found = inspect(exception);
  if (!found) return null;
  const known = found.constraint ? UNIQUE_CONSTRAINTS[found.constraint] : undefined;
  if (known) return { [known.field]: [known.message] };
  const field = found.columns.map(unquote).find((c) => c !== '') ?? 'record';
  return { [field]: [`The ${field.replace(/_/g, ' ')} has already been taken.`] };
}
