-- Store identity hold notes as text; ref_id remains reserved for UUID references.
ALTER TABLE identity_protection_holds
  ADD COLUMN IF NOT EXISTS reason_text text;

-- Superseded info requests are retained in history but removed from the active queue.
ALTER TABLE student_verifications
  DROP CONSTRAINT IF EXISTS student_verifications_status_check;
ALTER TABLE student_verifications
  ADD CONSTRAINT student_verifications_status_check
  CHECK (status IN ('pending','verified','rejected','info_requested','superseded'));

-- Preserve owner-selected availability while enforcement temporarily hides content.
ALTER TABLE marketplace_listings
  ADD COLUMN IF NOT EXISTS status_before_enforcement text
  CHECK (status_before_enforcement IS NULL OR status_before_enforcement IN ('active','unavailable'));
ALTER TABLE lost_found_reports
  ADD COLUMN IF NOT EXISTS status_before_enforcement text
  CHECK (status_before_enforcement IS NULL OR status_before_enforcement='active');
