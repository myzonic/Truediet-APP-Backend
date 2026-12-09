-- 0018_webinar_details_and_capacity: add join_url and capacity to content.
-- Idempotent on purpose: the production database already has the content table,
-- so this migration must be safe to run against a schema that is already partly
-- up to date. No existing row is deleted and no column is dropped.
--
-- Null capacity means unlimited. join_url is set per-event and released only
-- to registrants via the content detail endpoint.

ALTER TABLE "content" ADD COLUMN IF NOT EXISTS "join_url" text;
ALTER TABLE "content" ADD COLUMN IF NOT EXISTS "capacity" integer;

-- Seed default capacity = null (unlimited) for existing rows that don't have one.
-- We use a conditional update so it's safe to re-run.
UPDATE "content" SET "capacity" = NULL WHERE "capacity" IS NULL;

-- Add a comment/doc helps future readers; we add an index on join_url so
-- the detail lookup by slug stays fast when many webinars exist.
CREATE INDEX IF NOT EXISTS "content_join_url_idx" ON "content" ("join_url") WHERE "join_url" IS NOT NULL;

COMMENT ON COLUMN "content"."join_url" IS 'Published meeting link for a live webinar/class. Event-level on purpose: one link serves every registrant and can be rotated without rewriting every registration. The detail API only releases it to registrants.';
COMMENT ON COLUMN "content"."capacity" IS 'Null means unlimited. Capacity is enforced atomically in the registration route; the client only displays the server''s snapshot.';
