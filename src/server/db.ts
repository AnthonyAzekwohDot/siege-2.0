// Siege's database: Postgres on Neon, reached only from the server.
//
// `db` speaks the small slice of the supabase-js query builder Siege's code was written against
// (from / select / insert / update / upsert / delete, eq / gte / in / not-is-null, order, limit,
// single / maybeSingle, exact counts), backed by parameterised SQL. So the data functions moved
// from the browser to the server unchanged, and the browser no longer holds a database key.
import { AsyncLocalStorage } from "node:async_hooks";
import pg from "pg";
import { attachDatabasePool } from "@vercel/functions";

// Timestamps come back as ISO strings, as PostgREST gave them; counts as numbers.
pg.types.setTypeParser(1184, (v) => new Date(v).toISOString());
pg.types.setTypeParser(1114, (v) => new Date(`${v}Z`).toISOString());
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

const g = globalThis as unknown as { __siegePool?: pg.Pool };

export function pool(): pg.Pool {
  if (!g.__siegePool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const p = new pg.Pool({ connectionString: url, max: 4, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
    p.on("error", () => {
      // An idle connection closed by the server; the pool replaces it on next use.
    });
    attachDatabasePool(p);
    g.__siegePool = p;
  }
  return g.__siegePool;
}

// Inside transaction(), every query of the call runs on that transaction's connection.
const current = new AsyncLocalStorage<pg.PoolClient>();
const runner = (): Pick<pg.Pool, "query"> => current.getStore() ?? pool();

/** A raw parameterised query, on the current transaction's connection when there is one. */
export const query = <R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []) => runner().query<R>(text, params);

/**
 * Runs one data function as one transaction, holding Siege's single writer lock: two saves arriving at
 * once (two quick taps, two devices) are taken in turn, so neither erases the other's change to the same
 * row, and a function that writes twice (a walk and its exertion) commits both or neither. Siege has one
 * user, so one lock costs nothing.
 */
/** `scope`: take a lock of its own instead of the writers' lock (the two-key form, a separate lock space),
 *  for work that must neither wait behind Siege's writes nor hold them up. */
export async function transaction<T>(fn: () => Promise<T>, scope?: string): Promise<T> {
  if (current.getStore()) return fn(); // already inside one
  const client = await pool().connect();
  try {
    await client.query("begin");
    if (scope === undefined) await client.query("select pg_advisory_xact_lock(7342019)");
    else await client.query("select pg_advisory_xact_lock(7342020, hashtext($1))", [scope]);
    const out = await current.run(client, fn);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export interface DbError {
  message: string;
  code?: string;
  details?: string;
  hint?: string;
}

export interface DbResult<T> {
  data: T | null;
  error: DbError | null;
  count: number | null;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (s: string) => {
  const t = s.trim();
  if (!IDENT.test(t)) throw new Error(`Invalid identifier: ${t}`);
  return `"${t}"`;
};

// jsonb columns take objects and arrays as JSON text; pg would otherwise send a JS array as a Postgres array.
const value = (v: unknown) => (v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v);

type Filter = { col: string; op: "=" | ">=" | "in" | "not null"; val?: unknown };
type Row = Record<string, unknown>;

// Rows are untyped, as supabase-js gives them without generated types; callers cast.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
class Query<T = any> implements PromiseLike<DbResult<T>> {
  private action: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private cols = "*";
  private head = false;
  private counting = false;
  private returning = false;
  private filters: Filter[] = [];
  private orders: { col: string; asc: boolean }[] = [];
  private max?: number;
  private rows?: Row | Row[];
  private conflict?: string;
  private mode: "many" | "single" | "maybe" = "many";

  constructor(private table: string) {}

  select(cols = "*", opts?: { count?: "exact"; head?: boolean }) {
    this.cols = cols;
    if (this.action === "select") {
      this.counting = opts?.count === "exact";
      this.head = Boolean(opts?.head);
    } else this.returning = true;
    return this;
  }
  insert(rows: object | object[]) {
    this.action = "insert";
    this.rows = rows as Row | Row[];
    return this;
  }
  update(row: object) {
    this.action = "update";
    this.rows = row as Row;
    return this;
  }
  upsert(rows: object | object[], opts?: { onConflict?: string }) {
    this.action = "upsert";
    this.rows = rows as Row | Row[];
    this.conflict = opts?.onConflict;
    return this;
  }
  delete() {
    this.action = "delete";
    return this;
  }
  eq(col: string, val: unknown) {
    this.filters.push({ col, op: "=", val });
    return this;
  }
  gte(col: string, val: unknown) {
    this.filters.push({ col, op: ">=", val });
    return this;
  }
  in(col: string, vals: unknown[]) {
    this.filters.push({ col, op: "in", val: vals });
    return this;
  }
  not(col: string, op: string, val: unknown) {
    if (op !== "is" || val !== null) throw new Error(`Unsupported filter: not ${op} ${String(val)}`);
    this.filters.push({ col, op: "not null" });
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push({ col, asc: opts?.ascending !== false });
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }

  then<A = DbResult<T>, B = never>(ok?: ((v: DbResult<T>) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return this.run().then(ok, fail);
  }

  private where(params: unknown[]): string {
    if (!this.filters.length) return "";
    const parts = this.filters.map((f) => {
      const c = ident(f.col);
      if (f.op === "not null") return `${c} is not null`;
      params.push(f.op === "in" ? f.val : value(f.val));
      return f.op === "in" ? `${c} = any($${params.length})` : `${c} ${f.op} $${params.length}`;
    });
    return ` where ${parts.join(" and ")}`;
  }

  private columns(): string {
    return this.cols.trim() === "*" ? "*" : this.cols.split(",").map(ident).join(", ");
  }

  private build(): { text: string; params: unknown[] } {
    const t = ident(this.table);
    const params: unknown[] = [];
    if (this.action === "select") {
      if (this.head) return { text: `select count(*)::int as count from ${t}${this.where(params)}`, params };
      let text = `select ${this.columns()}${this.counting ? ", count(*) over ()::int as __count" : ""} from ${t}${this.where(params)}`;
      if (this.orders.length) text += ` order by ${this.orders.map((o) => `${ident(o.col)} ${o.asc ? "asc" : "desc"}`).join(", ")}`;
      if (this.max !== undefined) text += ` limit ${Math.max(0, Math.floor(this.max))}`;
      return { text, params };
    }
    const ret = this.returning ? ` returning ${this.columns()}` : "";
    if (this.action === "delete") return { text: `delete from ${t}${this.where(params)}${ret}`, params };
    if (this.action === "update") {
      const row = Object.entries(this.rows as Row).filter(([, v]) => v !== undefined);
      if (!row.length) throw new Error("Nothing to update");
      const set = row.map(([k, v]) => {
        params.push(value(v));
        return `${ident(k)} = $${params.length}`;
      });
      return { text: `update ${t} set ${set.join(", ")}${this.where(params)}${ret}`, params };
    }
    // insert / upsert: one or many rows; a key a row leaves out takes its default.
    const rows = (Array.isArray(this.rows) ? this.rows : [this.rows as Row]).map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)));
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    if (!keys.length) throw new Error("Nothing to insert");
    const values = rows.map(
      (r) =>
        `(${keys
          .map((k) => {
            if (!(k in r)) return "default";
            params.push(value(r[k]));
            return `$${params.length}`;
          })
          .join(", ")})`,
    );
    let text = `insert into ${t} (${keys.map(ident).join(", ")}) values ${values.join(", ")}`;
    if (this.action === "upsert") {
      const target = (this.conflict ?? "id").split(",").map(ident);
      const update = keys.filter((k) => !target.includes(`"${k}"`));
      text += ` on conflict (${target.join(", ")}) ${update.length ? `do update set ${update.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(", ")}` : "do nothing"}`;
    }
    return { text: text + ret, params };
  }

  private async run(): Promise<DbResult<T>> {
    try {
      const { text, params } = this.build();
      const r = await runner().query(text, params);
      if (this.head) return { data: null, error: null, count: Number(r.rows[0]?.count ?? 0) };
      let count: number | null = null;
      let rows = r.rows as Row[];
      if (this.counting) {
        count = rows.length ? Number(rows[0].__count) : 0;
        rows = rows.map(({ __count, ...rest }) => (void __count, rest));
      }
      const returnsRows = this.action === "select" || this.returning;
      if (!returnsRows) return { data: null, error: null, count };
      if (this.mode === "many") return { data: rows as unknown as T, error: null, count };
      if (rows.length === 1) return { data: rows[0] as unknown as T, error: null, count };
      if (rows.length === 0 && this.mode === "maybe") return { data: null, error: null, count };
      // PostgREST's answer when one row was asked for and there were none, or several.
      return { data: null, error: { code: "PGRST116", message: `JSON object requested, ${rows.length ? "multiple" : "no"} rows returned` }, count };
    } catch (e) {
      const err = e as { message?: string; code?: string; detail?: string; hint?: string };
      return { data: null, error: { message: err.message ?? String(e), code: err.code, details: err.detail, hint: err.hint }, count: null };
    }
  }
}

export const db = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: <T = any>(table: string) => new Query<T>(table),
};
