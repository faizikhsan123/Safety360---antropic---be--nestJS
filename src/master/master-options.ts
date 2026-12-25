/**
 * Fixed option lists of the master tables (port of App\Support\MasterOptions). Validation and GET /api/v1/meta/enums read
 * from here, so the values live in one place.
 */
export const STAT_GROUP = ['Supervisor', 'Safety Officer', 'Crew Leader', 'Technician'] as const;
export const TNA_GROUP = ['Crew Leader', 'SPV', 'Safety Officer', 'Tech'] as const;
export const SHR_GROUP = ['Management Level', 'Skilled Labor', 'Helper'] as const;
export const SAP_POSITION = ['Team Leader', 'Supervisor', 'Superintendent', 'Vice President'] as const;
/** K134: the six group titles of the TNA matrix, in catalog order. The stored value is the title. */
export const TRAINING_GROUP = [
  'Safety Orientation Training',
  'Operational Area Specific Training',
  'Job-Specific Training',
  'Training Specific Non-Regular',
  'Statutory Training',
  'Internal Contractors',
] as const;
export const ACTIVITY_PRIORITY = ['Urgent', 'High', 'Medium', 'Low'] as const;
export const ACTIVITY_STATUS = ['Planned', 'In Progress', 'Done', 'Cancelled'] as const;
export const MAINTENANCE_CLASS = ['PM', 'CM'] as const;
export const INCIDENT_SEVERITY = ['Minor', 'Moderate', 'Major', 'Fatal'] as const;
export const PPE_ISSUE_REASON = ['New', 'Damaged', 'Lost'] as const;
export const REQUIRED_PPE = [
  'Helmet',
  'Safety glasses',
  'Safety shoes',
  'Gloves',
  'Respirator',
  'Chinstrap',
  'Hood',
  'Earmuff',
  'Face shield',
  'Coverall / wearpack',
] as const;
export const EQUIPMENT_STATUSES = ['Active', 'Standby', 'Dismantled'] as const;
export const CHECKLIST_TEMPLATE_STATUSES = ['Draft', 'Published', 'Archived'] as const;
export const SHARED_EQUIPMENT_RESULTS = { available: 'Available', not_available: 'Not available', broken: 'Broken' } as const;
export const SHARED_EQUIPMENT_STATUSES = ['Active', 'Inactive'] as const;
export const TOOL_ISSUE_REASONS = ['New', 'Damaged', 'Lost'] as const;
export const TOOL_INSPECTION_STATUSES = { draft: 'Draft', submitted: 'Submitted' } as const;
export const SHARED_EQUIPMENT_SUBMISSION_STATUSES = { draft: 'Draft', submitted: 'Submitted' } as const;
export const AREA_GAS = 'GAS';

export interface Labelled {
  value: string;
  label: string;
}

/** `MasterOptions::labelled`: a key => label map as [{value, label}]. */
export const labelled = (map: Readonly<Record<string, string>>): Labelled[] =>
  Object.entries(map).map(([value, label]) => ({ value, label }));

const same = (values: readonly string[]): Record<string, string> => Object.fromEntries(values.map((v) => [v, v]));

/** `MasterOptions::all()`, key order preserved (the frontend and the Laravel test compare the JSON). */
export const masterOptionsAll = (): Record<string, readonly string[] | Labelled[]> => ({
  stat_group: STAT_GROUP,
  tna_group: TNA_GROUP,
  shr_group: SHR_GROUP,
  sap_position: labelled(same(SAP_POSITION)),
  training_group: labelled(same(TRAINING_GROUP)),
  activity_priority: ACTIVITY_PRIORITY,
  activity_status: ACTIVITY_STATUS,
  maintenance_class: MAINTENANCE_CLASS,
  incident_severity: INCIDENT_SEVERITY,
  ppe_issue_reason: PPE_ISSUE_REASON,
  required_ppe: REQUIRED_PPE,
  equipment_status: EQUIPMENT_STATUSES,
  checklist_template_status: CHECKLIST_TEMPLATE_STATUSES,
  shared_equipment_result: labelled(SHARED_EQUIPMENT_RESULTS),
  shared_equipment_status: SHARED_EQUIPMENT_STATUSES,
  tool_status: ['Active', 'Inactive'],
  tool_issue_reason: TOOL_ISSUE_REASONS,
  tool_inspection_result: labelled(SHARED_EQUIPMENT_RESULTS),
  tool_inspection_status: labelled(TOOL_INSPECTION_STATUSES),
  shared_equipment_submission_status: labelled(SHARED_EQUIPMENT_SUBMISSION_STATUSES),
});
