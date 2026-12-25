/** Eloquent morph classes stored in activity_log.subject_type / attachments.attachable_type (the Laravel rows keep working). */
const model = (name: string): string => `App\\Models\\${name}`;
export const PPE_INSPECTION_RESULT_MORPH = model('PpeInspectionResult');
export const PPE_OBSERVATION_MORPH = model('PpeObservation');
export const PPE_ISSUE_MORPH = model('PpeIssue');
export const PPE_RECEIPT_MORPH = model('PpeReceipt');
export const PPE_NOT_APPLICABLE_MORPH = model('PpeNotApplicable');

/** `PpeIssue::FINAL_MESSAGE` */
export const ISSUE_FINAL_MESSAGE = 'PPE distribution is final — issued items cannot be returned to stock';
/** `PpeIssueService::ARCHIVED` */
export const WORKER_ARCHIVED = "This worker's PPE card is archived and read-only.";
export const HARD_DELETE_NOT_ALLOWED = 'Delete the record first; hard delete is only allowed from Deleted data.';
export const STILL_REFERENCED = 'This record is still referenced. Keep it in Deleted data to preserve history.';

/** `PpeStockService::write`: one global transaction-level advisory lock serialises every balance-changing write. */
export const STOCK_LOCK_KEY = 360100;
/** config safety360.idempotency.duplicate_out_seconds */
export const DUPLICATE_OUT_SECONDS = 30;
/** `PpeInspectionService::start`: a matrix above this many cells is refused. */
export const MATRIX_MAX_CELLS = 30000;

export const CELL_RESULTS = ['OK', 'TL', 'X', 'NA'] as const;
/** `PpeInspectionService::LABELS` (used by the results export, M10). */
export const RESULT_LABELS = { OK: 'Good', TL: 'Needs follow-up', X: 'Unfit', NA: 'N/A' } as const;
export const INSPECTION_DRAFT = 'Draft';
export const INSPECTION_COMPLETED = 'Completed';
export const STOCK_STATUSES = ['OK', 'Below minimum', 'Out of stock'] as const;
