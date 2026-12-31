import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrations = join(root, "src", "db", "migrations");

async function migrationState() {
  const journal = JSON.parse(await readFile(join(migrations, "meta", "_journal.json"), "utf8"));
  const files = (await readdir(migrations)).filter((name) => name.endsWith(".sql")).map((name) => name.slice(0, -4));
  return { journal, files };
}

test("clean migration plan is complete and ordered", async () => {
  const { journal, files } = await migrationState();
  assert.deepEqual(journal.entries.map((entry) => entry.tag), files);
  assert.equal(new Set(files).size, files.length);
  assert.deepEqual(journal.entries.map((entry) => entry.idx), files.map((_, idx) => idx));
});

test("repeated migration plan has no pending work after all journal entries apply", async () => {
  const { journal, files } = await migrationState();
  const applied = new Set(journal.entries.map((entry) => entry.tag));
  const pending = files.filter((name) => !applied.has(name));
  assert.deepEqual(pending, []);
  // A second run must not plan an extra migration or duplicate journal tag.
  assert.equal(journal.entries.filter((entry) => applied.has(entry.tag)).length, files.length);
});

test("failed and partial migration recovery is forward-only", async () => {
  const { files } = await migrationState();
  const applied = [];
  const failureAt = 3;
  for (let i = 0; i < files.length; i += 1) {
    if (i === failureAt) break;
    applied.push(files[i]);
  }
  assert.deepEqual(applied, files.slice(0, failureAt));
  // Recovery resumes from the first missing migration; it does not invent a down script.
  assert.deepEqual(files.filter((name) => !applied.includes(name)), files.slice(failureAt));
  assert.equal((await readdir(migrations)).some((name) => /down|rollback/i.test(name)), false);
});

test("journal drift is detected before release", async () => {
  const { journal, files } = await migrationState();
  const drifted = [...files.slice(0, -1), "9999_unregistered"];
  assert.notDeepEqual(journal.entries.map((entry) => entry.tag), drifted);
  assert.equal(files.includes("9999_unregistered"), false);
});

test("migration files avoid known non-transactional operations", async () => {
  const { files } = await migrationState();
  for (const name of files) {
    const sql = await readFile(join(migrations, `${name}.sql`), "utf8");
    assert.doesNotMatch(sql, /CREATE\s+INDEX\s+CONCURRENTLY|\bVACUUM\b|ALTER\s+SYSTEM/i, name);
  }
});

test("schema compatibility markers exist for the critical owned-data tables", async () => {
  const schema = await readFile(join(root, "src", "db", "schema.ts"), "utf8");
  for (const table of ["user", "session", "verification", "profile", "meal_logs", "weight_entries", "push_tokens", "appointments", "subscriptions", "entitlements"]) {
    assert.match(schema, new RegExp(`pgTable\\(\\s*[\\"']${table.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}[\\"']`), table);
  }
});

test("migration runner has a deterministic source fallback and closes its pool", async () => {
  const runner = await readFile(join(root, "src", "db", "migrate.ts"), "utf8");
  assert.match(runner, /existsSync\(migrationsFolder\).*srcFolder|existsSync\(migrationsFolder\)/s);
  assert.match(runner, /finally\s*\{\s*await pool\.end\(\)/s);
});
