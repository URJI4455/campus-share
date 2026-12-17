CREATE TABLE IF NOT EXISTS auth_login_failures (
  id bigserial PRIMARY KEY,
  identifier_hash text NOT NULL,
  ip_hash text NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_login_failures_identity_time ON auth_login_failures(identifier_hash,failed_at DESC);
CREATE INDEX IF NOT EXISTS auth_login_failures_ip_time ON auth_login_failures(ip_hash,failed_at DESC);
