ALTER TABLE student_verifications
  DROP CONSTRAINT IF EXISTS student_verifications_status_check;

ALTER TABLE student_verifications
  ADD CONSTRAINT student_verifications_status_check
  CHECK (status IN ('pending','verified','rejected','info_requested','superseded','identity_conflict'));

CREATE UNIQUE INDEX IF NOT EXISTS verification_identity_conflicts_candidate_verification
  ON verification_identity_conflicts(candidate_verification_id)
  WHERE candidate_verification_id IS NOT NULL;
