CREATE TABLE IF NOT EXISTS verification_identity_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_user_id uuid NOT NULL REFERENCES users(id),
  existing_user_id uuid NOT NULL REFERENCES users(id),
  candidate_verification_id uuid REFERENCES student_verifications(id),
  university_id uuid NOT NULL REFERENCES universities(id),
  key_version int NOT NULL,
  identity_digest text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
  resolution_code text,
  resolution_note text,
  reviewer_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS verification_identity_conflicts_queue ON verification_identity_conflicts(status,created_at);
