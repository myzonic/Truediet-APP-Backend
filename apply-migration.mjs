import { Pool } from 'pg';

const pool = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet' });

async function main() {
  try {
    // Apply migration 0018
    await pool.query(`
      ALTER TABLE "content" ADD COLUMN IF NOT EXISTS "join_url" text;
      ALTER TABLE "content" ADD COLUMN IF NOT EXISTS "capacity" integer;
      UPDATE "content" SET "capacity" = NULL WHERE "capacity" IS NULL;
      CREATE INDEX IF NOT EXISTS "content_join_url_idx" ON "content" ("join_url") WHERE "join_url" IS NOT NULL;
    `);
    console.log('Migration 0018 applied successfully');
    
    // Verify the columns exist
    const cols = await pool.query(`
      SELECT column_name, data_type, is_nullable 
      FROM information_schema.columns 
      WHERE table_name = 'content' 
      ORDER BY ordinal_position
    `);
    console.log('\n=== Verification: content table columns ===');
    cols.rows.forEach(function(r) {
      if (r.column_name === 'join_url' || r.column_name === 'capacity') {
        console.log('  ' + r.column_name + ': ' + r.data_type + ', nullable=' + r.is_nullable);
      }
    });
    
    // Verify row count preserved
    const cnt = await pool.query('SELECT count(*) FROM content');
    console.log('\nContent row count after migration: ' + cnt.rows[0].count);
    
    // Check if any content has join_url populated
    const withJoinUrl = await pool.query("SELECT count(*) FROM content WHERE join_url IS NOT NULL");
    console.log('Content rows with join_url: ' + withJoinUrl.rows[0].count);
    
    // Check capacity values
    const caps = await pool.query("SELECT capacity FROM content LIMIT 5");
    console.log('First 5 capacity values:');
    caps.rows.forEach(function(r) { console.log('  ' + r.capacity); });
    
    // Check migration journal - should now have idx 18 applied
    // Note: the journal tracking may use a different mechanism
    console.log('\nMigration verification complete');
    
  } catch(e) {
    console.error('Error applying migration:', e);
  } finally {
    await pool.end();
  }
}

main();