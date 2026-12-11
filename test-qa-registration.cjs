const { Pool } = require('pg');
const pool = new Pool({connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet'});

async function setupTest() {
  // Create a test webinar with capacity 10
  // First check if there's already a webinar we can use
  const contents = await pool.query("SELECT id, slug FROM content WHERE type = 'webinar' LIMIT 5");
  console.log('Existing webinars:', contents.rows.length);
  contents.rows.forEach(r => console.log(' - ' + r.slug + ' (id: ' + r.id + ')'));
  
  // If no webinars, we'll work with what we have
  await pool.end();
}

setupTest().then(() => {
  console.log('Setup complete');
}).catch(err => console.error('Error:', err));