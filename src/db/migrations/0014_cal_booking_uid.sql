ALTER TABLE "appointments" ADD COLUMN "booking_uid" text;--> statement-breakpoint
CREATE INDEX "appointments_booking_uid_idx" ON "appointments" USING btree ("booking_uid");