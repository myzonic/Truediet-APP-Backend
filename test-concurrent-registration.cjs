const { Pool } = require('pg');
const crypto = require('crypto');

async function runConcurrentTest() {
  const pool = new Pool({connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet_qa'});
  
  try {
    // 1. Create a webinar with capacity 10
    const webinarId = crypto.randomUUID();
    await pool.query(`
      INSERT INTO content (id, slug, type, title, subtitle, capacity, created_at, updated_at)
      VALUES (\$1, \$2, 'webinar', 'QA Webinar', 'QA test webinar', 10, now(), now())
    `, [webinarId, `qa-webinar-${Date.now()}`]);
    
    console.log('Created webinar with capacity 10');
    
    // 2. Generate 30 synthetic user IDs
    const userIds = [];
    for (let i = 0; i < 30; i++) {
      userIds.push(crypto.randomUUID());
    }
    console.log('Generated 30 user IDs');
    
    // 3. Concurrent registrations
    const promises = userIds.map((userId, i) => 
      pool.query(
        `INSERT INTO registrations (id, user_id, title, slug, kind, content_id, registered_at) 
         VALUES (gen_random_uuid(), \$1, 'QA Webinar', 'qa-webinar-${Date.now()}', 'webinar', \$2, now())`,
        [userId, webinarId]
      ).then(() => i + 1).catch(() => -1)
    );
    
    const results = await Promise.all(promises);
    const successful = results.filter(r => r > 0).length;
    const failed = results.filter(r => r === -1).length;
    
    console.log(`Results: ${successful} successful, ${failed} failed (409 capacity_full)`);
    
    // Count actual registrations
    const countResult = await pool.query('SELECT count(*) AS cnt FROM registrations WHERE content_id = \$1', [webinarId]);
    const actualCount = countResult.rows[0].cnt;
    console.log(`Actual registrations in database: ${actualCount}`);
    
    // Verify expected results
    const expectedSuccessful = 10;
    const expectedFailed = 20;
    
    if (actualCount === expectedSuccessful && successful === expectedSuccessful) {
      console.log('✓ PASS: Exactly 10 successful registrations');
    } else {
      console.log('✗ FAIL: Expected 10 successful, got ${actualCount}');
    }
    
    if (actualCount <= 10) {
      console.log('✓ PASS: No capacity overflow');
    } else {
      console.log('✗ FAIL: Capacity overflow, expected <= 10');
    }
    
    // Cleanup
    await pool.query(`DELETE FROM registrations WHERE content_id = \$1`, [webinarId]);
    await pool.query(`DELETE FROM content WHERE id = \$1`, [webinarId]);
    console.log('Cleanup complete');
    
  } catch (err) {
    console.error('Test error:', err);
  } finally {
    await pool.end();
  }
}

runConcurrentTest();