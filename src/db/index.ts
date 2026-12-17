import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema";

type AppDb = NodePgDatabase<typeof schema>;

/**
 * DATABASE_URL must NOT be read at module import time.
 * On serverless hosts an import-time throw kills every route with an opaque
 * 500 ("Failed to save card to collection") before any handler can explain
 * what is wrong. The pool is created lazily on first query instead, so the
 * error happens INSIDE the request and describeDbError() (src/lib/db-init.ts)
 * turns it into an actionable message.
 */
function buildPoolConfig(connectionString: string): PoolConfig {
  const isLocal = /localhost|127\.0\.0\.1|\[::1\]/.test(connectionString);
  const specifiesSsl = /sslmode=|\bssl\b/i.test(connectionString);
  // Neon / Supabase / Vercel Postgres and most hosted providers require TLS.
  if (!isLocal && !specifiesSsl) {
    return { connectionString, ssl: { rejectUnauthorized: false } };
  }
  return { connectionString };
}

const globalRef = globalThis as typeof globalThis & {
  __chazmasterPool?: Pool;
  __chazmasterDb?: AppDb;
};

let poolInstance: Pool | null = globalRef.__chazmasterPool ?? null;
let dbInstance: AppDb | null = globalRef.__chazmasterDb ?? null;

function getPool(): Pool {
  if (poolInstance) return poolInstance;
  const url = process.env.DATABASE_URL;
  if (!url || !url.trim()) {
    throw new Error(
      "DATABASE_URL is required — set it in your deployment environment (Vercel: Project → Settings → Environment Variables) and redeploy."
    );
  }
  poolInstance = new Pool(buildPoolConfig(url.trim()));
  globalRef.__chazmasterPool = poolInstance;
  return poolInstance;
}

function getDb(): AppDb {
  if (dbInstance) return dbInstance;
  dbInstance = drizzle(getPool(), { schema });
  globalRef.__chazmasterDb = dbInstance;
  return dbInstance;
}

/*
 * Lazy proxies preserve the familiar `db.select()` / `pool.query()` imports
 * while deferring connection setup (and any configuration error) until the
 * first actual database call inside a request.
 */
export const db = new Proxy({} as AppDb, {
  get(_target, prop) {
    const real = getDb() as unknown as Record<string | symbol, unknown>;
    const value = real[prop];
    return typeof value === "function"
      ? (value as (...a: unknown[]) => unknown).bind(real)
      : value;
  },
});

export const pool = new Proxy({} as Pool, {
  get(_target, prop) {
    const real = getPool() as unknown as Record<string | symbol, unknown>;
    const value = real[prop];
    return typeof value === "function"
      ? (value as (...a: unknown[]) => unknown).bind(real)
      : value;
  },
});
