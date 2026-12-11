const { Pool } = require('pg');
const pool = new Pool({connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet'});

async function main() {
  try {
    // Check users table structure
    const users = await pool.query(`
      SELECT column_name, data_type, is_nullable 
      FROM information_schema.columns 
      WHERE table_name = 'user' 
      ORDER BY ordinal_position
    `);
    console.log('User table columns:', users.rows.length);
    users.rows.forEach(r => console.log(' - ' + r.column_name + ': ' + r.data_type + ', nullable=' + r.is_nullable));
    
    // Try a count
    const cnt = await pool.query('SELECT count(*) FROM "user"');
    console.log('User count:', cnt.rows[0].count);
    
    // Try to insert a test user
    try {
      const insert = await pool.query("INSERT INTO \"user\" (id, name, email, email_verified) VALUES (gen_random_uuid(), 'Test User', 'test@test.com', true)");
      console.log('Inserted test user:', insert.rows[0].id);
    } catch(e) {
      console.log('Could not insert test user:', e.message);
    }
  } catch(e) {
    console.error('Error:', e);
  } finally {
    await pool.end();
  }
}

main();