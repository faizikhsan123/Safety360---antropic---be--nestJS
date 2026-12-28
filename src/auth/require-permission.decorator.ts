import { SetMetadata } from '@nestjs/common';

export const REQUIRE_PERMISSION = 'requirePermission';
export const REQUIRE_GATE = 'requireGate';

/**
 * Laravel `can:<permission>` route middleware: the signed-in user's role must hold ALL listed permissions, else 403.
 * Put it on every protected handler or controller; the PermissionsGuard (global) enforces it before validation runs.
 */
export const RequirePermission = (...permissions: string[]) => SetMetadata(REQUIRE_PERMISSION, permissions);

/** Named gates defined in code (Laravel Gate::define); see GATES in permissions.guard.ts. */
export type GateName = 'update-profile' | 'manage-attachments' | 'owner-only';
export const RequireGate = (gate: GateName) => SetMetadata(REQUIRE_GATE, gate);

/**
 * M12: only the Super Admin (role "owner") may call this route even when the role's permission names would allow an Admin:
 * restore, force delete, reopen of submitted records and the global master data. Combine with @RequirePermission.
 */
export const OwnerOnly = () => RequireGate('owner-only');
