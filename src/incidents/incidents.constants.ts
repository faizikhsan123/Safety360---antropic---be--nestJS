/** Eloquent morph classes stored in activity_log.subject_type / attachments.attachable_type (the Laravel rows keep working). */
const model = (name: string): string => `App\\Models\\${name}`;
export const INCIDENT_MORPH = model('Incident');
export const SAFETY_STAT_MORPH = model('SafetyStat');

/** `Incident::STATUSES` */
export const INCIDENT_STATUSES = ['Reported', 'Investigating', 'Closed'] as const;
/** config safety360.limits.statistics_max_months */
export const STATISTICS_MAX_MONTHS = 36;
