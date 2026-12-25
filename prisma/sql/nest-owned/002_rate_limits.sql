-- Postgres-backed counters for the Laravel-style login throttle (replaces Laravel's cache RateLimiter; no Redis in v1).
-- Idempotent: safe to re-run.
CREATE TABLE IF NOT EXISTS nest_rate_limits (
  "key"        varchar(255) PRIMARY KEY,
  "hits"       integer     NOT NULL DEFAULT 0,
  "expires_at" timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS nest_rate_limits_expires_at_idx ON nest_rate_limits ("expires_at");
