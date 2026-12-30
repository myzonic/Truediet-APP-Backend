export function confirmedBookingIdentity(input: unknown): { bookingId: string | null; bookingUid: string | null } {
  const body = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const bookingId = typeof body.bookingId === 'string' || typeof body.bookingId === 'number'
    ? String(body.bookingId).slice(0, 200)
    : null;
  const bookingUid = typeof body.bookingUid === 'string' ? body.bookingUid.trim().slice(0, 200) : null;
  return { bookingId, bookingUid };
}

export function hasConfirmedBooking(input: unknown): boolean {
  const { bookingId, bookingUid } = confirmedBookingIdentity(input);
  return Boolean(bookingId || bookingUid);
}
