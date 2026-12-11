import { Pool } from 'pg';

const pool = new Pool({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:5432/truediet' });

async function computeCapacityInfo(cap, reg) {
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
  console.log('=== Capacity Verification Against Actual Database ===\n');
  
  // Get all content items with their capacity values
  const contents = await pool.query('SELECT id, capacity FROM content');
  
  let total = contents.rows.length;
  let nullCount = 0;
  let zeroCount = 0;
  let positiveCount = 0;
  
  for (const c of contents.rows) {
    const info = await computeCapacityInfo(c.capacity, undefined);
    if (info === 'Unlimited seats') nullCount++;
    else if (info === 'Full (0 seats)') zeroCount++;
    else positiveCount++;
    
    console.log('Content ' + c.id + ': capacity=' + c.capacity + ' => ' + info);
  }
  
  console.log('\n=== Summary ===');
  console.log('Total content items: ' + total);
  console.log('NULL capacity: ' + nullCount);
  console.log('Capacity 0: ' + zeroCount);
  console.log('Positive capacity: ' + positiveCount);
  
  // Test registration count
  const regs = await pool.query('SELECT count(*) as cnt FROM registrations');
  console.log('\nTotal registrations: ' + regs.rows[0].cnt);
  
  await pool.end();
}

main();