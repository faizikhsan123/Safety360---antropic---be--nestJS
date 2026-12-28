-- M12 (roles: Super Admin / Admin / Viewer). Idempotent: safe to re-run.
--
-- The internal role names stay "owner" (shown as Super Admin), "admin" (SPV, new) and "viewer". auth_user.role is a free
-- varchar(32) written by the app and it stays free ON PURPOSE: it holds the name of a spatie role, and a deployment (or a test)
-- may give an account a role of its own with its own permissions (for example a Tech Docs manager). The three values are enforced
-- where accounts are written (the Users API accepts owner | admin | viewer only), not by a CHECK. An earlier draft of this file
-- added such a CHECK; the DROP below removes it where it was applied.
ALTER TABLE auth_user DROP CONSTRAINT IF EXISTS auth_user_role_check;

-- The spatie `admin` role row. Its permissions (role_has_permissions) are written by PermissionsService.sync() at every boot
-- from src/auth/permissions.ts (single source of truth, exactly like the owner and viewer roles); this only makes the role
-- exist for a database that is inspected or copied before the first boot. Skipped when the Laravel tables are not there yet.
DO $$
BEGIN
  IF to_regclass('public.roles') IS NOT NULL THEN
    INSERT INTO roles (name, guard_name, created_at, updated_at)
    SELECT 'admin', 'web', now(), now()
    WHERE NOT EXISTS (SELECT 1 FROM roles WHERE name = 'admin' AND guard_name = 'web');
  END IF;
END $$;
