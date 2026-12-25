export const STATUS_DONE = 'done';
export const STATUS_SCHEDULED = 'scheduled';
export const STATUS_WAITING = 'waiting';
export const STATUSES = [STATUS_DONE, STATUS_SCHEDULED, STATUS_WAITING] as const;
export const RESULTS = ['pass', 'fail'] as const;

/** Morph class stored in attachments.attachable_type / activity_log.subject_type. */
export const TRAINING_RECORD_MORPH = 'App\\Models\\TrainingRecord';
export const TRAINING_MORPH = 'App\\Models\\Training';

/** Laravel `MasterDataService::forceDelete` -> HardDeleteNotAllowed. */
export const HARD_DELETE_NOT_ALLOWED = 'Delete the record first; hard delete is only allowed from Deleted data.';

export const WORKER_ACTIVE = 'Active';
