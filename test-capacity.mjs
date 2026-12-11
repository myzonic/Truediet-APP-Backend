import { Pool } from 'pg';

const pool = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet' });

async function computeCapacityInfo(cap, reg) {
  // Replicate the exact logic from ResourceScreens.tsx
  if (cap === null || cap === undefined) {
    return 'Unlimited seats';
  } else if (cap === 0) {
    return 'Full (0 seats)';
  } else if (reg === undefined) {
    return 'Maximum capacity: ' + cap;
  } else if (cap - reg <= 0) {
    return 'Full (0 seats)';
  } else {
    return (cap - reg) + ' seats available of ' + cap;
  }
}

async function main() {
  console.log('=== Capacity Display Test Cases ===\n');
  
  // Test case 1: NULL capacity
  console.log('Test 1: NULL capacity');
  console.log('  Expected: Unlimited seats');
  console.log('  Actual:   ' + (await computeCapacityInfo(null, undefined)));
  
  // Test case 2: undefined capacity
  console.log('\nTest 2: undefined capacity');
  console.log('  Expected: Unlimited seats');
  console.log('  Actual:   ' + (await computeCapacityInfo(undefined, undefined)));
  
  // Test case 3: Capacity 0
  console.log('\nTest 3: Capacity 0');
  console.log('  Expected: Full (0 seats)');
  console.log('  Actual:   ' + (await computeCapacityInfo(0, 0)));
  
  // Test case 4: Capacity 10 with 7 registrations
  console.log('\nTest 4: Capacity 10 with 7 registrations');
  console.log('  Expected: 3 seats available of 10');
  console.log('  Actual:   ' + (await computeCapacityInfo(10, 7)));
  
  // Test case 5: Capacity 10 with 10 registrations
  console.log('\nTest 5: Capacity 10 with 10 registrations');
  console.log('  Expected: Full (0 seats)');
  console.log('  Actual:   ' + (await computeCapacityInfo(10, 10)));
  
  // Test case 6: Capacity 10 with unavailable registration count
  console.log('\nTest 6: Capacity 10 with unavailable registration count');
  console.log('  Expected: Maximum capacity: 10');
  console.log('  Actual:   ' + (await computeCapacityInfo(10, undefined)));
  
  // Now test against actual database
  console.log('\n=== Actual Database Capacity Values ===\n');
  
  // Get a content item
  const content = await pool.query('SELECT id, join_url, capacity FROM content LIMIT 1');
  if (content.rows.length > 0) {
    const c = content.rows[0];
    console.log('Content item:');
    console.log('  id: ' + c.id);
    console.log('  join_url: ' + c.join_url);
    console.log('  capacity: ' + c.capacity);
    
    // Compute with actual values
    console.log('\nCapacity info from actual data:');
    console.log('  ' + computeCapacityInfo(c.capacity, undefined));
  }
  
  // Count registrations for first content item
  const regs = await pool.query('SELECT count(*) as cnt FROM registration WHERE content_id = ' + content.rows[0].id);
  console.log('Registrations for this content: ' + regs.rows[0].cnt);
  console.log('Capacity info with actual registrations:');
  console.log('  ' + computeCapacityInfo(content.rows[0].content_capacity || content.rows[0].capacity, regs.rows[0].cnt));
  
  await pool.end();
}

main();