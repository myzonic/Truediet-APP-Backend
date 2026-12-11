import pg from "pg";

const p = new pg.Pool({ connectionString: "postgresql://postgres:postgres@127.0.0.1:5432/truediet" });
try {
  const m = await p.query("select count(*)::int n from drizzle.__drizzle_migrations");
  const t = await p.query("select table_name from information_schema.tables where table_schema='public' order by table_name");
  const c = await p.query("select count(*)::int n from content");
  const r = await p.query("select count(*)::int n from registrations");
  console.log("migrations", m.rows[0].n);
  console.log("tables", t.rows.map((x) => x.table_name).join(","));
  console.log("content", c.rows[0].n, "registrations", r.rows[0].n);
} finally {
  await p.end();
}
