import { test } from "node:test";
import assert from "node:assert/strict";
import { compareMigrations } from "./migrationStatus.js";

const expected = [
  { idx: 0, tag: "0000_a", when: 100 },
  { idx: 1, tag: "0001_b", when: 200 },
  { idx: 2, tag: "0002_c", when: 300 },
];

test("fully applied journal reports nothing pending or unexpected", () => {
  const result = compareMigrations(
    [
      { hash: "h0", createdAt: 100 },
      { hash: "h1", createdAt: 200 },
      { hash: "h2", createdAt: 300 },
    ],
    expected
  );
  assert.deepEqual(result.pending, []);
  assert.deepEqual(result.unexpected, []);
  assert.equal(result.appliedCount, 3);
  assert.equal(result.expectedCount, 3);
  assert.equal(result.lastAppliedAt, 300);
});

test("a missing migration is reported as pending", () => {
  const result = compareMigrations(
    [
      { hash: "h0", createdAt: 100 },
      { hash: "h1", createdAt: 200 },
    ],
    expected
  );
  assert.deepEqual(result.pending.map((p) => p.tag), ["0002_c"]);
  assert.deepEqual(result.unexpected, []);
});

test("an applied record outside the journal is reported as unexpected", () => {
  const result = compareMigrations(
    [
      { hash: "h0", createdAt: 100 },
      { hash: "h1", createdAt: 200 },
      { hash: "h2", createdAt: 300 },
      { hash: "drift", createdAt: 999 },
    ],
    expected
  );
  assert.deepEqual(result.pending, []);
  assert.deepEqual(result.unexpected.map((u) => u.hash), ["drift"]);
});

test("empty database reports every migration pending", () => {
  const result = compareMigrations([], expected);
  assert.equal(result.pending.length, 3);
  assert.equal(result.lastAppliedAt, null);
});

test("empty journal reports every applied record as unexpected", () => {
  const result = compareMigrations([{ hash: "h0", createdAt: 100 }], []);
  assert.equal(result.unexpected.length, 1);
  assert.equal(result.expectedCount, 0);
});
