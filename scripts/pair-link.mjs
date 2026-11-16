// Makes a one-time setup link for signing in the first device (or any device, when none is to hand).
// The link is written to ~/.config/siege/pair-link.txt (mode 600) and never printed: open it with
//   open -a Safari "$(cat ~/.config/siege/pair-link.txt)"
// It works once, for 30 minutes. Usage: DATABASE_URL=postgresql://... node scripts/pair-link.mjs [origin]
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import pg from "pg";

const origin = process.argv[2] ?? "https://siege-20.vercel.app";
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // as src/server/auth.ts
const chars = [...randomBytes(8)].map((b) => ALPHABET[b % 32]).join("");
const c = new pg.Client({ connectionString: url });
await c.connect();
const r = await c.query("insert into pairing_code (code_hash, expires_at) values ($1, now() + interval '30 minutes') returning expires_at", [
  createHash("sha256").update(chars).digest("base64url"),
]);
await c.end();
const dir = process.env.SIEGE_CONFIG_DIR || `${homedir()}/.config/siege`; // tests point this elsewhere
mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = `${dir}/pair-link.txt`;
// Written private from its first byte (a new file takes the mode it is created with), then moved into place.
const temp = `${file}.${process.pid}.tmp`;
writeFileSync(temp, `${origin}/pair#${chars.slice(0, 4)}-${chars.slice(4)}`, { mode: 0o600, flag: "wx" });
renameSync(temp, file);
console.log(`setup link written to ${file}; works once, until ${new Date(r.rows[0].expires_at).toISOString()}`);
