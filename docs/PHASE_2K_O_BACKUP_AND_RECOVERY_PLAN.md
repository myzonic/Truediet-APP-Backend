# TrueDiet Phase 2K-O backup and recovery plan

## Evidence status

No Cloudflare R2 SDK, bucket configuration, scheduled backup worker or restore test was found in the inspected backend source. An existing runbook mentions manual Dokploy/`pg_dump` operations, but that is documentation rather than evidence of an automated, encrypted and restorable backup. The claimed `truediet/production` bucket and 180-day retention are **UNVERIFIED** in this phase.

## Required operator design (not implemented)

- Use a private encrypted backup destination with least-privilege write-only production credentials and separate restore credentials.
- Define PostgreSQL full and point-in-time/WAL coverage, schedule, retention, encryption-key ownership and geographic/cross-border location.
- Keep application secrets out of dumps; classify health data and access logs.
- Produce immutable backup manifests/checksums and alert on failed or stale backups.
- Perform a disposable restore drill into an isolated network at a documented cadence; verify migrations, row counts, ownership boundaries and application health.
- Test deletion propagation: a user-deletion request must identify how long copies can remain and what legal/security exceptions apply.
- Document RPO/RTO, incident roles, rollback and evidence retention.

## Approval gate

Backend operator and owner must identify the provider/bucket, retention, encryption, restore authority and deletion exceptions before this can be marked operational. No backup job, bucket or production credential was changed.
