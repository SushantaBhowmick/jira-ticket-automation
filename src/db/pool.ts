import { Pool, type QueryResult, type QueryResultRow } from "pg";
import { AppError } from "@/lib/errors";

const globalForPg = globalThis as unknown as { __flowdeskPool?: Pool };

export function hasDatabaseUrl(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPool(): Pool {
  if (globalForPg.__flowdeskPool) return globalForPg.__flowdeskPool;

  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new AppError(503, "DATABASE_URL is not configured on the server.");
  }

  const requiresSsl =
    connectionString.includes("sslmode=require") ||
    connectionString.includes("aivencloud.com") ||
    process.env.NODE_ENV === "production";

  let normalizedUrl = connectionString;
  if (requiresSsl) {
    try {
      const parsed = new URL(connectionString);
      parsed.searchParams.delete("sslmode");
      normalizedUrl = parsed.toString();
    } catch {
      // Keep original connection string if non-standard
    }
  }

  const pool = new Pool({
    connectionString: normalizedUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(requiresSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  pool.on("error", (err) => {
    console.error("PostgreSQL pool error:", err.message);
  });

  globalForPg.__flowdeskPool = pool;
  return pool;
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params);
}
