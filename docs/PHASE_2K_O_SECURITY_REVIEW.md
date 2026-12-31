# TrueDiet Phase 2K-O security review

## Controls verified in source

- JWT verification is configured to require a strong environment secret and the approved algorithm/claims in the existing auth helpers; no new secret or production configuration was introduced.
- Session records, token expiry, revocation and `jti` binding are checked by the existing custom Direct PostgreSQL authentication path.
- Refresh rotation and single-session/logout-all behavior are covered by the existing backend security tests.
- Password reset rows use `password_reset:` and reset explicitly rejects non-reset identifiers. Email verification rows use `email_verification:`. Google state/exchange rows use one-time `google_oauth:`/`google_exchange:` identifiers.
- Forgot-password returns a generic response for unknown accounts and removes only a newly inserted reset row if the provider rejects delivery; an older delivered reset token is not removed in that failure branch.
- Account export includes weight entries and non-secret push registration metadata, while excluding password/session/token material.
- Cal.com webhook handling requires the configured secret and validates the signature before applying provider events.

## Remaining security findings

| ID | Severity | Finding | State |
|---|---|---|---|
| SEC-O-01 | Medium | `verifyTokenAndMarkEmailVerified` accepts legacy unprefixed identifiers for compatibility. Current password-reset and OAuth-prefixed rows cannot be used successfully as email verification, but a future/legacy row without an explicit purpose is ambiguous. | Documented; migration/strict-prefix decision needs owner approval |
| SEC-O-02 | High | No production deployment/configuration proof is available in this phase. | Blocked pending operator evidence |
| SEC-O-03 | Medium | Verification rows have no user FK and may orphan after account deletion. | Pending privacy/owner decision; no behavior changed |
| SEC-O-04 | Medium | Provider delivery, OAuth credentials, Cal.com signing secret and backup controls require operational verification. | Blocked; no live credentials used |
| SEC-O-05 | Medium | Device-local AsyncStorage privacy/logout inventory is incomplete. | Requires frontend instrumentation review |

No token, secret, production database, deployment or authentication architecture was changed in Phase 2K-O.
