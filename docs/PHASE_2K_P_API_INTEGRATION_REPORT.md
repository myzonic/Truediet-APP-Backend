# TrueDiet Phase 2K-P API integration report

## Current contracts reviewed

- Custom PostgreSQL auth: `/api/auth/register`, `/login`, `/session`, `/refresh`, `/logout`, `/logout-all`, `/verify-email`, `/forgot-password`, `/reset-password`.
- Tracking: profile, meals, hunger/fullness, water, weight and progress routes.
- Content/library: `/api/content` and slug detail with entitlement checks.
- Messaging: `/api/messages`, `/api/messages/threads`, `/api/messages/threads/:id`; member queries are user-scoped and staff access requires the configured dietitian key.
- Appointments: Cal.com availability, booking, appointment details and signed webhook routes.
- Export: `/api/account/export` now includes account/profile, email-verification metadata, saved content, messages, meal logs, hunger check-ins, weight entries, appointments, resource progress, registrations, subscriptions, entitlement keys, preferences and non-secret push-registration metadata.

Passwords, password hashes, access/refresh/session tokens, verification values, OAuth credentials and push-token secret values remain excluded.

## QA execution

The existing isolated harness `scripts/qa-serve-api.mjs` was inspected and invoked. It refuses non-loopback external databases and targets disposable `truediet_qa` only. Initialization failed before database creation because Windows `embedded-postgres` cannot create its restricted token (error codes 87/3) and reports `could not create directory "C:/Users/Shehroz": File exists`.

No production API, database or credentials were used. The following API cases are therefore **NOT RUN** in this phase: registration, session restoration, ownership denial, profile/tracking writes, appointments, messaging, export/deletion behavior, entitlement access, refresh rotation and logout.

## Safe next execution options

Run the same harness on an approved isolated Linux CI runner or disposable PostgreSQL service, with `TRUEDIET_QA_DATABASE_URL` bound to loopback and a dedicated `truediet_qa` database. Do not repoint it at Dokploy production.
