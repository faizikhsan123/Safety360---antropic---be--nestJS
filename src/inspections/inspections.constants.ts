/** Eloquent morph classes stored in activity_log.subject_type / attachments.attachable_type (the Laravel rows keep working). */
const model = (name: string): string => `App\\Models\\${name}`;
export const CHECKLIST_TEMPLATE_MORPH = model('ChecklistTemplate');
export const INSPECTION_MORPH = model('Inspection');
export const INSPECTION_ANSWER_MORPH = model('InspectionAnswer');

export const TEMPLATE_DRAFT = 'Draft';
export const TEMPLATE_PUBLISHED = 'Published';
export const TEMPLATE_ARCHIVED = 'Archived';
/** `ChecklistTemplateRequest::MIN_ITEMS` */
export const MIN_ITEMS = 3;

export const INSPECTION_STATUSES = ['Draft', 'Submitted', 'Acknowledged'] as const;
export const ANSWERS = ['YES', 'NO', 'NA'] as const;
export const ONLY_DRAFTS = 'Only drafts can be edited.';
export const STILL_LINKED = 'This inspection is still linked to a technical activity. Unlink it there first, or keep it in Deleted data.';
