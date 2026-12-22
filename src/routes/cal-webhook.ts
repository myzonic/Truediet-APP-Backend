
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { appointment, user } from "../db/schema.js";
import { resolveVisitTypeForEventTypeId, verifyCalSignature } from "../lib/cal.js";

// The signature-verified handler. It is registered on two URL shapes (see the
// mounts in index.ts) so the subscriber URL entered in the Cal.com dashboard
// works whether it was entered as /api/webhooks/calcom or /api/cal/webhook.
async function handleCalWebhook(c: any) {
  const secret = process.env.CAL_WEBHOOK_SECRET;

  if (!secret) {
    return c.json({ error: "webhook_not_configured" }, 503);
  }

  const rawBody = await c.req.text();
  const signature = c.req.header("x-cal-signature-256");

  if (!signature) {
    return c.json({ error: "missing_signature" }, 401);
  }

  if (!verifyCalSignature(rawBody, signature, secret)) {
    return c.json({ error: "invalid_signature" }, 401);
  }

  let event: any;

  try {
    event = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }

  const trigger = String(event?.triggerEvent || "").toUpperCase();
  const payload = event?.payload;

  if (!payload || typeof payload !== "object") {
    return c.json({ received: true, ignored: "missing_payload" });
  }

  const bookingUidValue = payload.bookingUid ?? payload.uid ?? payload.booking?.uid;
  const bookingUid = typeof bookingUidValue === "string" ? bookingUidValue.slice(0, 200) : null;
  const bookingIdValue = payload.bookingId ?? payload.id ?? payload.booking?.id;
  const bookingId =
    typeof bookingIdValue === "string" || typeof bookingIdValue === "number"
      ? String(bookingIdValue)
      : null;

  if (!bookingId && !bookingUid) {
    return c.json({ received: true, ignored: "missing_booking_id" });
  }

  try {
    // Cancellation: update the existing appointment only.
    if (trigger === "BOOKING_CANCELLED") {
      await db
        .update(appointment)
        .set({
          status: "cancelled",
          updatedAt: new Date(),
        })
        .where(bookingUid ? eq(appointment.bookingUid, bookingUid) : eq(appointment.bookingId, bookingId!));

      console.log(`[Cal.com webhook] Booking cancelled: ${bookingId}`);

      return c.json({ received: true, bookingId, status: "cancelled" });
    }

    // Only create or synchronize confirmed bookings.
    if (
      trigger !== "BOOKING_CREATED" &&
      trigger !== "BOOKING_RESCHEDULED" &&
      trigger !== "BOOKING_REQUESTED" &&
      trigger !== "BOOKING_REJECTED"
    ) {
      return c.json({ received: true, ignored: trigger || "unknown_event" });
    }

    const attendees = Array.isArray(payload.attendees)
      ? payload.attendees
      : [];

    const attendeeEmail =
      attendees.find((item: any) => typeof item?.email === "string")?.email ||
      payload.attendee?.email;

    if (typeof attendeeEmail !== "string" || !attendeeEmail.trim()) {
      return c.json({ received: true, ignored: "missing_attendee_email" });
    }

    const email = attendeeEmail.trim().toLowerCase();

    const [account] = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email))
      .limit(1);

    if (!account) {
      console.warn(`[Cal.com webhook] No TrueDiet account for attendee email`);
      return c.json({ received: true, ignored: "account_not_found" });
    }

    const startValue = payload.startTime || payload.start;
    const startDate = startValue ? new Date(startValue) : null;

    if (!startDate || Number.isNaN(startDate.getTime())) {
      return c.json({ received: true, ignored: "invalid_start_time" });
    }

    const rawMeetingUrl =
      payload.metadata?.videoCallUrl ||
      payload.videoCallData?.url ||
      payload.location ||
      null;

    const [existing] = await db
      .select({ id: appointment.id, visitType: appointment.visitType })
      .from(appointment)
      .where(bookingUid ? eq(appointment.bookingUid, bookingUid) : eq(appointment.bookingId, bookingId!))
      .limit(1);

    // Cal.com webhook payloads have used several shapes for the event ID.
    // Only the configured phone/video IDs can identify the visit format;
    // unknown IDs are never silently labelled as video.
    const eventTypeId =
      payload.eventTypeId ??
      payload.eventType?.id ??
      payload.eventType?.eventTypeId ??
      payload.data?.eventTypeId;
    let visitType = resolveVisitTypeForEventTypeId(eventTypeId);

    if (!visitType) {
      const locationType = payload.location?.type ?? payload.locationType;
      if (locationType === "attendeePhone") visitType = "phone";
      else if (
        locationType === "integration" ||
        (typeof rawMeetingUrl === "string" && /^https?:\/\//i.test(rawMeetingUrl.trim()))
      ) {
        visitType = "video";
      }
    }

    if (!visitType && !existing) {
      return c.json({ received: true, ignored: "unknown_event_type" });
    }

    const finalVisitType: "video" | "phone" | undefined =
      visitType ||
      (existing?.visitType === "phone"
        ? "phone"
        : existing?.visitType === "video"
          ? "video"
          : undefined);

    // A phone booking must never gain a video join URL from a webhook payload.
    const safeMeetingUrl =
      finalVisitType === "video" &&
      typeof rawMeetingUrl === "string" &&
      /^https?:\/\//i.test(rawMeetingUrl.trim())
        ? rawMeetingUrl.trim().slice(0, 2000)
        : null;

    if (existing) {
      await db
        .update(appointment)
        .set({
          userId: account.id,
          slot: startDate.toISOString(),
          isoStart: startDate,
          bookingId,
          bookingUid,
          meetingUrl: safeMeetingUrl,
          ...(finalVisitType ? { visitType: finalVisitType } : {}),
          status: "confirmed",
          updatedAt: new Date(),
        })
        .where(eq(appointment.id, existing.id));
    } else {
      await db.insert(appointment).values({
        userId: account.id,
        slot: startDate.toISOString(),
        isoStart: startDate,
        bookingId,
        bookingUid,
        meetingUrl: safeMeetingUrl,
        visitType: finalVisitType || "video",
        status: "confirmed",
      });
    }

    console.log(`[Cal.com webhook] Booking synchronized: ${bookingId}`);

    return c.json({
      received: true,
      bookingId,
      status: "confirmed",
    });
  } catch (error) {
    console.error("[Cal.com webhook] Processing failed:", error);
    return c.json({ error: "webhook_processing_failed" }, 500);
  }
}

export const calWebhookRoutes = new Hono();
calWebhookRoutes.post("/calcom", handleCalWebhook);

// The same handler is mounted under /api/cal as well, so a subscriber URL of
// /api/cal/webhook (rather than /api/webhooks/calcom) also works.
export const calWebhookAltRoutes = new Hono();
calWebhookAltRoutes.post("/webhook", handleCalWebhook);
