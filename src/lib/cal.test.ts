import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCalBookingPayload,
  getCalConfigData,
  makeCalBooking,
  normalizeAttendeePhone,
  resolveConsultation,
  resolveVisitTypeForEventTypeId,
} from "./cal.js";

const managedEnvKeys = [
  "CAL_API_KEY",
  "CAL_API_BASE_URL",
  "CAL_API_URL",
  "CAL_EVENT_TYPE_ID",
  "CAL_EVENT_TYPE_ID_PHONE",
  "CAL_BOOKING_URL",
  "CAL_BOOKING_URL_VIDEO",
  "CAL_BOOKING_URL_PHONE",
  "CAL_USERNAME",
] as const;

const originalEnv = new Map(managedEnvKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

type FetchCall = { url: string; init: any };
let fetchCalls: FetchCall[] = [];

function setEnv(values: Partial<Record<(typeof managedEnvKeys)[number], string | undefined>>) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function stubFetch(body: unknown, status = 201) {
  globalThis.fetch = (async (input: any, init: any) => {
    fetchCalls.push({ url: String(input), init });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    } as Response;
  }) as typeof fetch;
}

function bookingInput(overrides: Record<string, unknown> = {}) {
  return {
    start: "2026-12-20T15:00:00.000Z",
    name: "Test Member",
    email: "test.member@example.test",
    timeZone: "America/New_York",
    notes: "Phase 9 test",
    ...overrides,
  };
}

beforeEach(() => {
  fetchCalls = [];
  setEnv({
    CAL_API_KEY: "test-api-key",
    CAL_API_BASE_URL: "https://api.cal.com/v2",
    CAL_API_URL: undefined,
    CAL_EVENT_TYPE_ID: "7621486",
    CAL_EVENT_TYPE_ID_PHONE: "7735026",
    CAL_BOOKING_URL: undefined,
    CAL_BOOKING_URL_VIDEO: "https://cal.com/truediet/videocall",
    CAL_BOOKING_URL_PHONE: "https://cal.com/truediet/phonecall",
    CAL_USERNAME: "truediet",
  });
});

afterEach(() => {
  for (const key of managedEnvKeys) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = originalFetch;
});

test("configuration exposes distinct official phone and video event IDs and URLs", () => {
  const config = getCalConfigData();
  assert.equal(config.consultations.video.eventTypeId, 7621486);
  assert.equal(config.consultations.phone.eventTypeId, 7735026);
  assert.notEqual(config.consultations.video.eventTypeId, config.consultations.phone.eventTypeId);
  assert.equal(config.consultations.video.bookingUrl, "https://cal.com/truediet/videocall");
  assert.equal(config.consultations.phone.bookingUrl, "https://cal.com/truediet/phonecall");
  assert.equal(config.consultations.video.phoneNumberRequired, false);
  assert.equal(config.consultations.phone.phoneNumberRequired, true);
});

test("missing phone configuration fails closed instead of falling back to video", () => {
  setEnv({ CAL_EVENT_TYPE_ID_PHONE: undefined });
  const config = getCalConfigData();
  assert.equal(config.consultations.phone.eventTypeId, undefined);
  assert.equal(config.consultations.phone.configured, false);
  assert.equal(config.consultations.video.eventTypeId, 7621486);
  assert.equal(resolveConsultation({ visitType: "phone" }), undefined);
});

test("invalid or cross-wired event IDs are rejected", () => {
  setEnv({ CAL_EVENT_TYPE_ID_PHONE: "7621486", CAL_EVENT_TYPE_ID: "not-a-number" });
  const config = getCalConfigData();
  assert.equal(config.consultations.phone.eventTypeId, undefined);
  assert.equal(config.consultations.video.eventTypeId, undefined);
  assert.equal(resolveConsultation({ eventTypeId: 7621486 }), undefined);
  assert.equal(resolveConsultation({ visitType: "phone", eventTypeId: 9999999 }), undefined);
  assert.equal(resolveConsultation({ visitType: "phone", eventTypeId: 7621486 }), undefined);
});

test("phone numbers are normalized to E.164 with the country code preserved", () => {
  assert.equal(normalizeAttendeePhone("+1 (555) 123-4567"), "+15551234567");
  assert.equal(normalizeAttendeePhone("0044 20 7946 0958"), "+442079460958");
  assert.equal(normalizeAttendeePhone("+92 300 1234567"), "+923001234567");
  assert.equal(normalizeAttendeePhone("555-1234"), null);
  assert.equal(normalizeAttendeePhone(""), null);
  assert.equal(normalizeAttendeePhone(15551234567), null);
});

test("phone booking uses the phone event and the supported attendee-phone payload", async () => {
  stubFetch({ data: { id: 1001, uid: "phone-uid", status: "accepted", start: bookingInput().start } });

  await makeCalBooking(
    bookingInput({ visitType: "phone", eventTypeId: 7735026, phoneNumber: "+1 (555) 123-4567" })
  );

  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].init.headers["cal-api-version"], "2024-08-13");
  const payload = JSON.parse(fetchCalls[0].init.body);
  assert.equal(payload.eventTypeId, 7735026);
  assert.deepEqual(payload.location, { type: "attendeePhone", phone: "+15551234567" });
  assert.equal(payload.attendee.phoneNumber, "+15551234567");
  assert.equal(payload.bookingFieldsResponses.attendeePhoneNumber, "+15551234567");
  assert.notDeepEqual(payload.location, { type: "integration", integration: "cal-video" });
});

test("phone booking never returns a fabricated video join URL", async () => {
  stubFetch({
    data: {
      id: 1002,
      status: "accepted",
      meetingUrl: "https://meet.example.test/fake",
      location: "+15551234567",
    },
  });

  const booking = await makeCalBooking(
    bookingInput({ visitType: "phone", eventTypeId: 7735026, phoneNumber: "+15551234567" })
  );

  assert.equal(booking.meetingUrl, null);
  assert.equal(booking.visitType, "phone");
  assert.equal(booking.eventTypeId, 7735026);
  assert.equal(booking.bookingUrl, "https://cal.com/truediet/phonecall");
});

test("video booking uses the video event, keeps Cal Video, and retains the real meeting URL", async () => {
  const meetingUrl = "https://cal.video/real-room";
  stubFetch({
    data: { id: 2001, uid: "video-uid", status: "accepted", meetingUrl },
  });

  const booking = await makeCalBooking(
    bookingInput({ visitType: "video", eventTypeId: 7621486, phoneNumber: "+15551234567" })
  );

  assert.equal(fetchCalls.length, 1);
  const payload = JSON.parse(fetchCalls[0].init.body);
  assert.equal(payload.eventTypeId, 7621486);
  assert.deepEqual(payload.location, { type: "integration", integration: "cal-video" });
  assert.equal(payload.bookingFieldsResponses.attendeePhoneNumber, undefined);
  assert.equal(payload.attendee.phoneNumber, undefined);
  assert.equal(booking.meetingUrl, meetingUrl);
  assert.equal(booking.visitType, "video");
  assert.equal(booking.bookingUrl, "https://cal.com/truediet/videocall");
});

test("phone booking requires and validates an attendee phone number before any network call", async () => {
  stubFetch({ data: { id: 1, status: "accepted" } });

  await assert.rejects(
    makeCalBooking(bookingInput({ visitType: "phone", eventTypeId: 7735026 })),
    /phone number is required/
  );
  await assert.rejects(
    makeCalBooking(bookingInput({ visitType: "phone", eventTypeId: 7735026, phoneNumber: "12345" })),
    /phone number is required/
  );
  assert.equal(fetchCalls.length, 0);
});

test("event ID and visit type must agree", async () => {
  stubFetch({ data: { id: 1, status: "accepted" } });
  assert.equal(
    resolveConsultation({ visitType: "phone", eventTypeId: 7621486 }),
    undefined
  );
  await assert.rejects(
    makeCalBooking(bookingInput({ visitType: "phone", eventTypeId: 7621486, phoneNumber: "+15551234567" })),
    /missing or invalid/
  );
  assert.equal(fetchCalls.length, 0);
});

test("Cal.com error bodies are not exposed to callers", async () => {
  stubFetch("internal-calendar-token-and-email@example.test", 400);
  let message = "";
  await assert.rejects(
    makeCalBooking(bookingInput({ visitType: "video", eventTypeId: 7621486 })),
    (error: any) => {
      message = String(error?.message || "");
      return true;
    }
  );
  assert.match(message, /Failed to create Cal.com booking \(400\)/);
  assert.doesNotMatch(message, /internal-calendar-token|email@example\.test/);
});

test("a response without a confirmation is not treated as a booking", async () => {
  stubFetch({ data: { id: 3001 } });
  await assert.rejects(
    makeCalBooking(bookingInput({ visitType: "video", eventTypeId: 7621486 })),
    /did not return a booking confirmation/
  );
});

test("webhook event IDs map to the correct consultation type", () => {
  assert.equal(resolveVisitTypeForEventTypeId(7735026), "phone");
  assert.equal(resolveVisitTypeForEventTypeId(7621486), "video");
  assert.equal(resolveVisitTypeForEventTypeId(9999999), undefined);
  assert.equal(resolveVisitTypeForEventTypeId("phone"), undefined);

  // A stale, cross-wired production environment must not change webhook labels.
  setEnv({ CAL_EVENT_TYPE_ID_PHONE: "7621486" });
  assert.equal(resolveVisitTypeForEventTypeId(7735026), "phone");
  assert.equal(resolveVisitTypeForEventTypeId(7621486), "video");
});

test("payload builder rejects malformed start and identity values", () => {
  assert.throws(
    () => buildCalBookingPayload(bookingInput({ start: "not-a-date", visitType: "video" })),
    /start time/
  );
  assert.throws(
    () => buildCalBookingPayload(bookingInput({ name: "", visitType: "video" })),
    /name and email/
  );
});
