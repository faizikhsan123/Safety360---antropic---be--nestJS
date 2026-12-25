export const CLASSES = ['PM', 'CM'] as const;
export const STATUS_DONE = 'Done';
export const STATUS_PLANNED = 'Planned';
export const STATUS_CANCELLED = 'Cancelled';
/** filter[status]=not_done: anything but Done / Cancelled (prototype "Not done"). */
export const NOT_DONE = 'not_done';
export const NOT_CANCELLED = 'not_cancelled';
/** Activity morph class stored in attachments.attachable_type / activity_log.subject_type. */
export const TECH_ACTIVITY_MORPH = 'App\\Models\\TechActivity';

/** PHP `round($x, 1)` for the values here (multiples of 0.5 times integers: exactly representable, so no tie ambiguity). */
export const round1 = (value: number): number => Math.round(value * 10) / 10;

/** `TechActivity::workHours()`: duration x manpower, one decimal (BR-02). Accepts Decimal-like / string values. */
export const workHours = (duration: unknown, manpower: unknown): number => round1(Number(duration) * Number(manpower));
