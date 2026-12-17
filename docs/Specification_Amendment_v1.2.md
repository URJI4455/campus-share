# Campus Share implementation amendment v1.2

Date: 15 December 2026

This amendment supersedes conflicting description-length and post-submission behavior in the bundled v1.1 product and engineering specification.

## Description length

Marketplace listings and Lost & Found reports require a description of **30–500 characters**. The 30-character minimum replaces the previous 300-character minimum in browser validation, API policy, and database constraints. The API counts non-padding text for the minimum and retains the 500-character maximum.

Existing databases must apply `database/migrations/002_description_minimum_30.sql` with `pnpm db:migrate`.

## Submission confirmation

After a successful listing or report submission, the interface navigates back to that service and shows its success message. A posted item remains active until its 30-day expiry, the owner marks it unavailable or deletes it, or an authorized moderation action changes its status.

## Error reference

Server errors continue to hide internal details from the browser. When the API returns a request ID, the interface now includes that reference in the error message so it can be matched to the API log.
