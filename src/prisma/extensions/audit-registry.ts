/**
 * Models that carry Laravel's `Audited` + `Blameable` traits (spatie activity log + created_by / updated_by), with what
 * differs per model. `subject` is the Eloquent class name: activity_log.subject_type is `App\Models\<subject>`, exactly
 * what Laravel writes, so both backends can read each other's history around the cut-over.
 *
 * Add a model here in the milestone that ports it. Writes to a registered model must go through the model helpers
 * (`store`, `modify`, `trash`, `restore`, `forceDelete`); the raw write operations of the extended client throw.
 */
export interface AuditedModel {
  subject: string;
  /** `$auditExcept` of the Laravel model. */
  except?: readonly string[];
  /** Columns Eloquent casts as `date:Y-m-d` (logged as `Y-m-d`). */
  dates?: readonly string[];
  /** `time` columns (no Eloquent cast: the raw `HH:MM:SS` string is logged). */
  times?: readonly string[];
  /** Columns Eloquent casts as `decimal:N` (logged as the fixed-scale string, e.g. "2.0"): column => N. */
  decimals?: Readonly<Record<string, number>>;
}

/** `Audited::auditAlwaysExcluded()` */
export const AUDIT_ALWAYS_EXCLUDED: readonly string[] = [
  'id',
  'password',
  'remember_token',
  'created_at',
  'updated_at',
  'deleted_at',
  'created_by',
  'updated_by',
];

export const AUDITED_MODELS: Readonly<Record<string, AuditedModel>> = {
  areas: { subject: 'Area' },
  positions: { subject: 'Position' },
  plant_areas: { subject: 'PlantArea' },
  instrument_types: { subject: 'InstrumentType' },
  activity_categories: { subject: 'ActivityCategory' },
  incident_types: { subject: 'IncidentType' },
  ppe_categories: { subject: 'PpeCategory' },
  trainings: { subject: 'Training' },
  workers: { subject: 'Worker', dates: ['join_date', 'induction_date', 'end_date'] },
  contracts: { subject: 'Contract', dates: ['start_date', 'end_date'] },
  equipment: { subject: 'Equipment' },
  ppe_items: { subject: 'PpeItem' },
  ppe_check_types: { subject: 'PpeCheckType' },
  ppe_criteria: { subject: 'PpeCriterion' },
  app_settings: { subject: 'AppSetting' },
  attachments: { subject: 'Attachment' },
  training_records: { subject: 'TrainingRecord', dates: ['date', 'scheduled_date', 'expiry_date'] },
  training_requirements: { subject: 'TrainingRequirement' },
  tech_activities: { subject: 'TechActivity', dates: ['date'], decimals: { duration_hours: 1 } },
  // M6
  ppe_inspections: { subject: 'PpeInspection', dates: ['date'] },
  ppe_inspection_results: { subject: 'PpeInspectionResult', except: ['version'] },
  ppe_observations: { subject: 'PpeObservation', except: ['source_key'], dates: ['date'] },
  ppe_issues: { subject: 'PpeIssue', dates: ['date'] },
  ppe_receipts: { subject: 'PpeReceipt', dates: ['date'] },
  ppe_not_applicable: { subject: 'PpeNotApplicable' },
  // M7
  tool_categories: { subject: 'ToolCategory', except: ['deletion_reason'] },
  tools: { subject: 'Tool', except: ['deletion_reason'] },
  tool_receipts: { subject: 'ToolReceipt', except: ['deletion_reason'], dates: ['date'] },
  tool_issues: { subject: 'ToolIssue', dates: ['date'] },
  tool_templates: { subject: 'ToolTemplate', except: ['deletion_reason'] },
  tool_inspections: { subject: 'ToolInspection', except: ['snapshot', 'counts'], dates: ['inspected_on'] },
  tool_inspection_rows: { subject: 'ToolInspectionRow' },
  shared_equipment_categories: { subject: 'SharedEquipmentCategory', except: ['deletion_reason'] },
  shared_equipment: { subject: 'SharedEquipment', except: ['deletion_reason'] },
  shared_equipment_checks: { subject: 'SharedEquipmentCheck', dates: ['checked_on'] },
  shared_equipment_submissions: { subject: 'SharedEquipmentSubmission', except: ['snapshot', 'counts'] },
  // M8
  checklist_templates: { subject: 'ChecklistTemplate' },
  checklist_items: { subject: 'ChecklistItem' },
  inspections: { subject: 'Inspection', except: ['wizard_step', 'version'], dates: ['date'] },
  inspection_answers: { subject: 'InspectionAnswer', except: ['version'] },
  incidents: { subject: 'Incident', dates: ['date'], times: ['time'] },
  safety_stats: { subject: 'SafetyStat', decimals: { man_hours: 2 } },
  tbm_sessions: { subject: 'TbmSession', dates: ['date'] },
  tbm_attendees: { subject: 'TbmAttendee' },
  manpower_plans: { subject: 'ManpowerPlan' },
  sap_entries: { subject: 'SapEntry' },
  // M10a: Tech Docs (`$auditExcept` of TechDocFile: the storage location and hash stay out of the history)
  tech_doc_folders: { subject: 'TechDocFolder' },
  tech_doc_files: { subject: 'TechDocFile', except: ['disk', 'path', 'sha256'] },
};

/**
 * Tables that have a `deleted_at` column but whose Laravel model does NOT use SoftDeletes: reads are not filtered and
 * there is no restore. (`app_settings`: the column exists, the model ignores it.)
 */
export const NOT_SOFT_DELETED: ReadonlySet<string> = new Set(['app_settings', 'safety_stats']);

export const MORPH_PREFIX = 'App\\Models\\';
