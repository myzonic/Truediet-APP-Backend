import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(serverRoot, 'src', 'db', 'migrations');

test('every SQL migration is registered in the Drizzle journal in file order', async () => {
  const journal = JSON.parse(await readFile(join(migrationsDir, 'meta', '_journal.json'), 'utf8'));
  const registered = journal.entries.map((entry) => entry.tag);
  const files = (await readdir(migrationsDir))
    .filter((name) => name.endsWith('.sql'))
    .map((name) => name.slice(0, -4));

  assert.deepEqual(registered, files);
});
