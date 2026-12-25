-- M2 (Blameable). Idempotent: safe to re-run.
--
-- Laravel's created_by / updated_by (and submitted_by, observer_id, inspector_id, ...) are foreign keys to `users.id`.
-- Nest identities live in `auth_user` (their ids are meant to equal the Laravel ids after the cut-over copy), so the
-- Blameable columns carry an auth_user id that does not exist in the (empty) `users` table. Like `user_areas.user_id`
-- in M1 (003), every foreign key that references `users` is dropped on the Nest database. Integrity is kept by the
-- application: only the signed-in user's id is ever written (never request input). The cut-over script has to
-- restore these constraints once `users` holds the same ids (see docs/PARITY.md, "Schema deviations").
DO $$
DECLARE
  fk record;
BEGIN
  IF to_regclass('public.users') IS NULL THEN
    RETURN;
  END IF;
  FOR fk IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.confrelid = 'public.users'::regclass
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.tbl, fk.conname);
  END LOOP;
END
$$;
