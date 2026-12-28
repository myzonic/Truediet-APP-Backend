-- Bind each signed JWT to one exact database session.
-- Nullable preserves existing rows; legacy JWT sessions require sign-in again.
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "jti" text;
CREATE UNIQUE INDEX IF NOT EXISTS "session_jti_unique" ON "session" ("jti");
