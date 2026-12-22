import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasPremiumAccess } from './premiumAccess.js';

const now = new Date('2026-12-22T12:00:00.000Z');

test('active subscription grants access before its period ends', () => {
  assert.equal(hasPremiumAccess({ status: 'active', entitled: false, currentPeriodEnd: '2027-01-01T00:00:00Z', now }), true);
});

test('an expired active subscription is denied even if an entitlement remains', () => {
  assert.equal(hasPremiumAccess({ status: 'active', entitled: true, currentPeriodEnd: '2026-12-21T00:00:00Z', now }), false);
});

test('canceled subscriptions are denied even if an entitlement remains', () => {
  assert.equal(hasPremiumAccess({ status: 'canceled', entitled: true, currentPeriodEnd: '2027-01-01T00:00:00Z', now }), false);
});

test('a manual entitlement without a subscription row remains valid', () => {
  assert.equal(hasPremiumAccess({ status: undefined, entitled: true, now }), true);
});

test('a free subscription row does not inherit a stale entitlement', () => {
  assert.equal(hasPremiumAccess({ status: 'free', entitled: true, now }), false);
});
