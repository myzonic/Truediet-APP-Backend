import { Hono } from "hono";
import { db } from "../db/index.js";
import { appointment } from "../db/schema.js";
import { sendPushToUser } from "../lib/push.js";
import { and, desc, eq, ne } from "drizzle-orm";
import { getVerifiedAuthUserFromRequest, unverifiedEmailResponse } from "../lib/session.js";
import { cancelCalBooking, rescheduleCalBooking } from "../lib/cal.js";

type Variables = {
  user: { id: string; name: string; email: string; image?: string | null };
  session: { id: string; userId: string; token: string; expiresAt: Date };
};

export const appointmentRoutes = new Hono<{ Variables: Variables }>();

// Every appointment is owned by exactly one account.
appointmentRoutes.use("*", async (c, next) => {
  const user = await getVerifiedAuthUserFromRequest(c);
  if (!user) {
    return c.json({ error: "unauthorized", message: "Authentication required" }, 401);
  }
  if ((user as any).__unverified) {
    return unverifiedEmailResponse(c);
  }
  c.set("user", { id: user.id, name: user.name, email: user.email, image: user.image });
  c.set("session", { id: "", userId: user.id, token: "", expiresAt: new Date() });
  await next();
});

// GET /api/appointments -> the caller's appointments, newest first
appointmentRoutes.get("/", async (c) => {
  const user = c.get("user") as { id: string };
  const rows = await db
    .select()
    .from(appointment)
    .where(eq(appointment.userId, user.id))
    .orderBy(desc(appointment.createdAt));

  return c.json({ appointments: rows });
});

// GET /api/appointments/current -> the most recent active appointment
appointmentRoutes.get("/current", async (c) => {
  const user = c.get("user") as { id: string };
  // The most recent appointment the member has not cancelled. A booking made
  // without a calendar provider is stored as "requested" rather than
  // "confirmed", so filtering on "confirmed" would hide the appointment the
  // app just created as soon as it is reloaded or signed in elsewhere.
  const [row] = await db
    .select()
    .from(appointment)
    .where(and(eq(appointment.userId, user.id), ne(appointment.status, "cancelled")))
    .orderBy(desc(appointment.createdAt))
    .limit(1);

  return c.json({ appointment: row ?? null });
});

// POST /api/appointments -> record a booked appointment
appointmentRoutes.post("/", async (c) => {
  const user = c.get("user") as { id: string };
  const body = await c.req.json().catch(() => null);

  if (!body || typeof body !== "object") {
    return c.json({ error: "invalid_request", message: "A JSON body is required" }, 400);
  }

  const slot = typeof body.slot === "string" ? body.slot.trim().slice(0, 200) : "";
  if (!slot) {
    return c.json({ error: "invalid_request", message: "slot is required" }, 400);
  }

  const visitType = body.visitType === "phone" ? "phone" : "video";
  const bookingId =
    typeof body.bookingId === "string" || typeof body.bookingId === "number"
      ? String(body.bookingId).slice(0, 200)
      : null;
  const bookingUid = typeof body.bookingUid === "string" ? body.bookingUid.trim().slice(0, 200) : null;
  const meetingUrl = typeof body.meetingUrl === "string" ? body.meetingUrl.trim().slice(0, 2000) : null;
  const callId = typeof body.callId === "string" ? body.callId.trim().slice(0, 200) : null;

  let isoStart: Date | null = null;
  if (typeof body.isoStart === "string" && body.isoStart) {
    const parsed = new Date(body.isoStart);
    if (!Number.isNaN(parsed.getTime())) isoStart = parsed;
  }

  // Appointment rows represent confirmed external bookings only. A failed or
  // interrupted Cal.com request must not create a misleading local request.
  if (!bookingId && !bookingUid) {
    return c.json(
      { error: "booking_not_confirmed", message: "A confirmed Cal.com booking is required." },
      409
    );
  }
  const status = "confirmed";

  // The same booking submitted twice (client retry, two devices) must not
  // create two rows.
  if (bookingId || bookingUid) {
    const [existing] = await db
      .select()
      .from(appointment)
      .where(bookingUid ? eq(appointment.bookingUid, bookingUid) : eq(appointment.bookingId, bookingId!))
      .limit(1);

    if (existing) {
      // A booking id belongs to exactly one account.
      if (existing.userId !== user.id) {
        return c.json(
          { error: "booking_conflict", message: "This booking is already associated with another account." },
          409
        );
      }

      const [updated] = await db
        .update(appointment)
        .set({
          slot,
          visitType,
          meetingUrl: meetingUrl ?? existing.meetingUrl,
          bookingUid: bookingUid ?? existing.bookingUid,
          callId: callId ?? existing.callId,
          isoStart: isoStart ?? existing.isoStart,
          updatedAt: new Date(),
        })
        .where(eq(appointment.id, existing.id))
        .returning();

      // Same booking submitted again with a different time is a reschedule.
      if (existing.slot !== slot) {
        sendPushToUser(user.id, {
          category: "appointments",
          title: "Appointment rescheduled",
          body: `Your nutrition visit moved to ${slot}.`,
          data: { type: "appointment", appointmentId: updated?.id, screen: "AppointmentDetail" },
        }).catch(() => undefined);
      }

      return c.json({ appointment: updated }, 200);
    }
  }

  const [created] = await db
    .insert(appointment)
    .values({
      userId: user.id,
      slot,
      visitType,
      bookingId,
      bookingUid,
      meetingUrl,
      callId,
      isoStart,
      status,
    })
    .returning();

  // Confirmation is only sent when the booking is real (a Cal.com booking id
  // exists). "requested" rows come from the in-app request flow and have no
  // confirmed time to announce.
  if (created && bookingId) {
    sendPushToUser(user.id, {
      category: "appointments",
      title: "Appointment confirmed",
      body: `Your nutrition visit is confirmed for ${slot}.`,
      data: { type: "appointment", appointmentId: created.id, screen: "AppointmentDetail" },
      dedupeKey: `appointment-confirmed:${created.id}`,
    }).catch(() => undefined);
  }

  return c.json({ appointment: created }, 201);
});

// PATCH /api/appointments/:id -> update the status of the caller's appointment
appointmentRoutes.patch("/:id", async (c) => {
  const user = c.get("user") as { id: string };
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));

  const allowed = ["requested", "confirmed", "cancelled", "completed"];
  const status = typeof body?.status === "string" && allowed.includes(body.status) ? body.status : null;

  if (!status) {
    return c.json({ error: "invalid_request", message: "A valid status is required" }, 400);
  }

  if (status === "cancelled") {
    const [current] = await db
      .select({ bookingUid: appointment.bookingUid })
      .from(appointment)
      .where(and(eq(appointment.id, id), eq(appointment.userId, user.id)))
      .limit(1);
    if (current?.bookingUid) {
      try { await cancelCalBooking(current.bookingUid); }
      catch { return c.json({ error: "cancellation_failed", message: "The calendar booking could not be cancelled." }, 502); }
    }
  }

  const [updated] = await db
    .update(appointment)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(appointment.id, id), eq(appointment.userId, user.id)))
    .returning();

  if (!updated) {
    return c.json({ error: "not_found", message: "Appointment not found" }, 404);
  }

  if (status === "cancelled") {
    sendPushToUser(user.id, {
      category: "appointments",
      title: "Appointment cancelled",
      body: `Your nutrition visit (${updated.slot}) has been cancelled.`,
      data: { type: "appointment", appointmentId: updated.id, screen: "Telehealth" },
      dedupeKey: `appointment-cancelled:${updated.id}`,
    }).catch(() => undefined);
  }

  return c.json({ appointment: updated });
});

// POST /api/appointments/:id/reschedule -> reschedule the linked Cal.com booking
appointmentRoutes.post("/:id/reschedule", async (c) => {
  const user = c.get("user") as { id: string };
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const start = typeof body?.start === "string" ? body.start : "";
  const startDate = new Date(start);
  if (!start || Number.isNaN(startDate.getTime()) || startDate.getTime() <= Date.now()) {
    return c.json({ error: "invalid_request", message: "A future start time is required." }, 400);
  }
  const [current] = await db.select().from(appointment).where(and(eq(appointment.id, id), eq(appointment.userId, user.id))).limit(1);
  if (!current) return c.json({ error: "not_found", message: "Appointment not found" }, 404);
  if (!current.bookingUid) return c.json({ error: "not_reschedulable", message: "This appointment is not linked to a calendar booking." }, 409);
  try {
    const remote = await rescheduleCalBooking(current.bookingUid, startDate.toISOString());
    const [updated] = await db.update(appointment).set({ slot: startDate.toISOString(), isoStart: startDate, updatedAt: new Date() }).where(eq(appointment.id, id)).returning();
    return c.json({ appointment: updated, booking: remote });
  } catch { return c.json({ error: "reschedule_failed", message: "The calendar booking could not be rescheduled." }, 502); }
});

// DELETE /api/appointments/:id -> cancel the caller's appointment
appointmentRoutes.delete("/:id", async (c) => {
  const user = c.get("user") as { id: string };
  const id = c.req.param("id");

  const [current] = await db.select().from(appointment).where(and(eq(appointment.id, id), eq(appointment.userId, user.id))).limit(1);
  if (!current) {
    return c.json({ error: "not_found", message: "Appointment not found" }, 404);
  }
  if (current.bookingUid) {
    try { await cancelCalBooking(current.bookingUid); }
    catch { return c.json({ error: "cancellation_failed", message: "The calendar booking could not be cancelled." }, 502); }
  }
  const [deleted] = await db.update(appointment).set({ status: "cancelled", updatedAt: new Date() }).where(eq(appointment.id, id)).returning();

  sendPushToUser(user.id, {
    category: "appointments",
    title: "Appointment cancelled",
    body: `Your nutrition visit (${deleted.slot}) has been cancelled.`,
    data: { type: "appointment", appointmentId: deleted.id, screen: "Telehealth" },
    dedupeKey: `appointment-cancelled:${deleted.id}`,
  }).catch(() => undefined);

  return c.json({ deleted: true, appointment: deleted });
});
