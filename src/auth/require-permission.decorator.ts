import { SetMetadata } from '@nestjs/common';

export const REQUIRE_PERMISSION = 'requirePermission';
export const REQUIRE_GATE = 'requireGate';

/**
 * Laravel `can:<permission>` route middleware: the signed-in user's role must hold ALL listed permissions, else 403.
 * Put it on every protected handler or controller; the PermissionsGuard (global) enforces it before validation runs.
 */
export const RequirePermission = (...permissions: string[]) => SetMetadata(REQUIRE_PERMISSION, permissions);

/** Named gates defined in code (Laravel Gate::define); see GATES in permissions.guard.ts. */
export type GateName = 'update-profile' | 'manage-attachments';
export const RequireGate = (gate: GateName) => SetMetadata(REQUIRE_GATE, gate);
