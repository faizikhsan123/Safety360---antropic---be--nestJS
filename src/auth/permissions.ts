/**
 * Permission names (spatie "module.action"), copied from Laravel app/Support/Permissions.php.
 * Owner gets all; a viewer gets every "*.view" except "user.view" (K18).
 */
export const MODULES = [
  'master',
  'settings',
  'user',
  'activity',
  'ppe',
  'inspection',
  'incident',
  'training',
  'social',
  'dashboard',
  'shared_equipment',
  'tools',
  'tbm',
] as const;

export const ACTIONS = ['view', 'create', 'update', 'delete'] as const;
export const EXTRA = ['user.manage', 'techdoc.view', 'techdoc.manage'] as const;

export const ALL_PERMISSIONS: readonly string[] = [
  ...MODULES.flatMap((module) => ACTIONS.map((action) => `${module}.${action}`)),
  ...EXTRA,
];

export const VIEWER_PERMISSIONS: readonly string[] = ALL_PERMISSIONS.filter((name) => name.endsWith('.view') && name !== 'user.view');

export type RoleName = 'owner' | 'viewer';

/** Sorted like Laravel's `->pluck('name')->sort()->values()`. */
export function permissionsForRole(role: string | null | undefined): string[] {
  const list = role === 'owner' ? ALL_PERMISSIONS : VIEWER_PERMISSIONS;
  return [...list].sort();
}
