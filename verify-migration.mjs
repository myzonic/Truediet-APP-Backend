import { Pool } from 'pg';

const pool = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet' });

async function main() {
  try {
    // Check content table columns
    const cols = await pool.query(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'content' ORDER BY ordinal_position`);
    console.log('=== content table columns ===');
    cols.rows.forEach(function(r) {
      console.log('  ' + r.column_name + ': ' + r.data_type + ', nullable=' + r.is_nullable);
    });

    // Check content row count
    const cnt = await pool.query('SELECT count(*) FROM content');
    console.log('\n=== content row count: ' + cnt.rows[0].count + ' ===');

    // Check registration count
    const regs = await pool.query('SELECT count(*) FROM registrations');
    console.log('=== registrations row count: ' + regs.rows[0].count + ' ===');

    // Check indexes - use a different approach since information_schema.statistics may not work
    // Try to check the index via pg_indexes
    const idxs = await pool.query(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'content'`);
    console.log('\n=== content table indexes (pg_indexes) ===');
    idxs.rows.forEach(function(r) {
      console.log('  ' + r.indexname + ': ' + r.indexdef);
    });

    // Check migration tracking
    try {
      const migr = await pool.query('SELECT * FROM drizzle.__drizzle_migrations');
      console.log('\n=== drizzle migration journal rows: ' + migr.rows.length);
      migr.rows.forEach(function(r) {
        console.log('  version=' + r.version + ', tag=' + r.tag + ', idx=' + r.idx);
      });
    } catch(e) {
      console.log('\n=== drizzle migration journal: not accessible (' + e.message + ')');
    }

    // Summary
    console.log('\n=== MIGRATION 0018 VERIFICATION SUMMARY ===');
    var hasJoinUrl = cols.rows.some(function(r) { return r.column_name === 'join_url'; });
    var hasCapacity = cols.rows.some(function(r) { return r.column_name === 'capacity'; });
    var hasIndex = idxs.rows.some(function(r) { return r.indexname === 'content_join_url_idx'; });
    console.log('join_url column exists: ' + hasJoinUrl);
    console.log('capacity column exists: ' + hasCapacity);
    console.log('content_join_url_idx index exists: ' + hasIndex);
    
  } catch(e) {
    console.error('Error:', e);
  } finally {
    await pool.end();
  }
}

main();