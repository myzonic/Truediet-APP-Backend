import { Pool } from 'pg';
import { createWriteStream } from 'fs';
import { execSync } from 'child_process';

const pool = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet' });

async function main() {
  try {
    // Use pg_dump via shell exec
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '-');
    const backupPath = `backup-truediet-production-${timestamp}.sql`;
    
    // Execute pg_dump directly
    try {
      const result = execSync(
        'pg_dump -h 127.0.0.1 -U postgres -d truediet --column-inserts --data-only',
        { maxBuffer: 10 * 1024 * 1024 }
      );
      const fs = await import('fs');
      const writeStream = createWriteStream(backupPath);
      writeStream.write(result.toString());
      writeStream.end();
      
      console.log('Backup created at: ' + backupPath);
      console.log('Backup size: ' + result.toString().length + ' bytes');
      
      // Verify by counting lines
      const lines = result.toString().split('\n').length;
      console.log('Backup contains ' + lines + ' lines');
    } catch (e) {
      console.error('pg_dump failed:', e.message);
    }
    
    // Also verify the database state via direct queries
    const cols = await pool.query(`
      SELECT column_name, data_type, is_nullable 
      FROM information_schema.columns 
      WHERE table_name = 'content' 
      ORDER BY ordinal_position
    `);
    console.log('\nVerified content columns: ' + cols.rows.length);
    
    const cnt = await pool.query('SELECT count(*) FROM content');
    console.log('Content rows: ' + cnt.rows[0].count);
    
    await pool.end();
  } catch(e) {
    console.error('Error:', e);
  }
}

main();