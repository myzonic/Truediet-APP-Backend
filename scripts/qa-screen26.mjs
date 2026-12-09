/**
 * Screen 26 QA runner: isolated database, registration concurrency and push
 * retry/worker tests.
 *
 *   npm run qa:screen26        (node --import tsx scripts/qa-screen26.mjs)
 *
 * What it does, in order:
 *   1. starts a disposable PostgreSQL cluster on port 5433 (.pgdata-qa),
 *      separate from the production instance on 5432;
 *   2. recreates the disposable database `truediet_qa` and boots the real API
 *      server against it (migrations + seed run on startup);
 *   3. seeds 30 synthetic users/sessions and synthetic webinars;
 *   4. fires 30 concurrent registration requests at a capacity-10 webinar and
 *      checks exactly 10 successes / 20 `capacity_full` 409s / 10 stored rows;
 *      repeats the run to catch intermittent races;
 *   5. covers duplicate, zero-capacity, NULL-capacity, full and
 *      cancel-then-register scenarios, plus join-URL authorization;
 *   6. exercises push delivery against a mocked Expo provider (success,
 *      duplicate, rejected token, provider 5xx retries, sweep retry and two
 *      concurrent workers) and webinar reminder preferences.
 *
 * Nothing in this file can reach production: the QA URL is guarded below and
 * every connection in this process and in the spawned server points at it.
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
const QA_API_PORT = Number(process.env.QA_API_PORT) || 3100;
const QA_URL = `postgresql://postgres:postgres@127.0.0.1:${QA_PG_PORT}/${QA_DB}`;
const API = `http://127.0.0.1:${QA_API_PORT}`;

// Hard guard: this runner must never touch the production database. The QA
// database lives on its own port with its own name.
if (QA_DB === 'truediet' || !QA_URL.includes(`:${QA_PG_PORT}/`)) {
  throw new Error(`Refusing to run: ${QA_URL} is not an isolated QA database.`);
}

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name}${detail ? ` - ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` - ${detail}` : ''}`);
  }
};

const pgServer = new EmbeddedPostgres({
  databaseDir,
  user: 'postgres',
  password: 'postgres',
  port: QA_PG_PORT,
  persistent: true,
});

let apiServer;
let adminPool;
let qaPool;
let appPool;

async function cleanup() {
  if (apiServer && apiServer.exitCode === null) {
    apiServer.kill();
    await new Promise((resolve) => apiServer.once('exit', resolve));
  }
  if (appPool) await appPool.end().catch(() => undefined);
  if (qaPool) await qaPool.end().catch(() => undefined);
  if (adminPool) await adminPool.end().catch(() => undefined);
  await pgServer.stop().catch(() => undefined);
}

const token = (i) => `qa-token-${String(i).padStart(2, '0')}`;
const userId = (i) => `qa-user-${String(i).padStart(2, '0')}`;

async function register(tokenValue, slug, kind = 'webinar') {
  const res = await fetch(`${API}/api/registrations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenValue}` },
    body: JSON.stringify({ title: `QA ${slug}`, slug, kind }),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function deleteRegistration(tokenValue, slug) {
  const res = await fetch(`${API}/api/registrations/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${tokenValue}` },
  });
  return res.status;
}

async function contentDetail(slug, headers = {}) {
  const res = await fetch(`${API}/api/content/${encodeURIComponent(slug)}`, { headers });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function countRegistrations(slug) {
  const { rows } = await qaPool.query('SELECT count(*) AS n FROM registrations WHERE slug = $1', [slug]);
  return Number(rows[0].n);
}

async function main() {
  if (!existsSync(join(databaseDir, 'PG_VERSION'))) {
    console.log('Initialising isolated QA PostgreSQL cluster in server/.pgdata-qa ...');
    await pgServer.initialise();
  }
  await pgServer.start();
  console.log(`QA PostgreSQL running on 127.0.0.1:${QA_PG_PORT} (data: server/.pgdata-qa)`);

  adminPool = new pg.Pool({
    connectionString: `postgresql://postgres:postgres@127.0.0.1:${QA_PG_PORT}/postgres`,
  });
  await adminPool.query(`DROP DATABASE IF EXISTS ${QA_DB} WITH (FORCE)`);
  await adminPool.query(`CREATE DATABASE ${QA_DB}`);
  console.log(`Recreated disposable database "${QA_DB}"`);

  // Boot the real API server against QA only. dotenv never overrides an
  // existing environment variable, so this DATABASE_URL wins over server/.env.
  // The staff key is a disposable QA value, not the production credential.
  const QA_STAFF_KEY = 'qa-staff-key-not-a-production-secret';
  apiServer = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: serverRoot,
    env: {
      ...process.env,
      DATABASE_URL: QA_URL,
      PORT: String(QA_API_PORT),
      DIETITIAN_API_KEY: QA_STAFF_KEY,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  apiServer.stdout.on('data', (d) => {
    serverLog += d;
  });
  apiServer.stderr.on('data', (d) => {
    serverLog += d;
  });

  console.log('Starting API server against the QA database (migrations + seed run on boot) ...');
  let healthy = false;
  for (let attempt = 0; attempt < 180; attempt += 1) {
    if (apiServer.exitCode !== null) break;
    try {
      const res = await fetch(`${API}/health`);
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
    console.error('--- API server log ---');
    console.error(serverLog);
    throw new Error('API server did not become healthy on the QA database');
  }
  check('QA API server healthy on isolated database', true, `${API}/health`);

  qaPool = new pg.Pool({ connectionString: QA_URL });
  const { rows: dbRows } = await qaPool.query('SELECT current_database() AS db');
  check('Connected database is the QA database, not production', dbRows[0].db === QA_DB, dbRows[0].db);

  // --- Synthetic users and sessions ---------------------------------------
  for (let i = 1; i <= 30; i += 1) {
    await qaPool.query(
      `INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, true)`,
      [userId(i), `QA User ${i}`, `${userId(i)}@qa.local`]
    );
    await qaPool.query(
      `INSERT INTO session (id, expires_at, token, user_id) VALUES ($1, $2, $3, $4)`,
      [`qa-session-${i}`, new Date(Date.now() + 24 * 60 * 60 * 1000), token(i), userId(i)]
    );
  }
  check('Seeded 30 synthetic users with valid sessions', true);

  // --- Synthetic webinars --------------------------------------------------
  for (const [slug, capacity] of [
    ['qa-webinar-cap10', 10],
    ['qa-webinar-unlimited', null],
    ['qa-webinar-zero', 0],
  ]) {
    await qaPool.query(
      `INSERT INTO content (slug, type, title, subtitle, capacity, join_url)
       VALUES ($1, 'webinar', $2, 'QA synthetic webinar', $3, $4)`,
      [slug, `QA ${slug}`, capacity, `https://qa.example/join/${slug}`]
    );
  }
  check('Seeded synthetic webinars (capacity 10, NULL and 0)', true);

  // --- 30-user concurrency, repeated to catch intermittent races ----------
  console.log('\n30 concurrent registrations against capacity 10 (5 iterations):');
  for (let iteration = 1; iteration <= 5; iteration += 1) {
    await qaPool.query('DELETE FROM registrations WHERE slug = $1', ['qa-webinar-cap10']);
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => register(token(i + 1), 'qa-webinar-cap10'))
    );
    const ok = results.filter((r) => r.status === 201 && r.body?.registration).length;
    const full = results.filter((r) => r.status === 409 && r.body?.error === 'capacity_full').length;
    const other = results.filter((r) => r.status !== 201 && r.status !== 409).length;
    const stored = await countRegistrations('qa-webinar-cap10');
    const { rows: uniq } = await qaPool.query(
      'SELECT count(DISTINCT user_id) AS n FROM registrations WHERE slug = $1',
      ['qa-webinar-cap10']
    );
    check(`iteration ${iteration}: exactly 10 successful registrations`, ok === 10, `got ${ok}`);
    check(`iteration ${iteration}: exactly 20 capacity_full 409 responses`, full === 20, `got ${full}`);
    check(`iteration ${iteration}: no other response codes`, other === 0, `got ${other}`);
    check(`iteration ${iteration}: exactly 10 stored registration rows`, stored === 10, `got ${stored}`);
    check(`iteration ${iteration}: no duplicate registrations`, Number(uniq[0].n) === 10, `distinct users ${uniq[0].n}`);
  }

  // --- Duplicate registration from the same user --------------------------
  const dup = await Promise.all([
    register(token(1), 'qa-webinar-unlimited'),
    register(token(1), 'qa-webinar-unlimited'),
  ]);
  const dupStored = await countRegistrations('qa-webinar-unlimited');
  check('duplicate: two simultaneous requests from one user store one row', dupStored === 1, `stored ${dupStored}`);
  check(
    'duplicate: both responses are 201 (registered / already_registered)',
    dup.every((r) => r.status === 201),
    dup.map((r) => r.status).join(',')
  );

  // --- NULL capacity allows registration ----------------------------------
  const unlimited = await Promise.all(
    Array.from({ length: 5 }, (_, i) => register(token(i + 10), 'qa-webinar-unlimited'))
  );
  check(
    'NULL capacity: registrations allowed (unlimited)',
    unlimited.every((r) => r.status === 201),
    unlimited.map((r) => r.status).join(',')
  );

  // --- Capacity 0 rejects registration -------------------------------------
  const zero = await register(token(30), 'qa-webinar-zero');
  check('capacity 0: registration rejected with 409 capacity_full', zero.status === 409 && zero.body?.error === 'capacity_full', `${zero.status} ${zero.body?.error || ''}`);

  // --- Full webinar rejects an extra user ----------------------------------
  await qaPool.query('DELETE FROM registrations WHERE slug = $1', ['qa-webinar-cap10']);
  for (let i = 1; i <= 10; i += 1) await register(token(i), 'qa-webinar-cap10');
  const fullExtra = await register(token(11), 'qa-webinar-cap10');
  check('full webinar: extra registration rejected with 409 capacity_full', fullExtra.status === 409 && fullExtra.body?.error === 'capacity_full', `${fullExtra.status} ${fullExtra.body?.error || ''}`);

  // --- Cancellation followed by registration ------------------------------
  const cancelStatus = await deleteRegistration(token(1), 'qa-webinar-cap10');
  const afterCancel = await countRegistrations('qa-webinar-cap10');
  const reRegister = await register(token(1), 'qa-webinar-cap10');
  const afterReRegister = await countRegistrations('qa-webinar-cap10');
  check('cancel: registration removed (count 9)', cancelStatus === 200 && afterCancel === 9, `status ${cancelStatus}, count ${afterCancel}`);
  check('cancel then register: succeeds and returns to 10', reRegister.status === 201 && afterReRegister === 10, `status ${reRegister.status}, count ${afterReRegister}`);

  // --- Join URL authorization ---------------------------------------------
  const anonDetail = await contentDetail('qa-webinar-cap10');
  check('join URL: anonymous user does not receive it', anonDetail.body?.item?.joinUrl === undefined, JSON.stringify(anonDetail.body?.item?.joinUrl));

  const unregisteredDetail = await contentDetail('qa-webinar-cap10', { authorization: `Bearer ${token(30)}` });
  check('join URL: authenticated unregistered user does not receive it', unregisteredDetail.body?.item?.joinUrl === undefined, JSON.stringify(unregisteredDetail.body?.item?.joinUrl));

  const registeredDetail = await contentDetail('qa-webinar-cap10', { authorization: `Bearer ${token(1)}` });
  check(
    'join URL: registered user receives the stored URL',
    registeredDetail.body?.item?.joinUrl === 'https://qa.example/join/qa-webinar-cap10',
    JSON.stringify(registeredDetail.body?.item?.joinUrl)
  );

  // Staff key: the disposable QA value the test server was started with.
  const staffKey = QA_STAFF_KEY;
  {
    const staffDetail = await contentDetail('qa-webinar-cap10', { 'x-dietitian-key': staffKey });
    check('join URL: staff with valid backend key receives it', staffDetail.body?.item?.joinUrl === 'https://qa.example/join/qa-webinar-cap10', JSON.stringify(staffDetail.body?.item?.joinUrl));
    const wrongKeyDetail = await contentDetail('qa-webinar-cap10', { 'x-dietitian-key': 'wrong-key' });
    check('join URL: staff access rejects an invalid key', wrongKeyDetail.body?.item?.joinUrl === undefined);
  }

  // --- Push: mocked Expo provider, real QA database -----------------------
  console.log('\nPush delivery against a mocked Expo provider (QA database):');
  process.env.DATABASE_URL = QA_URL;
  const push = await import('../src/lib/push.ts');
  const { pool } = await import('../src/db/index.ts');
  appPool = pool;

  const realFetch = globalThis.fetch;
  let expoCalls = [];
  let expoHandler = async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
  globalThis.fetch = async (url, options) => {
    const target = String(url);
    if (target.startsWith('https://exp.host')) {
      expoCalls.push({ url: target, body: options?.body });
      return expoHandler(target, options);
    }
    return realFetch(url, options);
  };

  const logRow = async (dedupeKey) => {
    const { rows } = await qaPool.query('SELECT * FROM notification_log WHERE dedupe_key = $1', [dedupeKey]);
    return rows[0];
  };

  for (const i of [1, 2, 3, 4]) {
    await qaPool.query(
      `INSERT INTO push_tokens (user_id, token, platform, is_active) VALUES ($1, $2, 'android', true)`,
      [userId(i), `ExponentPushToken[qa-device-${i}]`]
    );
  }

  // 1. Successful delivery
  expoCalls = [];
  expoHandler = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ status: 'ok', id: 'qa-ticket-1' }] }) });
  const sentOk = await push.sendPushToUser(userId(1), { category: 'webinars', title: 'QA reminder', body: 'QA body', dedupeKey: 'qa-push-1' });
  const logOk = await logRow('qa-push-1');
  check('push: successful delivery is counted', sentOk.sent === 1, JSON.stringify(sentOk));
  check('push: log stores deliveries and ticket', logOk?.deliveries === 1 && logOk?.tickets?.[0]?.ticketId === 'qa-ticket-1', JSON.stringify(logOk?.tickets));

  // 2. Deduplication
  expoCalls = [];
  const sentDup = await push.sendPushToUser(userId(1), { category: 'webinars', title: 'QA reminder', body: 'QA body', dedupeKey: 'qa-push-1' });
  const { rows: dupRows } = await qaPool.query('SELECT count(*) AS n FROM notification_log WHERE dedupe_key = $1', ['qa-push-1']);
  check('push: duplicate event is skipped', sentDup.skipped === 'duplicate' && expoCalls.length === 0, JSON.stringify(sentDup));
  check('push: duplicate event creates no extra log row', Number(dupRows[0].n) === 1);

  // 3. Rejected token is deactivated
  expoHandler = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ status: 'error', details: { error: 'DeviceNotRegistered' } }] }) });
  const sentBad = await push.sendPushToUser(userId(2), { category: 'webinars', title: 'QA', body: 'QA', dedupeKey: 'qa-push-2' });
  const { rows: tokenRows } = await qaPool.query('SELECT is_active FROM push_tokens WHERE user_id = $1', [userId(2)]);
  check('push: rejected token counted as failed', sentBad.failed === 1, JSON.stringify(sentBad));
  check('push: DeviceNotRegistered token deactivated', tokenRows[0]?.is_active === false);

  // 4. Provider 5xx is retried
  expoCalls = [];
  expoHandler = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const sentDown = await push.sendPushToUser(userId(3), { category: 'webinars', title: 'QA', body: 'QA', dedupeKey: 'qa-push-3' });
  const logDown = await logRow('qa-push-3');
  check('push: provider 5xx retried 3 times', expoCalls.length === 3, `calls ${expoCalls.length}`);
  check('push: provider failure reports sent 0', sentDown.sent === 0 && sentDown.failed === 1, JSON.stringify(sentDown));
  check('push: failed row stays retryable (deliveries 0, tickets null)', logDown?.deliveries === 0 && logDown?.tickets === null);

  // 5. Sweep resets the dedupe key so the reminder can be retried
  await qaPool.query(`UPDATE notification_log SET created_at = now() - interval '2 minutes' WHERE dedupe_key = 'qa-push-3'`);
  expoCalls = [];
  expoHandler = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ status: 'ok', id: 'qa-ticket-3' }] }) });
  await push.sweepPendingReceipts();
  const logReset = await logRow('qa-push-3');
  check('push: sweep clears dedupe key on a failed row', logReset === undefined, 'old row no longer holds the key');
  const retried = await push.sendPushToUser(userId(3), { category: 'webinars', title: 'QA', body: 'QA', dedupeKey: 'qa-push-3' });
  const { rows: retryRows } = await qaPool.query('SELECT count(*) AS n FROM notification_log WHERE user_id = $1', [userId(3)]);
  check('push: reminder can be retried after the sweep', retried.sent === 1, JSON.stringify(retried));
  check('push: retry writes a new row and keeps the original', Number(retryRows[0].n) === 2, `rows ${retryRows[0].n}`);

  // 6. Two workers racing for the same reminder
  expoCalls = [];
  expoHandler = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ status: 'ok', id: 'qa-ticket-race' }] }) });
  const [workerA, workerB] = await Promise.all([
    push.sendPushToUser(userId(4), { category: 'webinars', title: 'QA race', body: 'QA', dedupeKey: 'qa-push-race' }),
    push.sendPushToUser(userId(4), { category: 'webinars', title: 'QA race', body: 'QA', dedupeKey: 'qa-push-race' }),
  ]);
  const claimed = [workerA, workerB].filter((r) => r.sent === 1).length;
  const skipped = [workerA, workerB].filter((r) => r.skipped === 'duplicate').length;
  const { rows: raceRows } = await qaPool.query('SELECT count(*) AS n FROM notification_log WHERE dedupe_key = $1', ['qa-push-race']);
  check('push: only one worker claims a reminder at a time', claimed === 1 && skipped === 1, JSON.stringify([workerA, workerB]));
  check('push: racing workers create a single log row', Number(raceRows[0].n) === 1);

  // 7. Webinar reminders respect preferences and dedupe
  await qaPool.query(`UPDATE content SET starts_at = now() + interval '24 hours' WHERE slug = 'qa-webinar-cap10'`);
  await qaPool.query(
    `INSERT INTO preferences (user_id, notifications) VALUES ($1, '{"webinars": false}'::jsonb)
     ON CONFLICT (user_id) DO UPDATE SET notifications = EXCLUDED.notifications`,
    [userId(2)]
  );
  expoHandler = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ status: 'ok', id: 'qa-ticket-reminder' }] }) });
  await push.sendWebinarReminders();
  const { rows: reminderOn } = await qaPool.query(
    `SELECT count(*) AS n FROM notification_log WHERE user_id = $1 AND dedupe_key LIKE 'webinar-reminder:%'`,
    [userId(1)]
  );
  const { rows: reminderOff } = await qaPool.query(
    `SELECT count(*) AS n FROM notification_log WHERE user_id = $1 AND dedupe_key LIKE 'webinar-reminder:%'`,
    [userId(2)]
  );
  check('push: webinar reminder sent to an opted-in registrant', Number(reminderOn[0].n) === 1);
  check('push: webinar reminder skipped for an opted-out registrant', Number(reminderOff[0].n) === 0);
  await push.sendWebinarReminders();
  const { rows: reminderAgain } = await qaPool.query(
    `SELECT count(*) AS n FROM notification_log WHERE user_id = $1 AND dedupe_key LIKE 'webinar-reminder:%'`,
    [userId(1)]
  );
  check('push: repeated sweep does not resend the same reminder', Number(reminderAgain[0].n) === 1);
  await qaPool.query(`UPDATE content SET starts_at = NULL WHERE slug = 'qa-webinar-cap10'`);

  globalThis.fetch = realFetch;
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  console.error('QA runner error:', error?.message || error);
  exitCode = 1;
} finally {
  await cleanup();
  console.log(`\nQA summary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) exitCode = 1;
  process.exit(exitCode);
}
