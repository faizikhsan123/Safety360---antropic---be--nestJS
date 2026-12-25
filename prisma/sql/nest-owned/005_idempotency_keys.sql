-- M2 (Idempotency-Key). Idempotent: safe to re-run.
--
-- Replaces Laravel's cache entries `idempotency:<user>:<sha1(method|uri)>:<uuid>` and their atomic cache lock.
-- One row per (user, method + route, key). `state = 'processing'` is the lock (valid until locked_until, so a crashed
-- worker frees it); `state = 'done'` keeps the stored answer until expires_at (24 h). Claiming is a single
-- INSERT ... ON CONFLICT DO NOTHING, so two parallel requests with the same key can never both run.
CREATE TABLE IF NOT EXISTS nest_idempotency_keys (
  id           varchar(160) PRIMARY KEY,
  fingerprint  varchar(40)  NOT NULL,
  state        varchar(12)  NOT NULL DEFAULT 'processing',
  status       integer,
  body         text,
  content_type varchar(255),
  locked_until timestamptz  NOT NULL,
  expires_at   timestamptz  NOT NULL,
  created_at   timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS nest_idempotency_keys_expires_at_index ON nest_idempotency_keys (expires_at);
