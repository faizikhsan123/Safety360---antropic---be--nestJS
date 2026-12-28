/**
 * Permission names (spatie "module.action"), the single copy of Laravel app/Support/Permissions.php.
 * Super Admin (internal role name "owner") gets all of them; a viewer gets every "*.view" except "user.view" (K18).
 * M12: an Admin (SPV) gets everything except user management and the writes of the app-wide settings. What an Admin may do
 * beyond the permission names is decided per route: the `owner-only` gate (restore / force delete / reopen / global master
 * data) and the area scope (an Admin only writes in the areas assigned to the account).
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

/** Internal name of the Super Admin role. The display label is "Super Admin"; the stored value MUST stay "owner". */
export const ROLE_OWNER = 'owner';
/** M12: SPV account that writes work data in its assigned areas only (no user management, no global master data). */
export const ROLE_ADMIN = 'admin';
export const ROLE_VIEWER = 'viewer';
export type RoleName = typeof ROLE_OWNER | typeof ROLE_ADMIN | typeof ROLE_VIEWER;
export const ROLE_NAMES: readonly RoleName[] = [ROLE_OWNER, ROLE_ADMIN, ROLE_VIEWER];

/** Permissions an Admin never holds: all user management and every write of the app-wide settings. */
const ADMIN_EXCLUDED: readonly string[] = [
  'user.view',
  'user.create',
  'user.update',
  'user.delete',
  'user.manage',
  'settings.create',
  'settings.update',
  'settings.delete',
];
export const ADMIN_PERMISSIONS: readonly string[] = ALL_PERMISSIONS.filter((name) => !ADMIN_EXCLUDED.includes(name));

/** Laravel guard name used by spatie for every role and permission row. */
export const GUARD = 'web';

/** What RolesAndPermissionsSeeder syncs: role name -> permission names. */
export const ROLE_DEFINITIONS: Readonly<Record<RoleName, readonly string[]>> = {
  [ROLE_OWNER]: ALL_PERMISSIONS,
  [ROLE_ADMIN]: ADMIN_PERMISSIONS,
  [ROLE_VIEWER]: VIEWER_PERMISSIONS,
};

/** Laravel User::roleName(): "owner"; M12 adds "admin"; everything else shows as "viewer". */
export const roleNameOf = (role: string | null | undefined): RoleName =>
  role === ROLE_OWNER ? ROLE_OWNER : role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_VIEWER;

/** Super Admin = unrestricted (every area, restore / force delete / reopen, global master data, user management). */
export const isSuperAdmin = (role: string | null | undefined): boolean => role === ROLE_OWNER;
