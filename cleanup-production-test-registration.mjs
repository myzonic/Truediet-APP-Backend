import pg from 'pg';

// Removes the single leftover synthetic QA registration created by the earlier
// test-concurrent3.cjs run (title "Test Title"). Matches the exact row id so no
// real member data can be touched.
const pool = new pg.Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet' });

const result = await pool.query(
  `DELETE FROM registrations WHERE id = $1 AND title = 'Test Title' AND user_id = $2 RETURNING id`,
  ['5d9f7ce5-a975-4229-baec-b95057136c79', 'c7e88845-4dff-4be5-816e-ad773adb65ad']
);
console.log('Deleted leftover test registrations:', result.rowCount);

const count = await pool.query('SELECT count(*) FROM registrations');
console.log('Registrations now:', count.rows[0].count);

const content = await pool.query('SELECT count(*) FROM content');
console.log('Content rows:', content.rows[0].count);
await pool.end();
