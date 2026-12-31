# TrueDiet Phase 2K-N production-readiness package

This document consolidates the Phase 2K-N source audit and isolated QA evidence. It is a launch-preparation package, not deployment authorization. `PASS` means source or automated evidence; it never means a production provider is operational.

## Starting point and scope

- Frontend M base: `f5fef9272d787bf963dff297b4568905903ea750`.
- Backend M base: `67b1de7cdeedd8c505fae3fe7f815243edd2d0c2`.
- Authentication remains custom PostgreSQL authentication. Better Auth is not introduced.
- No production database, secret, backup, email, booking, OAuth account, payment, device, emulator, build, or deployment operation was performed.

## Feature readiness summary

The route/API inventory is recorded in the frontend branch's `PHASE_2K_N_FEATURE_READINESS_INVENTORY.md`. The most important findings are:

- Custom auth, profiles, tracking, content, saved content, resources, appointments, messaging, notifications, exports and entitlement enforcement are implemented, but several remain not fully tested outside isolated QA.
- The app has an educational `LabelReading` tool. It has no camera, barcode, OCR or nutrition-facts scanner integration; that feature is **NOT IMPLEMENTED**.
- Recorded classes and podcasts have screens/content models but production media delivery is **PARTIALLY IMPLEMENTED**.
- Checkout, portal and payment webhook handlers fail closed until a provider is selected.
- Admin functionality is not present in the inspected frontend/backend.
- Privacy/legal, support, backup operations and clinical content remain owner/provider approval gates.

## Clinical and nutrition register

`TRUE_DIET_CLINICAL_CLAIM_REVIEW.md` contains 61 unique claim IDs. The repeated wording/metadata sections are not duplicate claims. Every claim has a source location and reference requirement; existing wording is preserved. All 61 remain `PENDING REVIEW` or `REFERENCE REQUIRED` (with some marked high priority); none is clinically approved by this audit. Reviewer decision, approval date and notes remain blank for Maureen Ashbarry, MS RD CDN CNPR or her delegate.

## Privacy/export/retention

The current backend export includes account identity, profile, saved content, messages, meal logs, hunger check-ins, weight entries, appointments, resource progress, webinar registrations, subscription, entitlements, preferences, and non-secret push-token registration metadata. It excludes password hashes, sessions/tokens, OAuth provider tokens, verification values, push-token secret values and credentials.

AsyncStorage message/profile/preference/tracking/appointment/push caches are device-local and are not represented in server export. Logout is a session action, not deletion. `DELETE /api/account` is an explicit destructive endpoint with confirmation/password re-authentication, but the product/legal workflow, local-cache behavior, deletion audit and legal exceptions are not approved.

The owner's “always save, don't delete” requirement is recorded as a product preference, not a permanent-retention legal promise. No automatic data cleanup or scheduled deletion was added. Retention, backups, legal holds, provider copies, export format, and deletion exceptions require privacy/legal approval.

## Email readiness

- **PASS:** unpredictable token generation, expiry, purpose separation, one-time use, generic forgot-password response, rate limits, safe logs and cleanup on provider failure.
- **PASS:** mocked JSON transport and provider-failure tests.
- **NOT RUN:** QA mail-sink delivery and production delivery.
- **BLOCKED:** approved SMTP/Resend provider, sender/domain ownership, SPF, DKIM, DMARC, TLS, bounce handling, delivery monitoring, and mail-sink configuration.

Required non-secret checklist: transport, host/API base, port, credentials in secret store, sender address/display name, TLS mode, verified sending domain, SPF/DKIM/DMARC, QA sink, bounce/complaint monitoring and incident owner.

## Cal.com readiness

The current source uses signed `X-Cal-Signature-256` webhooks and rejects missing/invalid signatures. Booking identity is tied to the authenticated attendee; duplicate booking IDs/UIDs are synchronized; cancellations update existing rows; unknown events and unconfirmed requests do not create confirmed appointments. The phone/video event mapping is source-configured and must be verified against Cal.com before release.

- **PASS:** mocked signature, identity, idempotency and cancellation/reschedule contract tests.
- **NOT RUN:** real or sandbox booking/webhook.
- **BLOCKED:** Cal account, approved event IDs, API key, webhook secret, subscribed events, exact HTTPS subscriber URL, retry/incident owner and sandbox evidence.

## Google OAuth readiness

Custom routes are `/api/auth/google/start`, `/callback`, and `/exchange`. State and exchange codes are one-time records; session issuance uses the custom PostgreSQL session implementation. No Better Auth migration is proposed.

- **PASS:** source review of state validation, one-time code consumption and account linking.
- **NOT RUN:** provider authorization or native deep-link delivery.
- **BLOCKED:** Google client ID/secret, exact HTTPS callback, native scheme, production callback registration, authorized origins and isolated QA Google project.

## Payment provider decision package

Existing prices stay: **$9 monthly, $45 six months, $80 twelve months**. Current checkout/portal/webhook endpoints do not return false success and do not grant entitlements.

| Requirement | Stripe Billing | RevenueCat |
|---|---|---|
| iOS/Android store subscriptions | Requires a separate store-compliant mobile purchase design; Stripe's mobile Payment Element does not by itself replace App Store/Play billing for digital goods. | Purpose-built for app-store subscription products and entitlement abstraction; requires App Store/Play product setup. |
| Web subscriptions | Native Stripe Checkout/Billing/customer portal path. | RevenueCat Web can coordinate web subscriptions with shared entitlements, using a selected billing engine. |
| Entitlement sync | TrueDiet must map signed Stripe events to its own subscription/entitlement rows and handle retries/idempotency. | RevenueCat entitlements and subscriber state reduce product-ID mapping in the app; backend still needs webhook auth, reconciliation and ownership mapping. |
| Renew/cancel/expire/refund/restore | Implement and test each Stripe event and customer-portal path. | Consume lifecycle webhooks, query subscriber state when needed, and test sandbox/store restoration. |
| Operational fit | Strong web control; more custom mobile/store work. | Better mobile cross-store abstraction; adds a third-party subscription dependency and plan/SDK cost review. |

Recommendation: choose RevenueCat if native iOS/Android subscriptions are the primary product and the owner accepts its dependency; choose Stripe only if web billing is primary and a compliant mobile-store strategy is separately approved. This is a decision recommendation, not implementation. Official references: [Stripe Checkout subscription fulfilment](https://docs.stripe.com/payments/existing-customers), [Stripe subscriptions API](https://docs.stripe.com/api/subscriptions), [RevenueCat entitlements](https://www.revenuecat.com/docs/getting-started/entitlements), [RevenueCat webhooks](https://www.revenuecat.com/docs/integrations/webhooks), and [RevenueCat Web](https://www.revenuecat.com/docs/web/overview).

## Backup and disaster recovery

The inspected backend contains no operational Cloudflare R2 backup implementation or verified restore evidence. The previously stated `Cloudflare R2 / truediet/production / 180 daily backups` is therefore **PENDING OPERATOR VERIFICATION**, not a confirmed system.

Required runbook: encrypted PostgreSQL backup, immutable/versioned R2 object policy, least-privilege access, checksum/restore validation, backup monitoring, documented RPO/RTO, schema/application compatibility, isolated restore rehearsal, post-restore health/auth/export checks, incident escalation and rollback decision. No production backup was accessed or modified.

## Non-secret production configuration inventory

| Area | Variables/settings | Status | Owner |
|---|---|---|---|
| Database | `DATABASE_URL`, pool/SSL settings | REQUIRED / secret not verified | Backend operator |
| Auth | `JWT_SECRET`, session TTL, CORS origins | REQUIRED / secret not verified | Backend operator |
| Email | transport, SMTP/Resend fields, sender, verification flag | BLOCKED | Backend + owner |
| Google | client ID/secret, callback and native scheme | BLOCKED | Owner/backend |
| Cal.com | API key/base URL/event IDs/booking URLs/webhook secret | BLOCKED | Owner/backend |
| Payments | selected provider keys/product IDs/webhook secret | BLOCKED / provider unselected | Owner |
| Redis | `REDIS_URL` and credentials | OPTIONAL in source, production topology unverified | Backend operator |
| Storage | bucket/credentials/model asset policy | UNVERIFIED | Backend operator |
| Webhooks | Cal/payment endpoint URLs, auth/signature controls | BLOCKED | Backend operator |
| App links | `EXPO_PUBLIC_AUTH_URL`, `truediet://auth-callback`, EAS project ID | SOURCE-PRESENT / release verification pending | Frontend owner |
| Push | Expo project ID, push service credentials, notification policy | BLOCKED for delivery verification | Mobile/backend operator |
| Monitoring/logging | error tracking, alerting, redaction, retention | UNVERIFIED | Operator/privacy owner |

No values were read aloud, changed, or written to production.

## Launch blocker register

| ID | Category | Severity | Status | Required action / owner |
|---|---|---:|---|---|
| N-SEC-001 | Payments | Critical | BLOCKED | Select Stripe/RevenueCat and approve compliant store/web design; owner. |
| N-SEC-002 | Email verification | High | BLOCKED | Configure provider/domain/QA sink and run authorized delivery test; owner/operator. |
| N-SEC-003 | OAuth | High | BLOCKED | Supply isolated/production Google configuration and test callback/deep link; owner/backend. |
| N-SEC-004 | Cal.com | High | BLOCKED | Supply secret/event subscriptions and run sandbox webhook test; owner/backend. |
| N-SEC-005 | Database recovery | High | BLOCKED | Verify R2 backup architecture and complete isolated restore rehearsal; operator. |
| N-SEC-006 | Privacy/legal | High | PENDING OWNER APPROVAL | Approve retention, export, local-cache, deletion and legal-exception policy; owner/legal. |
| N-SEC-007 | Clinical claims | High | PENDING OWNER APPROVAL | Maureen/dietitian review all 61 claims and references; Maureen. |
| N-SEC-008 | Device QA | Medium | NOT RUN | Complete authorized Android/iOS physical/device verification; QA owner. |
| N-SEC-009 | Product scope | Medium | BLOCKED BY OWNER INPUT | Decide scanner, media, support, admin and service workflows; owner. |
| N-SEC-010 | Auth release | High | IMPLEMENTED, NOT FULLY TESTED | Run approved native QA against isolated environment and verify deployment configuration; QA/operator. |

## Regression verification

- **PASS:** backend unit/security suite, 98 tests.
- **PASS:** migration/journal/recovery suite, 8 tests.
- **PASS:** backend TypeScript and `git diff --check`.
- **PASS:** frontend Jest, 5 suites / 10 tests, and TypeScript in the isolated dependency checkout corresponding to the M source.
- **PASS:** frontend source-level readiness/route/export checks, 8 Node tests on the N branch.
- **NOT RUN:** the 40-check isolated API integration harness in N. Its disposable embedded PostgreSQL could not initialize on this Windows sandbox (`initdb` restricted-token/path error) before any API request. The earlier Phase 2K-L result (40/40) is historical evidence, not counted as a new N execution.

No failure was hidden or converted to a pass because of the infrastructure blocker.

## Final assessment

Technical source and isolated-test coverage is substantial, but TrueDiet is **NOT READY for production**. Critical blockers remain in payments, email delivery, OAuth provider configuration, Cal.com sandbox verification, backup restore evidence, privacy/legal approval, clinical approval, and device QA.
