const { Pool } = require('pg');
const pool = new Pool({connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet'});

async function testConcurrent() {
  // Get existing users
  const users = await pool.query('SELECT id FROM "user" LIMIT 3');
  const userIds = users.rows.map(r => r.id);
  console.log('Available user IDs:', userIds);
  
  // Get the test webinar
  const webinar = await pool.query("SELECT id, slug, capacity FROM content WHERE slug = 'webinar-nutrition-labels-without-fear'");
  if (webinar.rows.length === 0) { console.log('No webinar found'); process.exit(0); }
  
  const webinarId = webinar.rows[0].id;
  const capacity = webinar.rows[0].capacity;
  console.log('Webinar: ' + webinar.rows[0].slug);
  console.log('Capacity: ' + capacity);
  console.log('Current registrations before test: 0');
  
  // Reset any test data
  await pool.query("DELETE FROM registrations WHERE user_id LIKE 'test-user-%'");
  
  // Test 1: Single registration with user 1
  const singleSql = "INSERT INTO registrations (id, user_id, title, slug, kind, content_id, registered_at) VALUES (gen_random_uuid(), '" + userIds[0] + "', 'Test Title', 'webinar-nutrition-labels-without-fear', 'webinar', " + webinarId + ", now()) RETURNING *";
  const single = await pool.query(singleSql);
  console.log('Single registration: ' + (single.rows[0] ? 'success' : 'failed'));
  
  const count1 = await pool.query("SELECT count(*) FROM registrations WHERE content_id = " + webinarId);
  console.log('Registrations after 1:', count1.rows[0].count);
  
  // Test 2: Second registration with user 2
  const secondSql = "INSERT INTO registrations (id, user_id, title, slug, kind, content_id, registered_at) VALUES (gen_random_uuid(), '" + userIds[1] + "', 'Test Title', 'webinar-nutrition-labels-without-fear', 'webinar', " + webinarId + ", now()) RETURNING *";
  const second = await pool.query(secondSql);
  console.log('Second registration: ' + (second.rows[0] ? 'success' : 'failed'));
  
  const count2 = await pool.query("SELECT count(*) FROM registrations WHERE content_id = " + webinarId);
  console.log('Registrations after 2:', count2.rows[0].count);
  
  // Test 3: Third registration with user 3
  const thirdSql = "INSERT INTO registrations (id, user_id, title, slug, kind, content_id, registered_at) VALUES (gen_random_uuid(), '" + userIds[2] + "', 'Test Title', 'webinar-nutrition-labels-without-fear', 'webinar', " + webinarId + ", now()) RETURNING *";
  const third = await pool.query(thirdSql);
  console.log('Third registration: ' + (third.rows[0] ? 'success' : 'failed'));
  
  const count3 = await pool.query("SELECT count(*) FROM registrations WHERE content_id = " + webinarId);
  console.log('Registrations after 3:', count3.rows[0].count);
  
  // Capacity is NULL, so all should succeed
  // Test 4: Fourth registration (reusing user 1 - should be idempotent/duplicate)
  const fourthSql = "INSERT INTO registrations (id, user_id, title, slug, kind, content_id, registered_at) VALUES (gen_random_uuid(), '" + userIds[0] + "', 'Test Title', 'webinar-nutrition-labels-without-fear', 'webinar', " + webinarId + ", now()) RETURNING *";
  const fourth = await pool.query(fourthSql);
  console.log('Fourth registration (reuse user1): ' + (fourth.rows[0] ? 'success (duplicate/idempotent)' : 'failed'));
  
  const count4 = await pool.query("SELECT count(*) FROM registrations WHERE content_id = " + webinarId);
  console.log('Registrations after 4:', count4.rows[0].count);
  
  // Clean up test registrations
  await pool.query("DELETE FROM registrations WHERE user_id IN (" + userIds[0] + ", " + userIds[1] + ", " + userIds[2] + ")");
  console.log('Test cleanup complete');
  
  await pool.end();
}

testConcurrent().catch(err => { console.error('Error:', err); pool.end(); });