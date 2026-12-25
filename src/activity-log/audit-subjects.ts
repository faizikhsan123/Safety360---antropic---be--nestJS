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
  // M7: shared equipment (area scoped; the unit's history also lists its monthly checks as check.*) and tool kits
  'shared-equipment': {
    table: 'shared_equipment',
    subject: 'SharedEquipment',
    permission: 'shared_equipment.view',
    children: [['shared_equipment_checks', 'SharedEquipmentCheck', 'shared_equipment_id', 'check']],
  },
  'shared-equipment-categories': {
    table: 'shared_equipment_categories',
    subject: 'SharedEquipmentCategory',
    permission: 'shared_equipment.view',
  },
  'shared-equipment-submissions': {
    table: 'shared_equipment_submissions',
    subject: 'SharedEquipmentSubmission',
    permission: 'shared_equipment.view',
  },
  'tool-categories': { table: 'tool_categories', subject: 'ToolCategory', permission: 'tools.view' },
  tools: { table: 'tools', subject: 'Tool', permission: 'tools.view' },
  'tool-receipts': { table: 'tool_receipts', subject: 'ToolReceipt', permission: 'tools.view' },
  'tool-issues': { table: 'tool_issues', subject: 'ToolIssue', permission: 'tools.view' },
  'tool-inspections': {
    table: 'tool_inspections',
    subject: 'ToolInspection',
    permission: 'tools.view',
    children: [['tool_inspection_rows', 'ToolInspectionRow', 'tool_inspection_id', 'row']],
  },
  'tool-templates': { table: 'tool_templates', subject: 'ToolTemplate', permission: 'tools.view' },
  'shared-equipment-checks': { table: 'shared_equipment_checks', subject: 'SharedEquipmentCheck', permission: 'shared_equipment.view' },
  // M8: work inspections, incidents, TBM, social & HR (area scoped; answers / checklist items / attendees show as `answer.*` / `item.*` / `attendee.*`)
  incidents: { table: 'incidents', subject: 'Incident', permission: 'incident.view' },
  'safety-statistics': { table: 'safety_stats', subject: 'SafetyStat', permission: 'incident.view' },
  inspections: {
    table: 'inspections',
    subject: 'Inspection',
    permission: 'inspection.view',
    children: [['inspection_answers', 'InspectionAnswer', 'inspection_id', 'answer']],
  },
  'checklist-templates': {
    table: 'checklist_templates',
    subject: 'ChecklistTemplate',
    permission: 'inspection.view',
    children: [['checklist_items', 'ChecklistItem', 'checklist_template_id', 'item']],
  },
  'tbm-sessions': {
    table: 'tbm_sessions',
    subject: 'TbmSession',
    permission: 'tbm.view',
    children: [['tbm_attendees', 'TbmAttendee', 'tbm_session_id', 'attendee']],
  },
  'manpower-plans': { table: 'manpower_plans', subject: 'ManpowerPlan', permission: 'social.view' },
  'sap-entries': { table: 'sap_entries', subject: 'SapEntry', permission: 'social.view' },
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
