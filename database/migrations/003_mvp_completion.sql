ALTER TABLE student_verifications ADD COLUMN IF NOT EXISTS additional_info text;
ALTER TABLE identity_protection_holds ADD COLUMN IF NOT EXISTS last_reviewed_at timestamptz;
ALTER TABLE identity_protection_holds ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'not_due'
  CHECK (review_status IN ('not_due','due','retained','cleared'));
ALTER TABLE outbox_events DROP CONSTRAINT IF EXISTS outbox_events_status_check;
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_status_check
  CHECK (status IN ('pending','processing','processed','dead_letter'));
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
CREATE TABLE IF NOT EXISTS platform_settings (
  setting_key text PRIMARY KEY,
  setting_value jsonb NOT NULL,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS service_geofence_configs (
  service_key text PRIMARY KEY CHECK(service_key IN ('marketplace','lost_found')),
  enabled boolean NOT NULL DEFAULT false,
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform_settings(setting_key,setting_value) VALUES('username_cooldown_days','30'::jsonb)
  ON CONFLICT(setting_key) DO NOTHING;
INSERT INTO service_geofence_configs(service_key,enabled) VALUES('marketplace',false),('lost_found',false)
  ON CONFLICT(service_key) DO NOTHING;
