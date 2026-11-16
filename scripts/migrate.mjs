// Applies db/*.sql in order, once each, recording them in schema_migrations.
// Usage: DATABASE_URL=postgresql://... node scripts/migrate.mjs   (an unpooled URL is best for DDL)
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query("create table if not exists schema_migrations (name text primary key, checksum text not null, applied_at timestamptz not null default now())");
const done = new Map((await client.query("select name, checksum from schema_migrations")).rows.map((r) => [r.name, r.checksum]));
for (const name of readdirSync(new URL("../db/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort()) {
  const sql = readFileSync(new URL(`../db/${name}`, import.meta.url), "utf8");
  const sum = createHash("sha256").update(sql).digest("hex");
  if (done.has(name)) {
    if (done.get(name) !== sum) throw new Error(`${name} changed after it was applied. Write a new migration.`);
    continue;
  }
  await client.query("begin");
  try {
    await client.query(sql);
    await client.query("insert into schema_migrations (name, checksum) values ($1, $2)", [name, sum]);
    await client.query("commit");
    console.log(`applied ${name}`);
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
}
await client.end();
