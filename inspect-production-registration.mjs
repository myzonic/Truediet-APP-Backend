import pg from 'pg';

const pool = new pg.Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet' });

const rows = await pool.query('SELECT id, user_id, content_id, title, slug, kind, registered_at FROM registrations');
console.log('Registrations in production:', rows.rows.length);
for (const row of rows.rows) {
  console.log(' - id:', row.id);
  console.log('   user_id:', row.user_id);
  console.log('   content_id:', row.content_id);
  console.log('   title:', row.title);
  console.log('   slug:', row.slug);
  console.log('   kind:', row.kind);
  console.log('   registered_at:', row.registered_at);
}
await pool.end();
