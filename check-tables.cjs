const { Pool } = require('pg');
const pool = new Pool({connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet'});

async function main() {
  try {
    const tables = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
    console.log('Public tables:', tables.rows.map(r => r.tablename));
    
    // Check registration table structure
    try {
      const regist = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'registration' ORDER BY ordinal_position");
      console.log('Registration columns:', regist.rows.length, 'columns');
      regist.rows.forEach(r => console.log(' - ' + r.column_name));
    } catch(e) {
      console.log('Registration table not accessible:', e.message);
    }
    
    // Check if registration is a view or different name
    const allTables = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
    console.log('All public tables:', allTables.rows.map(r => r.tablename));
  } catch(e) {
    console.error('Error:', e);
  } finally {
    await pool.end();
  }
}

main();