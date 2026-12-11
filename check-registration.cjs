const { Pool } = require('pg');
const pool = new Pool({connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet'});

async function main() {
  try {
    // Check registrations table structure
    const regist = await pool.query(`
      SELECT column_name, data_type, is_nullable 
      FROM information_schema.columns 
      WHERE table_name = 'registrations' 
      ORDER BY ordinal_position
    `);
    console.log('Registrations table columns:', regist.rows.length);
    regist.rows.forEach(r => console.log(' - ' + r.column_name + ': ' + r.data_type + ', nullable=' + r.is_nullable));
    
    // Try a simple count
    const cnt = await pool.query('SELECT count(*) FROM registrations');
    console.log('Registrations count:', cnt.rows[0].count);
    
    // Check content table
    const contentCnt = await pool.query('SELECT count(*) FROM content');
    console.log('Content count:', contentCnt.rows[0].count);
  } catch(e) {
    console.error('Error:', e);
  } finally {
    await pool.end();
  }
}

main();