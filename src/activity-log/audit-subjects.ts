/**
 * Records with a change history (port of config safety360.audit_subjects). Alias = the frontend slug.
 * `table` = Prisma model, `permission` = the view permission of the record's own GET, `children` = related rows whose
 * history is shown with the parent: [child table, foreign key, field prefix]. Aliases of later milestones are added when
 * their module is ported (an unknown alias is a 422 `Unknown subject type.`, exactly as an unknown one is in Laravel).
 */
export interface AuditSubject {
  table: string;
  /** Eloquent class name (activity_log.subject_type = App\Models\<class>). */
  subject: string;
  permission: string;
  children?: readonly (readonly [table: string, subject: string, foreignKey: string, prefix: string])[];
}

export const AUDIT_SUBJECTS: Readonly<Record<string, AuditSubject>> = {
  areas: { table: 'areas', subject: 'Area', permission: 'master.view' },
  positions: {
    table: 'positions',
    subject: 'Position',
    permission: 'master.view',
    children: [['training_requirements', 'TrainingRequirement', 'position_id', 'requirement']],
  },
  'plant-areas': { table: 'plant_areas', subject: 'PlantArea', permission: 'master.view' },
  'instrument-types': { table: 'instrument_types', subject: 'InstrumentType', permission: 'master.view' },
  'activity-categories': { table: 'activity_categories', subject: 'ActivityCategory', permission: 'master.view' },
  'incident-types': { table: 'incident_types', subject: 'IncidentType', permission: 'master.view' },
  'ppe-categories': { table: 'ppe_categories', subject: 'PpeCategory', permission: 'master.view' },
  trainings: {
    table: 'trainings',
    subject: 'Training',
    permission: 'master.view',
    children: [['training_requirements', 'TrainingRequirement', 'training_id', 'requirement']],
  },
  workers: {
    table: 'workers',
    subject: 'Worker',
    permission: 'master.view',
    children: [['training_requirements', 'TrainingRequirement', 'worker_id', 'requirement']],
  },
  contracts: { table: 'contracts', subject: 'Contract', permission: 'master.view' },
  equipment: { table: 'equipment', subject: 'Equipment', permission: 'master.view' },
  'ppe-items': { table: 'ppe_items', subject: 'PpeItem', permission: 'master.view' },
  'ppe-check-types': {
    table: 'ppe_check_types',
    subject: 'PpeCheckType',
    permission: 'master.view',
    children: [['ppe_criteria', 'PpeCriterion', 'ppe_check_type_id', 'criterion']],
  },
  // M5: area scoped through the record's worker (TrainingRecord::scopeVisibleTo)
  'training-records': { table: 'training_records', subject: 'TrainingRecord', permission: 'training.view' },
  'tech-activities': { table: 'tech_activities', subject: 'TechActivity', permission: 'activity.view' },
  // M6: PPE (area scoped; a cell and a not-applicable mark follow their inspection / worker)
  'ppe-observations': { table: 'ppe_observations', subject: 'PpeObservation', permission: 'ppe.view' },
  'ppe-inspections': {
    table: 'ppe_inspections',
    subject: 'PpeInspection',
    permission: 'ppe.view',
    children: [['ppe_inspection_results', 'PpeInspectionResult', 'ppe_inspection_id', 'cell']],
  },
  'ppe-inspection-results': { table: 'ppe_inspection_results', subject: 'PpeInspectionResult', permission: 'ppe.view' },
  'ppe-issues': { table: 'ppe_issues', subject: 'PpeIssue', permission: 'ppe.view' },
  'ppe-not-applicable': { table: 'ppe_not_applicable', subject: 'PpeNotApplicable', permission: 'ppe.view' },
  'ppe-receipts': { table: 'ppe_receipts', subject: 'PpeReceipt', permission: 'ppe.view' },
  users: { table: 'auth_user', subject: 'User', permission: 'user.manage' },
};

/** Relation columns whose ids are shown as {id, name} (ActivityLogService::RELATIONS): column => table. */
export const AUDIT_RELATIONS: Readonly<Record<string, string>> = {
  ppe_item_id: 'ppe_items',
  area_id: 'areas',
  position_id: 'positions',
  instrument_type_id: 'instrument_types',
  plant_area_id: 'plant_areas',
  ppe_category_id: 'ppe_categories',
  ppe_check_type_id: 'ppe_check_types',
  training_id: 'trainings',
  worker_id: 'workers',
  activity_category_id: 'activity_categories',
  category_id: 'shared_equipment_categories',
  shared_equipment_id: 'shared_equipment',
  inspected_by_worker_id: 'workers',
  tool_id: 'tools',
  tool_category_id: 'tool_categories',
  submitted_by: 'auth_user',
};

/** Columns never shown, per subject (rawChanges). */
export const HIDDEN_FIELDS = ['password', 'remember_token', 'user_id'] as const;
export const HIDDEN_BY_SUBJECT: Readonly<Record<string, readonly string[]>> = {
  PpeReceipt: ['supplier', 'document_ref', 'note'],
  TechActivity: ['wo_number'],
};
