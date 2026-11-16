// Makes a one-time setup link for signing in the first device (or any device, when none is to hand).
// The link is written to ~/.config/siege/pair-link.txt (mode 600) and never printed: open it with
//   open -a Safari "$(cat ~/.config/siege/pair-link.txt)"
// It works once, for 30 minutes. Usage: DATABASE_URL=postgresql://... node scripts/pair-link.mjs [origin]
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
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
const dir = `${homedir()}/.config/siege`;
mkdirSync(dir, { recursive: true });
const file = `${dir}/pair-link.txt`;
writeFileSync(file, `${origin}/pair#${chars.slice(0, 4)}-${chars.slice(4)}`);
chmodSync(file, 0o600);
console.log(`setup link written to ${file}; works once, until ${new Date(r.rows[0].expires_at).toISOString()}`);
