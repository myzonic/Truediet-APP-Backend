/**
 * Migration status comparison for the staff-only diagnostics endpoint.
 *
 * Pure (no database imports) so it is unit-testable. It only compares
 * metadata: the journal's expected migrations against the rows Drizzle stores
 * in `drizzle.__drizzle_migrations` (hash + created_at). Drizzle writes the
 * journal's `when` value as `created_at`, so entries are matched on it.
 */

export interface AppliedMigration {
  hash: string;
  createdAt: number;
}

export interface ExpectedMigration {
  idx: number;
  tag: string;
  when: number;
}

export interface MigrationComparison {
  expectedCount: number;
  appliedCount: number;
  /** Journal entries with no applied record (safe first guess: not applied). */
  pending: ExpectedMigration[];
  /** Applied records that do not belong to this journal (drift). */
  unexpected: AppliedMigration[];
  lastAppliedAt: number | null;
}

export function compareMigrations(
  applied: AppliedMigration[],
  expected: ExpectedMigration[]
): MigrationComparison {
  const appliedWhens = new Set(applied.map((a) => a.createdAt));
  const expectedWhens = new Set(expected.map((e) => e.when));

  return {
    expectedCount: expected.length,
    appliedCount: applied.length,
    pending: expected
      .slice()
      .sort((a, b) => a.idx - b.idx)
      .filter((e) => !appliedWhens.has(e.when)),
    unexpected: applied.filter((a) => !expectedWhens.has(a.createdAt)),
    lastAppliedAt: applied.length ? Math.max(...applied.map((a) => a.createdAt)) : null,
  };
}
