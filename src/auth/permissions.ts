/**
 * Permission names (spatie "module.action"), the single copy of Laravel app/Support/Permissions.php.
 * Owner gets all of them; a viewer gets every "*.view" except "user.view" (K18).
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
  'shared_equipment', // Revision 02: shared equipment (body harness, safety net, ...)
  'tools', // Revision 02 (K139): tools like PPE (catalog, In/Out, tool card, inspection)
  'tbm', // Phase 15: Safety Sharing (TBM) sessions and recap
] as const;

export const ACTIONS = ['view', 'create', 'update', 'delete'] as const;

/** Tech Docs has two levels only: techdoc.view (browse, preview, download) and techdoc.manage (everything else). */
export const EXTRA = ['user.manage', 'techdoc.view', 'techdoc.manage'] as const;

export const ALL_PERMISSIONS: readonly string[] = [
  ...MODULES.flatMap((module) => ACTIONS.map((action) => `${module}.${action}`)),
  ...EXTRA,
];

export const VIEWER_PERMISSIONS: readonly string[] = ALL_PERMISSIONS.filter((name) => name.endsWith('.view') && name !== 'user.view');

export const ROLE_OWNER = 'owner';
export const ROLE_VIEWER = 'viewer';
export type RoleName = typeof ROLE_OWNER | typeof ROLE_VIEWER;

/** Laravel guard name used by spatie for every role and permission row. */
export const GUARD = 'web';

/** What RolesAndPermissionsSeeder syncs: role name -> permission names. */
export const ROLE_DEFINITIONS: Readonly<Record<RoleName, readonly string[]>> = {
  [ROLE_OWNER]: ALL_PERMISSIONS,
  [ROLE_VIEWER]: VIEWER_PERMISSIONS,
};

/** Laravel User::roleName(): "owner", everything else shows as "viewer". */
export const roleNameOf = (role: string | null | undefined): RoleName => (role === ROLE_OWNER ? ROLE_OWNER : ROLE_VIEWER);
