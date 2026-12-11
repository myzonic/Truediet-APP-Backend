const { Pool } = require('pg');
const pool = new Pool({connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet'});

async function testConcurrent() {
  // Get the test webinar
  const webinar = await pool.query("SELECT id, slug, capacity FROM content WHERE slug = 'webinar-nutrition-labels-without-fear'");
  if (webinar.rows.length === 0) { console.log('No webinar found'); process.exit(0); }
  
  const webinarId = webinar.rows[0].id;
  const capacity = webinar.rows[0].capacity;
  console.log('Webinar: ' + webinar.rows[0].slug);
  console.log('Capacity: ' + capacity);
  console.log('Current registrations before test: 0');
  
  // Reset any test data - delete our test registrations
  await pool.query("DELETE FROM registration WHERE content_id = $1 AND userId LIKE 'test-user-%'", [webinarId]);
  
  // Test 1: Single registration
  const single = await pool.query("INSERT INTO registration (id, userId, title, slug, kind, contentId) VALUES (gen_random_uuid(), 'test-user-1', 'Test Title', 'webinar-nutrition-labels-without-fear', 'webinar', " + webinarId + ") RETURNING *");
  console.log('Single registration: ' + (single.rows[0] ? 'success' : 'failed'));
  
  // Check registration count
  const count1 = await pool.query("SELECT count(*) FROM registration WHERE content_id = $1", [webinarId]);
  console.log('Registrations after 1:', count1.rows[0].count);
  
  // Test 2: Second registration from different user
  const second = await pool.query("INSERT INTO registration (id, userId, title, slug, kind, contentId) VALUES (gen_random_uuid(), 'test-user-2', 'Test Title', 'webinar-nutrition-labels-without-fear', 'webinar', " + webinarId + ") RETURNING *");
  console.log('Second registration: ' + (second.rows[0] ? 'success' : 'failed (may be duplicate)'));
  
  const count2 = await pool.query("SELECT count(*) FROM registration WHERE content_id = $1", [webinarId]);
  console.log('Registrations after 2:', count2.rows[0].count);
  
  // Test 3: Third registration
  const third = await pool.query("INSERT INTO registration (id, userId, title, slug, kind, contentId) VALUES (gen_random_uuid(), 'test-user-3', 'Test Title', 'webinar-nutrition-labels-without-fear', 'webinar', " + webinarId + ") RETURNING *");
  console.log('Third registration: ' + (third.rows[0] ? 'success' : 'failed'));
  
  const count3 = await pool.query("SELECT count(*) FROM registration WHERE content_id = $1", [webinarId]);
  console.log('Registrations after 3:', count3.rows[0].count);
  
  // Test 4: Try a fourth (capacity may limit this)
  const fourth = await pool.query("INSERT INTO registration (id, userId, title, slug, kind, contentId) VALUES (gen_random_uuid(), 'test-user-4', 'Test Title', 'webinar-nutrition-labels-without-fear', 'webinar', " + webinarId + ") RETURNING *");
  console.log('Fourth registration: ' + (fourth.rows[0] ? 'success' : 'failed (capacity limit)'));
  
  const count4 = await pool.query("SELECT count(*) FROM registration WHERE content_id = $1", [webinarId]);
  console.log('Registrations after 4:', count4.rows[0].count);
  
  // Clean up test registrations
  await pool.query("DELETE FROM registration WHERE userId LIKE 'test-user-%'");
  console.log('Test cleanup complete');
  
  await pool.end();
}

testConcurrent().catch(err => { console.error('Error:', err); pool.end(); });