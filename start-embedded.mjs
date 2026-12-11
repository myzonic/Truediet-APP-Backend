import { EmbeddedPostgres } from 'embedded-postgres';

const ep = new EmbeddedPostgres({
  user: 'postgres',
  password: 'postgres',
  port: 5433,
  persistent: true,
});

await ep.start();
console.log('Embedded PostgreSQL started on port 5433');

try {
  await ep.createDatabase('truediet_qa');
  console.log('Created database truediet_qa');
} catch (error) {
  console.log('Database may already exist:', error.message);
}

console.log('Connection string: postgresql://postgres:postgres@127.0.0.1:5433/truediet_qa');

process.exit(0);