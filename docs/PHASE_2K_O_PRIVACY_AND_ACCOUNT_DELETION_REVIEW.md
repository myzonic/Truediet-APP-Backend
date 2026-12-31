# TrueDiet Phase 2K-O privacy and account-deletion review

## Verified implementation facts

The isolated source review found `GET /api/account/export` returning account/profile, saved content, messages, meal logs, hunger check-ins, weight entries, appointments, resource progress, registration records, subscription/entitlement keys and preferences. Push registrations are exported as non-secret metadata; the device token credential itself is intentionally excluded. Password hashes, sessions, reset/verification values and OAuth credentials are not returned.

`DELETE /api/account` requires an authenticated user, the literal confirmation `DELETE`, and current password re-authentication for password accounts. It deletes the user row and the schema’s `ON DELETE CASCADE` relationships remove the app-owned profile, tracking, messaging, appointment, subscription, entitlement, preference and push-registration rows covered by those foreign keys.

The `verification` table has no user foreign key and the deletion route does not explicitly delete verification rows. External provider records (email provider logs, Google account linkage, Cal.com appointment records, Expo push service records and database backups) are not proven to be deleted by this endpoint. Local AsyncStorage caches are not part of the server export or server deletion operation.

## Retention requirement

The owner’s requirement is **no automatic deletion, expiry or scheduled cleanup of user data**. No new cleanup job or expiry process is introduced here. This is not a permanent-retention legal guarantee: applicable law, provider terms, security incident response, and a user-requested deletion process still require owner/privacy/legal decisions.

| Data category | Current storage/fact | Automatic cleanup found | User export | Deletion/status |
|---|---|---|---|---|
| Account/profile | PostgreSQL `user`/`profile` | No user-data cleanup job found | Yes | Account endpoint cascades on explicit request; policy wording pending |
| Meals, hunger, water, weight | PostgreSQL app tables | No scheduled cleanup found | Yes, including weight entries | Explicit account deletion cascade; individual-entry deletion UX/policy needs approval |
| Voice/audio/transcript | App/provider path is source-dependent; no retention proof | Not established | Not clearly represented | Owner/privacy must define raw-audio retention and deletion |
| Cal.com appointments | PostgreSQL appointment records plus Cal.com provider | No local cleanup found | Appointment fields included | Provider-side deletion/retention is unverified |
| Push registrations | PostgreSQL metadata and Expo/device service | No cleanup found | Metadata only; secret token excluded | Explicit account cascade locally; provider retention unverified |
| Google OAuth | PostgreSQL account linkage; Google processes authorization data | No cleanup found | Credential/token material excluded | Unlink/provider deletion process is unverified |
| Verification rows | PostgreSQL `verification` table | Expiry is checked when a token is used; no scheduled user-data purge found | No | Orphan rows may remain after account deletion; owner/privacy decision required |
| AsyncStorage | Device-local cache keys | No automatic cleanup claim | No | Logout/account-switch cleanup inventory is required |
| Backups | Operational backup implementation not proven in source | Not established | No | Operator must document backup retention and restore deletion behavior |

## Decisions required

1. Does “no automatic deletion” include expired one-time verification artifacts, or may security-token cleanup remain a separate exception?
2. Should account deletion be disabled until third-party/provider deletion and backup handling are documented, or remain an explicit cascade with a limitation notice?
3. Which local AsyncStorage keys must be cleared on logout versus preserved for non-sensitive UX?
4. What export format and delivery channel does the privacy owner approve for device-local data that the server cannot see?
5. What legal holds, fraud/security records, tax/payment records, and provider retention exceptions apply in each launch jurisdiction?

No production database, provider, backup or secret was accessed or changed for this review.
