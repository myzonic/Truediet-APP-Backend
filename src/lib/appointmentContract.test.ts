import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmedBookingIdentity, hasConfirmedBooking } from "./appointmentContract.js";

test("appointment contract accepts a confirmed booking id", () => {
  assert.deepEqual(confirmedBookingIdentity({ bookingId: 123 }), { bookingId: "123", bookingUid: null });
  assert.equal(hasConfirmedBooking({ bookingId: 123 }), true);
});

test("appointment contract accepts a confirmed booking uid", () => {
  assert.deepEqual(confirmedBookingIdentity({ bookingUid: " uid-1 " }), { bookingId: null, bookingUid: "uid-1" });
  assert.equal(hasConfirmedBooking({ bookingUid: "uid-1" }), true);
});

test("appointment contract rejects missing or malformed booking identity", () => {
  assert.equal(hasConfirmedBooking({}), false);
  assert.equal(hasConfirmedBooking({ bookingId: "" }), false);
  assert.equal(hasConfirmedBooking({ bookingUid: "   " }), false);
  assert.equal(hasConfirmedBooking(null), false);
});
