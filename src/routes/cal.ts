import { Hono } from 'hono';
import {
  fetchCalSlots,
  getCalConfigData,
  isCalConfigured,
  makeCalBooking,
  normalizeAttendeePhone,
  resolveConsultation,
  isValidCalTimeZone,
  CalApiError,
} from '../lib/cal.js';
import { getVerifiedAuthUserFromRequest, unverifiedEmailResponse, isUnverifiedUser } from '../lib/session.js';

type Variables = {
  user?: { id: string; name: string; email: string };
};

export const calRoutes = new Hono<{ Variables: Variables }>();

// 1. GET /api/cal/config (Public - returns whether Cal.com is set up and the
// separate phone/video consultation configuration).
calRoutes.get('/config', (c) => {
  return c.json(getCalConfigData());
});

// 2. GET /api/cal/slots?dateFrom=...&dateTo=...&visitType=phone|video (Public)
// `eventTypeId` is still accepted for older clients, but only when it matches
// a configured consultation event.
calRoutes.get('/slots', async (c) => {
  if (!isCalConfigured()) {
    return c.json({ error: 'not_configured', message: 'Cal.com API key is not configured.' }, 503);
  }

  const dateFrom = c.req.query('start') || c.req.query('dateFrom') || c.req.query('startTime');
  const dateTo = c.req.query('end') || c.req.query('dateTo') || c.req.query('endTime');
  const timeZone = c.req.query('timeZone') || 'UTC';
  const visitType = c.req.query('visitType');
  const eventTypeId = c.req.query('eventTypeId');

  if (!dateFrom || !dateTo) {
    return c.json({ error: 'bad_request', message: 'start and end are required query parameters.' }, 400);
  }
  if (Number.isNaN(new Date(dateFrom).getTime()) || Number.isNaN(new Date(dateTo).getTime()) || !isValidCalTimeZone(timeZone)) {
    return c.json({ error: 'bad_request', message: 'Valid start, end and timeZone are required.' }, 400);
  }

  const consultation = resolveConsultation({ visitType, eventTypeId, defaultToVideo: true });
  if (!consultation) {
    return c.json(
      { error: 'bad_request', message: 'visitType or eventTypeId does not match a configured consultation.' },
      400
    );
  }

  try {
    const slots = await fetchCalSlots(dateFrom, dateTo, consultation.eventTypeId, timeZone);
    return c.json(slots);
  } catch (error) {
    const status = error instanceof CalApiError && error.status >= 400 && error.status < 500 ? error.status : 502;
    return c.json({ error: 'cal_error', message: 'Could not load availability from Cal.com.' }, status as any);
  }
});

// 3. POST /api/cal/bookings (Requires an authenticated session)
calRoutes.post('/bookings', async (c) => {
  if (!isCalConfigured()) {
    return c.json({ error: 'not_configured', message: 'Cal.com API key is not configured.' }, 503);
  }

  // Booking a real appointment on a dietitian's calendar must be tied to a
  // real account, otherwise anyone could book or spam the calendar.
  const user = await getVerifiedAuthUserFromRequest(c);
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Authentication required' }, 401);
  }
  if (isUnverifiedUser(user)) {
    return unverifiedEmailResponse(c);
  }

  const rawBody = await c.req.json().catch(() => ({}));
  const body: Record<string, unknown> =
    rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const { start, visitType, eventTypeId, phoneNumber, notes, timeZone } = body;

  if (typeof start !== 'string' || Number.isNaN(new Date(start).getTime())) {
    return c.json({ error: 'bad_request', message: 'Start time must be a valid ISO-8601 timestamp.' }, 400);
  }

  // The visit type is resolved against server configuration, never trusted
  // from the client alone. A phone ID cannot be booked as a video visit.
  const consultation = resolveConsultation({ visitType, eventTypeId, defaultToVideo: true });
  if (!consultation) {
    return c.json(
      { error: 'bad_request', message: 'visitType or eventTypeId does not match a configured consultation.' },
      400
    );
  }

  const normalizedPhone =
    consultation.visitType === 'phone' ? normalizeAttendeePhone(phoneNumber) : null;
  if (consultation.visitType === 'phone' && !normalizedPhone) {
    return c.json(
      { error: 'bad_request', message: 'A valid phone number is required for a phone consultation.' },
      400
    );
  }

  // The attendee identity always comes from the session, never from the
  // request body.
  const bookerName = user.name || 'True Diet Member';
  const bookerEmail = user.email;

  const safeNotes = typeof notes === 'string' ? notes.trim().slice(0, 2000) : undefined;
  const safeTimeZone =
    typeof timeZone === 'string' && /^[A-Za-z_+-]+\/[A-Za-z_+-]+$/.test(timeZone)
      ? timeZone
      : undefined;

  try {
    const booking = await makeCalBooking({
      visitType: consultation.visitType,
      eventTypeId: consultation.eventTypeId,
      start: new Date(start).toISOString(),
      name: bookerName,
      email: bookerEmail,
      notes: safeNotes,
      timeZone: safeTimeZone,
      phoneNumber: normalizedPhone || undefined,
    });
    return c.json(booking, 201);
  } catch {
    // Upstream messages can contain internal Cal.com details. Return a stable,
    // non-sensitive failure instead.
    return c.json({ error: 'booking_failed', message: 'We could not complete this booking. Please try again.' }, 502);
  }
});
