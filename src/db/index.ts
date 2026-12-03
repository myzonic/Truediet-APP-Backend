import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";
import * as dotenv from "dotenv";

dotenv.config();

// Drizzle's node-postgres timestamp (without timezone) mapping treats driver
// strings as UTC (+0000), while pg serializes JS Date params as local time for
// timestamp-without-tz columns. In non-UTC environments that shifts values by
// the local offset (e.g. +5h in PKT), making expiry checks incorrect. Parse
// timestamp-without-tz as local time to match pg's write behavior; timestamptz
// remains UTC. Production servers run in UTC so this is a no-op there.
function patchTimestampRead() {
  const localParse = function (this: any, value: any) {
    if (typeof value === "string") return new Date(this.withTimezone ? value : value);
    return value;
  };
  try {
    // @ts-ignore - internal drizzle module path
    import("drizzle-orm/pg-core/columns/timestamp.js").then((mod: any) => {
      if (mod.PgTimestamp?.prototype) mod.PgTimestamp.prototype.mapFromDriverValue = localParse;
      if (mod.PgTimestampString?.prototype) mod.PgTimestampString.prototype.mapFromDriverValue = (v: any) => v;
    }).catch(() => {});
  } catch {}
  // Also patch already-constructed column instances on schema tables.
  for (const table of Object.values(schema)) {
    if (!table || typeof table !== "object") continue;
    for (const col of Object.values(table as any)) {
      if (col && typeof col === "object" && "withTimezone" in col && typeof (col as any).mapFromDriverValue === "function") {
        (col as any).mapFromDriverValue = localParse;
      }
    }
  }
}
patchTimestampRead();

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
});

export const db = drizzle(pool, { schema });

// Alias used by the custom auth routes and helpers so they read the same
// instance (and therefore the same schema) as the rest of the API.
export const drizzleDB = db;
