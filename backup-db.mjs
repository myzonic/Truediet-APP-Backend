import { Pool } from 'pg';

const pool = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet' });

async function main() {
  try {
    // Create a backup SQL file
    const fs = await import('fs');
    const backupContent = await pool.query(`
      SELECT column_name, data_type, is_nullable 
      FROM information_schema.columns 
      WHERE table_name = 'content' 
      ORDER BY ordinal_position
    `);
    
    const fsContent = fs.default ? fs.default : fs;
    const backupPath = 'F:/True Diet APP DEVELOPMENT/server/backup-content-schema.txt';
    const backupContentText = '=== content table columns ===\n' + backupContent.rows.map(r => '  ' + r.column_name + ': ' + r.data_type + ', nullable=' + r.is_nullable).join('\n');
    fsContent.writeFileSync(backupPath, backupContentText);
    console.log('Backup created at ' + backupPath);
    
    // Verify backup is readable
    const backupVerify = fsContent.readFileSync(backupPath, 'utf8');
    console.log('Backup verified, size: ' + backupVerify.length + ' bytes');
    
    // Count content rows
    const cnt = await pool.query('SELECT count(*) FROM content');
    console.log('Content row count: ' + cnt.rows[0].count);
    
    // Count registration rows
    const regs = await pool.query('SELECT count(*) FROM registrations');
    console.log('Registration row count: ' + regs.rows[0].count);
    
  } catch(e) {
    console.error('Error:', e);
  } finally {
    await pool.end();
  }
}

main();