/** `ToolStockService::write`: one global transaction-level advisory lock serialises every tool balance-changing write (its own key, apart from PPE's 360100). */
export const TOOL_STOCK_LOCK_KEY = 360200;
/** `ToolIssue::FINAL_MESSAGE` */
export const TOOL_ISSUE_FINAL_MESSAGE = 'Tool distribution is final — issued tools cannot be returned to stock';
/** `ToolIssueService::ARCHIVED` */
export const TOOL_WORKER_ARCHIVED = "This worker's tool card is archived and read-only.";
/** `ToolInspection::LOCKED_MESSAGE` */
export const TOOL_INSPECTION_LOCKED = 'This inspection was already submitted. Reopen it to change it.';
/** `ToolInspection::DEFAULT_TEMPLATE` */
export const TOOL_DEFAULT_TEMPLATE = 'Standard personal kit';
/** `ToolInspectionService::MAX_PENDING` / `SharedEquipmentSubmissionService::MAX_PENDING` */
export const MAX_PENDING = 2000;
/** `ToolTemplateRequest::MAX_ITEMS` */
export const TEMPLATE_MAX_ITEMS = 200;

/** `SharedEquipmentSubmission::LOCKED_MESSAGE` */
export const MONTH_LOCKED = 'This month was already submitted. Reopen it to change a check.';
/** `SharedEquipmentCheck::FIRST_PERIOD` */
export const FIRST_PERIOD = '2000-01';

export const ACTIVE = 'Active';
export const STATUSES = ['Active', 'Inactive'] as const;
export const TOOL_STOCK_STATUSES = ['OK', 'Below minimum', 'Out of stock'] as const;
export const WORKER_STATUS_FILTERS = ['Active', 'Resigned', 'Inactive', 'all'] as const;
export const DRAFT = 'draft';
export const SUBMITTED = 'submitted';
export const RESULTS = ['available', 'not_available', 'broken'] as const;
export const HARD_DELETE_NOT_ALLOWED = 'Delete the record first; hard delete is only allowed from Deleted data.';
export const STILL_REFERENCED = 'This record is still referenced. Keep it in Deleted data to preserve history.';
