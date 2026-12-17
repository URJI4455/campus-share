BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE universities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, code text NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE campuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), university_id uuid NOT NULL REFERENCES universities(id),
  name text NOT NULL, is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, university_id), UNIQUE (university_id, name)
);
CREATE TABLE academic_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), university_id uuid NOT NULL REFERENCES universities(id),
  campus_id uuid NOT NULL, name text NOT NULL, classification text,
  catalogue_status text NOT NULL DEFAULT 'provisional' CHECK (catalogue_status IN ('provisional','confirmed','inactive')),
  is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, university_id, campus_id), UNIQUE (university_id, campus_id, name),
  FOREIGN KEY (campus_id, university_id) REFERENCES campuses(id, university_id)
);
CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), module text NOT NULL CHECK (module IN ('marketplace','lost_found')),
  parent_id uuid REFERENCES categories(id), name text NOT NULL, sort_order int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(module,name,parent_id)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, email_canonical text NOT NULL UNIQUE,
  email_verified_at timestamptz, username_canonical text NOT NULL UNIQUE, username_display text NOT NULL,
  username_changed_at timestamptz, password_hash text NOT NULL,
  mfa_secret_enc text, mfa_enabled boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending_email' CHECK (status IN ('pending_email','active','deleted')),
  deleted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL UNIQUE, csrf_token_hash text NOT NULL, device_type text, os text, browser text,
  mfa_verified boolean NOT NULL DEFAULT false,
  last_active_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_sessions_user_active ON user_sessions(user_id, expires_at) WHERE revoked_at IS NULL;
CREATE TABLE auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('email_verify','password_reset')),
  token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_tokens_user_purpose ON auth_tokens(user_id,purpose) WHERE used_at IS NULL;
CREATE TABLE reserved_usernames (
  username_canonical text PRIMARY KEY, reason text NOT NULL CHECK (reason IN ('system','previous_username')),
  released_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE student_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
  university_id uuid NOT NULL REFERENCES universities(id), campus_id uuid NOT NULL,
  academic_unit_id uuid NOT NULL, batch text NOT NULL CHECK (batch IN ('1st Year','2nd Year','3rd Year','4th Year','5th Year','6th Year','GC')),
  full_name_private text NOT NULL, student_id_normalized text NOT NULL, phone_e164_private text NOT NULL,
  id_front_media_id uuid, id_back_media_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected','info_requested')),
  attempt_number int NOT NULL DEFAULT 1 CHECK (attempt_number > 0), decision_reason_code text,
  reviewer_id uuid REFERENCES users(id), reviewed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (campus_id, university_id) REFERENCES campuses(id, university_id),
  FOREIGN KEY (academic_unit_id, university_id, campus_id) REFERENCES academic_units(id, university_id, campus_id)
);
CREATE INDEX student_verifications_queue ON student_verifications(status,created_at);
CREATE TABLE student_identity_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
  university_id uuid NOT NULL REFERENCES universities(id), key_version int NOT NULL, hmac_digest text NOT NULL,
  verification_id uuid NOT NULL REFERENCES student_verifications(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','rejected')),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(university_id,key_version,hmac_digest)
);
CREATE TABLE student_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  verification_status text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','pending','verified','rejected','info_requested')),
  verification_restriction_on boolean NOT NULL DEFAULT false, avatar_media_id uuid,
  bio varchar(100), university_id uuid REFERENCES universities(id), campus_id uuid, academic_unit_id uuid,
  batch text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (campus_id, university_id) REFERENCES campuses(id, university_id),
  FOREIGN KEY (academic_unit_id, university_id, campus_id) REFERENCES academic_units(id, university_id, campus_id)
);
CREATE TABLE identity_prevention_hmacs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), university_id uuid NOT NULL REFERENCES universities(id),
  key_version int NOT NULL, hmac_digest text NOT NULL, clean_cooldown_until timestamptz,
  has_active_hold boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (university_id,key_version,hmac_digest)
);
CREATE TABLE identity_protection_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), hmac_id uuid NOT NULL REFERENCES identity_prevention_hmacs(id),
  hold_type text NOT NULL CHECK (hold_type IN ('verification_restriction','enforcement_hold','identity_abuse')),
  reason_code text NOT NULL, ref_id uuid, created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  cleared_by uuid REFERENCES users(id), cleared_at timestamptz, next_review_at timestamptz
);

CREATE TABLE media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid REFERENCES users(id), context text NOT NULL,
  tier text NOT NULL CHECK (tier IN ('tier1_evidence','tier2_student')), storage_key text NOT NULL UNIQUE,
  thumb_key text, mime_type text NOT NULL, byte_size bigint NOT NULL CHECK (byte_size > 0),
  status text NOT NULL DEFAULT 'staged' CHECK (status IN ('staged','attached','hidden','purged')),
  parent_type text, parent_id uuid, hold_purge boolean NOT NULL DEFAULT false,
  staged_expires_at timestamptz, purge_after_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_staged_cleanup ON media_assets(staged_expires_at) WHERE status='staged';
CREATE TABLE media_access_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), media_id uuid NOT NULL REFERENCES media_assets(id),
  actor_user_id uuid REFERENCES users(id), action text NOT NULL CHECK (action IN ('view','download','purge')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE student_verifications ADD CONSTRAINT student_verification_front_media_fk FOREIGN KEY (id_front_media_id) REFERENCES media_assets(id);
ALTER TABLE student_verifications ADD CONSTRAINT student_verification_back_media_fk FOREIGN KEY (id_back_media_id) REFERENCES media_assets(id);
ALTER TABLE student_profiles ADD CONSTRAINT student_profile_avatar_media_fk FOREIGN KEY (avatar_media_id) REFERENCES media_assets(id);

CREATE TABLE marketplace_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL REFERENCES users(id),
  campus_id uuid NOT NULL REFERENCES campuses(id), category_id uuid NOT NULL REFERENCES categories(id),
  listing_type text NOT NULL CHECK (listing_type IN ('for_sale','wanted_buy','for_borrow','wanted_borrow')),
  title varchar(120) NOT NULL, description varchar(500) NOT NULL CHECK (char_length(description) BETWEEN 300 AND 500),
  price_etb numeric(12,2) NOT NULL, borrow_days_max int CHECK (borrow_days_max BETWEEN 1 AND 30),
  contact_phone_private text, contact_telegram_private text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','unavailable','expired','user_deleted','hidden_by_enforcement','removed_by_moderation','permanently_purged')),
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('active','unavailable') OR contact_phone_private IS NOT NULL OR contact_telegram_private IS NOT NULL),
  CHECK (status NOT IN ('active','unavailable') OR price_etb>0),
  CHECK ((listing_type IN ('for_borrow','wanted_borrow') AND borrow_days_max IS NOT NULL) OR (listing_type NOT IN ('for_borrow','wanted_borrow') AND borrow_days_max IS NULL))
);
CREATE INDEX marketplace_discovery ON marketplace_listings(status,campus_id,category_id,listing_type,created_at DESC);
CREATE TABLE listing_media (
  listing_id uuid NOT NULL REFERENCES marketplace_listings(id) ON DELETE CASCADE,
  media_id uuid NOT NULL REFERENCES media_assets(id), sort_order int NOT NULL DEFAULT 0,
  PRIMARY KEY(listing_id,media_id), UNIQUE(listing_id,sort_order)
);

CREATE TABLE lost_found_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL REFERENCES users(id),
  campus_id uuid NOT NULL REFERENCES campuses(id), category_id uuid NOT NULL REFERENCES categories(id),
  report_type text NOT NULL CHECK (report_type IN ('lost','found')), item_name varchar(120) NOT NULL,
  description varchar(500) NOT NULL CHECK (char_length(description) BETWEEN 300 AND 500),
  location_text varchar(180) NOT NULL, event_date date NOT NULL, contact_phone_private text, contact_telegram_private text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','user_deleted','hidden_by_enforcement','removed_by_moderation','permanently_purged')),
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status<>'active' OR contact_phone_private IS NOT NULL OR contact_telegram_private IS NOT NULL)
);
CREATE INDEX lost_found_discovery ON lost_found_reports(status,report_type,campus_id,category_id,event_date DESC);
CREATE TABLE report_media (
  report_id uuid PRIMARY KEY REFERENCES lost_found_reports(id) ON DELETE CASCADE,
  media_id uuid NOT NULL UNIQUE REFERENCES media_assets(id)
);
CREATE TABLE match_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lost_report_id uuid NOT NULL REFERENCES lost_found_reports(id),
  found_report_id uuid NOT NULL REFERENCES lost_found_reports(id), score int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(lost_report_id,found_report_id)
);

CREATE TABLE admin_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE);
CREATE TABLE admin_permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), permission_key text NOT NULL UNIQUE);
CREATE TABLE admin_role_permissions (role_id uuid NOT NULL REFERENCES admin_roles(id), permission_id uuid NOT NULL REFERENCES admin_permissions(id), PRIMARY KEY(role_id,permission_id));
CREATE TABLE admin_role_assignments (
  user_id uuid NOT NULL REFERENCES users(id), role_id uuid NOT NULL REFERENCES admin_roles(id),
  assigned_by uuid NOT NULL REFERENCES users(id), assigned_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz, revoked_at timestamptz,
  PRIMARY KEY(user_id,role_id,assigned_at)
);
CREATE TABLE account_restrictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
  scope text NOT NULL CHECK (scope IN ('platform','marketplace','lost_found','function','login')),
  restriction_code text NOT NULL, reason_code text NOT NULL, reason_text varchar(500), ref_report_id uuid,
  created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz,
  lifted_by uuid REFERENCES users(id), lifted_at timestamptz
);
CREATE TABLE abuse_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_user_id uuid NOT NULL REFERENCES users(id),
  target_type text NOT NULL CHECK(target_type IN ('listing','lf_report','profile')), target_id uuid NOT NULL,
  violation_code text NOT NULL, description varchar(500), status text NOT NULL DEFAULT 'open'
    CHECK(status IN ('open','under_review','resolved_action','dismissed')),
  reviewer_id uuid REFERENCES users(id), resolution_reason_code text, resolved_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX abuse_reports_queue ON abuse_reports(status,created_at);
CREATE TABLE appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
  target_type text NOT NULL CHECK(target_type IN ('content_removal','account_restriction','verification_restriction','identity_hold')),
  target_id uuid NOT NULL, message varchar(2000) NOT NULL CHECK(char_length(message) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','upheld','overturned')),
  decided_by uuid REFERENCES users(id), decision_reason_code text, decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,target_type,target_id)
);

CREATE TABLE admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_user_id uuid REFERENCES users(id), action text NOT NULL,
  target_type text, target_id uuid, service text, reason_code text, before_after jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_audit_time ON admin_audit_log(created_at DESC);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_type text NOT NULL, schema_version int NOT NULL DEFAULT 1,
  dedup_key text NOT NULL UNIQUE, payload_json jsonb NOT NULL, status text NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','processed','dead_letter')), attempt_count int NOT NULL DEFAULT 0,
  next_retry_at timestamptz, processed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_pending ON outbox_events(status,next_retry_at,created_at) WHERE status='pending';
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_event_id uuid REFERENCES outbox_events(id),
  template_id text NOT NULL, template_version int NOT NULL DEFAULT 1, category text NOT NULL CHECK(category IN ('A','B')),
  title varchar(180) NOT NULL, body varchar(1000) NOT NULL, action_url text,
  read_at timestamptz, superseded_by_id uuid REFERENCES notifications(id), created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, UNIQUE(user_id,source_event_id)
);
CREATE INDEX notifications_feed ON notifications(user_id,created_at DESC);
CREATE TABLE notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), notification_id uuid REFERENCES notifications(id) ON DELETE SET NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL, channel text NOT NULL CHECK(channel IN ('email','in_app')),
  recipient_ref text, status text NOT NULL, provider_msg_id text, attempt_count int NOT NULL DEFAULT 0,
  next_retry_at timestamptz, anonymize_after timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, email_lf_matches boolean NOT NULL DEFAULT true,
  email_expirations boolean NOT NULL DEFAULT false
);
CREATE TABLE secret_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  encrypted_secret text NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz
);
CREATE TABLE deletion_mail_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
  recipient_encrypted text NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE analytics_events (
  event_id uuid PRIMARY KEY, event_name text NOT NULL, event_version int NOT NULL DEFAULT 1,
  occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), source_service text NOT NULL,
  actor_ref uuid, target_ref uuid, event_properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  schema_version int NOT NULL DEFAULT 1, delete_after timestamptz NOT NULL DEFAULT now() + interval '90 days'
);
CREATE INDEX analytics_events_name_time ON analytics_events(event_name,occurred_at);
CREATE TABLE analytics_aggregates (
  metric_key text NOT NULL, period_start date NOT NULL, dimension_key text NOT NULL DEFAULT 'all',
  dimension_value text NOT NULL DEFAULT 'all', metric_value numeric NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(metric_key,period_start,dimension_key,dimension_value)
);

INSERT INTO admin_roles(name) VALUES ('Founder'),('Moderator / General Admin') ON CONFLICT DO NOTHING;
INSERT INTO admin_permissions(permission_key) VALUES
('reports.review'),('content.remove'),('verification.decide'),('account.restrict'),('identity_hold.manage'),
('appeals.decide'),('reference.manage'),('settings.manage'),('analytics.view'),('audit.view'),('evidence.view')
ON CONFLICT DO NOTHING;

COMMIT;
