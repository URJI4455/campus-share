# Changelog

## 1.5.1

- Lock down Supabase Data API roles from Campus Share tables, sequences, and functions, including privileges inherited by future objects.
- Document direct PostgreSQL access as the only supported app database path.

## 1.5.0

- Add a Render Blueprint for a free API service and static frontend using Supabase PostgreSQL and Cloudflare R2.
- Run tracked migrations and the demo-gated HU reference seed before API startup; demo users remain disabled in production.
- Preserve Founder/admin activation choices when the idempotent reference seed runs again after a restart.
- Add a one-time, audited first-Founder bootstrap command that generates a temporary password only when creating a new operator.
- Reject production placeholder values, weak/reused secrets, local database URLs, insecure origins, and non-R2 storage endpoints at startup.
- Use a relative API URL as the production frontend fallback so public builds never target localhost.
- Document the selected Render + Supabase + R2 deployment and free-plan limitations.

## 1.4.1

- Seed Haramaya University and the Main, HIT, and Station MVP campuses in all environments.
- Seed 51 requested academic units as active, confirmed reference data with their parent college/institute/academy classification; omit Harar and Gendeje.
- Seed candidate marketplace and Lost & Found categories unconditionally.
- Use Main campus Computer Science for demo profiles; retain synthetic accounts and posts behind `ALLOW_DEMO_SEED=true` and a non-production environment.
- Retire the old synthetic demo academic unit and demo-only categories from the active reference catalogue.

## 1.4.0

- Persist duplicate-identity submissions for a Founder review queue, including the candidate application and evidence references.
- Require Founder authority plus the `evidence.view` permission (MFA enforced) to load identity-conflict details and evidence.
- Record conflict decisions atomically with the application and student verification state; send non-duplicate cases back for corrected information.
- Apply the existing 30-day evidence-retention and purge lifecycle after a conflict decision.
- Complete student appeals for content removal, verification restrictions, and identity holds, alongside account restrictions.
- Expose activation and deactivation controls for universities, campuses, academic units, and categories in Founder reference management.
- Add migrations `006_identity_conflicts.sql` and `007_identity_conflict_review.sql`.
- No live database migration or external-service acceptance test was possible in this environment. The existing Playwright suite could not start because its Chromium binary is unavailable; see `docs/V1.4_IMPLEMENTATION_STATUS.md`.

## 1.3.0

- Add Founder verification decision-history endpoint.
- Prefill student verification resubmissions with the latest submitted identity/contact fields.
- Replace remaining browser alert/prompt calls with native accessible dialog elements for contact reveals and moderation/appeal/restriction reason input.
- Add a Founder reference-catalogue list endpoint for the management screen.

The duplicate-identity dispute-resolution workflow and reference activation controls are still incomplete; see `docs/V1.3_IMPLEMENTATION_STATUS.md`.

## 1.2.0

- Add public student profile pages and navigation from marketplace/Lost & Found cards.
- Add listing/report detail views with galleries and view analytics through the existing detail APIs.
- Add student active-restriction visibility and account-restriction appeal submission.
- Add Founder screens for account restrictions, identity holds and due hold reviews, reference record creation, and platform settings.
- Wire username cooldown to `platform_settings`.
- Add progressive account-plus-IP login failure throttling with hashed identifiers and scheduled retention cleanup (migration `005_login_throttling.sql`).
- Mark 24-month identity holds due for review in the scheduled worker.

Some specification work remains; see `docs/V1.2_IMPLEMENTATION_STATUS.md` for the exact scope and deployment caveats.

## 1.1.2

- Remove the unused Lost & Found campus selector; reports consistently use the campus from the verified student profile, as required by the product specification.
- Redirect administrators to MFA setup or verification before rendering pages whose account requests require MFA, including after a refresh/direct link.
- Preserve search, type, campus, availability and report actions when filtering cards by category; add an all-categories reset.
- Validate Lost & Found dates as real calendar dates before insertion, returning `400 INVALID_DATE` for impossible dates.
- Add regression coverage for leap dates and impossible calendar dates.

The review also reconfirmed the UI and configuration gaps listed in `docs/V1.1_UI_GAP_AUDIT.md` and `docs/V1.1_IMPLEMENTATION_STATUS.md`; this patch does not claim those remaining product features are complete.

## 1.1.1

- Store identity-protection hold notes in a text column rather than a UUID reference.
- Retain superseded verification information requests in history without keeping them in the active review queue.
- Enforce public-profile visibility rules for directly requested avatar images.
- Allow authenticated administrators to log out and submit appeals before completing MFA setup, while retaining authentication and CSRF checks.
- Preserve listing availability when overlapping post-hiding restrictions are lifted, including appeal overturns.
- Reject invalid and past restriction expiry dates before creating restrictions or hiding content.
- Require Founder authority on verification decisions.
- Add migration `004_v1_1_1_bugfixes.sql` for these behaviors.

The public profile and listing/report detail screens, student restriction/appeal experience, and several Founder administration panels remain incomplete; see `docs/V1.1_IMPLEMENTATION_STATUS.md`.

## 1.1.0

- Require an active Founder assignment, the `evidence.view` permission, and an MFA-verified session before delivering private student verification images.
- Make hidden evidence inaccessible through the media route.
- Add signed-in password changes, session metadata, individual session revocation support, and revoke-other-sessions support.
- Add profile avatar attachment and replacement cleanup.
- Expose and save notification email preferences; omitted PATCH fields retain their previous values.
- Add campus and availability filters to Marketplace and campus filtering to Lost & Found.
- Persist additional verification information requests without incrementing the unsuccessful-attempt count.
- Separate restrictions on viewing other students' contacts from restrictions that hide the owner's own contact details.
- Add university, campus, academic-unit creation and reference-record activation endpoints.
- Claim outbox and email-delivery work atomically to prevent concurrent workers from processing the same queued item.
- Expire abandoned unverified registrations after seven days.
- Add schema support for verification feedback, geofence configuration, configurable settings, and durable outbox claims.
- Add Prettier ignore rules and format the source tree so `format:check` passes.

See `docs/V1.1_IMPLEMENTATION_STATUS.md` for coverage and remaining release work.
