-- M1 (users, roles, permissions). Idempotent: safe to re-run.
--
-- auth_user gets the Laravel `users` bookkeeping columns that Better Auth does not know about.
--   deletedAt         soft delete of a read-only user (Laravel SoftDeletes); login / list / unique-email checks ignore it.
--   passwordChangedAt Laravel users.password_changed_at.
ALTER TABLE auth_user ADD COLUMN IF NOT EXISTS "deletedAt" timestamptz;
ALTER TABLE auth_user ADD COLUMN IF NOT EXISTS "passwordChangedAt" timestamptz;

-- Area assignments of a read-only user. In Laravel user_areas.user_id references users.id. Nest identities live in
-- auth_user (ids are meant to equal the Laravel ids after the cut-over copy), so that FK has to go. It cannot move to
-- auth_user: Prisma refuses a bigint -> integer relation, and Better Auth needs integer ids. Integrity is kept by the
-- application instead (UsersService only writes user_areas for existing users and, like Laravel's soft delete, keeps
-- the rows of a deleted user). Laravel owns this table until the cut-over; this is the one schema deviation of M1
-- (see docs/PARITY.md).
ALTER TABLE user_areas DROP CONSTRAINT IF EXISTS user_areas_user_id_foreign;
ALTER TABLE user_areas DROP CONSTRAINT IF EXISTS user_areas_auth_user_fk;
