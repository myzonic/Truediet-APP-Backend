import crypto from "node:crypto";

// Cal.com configuration.
//
// Every value is read lazily inside the functions. Reading `process.env` at
// module-evaluation time would depend on the import order of
// `dotenv.config()`, which is fragile.
//
// Variable names (see .env.example):
//   CAL_API_KEY            required, server-side only
//   CAL_API_BASE_URL       preferred base, e.g. https://api.cal.com/v2
//   CAL_API_URL            legacy name, still honoured if the new one is absent
//   CAL_EVENT_TYPE_ID      video consultation event type (7621486)
//   CAL_EVENT_TYPE_ID_PHONE phone consultation event type (7735026)
//   CAL_BOOKING_URL        legacy top-level public booking page
//   CAL_BOOKING_URL_VIDEO  optional public video booking page
//   CAL_BOOKING_URL_PHONE  optional public phone booking page
//   CAL_USERNAME           optional, shown in config output
//   CAL_WEBHOOK_SECRET     optional, used to verify X-Cal-Signature-256
//
// Phone and video are intentionally separate. A missing or wrong phone value
// must never inherit the video event type, because that is what previously
// produced a Cal Video booking for a Phone Call selection.

export type ConsultationType = "video" | "phone";

const DEFAULT_SLOTS_API_VERSION = "2024-09-04";
const DEFAULT_BOOKINGS_API_VERSION = "2024-08-13";
const REQUEST_TIMEOUT_MS = 15_000;

export class CalApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly retryable = status === 408 || status === 429 || status >= 500) {
    super(message);
    this.name = "CalApiError";
  }
}

/** Public, confirmed Cal.com mapping. These are not secrets. */
export const OFFICIAL_CONSULTATIONS = {
  video: {
    eventTypeId: 7621486,
    bookingUrl: "https://cal.com/truediet/videocall",
  },
  phone: {
    eventTypeId: 7735026,
    bookingUrl: "https://cal.com/truediet/phonecall",
  },
} as const;

export interface ResolvedConsultation {
  visitType: ConsultationType;
  eventTypeId: number;
  bookingUrl: string;
}

function getApiKey(): string | undefined {
  return process.env.CAL_API_KEY;
}

/**
 * The API base.
 *
 * Dokploy is configured with CAL_API_BASE_URL; older checkouts used
 * CAL_API_URL. Both are accepted, CAL_API_BASE_URL wins, and the documented
 * default applies when neither is present so a missing variable can never
 * silently point at an empty string.
 */
function getCalApiBase(): string {
  const configured =
    (process.env.CAL_API_BASE_URL || "").trim() || (process.env.CAL_API_URL || "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  return "https://api.cal.com/v2";
}

function getSlotsApiVersion(): string {
  return (process.env.CAL_SLOTS_API_VERSION || process.env.CAL_API_VERSION || DEFAULT_SLOTS_API_VERSION).trim();
}

function getBookingsApiVersion(): string {
  return (process.env.CAL_BOOKINGS_API_VERSION || process.env.CAL_API_VERSION || DEFAULT_BOOKINGS_API_VERSION).trim();
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/** Legacy top-level booking page, kept for older clients. */
function getLegacyBookingUrl(): string | undefined {
  const raw = (process.env.CAL_BOOKING_URL || "").trim();
  return raw && isValidHttpUrl(raw) ? raw : undefined;
}

function parsePositiveInteger(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function normalizeVisitType(value: unknown): ConsultationType | undefined {
  if (value === "video" || value === "phone") return value;
  return undefined;
}

/**
 * Only the confirmed official ID is accepted for each format. The old
 * production config pointed phone at the video ID; treating that as "phone
 * configured" would reproduce the bug, so it is rejected here instead.
 */
function getEventTypeIdFor(visitType: ConsultationType): number | undefined {
  const raw =
    visitType === "phone"
      ? process.env.CAL_EVENT_TYPE_ID_PHONE
      : process.env.CAL_EVENT_TYPE_ID;
  const parsed = parsePositiveInteger(raw);
  return parsed === OFFICIAL_CONSULTATIONS[visitType].eventTypeId ? parsed : undefined;
}

function getBookingUrlFor(visitType: ConsultationType): string | undefined {
  const official = OFFICIAL_CONSULTATIONS[visitType].bookingUrl;
  const raw =
    visitType === "phone"
      ? (process.env.CAL_BOOKING_URL_PHONE || "").trim()
      : (process.env.CAL_BOOKING_URL_VIDEO || "").trim();

  // The official links are public product constants, so they remain correct
  // when the optional URL variables are absent. A supplied value is accepted
  // only when it is the same official URL; anything else is a misconfiguration.
  if (!raw) return official;
  const normalized = raw.replace(/\/+$/, "");
  return isValidHttpUrl(raw) && normalized === official ? official : undefined;
}

export interface CalConsultationConfigData {
  type: ConsultationType;
  label: string;
  configured: boolean;
  eventTypeId?: number;
  bookingUrl?: string;
  phoneNumberRequired: boolean;
}

function getConsultationConfigData(visitType: ConsultationType): CalConsultationConfigData {
  const eventTypeId = getEventTypeIdFor(visitType);
  const bookingUrl = getBookingUrlFor(visitType);
  return {
    type: visitType,
    label: visitType === "phone" ? "Phone consultation" : "Video consultation",
    configured: Boolean(eventTypeId && bookingUrl),
    eventTypeId,
    bookingUrl,
    phoneNumberRequired: visitType === "phone",
  };
}

/** HMAC-SHA256 hex signature Cal.com sends in X-Cal-Signature-256. */
export function verifyCalSignature(rawBody: Buffer | string, signature: string, secret: string): boolean {
  if (!rawBody || !signature || !secret) return false;
  const supplied = String(signature).trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(supplied)) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(expected, "hex"));
}

export function isCalConfigured(): boolean {
  return Boolean(getApiKey());
}

export function getCalConfigData() {
  const video = getConsultationConfigData("video");
  const phone = getConsultationConfigData("phone");

  return {
    configured: isCalConfigured(),
    eventTypeId: video.eventTypeId,
    username: process.env.CAL_USERNAME || undefined,
    apiBaseUrl: getCalApiBase(),
    bookingUrl: getLegacyBookingUrl(),
    consultations: { video, phone },
  };
}

/**
 * Resolve a request to exactly one configured consultation.
 *
 * Accepts either `visitType` or an `eventTypeId` (for older clients), but if
 * both are supplied they must agree. Unknown or mixed values return undefined
 * so callers can fail closed instead of booking the wrong event.
 */
export function resolveConsultation(input: {
  visitType?: unknown;
  eventTypeId?: unknown;
  defaultToVideo?: boolean;
} = {}): ResolvedConsultation | undefined {
  const requestedVisitType = normalizeVisitType(input.visitType);
  if (
    requestedVisitType === undefined &&
    input.visitType !== undefined &&
    input.visitType !== null &&
    String(input.visitType).trim() !== ""
  ) {
    return undefined;
  }

  const requestedEventTypeId = parsePositiveInteger(input.eventTypeId);
  if (
    requestedEventTypeId === undefined &&
    input.eventTypeId !== undefined &&
    input.eventTypeId !== null &&
    String(input.eventTypeId).trim() !== ""
  ) {
    return undefined;
  }

  let visitType = requestedVisitType;

  if (requestedEventTypeId !== undefined) {
    const matched = (["video", "phone"] as const).find(
      (candidate) => getEventTypeIdFor(candidate) === requestedEventTypeId
    );
    if (!matched) return undefined;
    if (visitType && visitType !== matched) return undefined;
    visitType = matched;
  }

  if (!visitType) {
    if (input.defaultToVideo === false) return undefined;
    visitType = "video";
  }

  const config = getConsultationConfigData(visitType);
  if (!config.configured || !config.eventTypeId || !config.bookingUrl) return undefined;
  if (
    requestedEventTypeId !== undefined &&
    requestedEventTypeId !== config.eventTypeId
  ) {
    return undefined;
  }

  return { visitType, eventTypeId: config.eventTypeId, bookingUrl: config.bookingUrl };
}

/**
 * Map a Cal.com webhook event ID back to the consultation format.
 *
 * These are public product constants, not mutable configuration: even if the
 * deployment still has the old cross-wired phone ID, a phone event webhook must
 * not be re-labelled as a video visit.
 */
export function resolveVisitTypeForEventTypeId(value: unknown): ConsultationType | undefined {
  const eventTypeId = parsePositiveInteger(value);
  if (eventTypeId === OFFICIAL_CONSULTATIONS.phone.eventTypeId) return "phone";
  if (eventTypeId === OFFICIAL_CONSULTATIONS.video.eventTypeId) return "video";
  return undefined;
}

/**
 * Normalize an attendee phone number to E.164 while preserving its country
 * code. Spaces and common formatting separators are removed, and the `00`
 * international prefix is converted to `+`. Local numbers are rejected.
 */
export function normalizeAttendeePhone(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let normalized = value.trim().replace(/[\s().-]/g, "");
  if (normalized.startsWith("00")) normalized = `+${normalized.slice(2)}`;
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) return null;
  return normalized;
}

export function buildCalBookingPayload(data: {
  visitType?: unknown;
  eventTypeId?: unknown;
  start: string;
  name: string;
  email: string;
  notes?: string;
  timeZone?: string;
  phoneNumber?: unknown;
}): Record<string, unknown> {
  if (typeof data.start !== "string" || Number.isNaN(Date.parse(data.start))) {
    throw new Error("A valid ISO-8601 start time is required.");
  }
  if (!data.name?.trim() || !data.email?.trim()) {
    throw new Error("Attendee name and email are required.");
  }

  const consultation = resolveConsultation({
    visitType: data.visitType,
    eventTypeId: data.eventTypeId,
    defaultToVideo: false,
  });
  if (!consultation) {
    throw new Error("Cal.com consultation configuration is missing or invalid.");
  }

  const safeTimeZone =
    typeof data.timeZone === "string" && /^[A-Za-z_+-]+\/[A-Za-z_+-]+$/.test(data.timeZone)
      ? data.timeZone
      : "UTC";
  const safeNotes = typeof data.notes === "string" ? data.notes.trim().slice(0, 2000) : undefined;

  const attendee: Record<string, unknown> = {
    name: data.name.trim(),
    email: data.email.trim(),
    timeZone: safeTimeZone,
    language: "en",
  };
  const bookingFieldsResponses: Record<string, unknown> = {
    // Cal.com's v2 API rejects a top-level `notes` property and uses the
    // booking field slug `title`. Unknown slugs are ignored by Cal.com.
    title: safeNotes || "True Diet consultation",
  };
  const payload: Record<string, unknown> = {
    start: data.start,
    eventTypeId: consultation.eventTypeId,
    attendee,
    bookingFieldsResponses,
    // The installed integration uses the documented v2 location objects.
    // Cal Video is explicit; a phone visit never receives a video location.
    location:
      consultation.visitType === "phone"
        ? null
        : { type: "integration", integration: "cal-video" },
    metadata: {
      source: "truediet_mobile_app",
      visitType: consultation.visitType,
    },
  };

  if (consultation.visitType === "phone") {
    const phoneNumber = normalizeAttendeePhone(data.phoneNumber);
    if (!phoneNumber) {
      throw new Error("A valid attendee phone number is required for phone consultations.");
    }
    attendee.phoneNumber = phoneNumber;
    payload.location = { type: "attendeePhone", phone: phoneNumber };
    bookingFieldsResponses.attendeePhoneNumber = phoneNumber;
  }

  return payload;
}

export function isValidCalTimeZone(value: string): boolean {
  if (!value || value.length > 80) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(); return true; } catch { return false; }
}

export type NormalizedCalSlot = { start: string; end?: string };

export function normalizeCalSlots(value: any): Record<string, NormalizedCalSlot[]> {
  const raw = value?.data?.slots ?? value?.slots ?? value?.data ?? {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const normalized: Record<string, NormalizedCalSlot[]> = {};
  for (const [date, entries] of Object.entries(raw)) {
    if (!Array.isArray(entries)) continue;
    const slots = entries.flatMap((entry: any) => {
      const start = typeof entry === "string" ? entry : entry?.start || entry?.time;
      const end = typeof entry === "object" ? entry?.end : undefined;
      if (typeof start !== "string" || Number.isNaN(new Date(start).getTime())) return [];
      return [{ start, ...(typeof end === "string" ? { end } : {}) }];
    });
    if (slots.length) normalized[date] = slots;
  }
  return normalized;
}

async function calRequest(path: string, init: RequestInit = {}, version: string): Promise<any> {
  const apiKey = getApiKey();
  if (!apiKey) throw new CalApiError("Cal.com is not configured on the server.", 503, false);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${apiKey}`);
  headers.set("Content-Type", "application/json");
  headers.set("cal-api-version", version);
  let response: Response;
  try {
    response = await fetch(`${getCalApiBase()}${path}`, { ...init, headers, signal: init.signal || AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error: any) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") throw new CalApiError("Cal.com request timed out.", 504);
    throw new CalApiError("Cal.com is temporarily unreachable.", 502);
  }
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!response.ok) throw new CalApiError(String(body?.message || body?.error || `Cal.com API error (${response.status})`).slice(0, 500), response.status);
  return body;
}

export async function fetchCalSlots(start: string, end: string, overrideEventTypeId?: string | number, timeZone = "UTC", bookingUidToReschedule?: string) {
  const consultation = resolveConsultation({ eventTypeId: overrideEventTypeId, defaultToVideo: true });
  if (!consultation) throw new CalApiError("A valid consultation event type is required to fetch available slots.", 400, false);
  if (!isValidCalTimeZone(timeZone)) throw new CalApiError("Invalid time zone.", 400, false);
  const params = new URLSearchParams({ start, end, eventTypeId: String(consultation.eventTypeId), timeZone, format: "range" });
  if (bookingUidToReschedule) params.set("bookingUidToReschedule", bookingUidToReschedule);
  const response = await calRequest(`/slots?${params.toString()}`, { method: "GET" }, getSlotsApiVersion());
  return { slots: normalizeCalSlots(response) };
}

export async function fetchCalEventTypes() {
  const username = (process.env.CAL_USERNAME || "").trim();
  const query = username ? `?username=${encodeURIComponent(username)}` : "";
  const response = await calRequest(`/event-types${query}`, { method: "GET" }, getBookingsApiVersion());
  return response?.data ?? response;
}

function extractVideoMeetingUrl(bookingData: any): string | null {
  const candidates = [
    bookingData?.meetingUrl,
    bookingData?.location,
    bookingData?.references?.[0]?.meetingUrl,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const value = candidate.trim();
    if (/^https?:\/\//i.test(value)) return value.slice(0, 2000);
  }
  return null;
}

export async function makeCalBooking(data: {
  visitType?: unknown;
  eventTypeId?: unknown;
  start: string;
  name: string;
  email: string;
  notes?: string;
  timeZone?: string;
  phoneNumber?: unknown;
}) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error("Cal.com is not configured on the server. Please set CAL_API_KEY.");
  }

  const consultation = resolveConsultation({
    visitType: data.visitType,
    eventTypeId: data.eventTypeId,
    defaultToVideo: false,
  });
  if (!consultation) {
    throw new Error("Cal.com consultation configuration is missing or invalid.");
  }

  const payload = buildCalBookingPayload({ ...data, visitType: consultation.visitType });
  const url = `${getCalApiBase()}/bookings`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      // The installed integration is validated against this v2 schema. It
      // accepts attendeePhone locations and bookingFieldsResponses while the
      // older unversioned schema rejects the payload.
      "cal-api-version": "2024-08-13",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    // Never echo an upstream body to the client or logs.
    throw new Error(`Failed to create Cal.com booking (${response.status}).`);
  }

  const json = await response.json();
  const bookingData = json?.data || json;

  // Never fabricate a successful booking. If Cal.com did not confirm an id
  // and a status, the booking cannot be reported as accepted.
  const id = bookingData?.id;
  const status = bookingData?.status;
  if (!id || !status) {
    throw new Error("Cal.com did not return a booking confirmation.");
  }

  // A phone consultation must never be given a video join URL, even if the
  // upstream payload contains something string-like in `location`.
  const meetingUrl =
    consultation.visitType === "video" ? extractVideoMeetingUrl(bookingData) : null;

  return {
    id,
    uid: bookingData?.uid,
    start: bookingData?.start || data.start,
    end: bookingData?.end,
    startTime: bookingData?.start || data.start,
    endTime: bookingData?.end,
    eventTypeId: consultation.eventTypeId,
    visitType: consultation.visitType,
    bookingUrl: consultation.bookingUrl,
    meetingUrl,
    status,
  };
}

export async function getCalBooking(bookingUid: string) {
  const response = await calRequest(`/bookings/${encodeURIComponent(bookingUid)}`, { method: "GET" }, getBookingsApiVersion());
  return response?.data ?? response;
}

export async function cancelCalBooking(bookingUid: string, cancellationReason = "Cancelled by TrueDiet member") {
  const response = await calRequest(`/bookings/${encodeURIComponent(bookingUid)}/cancel`, { method: "POST", body: JSON.stringify({ cancellationReason }) }, getBookingsApiVersion());
  return response?.data ?? response;
}

export async function rescheduleCalBooking(bookingUid: string, start: string, reason = "Rescheduled by TrueDiet member") {
  const response = await calRequest(`/bookings/${encodeURIComponent(bookingUid)}/reschedule`, { method: "POST", body: JSON.stringify({ start: new Date(start).toISOString(), reschedulingReason: reason }) }, getBookingsApiVersion());
  return response?.data ?? response;
}
