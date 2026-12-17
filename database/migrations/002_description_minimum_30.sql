-- Relax marketplace and Lost & Found descriptions to a 30-character minimum.
-- Drop the names PostgreSQL generated for the original inline checks, if present.
ALTER TABLE marketplace_listings DROP CONSTRAINT IF EXISTS marketplace_listings_description_check;
ALTER TABLE lost_found_reports DROP CONSTRAINT IF EXISTS lost_found_reports_description_check;

-- Also allow safe re-application if an operator needs to rerun this migration manually.
ALTER TABLE marketplace_listings DROP CONSTRAINT IF EXISTS marketplace_listing_description_length;
ALTER TABLE lost_found_reports DROP CONSTRAINT IF EXISTS lost_found_description_length;

ALTER TABLE marketplace_listings
  ADD CONSTRAINT marketplace_listing_description_length
  CHECK (char_length(description) BETWEEN 30 AND 500);
ALTER TABLE lost_found_reports
  ADD CONSTRAINT lost_found_description_length
  CHECK (char_length(description) BETWEEN 30 AND 500);
