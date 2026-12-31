# TrueDiet Phase 2K-M production-readiness review

Status vocabulary: **PASS** means verified from source or an automated test; **BLOCKED** means an external provider, secret, or production-only operation is required; **NOT RUN** means the operation was deliberately not performed in this phase. Source inspection is not runtime or provider verification.

## Scope and safety

This review is based on the Phase 2K-M review branch and the isolated QA evidence inherited from Phase 2K-L. No production database, production secret, live email, Cal.com booking, Google account, payment, deployment, device, emulator, simulator, APK, or App Store operation was used. The $9 monthly, $45 six-month, and $80 twelve-month prices were not changed.

## Database migrations and recovery

### Verified architecture

- `src/db/migrate.ts` uses Drizzle's `drizzle-orm/node-postgres/migrator` and selects `dist/db/migrations` when present, otherwise `src/db/migrations`.
- The migration journal is `src/db/migrations/meta/_journal.json`; it contains 22 entries (`0000` through `0020`) in the same order as the 22 SQL files.
- The migration runner uses a single-connection pool and closes it in `finally`.
- No down-migration directory or generated reverse migration exists in this repository. A failed migration must therefore not be “rolled back” by an invented SQL script.
- Source review found ordinary `ALTER TABLE`, indexes, foreign keys, and guarded `DO` blocks. It found no `CREATE INDEX CONCURRENTLY`, `VACUUM`, or `ALTER SYSTEM` statements. This is a source finding, not a guarantee about a future migration.
- Foreign keys intentionally use `ON DELETE CASCADE` for user-owned rows. That behavior applies only when an account is explicitly deleted; it is not an automatic retention job.

### Recovery strategy

1. Before a release, take and verify a PostgreSQL backup and record the application image/commit, migration journal hash, and database schema version.
2. Stop or drain incompatible application instances before applying a migration that changes a required column or constraint. Prefer additive, nullable/backfill, then enforcement steps for future changes.
3. Apply migrations with the same `DATABASE_URL` and release artifact that will run the application. Never use `drizzle-kit push` against production.
4. If a migration fails, preserve the error and database state. Do not delete journal rows or edit the journal by hand. Restore the verified backup only when the operator has confirmed the failure is unrecoverable and the restore point is acceptable; otherwise ship a reviewed forward-fix migration.
5. If a migration was partially applied, compare the database schema and Drizzle journal with the release artifact. Treat the database as not deployable until a forward-fix or restore has been rehearsed on a copy.
6. Re-run the migration command only after the failure cause is understood. Repeated execution is safe only for statements that are explicitly idempotent; it must not be assumed for every historical migration.
7. Verify application compatibility, health, authentication, account export, and user-owned data access after migration. Keep the previous application artifact available for rollback only when its schema contract remains compatible.

### Recovery test coverage

`scripts/migration-recovery.test.mjs` covers journal/order consistency, repeated-run planning, failed and partial-run recovery modelling, journal drift detection, migration idempotency markers, schema compatibility markers, and the absence of a false rollback procedure. Phase 2K-L's isolated PostgreSQL migration startup/repeat evidence remains the runtime evidence; this phase does not run a production migration.

## Transactional email

### Verified implementation

`src/lib/email.ts` supports SMTP, explicit `EMAIL_TRANSPORT=resend`, and a JSON test transport. `isEmailConfigured()` fails closed when the selected real transport lacks its credentials. `sendAuthEmail()` returns a safe result and strips provider transcripts from errors. `src/routes/auth.ts` rate-limits registration, login, forgot-password, reset-password, verification, and Google endpoints.

Verification and password-reset values are generated with `crypto.randomBytes`, have separate identifiers and expiry windows, and are deleted after successful use. The reset flow inserts a new row only after transport configuration is present; if the provider rejects the message, it deletes only that newly created row and keeps a previously delivered reset token. Older reset rows are invalidated only after the replacement provider call succeeds. Responses remain generic for unknown accounts and do not return reset tokens.

### Tests and status

- **PASS (automated):** JSON transport, missing configuration, provider failure, safe error logging, template escaping, expiry/single-use wording, and transport configuration tests in `src/lib/email.test.ts`.
- **PASS (source):** separate `email_verification:` and `password_reset:` identifiers; reset and verification handlers do not accept the other purpose's identifier.
- **BLOCKED:** no approved SMTP/Resend provider credentials, sending domain, or mail sink was supplied for a real delivery test. No real email was sent.

### Provider checklist (owner/operator supplies values)

`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` or an approved `RESEND_API_KEY`, `EMAIL_FROM`, sender display name, TLS mode, approved sending domain, SPF, DKIM, and DMARC. Secrets must be provisioned in the deployment secret store, not committed or printed. A QA mail sink must be used for end-to-end testing.

## Cal.com

The source currently requires `CAL_WEBHOOK_SECRET` before accepting a webhook and verifies `X-Cal-Signature-256` with HMAC-SHA256. Missing or invalid signatures are rejected. Appointment identity is resolved from the attendee email and booking UID/ID; unknown event types are ignored, cancellation updates an existing appointment, and duplicate booking identifiers are synchronized rather than duplicated. Phone bookings cannot acquire a video URL.

- **PASS (automated/source):** event-type mapping, phone/video payload separation, malformed booking rejection, no fabricated confirmation, signature helper, idempotent appointment contract, and cross-user ownership checks covered by existing tests and Phase 2K-L QA.
- **BLOCKED:** no Cal.com sandbox credentials or approved webhook secret was supplied. No live or sandbox booking/webhook was created in this phase.
- **Owner configuration required:** Cal API key/base URL, separate phone/video event IDs, booking URLs, webhook secret, and the exact subscriber URL configured in Cal.com. These values must be verified against the Cal.com dashboard before deployment.

## Google OAuth

The custom PostgreSQL auth implementation exposes `/api/auth/google/start`, `/callback`, and `/exchange`. State and exchange codes are one-time database records; callback state is validated before a session is issued. Native clients must use the configured TrueDiet deep-link scheme and exchange the short-lived code through the API rather than putting access tokens in a URL.

- **PASS (automated/source):** missing/invalid/reused state and exchange-code handling is covered by the custom-auth security tests.
- **BLOCKED:** no isolated Google client ID/secret or authorized redirect URI was supplied, so provider authorization and native deep-link delivery were not run.
- **Owner configuration required:** Google client ID, secret, exact HTTPS callback URI, native deep-link scheme, authorized origins/redirects, and an isolated QA Google project for provider testing.

## Payments and entitlements

The repository exposes plan/subscription endpoints, but checkout and provider webhook operations fail closed (`payments_not_configured`/`not_implemented`) when a verified provider is absent. No provider is assumed. No payment request was made and no entitlement was granted by a payment action.

Before implementation, the owner must select a provider and authoritative contract for iOS subscriptions, Android subscriptions, optional web subscriptions, server-side entitlement synchronization, signed webhooks, renewal/cancellation/expiration/refunds, restoration, customer mapping, sandbox testing, reconciliation, and audit logs. Product IDs, API keys, webhook secrets, tax configuration, and prices require owner approval. **BLOCKED / PENDING OWNER APPROVAL.**

## Account export, privacy, and retention

The account export route includes account/profile, saved content, messages, meal logs, hunger check-ins, weight entries, appointments, resource progress, push-token metadata, registrations, subscription/entitlements, and preferences while excluding password hashes, session tokens, verification values, and provider secrets. Ownership is derived from the authenticated session.

Server export does not include device-local AsyncStorage values such as message, profile, preference, or tracking caches. Those caches may persist until the app clears them or the user removes app data; they are not a server deletion or export mechanism. Logout revokes the current session and is not account deletion. There is no automatic retention cleanup in this phase. User-requested deletion, backup copies, legal holds, and third-party deletion must be specified and approved separately; this document does not make a permanent-retention legal guarantee.

**Legal/privacy review required:** retention periods, deletion exceptions, export format, local-cache disclosure, push-token deletion, OAuth-provider deletion, Cal.com records, email-provider logs, backups, and cross-border transfers. No legal wording is finalized here.

## Clinical and nutrition content

The frontend branch already contains `TRUE_DIET_CLINICAL_CLAIM_REVIEW.md`, including the existing claim register and pending professional-review fields. No claim is marked clinically approved by this phase. Missing references, attribution, owner-authored biography/package details, recipes/nutrition facts/allergens, webinars/classes, podcasts, telehealth copy, and support destinations remain content-owner/provider work. No medical wording or reference was invented or published.

## External integrations

Recorded classes, podcast playback, webinar reminders/join links/calendar invitations, dietitian messaging, and support destinations are documented in the source audit. Any URL, provider credential, reminder channel, calendar behavior, or support address that is not present in source remains **BLOCKED / PENDING OWNER APPROVAL**. No fake media URL, appointment, invitation, or support destination was added.

## Production configuration checklist (names only)

Required or conditionally required settings are: `DATABASE_URL`; strong `JWT_SECRET`; `CORS_ORIGINS`; email transport variables (`EMAIL_TRANSPORT`, SMTP fields or Resend key, `EMAIL_FROM`, `EMAIL_VERIFICATION_ENABLED`); Google OAuth fields; `CAL_API_KEY`, Cal base URL/event IDs/booking URLs and `CAL_WEBHOOK_SECRET`; payment-provider fields only after provider selection; optional Redis URL/credentials; storage credentials/bucket; webhook secrets; and frontend native deep-link/API-origin configuration. Values are not shown or changed in this phase.

## Release gate

Technical source checks and isolated QA evidence are not a production release. Production remains **BLOCKED** until email provider/domain, Cal.com webhook, Google OAuth, payment provider/entitlement design, privacy/legal approvals, clinical review, backup/restore rehearsal, and deployment-owner approval are complete.
