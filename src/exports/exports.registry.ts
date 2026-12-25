import { LIST_BUILDERS } from './builders/lists';
import { REPORT_BUILDERS } from './builders/reports';
import type { ExportBuilder } from './export-types';

export interface ExportEntity {
  slug: string;
  /** List title as shown in the menu (PDF header). */
  title: string;
  /** View permission of the list / page (the same as its own route). */
  permission: string;
  build: ExportBuilder;
}

/** Laravel `ExportColumns::title()`: unlisted slugs read `ucfirst(str_replace('-', ' ', slug))`. */
const TITLES: Record<string, string> = {
  areas: 'Areas',
  positions: 'Positions',
  'plant-areas': 'Plant areas',
  'instrument-types': 'Instrument types',
  'activity-categories': 'Activity categories',
  'incident-types': 'Incident types',
  'ppe-categories': 'PPE categories',
  trainings: 'Trainings',
  workers: 'Workers',
  contracts: 'Contracts',
  equipment: 'Equipment',
  'ppe-items': 'PPE items',
  'ppe-check-types': 'PPE check types',
  'checklist-templates': 'Checklist templates',
  'training-records': 'Training records',
  'safety-statistics': 'Monthly statistics',
  inspections: 'Daily Safety Inspection',
  'inspection-detail': 'Daily Safety Inspection detail',
  'tech-activities': 'Technical activities',
  'tbm-sessions': 'Safety Sharing (TBM)',
  'tbm-recap': 'Safety Sharing recap',
  'local-hiring': 'Local hiring',
  'sap-entries': 'SAP data',
  'shared-equipment': 'Shared equipment monthly check',
  'shared-equipment-submissions': 'Shared equipment submissions',
  tools: 'Tools',
  'tool-categories': 'Tool categories',
  'tool-stock': 'Tool stock',
  'tool-ledger': 'Tool stock history',
  'tool-distribution': 'Tool distribution',
  'tool-card': 'Tool worker card',
  'tool-inspections': 'Tools inspections',
  'tool-inspection': 'Monthly hand tools inspection',
  'shared-equipment-items': 'Shared equipment',
  'shared-equipment-categories': 'Shared equipment categories',
  'training-status': 'Training status',
  'training-compliance': 'Training compliance',
  'training-by-training': 'Training per training',
  'training-requirements': 'Training requirements (position matrix)',
  'ppe-stock': 'PPE stock',
  'ppe-ledger': 'PPE stock history',
  'ppe-distribution': 'PPE distribution',
  'ppe-card': 'PPE worker card',
};
const title = (slug: string): string => TITLES[slug] ?? slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Laravel `ExportColumns::permission()`, in the same order of precedence. */
function permission(slug: string): string {
  if (
    ['ppe-observations', 'ppe-stock', 'ppe-ledger', 'ppe-distribution', 'ppe-card', 'ppe-inspections', 'ppe-inspection-results'].includes(
      slug,
    )
  )
    return 'ppe.view';
  if (['checklist-templates', 'inspections', 'inspection-detail'].includes(slug)) return 'inspection.view';
  if (['incidents', 'safety-statistics'].includes(slug)) return 'incident.view';
  if (slug.startsWith('shared-equipment')) return 'shared_equipment.view';
  if (slug.startsWith('tbm-')) return 'tbm.view';
  if (['local-hiring', 'sap-entries'].includes(slug)) return 'social.view';
  if (slug === 'tools' || slug.startsWith('tool-')) return 'tools.view';
  if (['tech-activities', 'pmi-coverage', 'technical-analytics'].includes(slug)) return 'activity.view';
  if (slug.startsWith('training-')) return 'training.view';
  return 'master.view';
}

/** Every export slug, in Laravel's order (`ExportColumns::entities()`): the list slugs, then the report pages. */
export const EXPORT_ENTITIES: ExportEntity[] = [
  'areas',
  'positions',
  'plant-areas',
  'instrument-types',
  'activity-categories',
  'incident-types',
  'ppe-categories',
  'trainings',
  'workers',
  'contracts',
  'equipment',
  'ppe-items',
  'ppe-check-types',
  'checklist-templates',
  'training-records',
  'ppe-observations',
  'inspections',
  'incidents',
  'tbm-sessions',
  'tech-activities',
  'shared-equipment-items',
  'shared-equipment-categories',
  'tools',
  'tool-categories',
  ...Object.keys(REPORT_BUILDERS),
].map((slug) => ({ slug, title: title(slug), permission: permission(slug), build: LIST_BUILDERS[slug] ?? REPORT_BUILDERS[slug] }));
