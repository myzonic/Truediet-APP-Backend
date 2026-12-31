/**
 * Starts the isolated QA stack for Playwright and keeps it running:
 *   1. disposable PostgreSQL on port 5433 (.pgdata-qa) - never production;
 *   2. a freshly recreated `truediet_qa` database;
 *   3. the real API server on port 3100 with migrations + seed;
 *   4. synthetic users/sessions and webinars for Screen 26 journeys.
 *
 * Playwright's webServer lifecycle stops this process after the tests.
 * A disposable staff key is set so staff authorization can be tested; it is
 * not a production credential.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = join(here, '..');
const databaseDir = join(serverRoot, '.pgdata-qa');

const QA_PG_PORT = Number(process.env.QA_PG_PORT) || 5433;
const QA_DB = process.env.QA_PG_DATABASE || 'truediet_qa';
const API_PORT = Number(process.env.QA_API_PORT) || 3100;
const externalQaUrl = process.env.TRUEDIET_QA_DATABASE_URL?.trim();
const QA_URL = externalQaUrl || `postgresql://postgres:postgres@127.0.0.1:${QA_PG_PORT}/${QA_DB}`;
const QA_EMAIL_TRANSPORT = process.env.QA_EMAIL_TRANSPORT ?? "json";
const QA_EMAIL_VERIFICATION_ENABLED = process.env.QA_EMAIL_VERIFICATION_ENABLED ?? "false";
export const QA_STAFF_KEY = 'qa-staff-key-not-a-production-secret';

const parsedQaUrl = new URL(QA_URL);
if (
  parsedQaUrl.protocol !== 'postgres:' && parsedQaUrl.protocol !== 'postgresql:'
) {
  throw new Error('Refusing to run: QA database URL must use PostgreSQL.');
}
if (decodeURIComponent(parsedQaUrl.pathname.slice(1)) !== 'truediet_qa') {
  throw new Error('Refusing to run: QA database name must be truediet_qa.');
}
if (externalQaUrl && !['127.0.0.1', 'localhost'].includes(parsedQaUrl.hostname)) {
  throw new Error('Refusing to run: external QA database must be bound to loopback.');
}

const pgServer = externalQaUrl
  ? null
  : new EmbeddedPostgres({
      databaseDir,
      user: 'postgres',
      password: 'postgres',
      port: QA_PG_PORT,
      persistent: true,
    });

let api;
const shutdown = async () => {
  if (api && api.exitCode === null) api.kill();
  if (pgServer) await pgServer.stop().catch(() => undefined);
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

if (pgServer) {
  if (!existsSync(join(databaseDir, 'PG_VERSION'))) await pgServer.initialise();
  await pgServer.start();
  console.log(`QA PostgreSQL running on 127.0.0.1:${QA_PG_PORT}`);
} else {
  console.log('Using loopback-only disposable PostgreSQL service for QA.');
}

const adminUrl = new URL(QA_URL);
adminUrl.pathname = '/postgres';
const admin = new pg.Pool({ connectionString: adminUrl.toString() });
console.log('QA fixture phase: recreating dedicated truediet_qa database.');
await admin.query(`DROP DATABASE IF EXISTS ${QA_DB} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${QA_DB}`);
await admin.end();
console.log(`Recreated disposable database "${QA_DB}"`);

// Prepare the database BEFORE the API starts: apply migrations and the
// content/plan seed in this process, so Playwright's /health readiness check
// can never race against fixture seeding.
process.env.DATABASE_URL = QA_URL;
{
  console.log('QA fixture phase: applying migrations and content seed.');
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const { migrate } = await import('drizzle-orm/node-postgres/migrator');
  const migratePool = new pg.Pool({ connectionString: QA_URL, max: 1 });
  try {
    await migrate(drizzle(migratePool), { migrationsFolder: join(serverRoot, 'src/db/migrations') });
  } finally {
    await migratePool.end();
  }
  const { seedContent } = await import('../src/db/seed.js');
  await seedContent();
  const { pool } = await import('../src/db/index.js');
  await pool.end();
}

const qa = new pg.Pool({ connectionString: QA_URL });
console.log('QA fixture phase: seeding synthetic users and sessions.');
for (let i = 1; i <= 30; i += 1) {
  const user = `qa-user-${String(i).padStart(2, '0')}`;
  await qa.query(
    `INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, true)
     ON CONFLICT (id) DO NOTHING`,
    [user, `QA User ${i}`, `${user}@qa.local`]
  );
  await qa.query(
    `INSERT INTO session (id, expires_at, token, user_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [`qa-session-${i}`, new Date(Date.now() + 24 * 60 * 60 * 1000), `qa-token-${String(i).padStart(2, '0')}`, user]
  );
}
for (const [slug, capacity] of [
  ['qa-webinar-cap10', 10],
  ['qa-webinar-unlimited', null],
  ['qa-webinar-zero', 0],
]) {
  await qa.query(
    `INSERT INTO content (slug, type, title, subtitle, capacity, join_url)
     VALUES ($1, 'webinar', $2, 'QA synthetic webinar', $3, $4)
     ON CONFLICT (slug) DO UPDATE SET capacity = EXCLUDED.capacity, join_url = EXCLUDED.join_url`,
    [slug, `QA ${slug}`, capacity, `https://qa.example/join/${slug}`]
  );
}

// Screen 27 fixtures: a published recording URL on a seeded class and a
// premium entitlement for one synthetic user, so the gated playback path can
// be exercised without touching production data.
console.log('QA fixture phase: setting webinar, podcast and premium fixtures.');
await qa.query(
  `UPDATE content SET media_url = 'https://qa.example/recorded/building-balanced-meals'
   WHERE slug = 'webinar-building-balanced-meals'`
);
await qa.query(
  `INSERT INTO entitlements (user_id, key) VALUES ('qa-user-05', 'premium_content')
   ON CONFLICT (user_id, key) DO NOTHING`
);

// Screen 29 fixtures: one secure listen URL, one insecure URL and one missing
// URL, so the client-side HTTPS validation and CTA visibility can be tested
// against the canonical API record.
await qa.query(
  `UPDATE content SET listen_url = 'https://qa.example/podcast/episode-12'
   WHERE slug = 'podcast-episode-12-why-nutrition-trends-feel-convincing'`
);
await qa.query(
  `UPDATE content SET listen_url = 'http://qa.example/insecure/episode-11'
   WHERE slug = 'podcast-episode-11-finding-a-flexible-meal-rhythm'`
);
await qa.query(
  `UPDATE content SET listen_url = NULL
   WHERE slug = 'podcast-episode-10-protein-plainly'`
);

// Screen 32 fixtures: an active member with a renewal date and a plan, so the
// active/canceling subscription states can be exercised against the real API.
console.log('QA fixture phase: setting subscription fixture.');
await qa.query(
  `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end)
   SELECT 'qa-user-06', id, 'active', now() + interval '30 days' FROM plans WHERE code = 'premium' LIMIT 1
   ON CONFLICT (user_id) DO UPDATE SET status = EXCLUDED.status, current_period_end = EXCLUDED.current_period_end`
);

// Screen 34 fixtures: an inbox with two unread and one read notification.
console.log('QA fixture phase: setting notification fixtures.');
await qa.query(
  `INSERT INTO notifications (user_id, type, title, body, deeplink, read_at, created_at) VALUES
   ('qa-user-07','webinar','Webinar reminder','Nutrition Labels starts soon','{"screen":"WebinarDetail","params":{"slug":"webinar-nutrition-labels-without-fear"}}',NULL, now()),
   ('qa-user-07','appointment','Appointment tomorrow','Your visit is tomorrow','{"screen":"AppointmentDetail"}',NULL, now() - interval '1 hour'),
   ('qa-user-07','content','New article','Fresh education is available',NULL, now() - interval '2 hours', now() - interval '2 days')`
);

// Screen 38 fixture: a password account so deletion re-authentication can be
// verified against the real scrypt hash check. qa-user-13 and qa-user-14 are
// reserved for the destructive Screen 38 tests.
// qa-user-20/21 are reserved for the JWT session-revocation tests.
{
  console.log('QA fixture phase: setting password fixtures.');
  const { hashPassword } = await import('../src/lib/password.js');
  await qa.query('UPDATE "user" SET password = $1 WHERE id = $2', [
    await hashPassword('qa-password-14'),
    'qa-user-14',
  ]);
  await qa.query('UPDATE "user" SET password = $1 WHERE id = $2', [
    await hashPassword('qa-password-20'),
    'qa-user-20',
  ]);
  await qa.query('UPDATE "user" SET password = $1 WHERE id = $2', [
    await hashPassword('qa-password-21'),
    'qa-user-21',
  ]);
}
await qa.end();

// Fixtures are in place: now start the API and wait until it is ready.
api = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
  cwd: serverRoot,
  env: {
    ...process.env,
    DATABASE_URL: QA_URL,
    PORT: String(API_PORT),
    DIETITIAN_API_KEY: QA_STAFF_KEY,
    TRUSTED_ORIGINS: 'http://127.0.0.1:8082,http://localhost:8082',
    // Never send real email from QA tests. Empty transport keeps synthetic
    // accounts verified when verification is explicitly disabled; json can be
    // selected by email-template tests that need rendered messages.
    EMAIL_TRANSPORT: QA_EMAIL_TRANSPORT,
    EMAIL_VERIFICATION_ENABLED: QA_EMAIL_VERIFICATION_ENABLED,
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});
api.on('exit', (code) => {
  if (code !== 0 && code !== null) void shutdown();
});

let healthy = false;
for (let attempt = 0; attempt < 180; attempt += 1) {
  if (api.exitCode !== null) break;
  try {
    const res = await fetch(`http://127.0.0.1:${API_PORT}/health`);
    if (res.ok) {
      healthy = true;
      break;
    }
  } catch {
    // not up yet
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
if (!healthy) {
  console.error('API server did not become healthy on the QA database');
  await shutdown();
}

console.log(`QA API ready for Playwright on http://127.0.0.1:${API_PORT}`);
// Keep the stack alive until Playwright stops this process.
await new Promise(() => {});
