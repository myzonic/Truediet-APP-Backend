-- Authentication hardening: bind every signed token to one database session.
-- Nullable is intentional so this migration never rewrites or deletes legacy
-- rows; legacy sessions are rejected until the user signs in again.
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "jti" text;
CREATE UNIQUE INDEX IF NOT EXISTS "session_jti_unique" ON "session" ("jti");
