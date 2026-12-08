import { dbQuery, hasDatabaseUrl } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { hashIp, randomToken } from "@/lib/crypto";

export async function recordActivity(entry: {
  tenantId: string;
  actorUserId?: string | null;
  action: string;
  issueKey?: string | null;
  outcome: "success" | "failure" | "partial";
  errorSummary?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  if (!hasDatabaseUrl()) return;
  try {
    await ensureSchema();
    await dbQuery(
      `INSERT INTO activity_logs (id, tenant_id, actor_user_id, action, issue_key, outcome, error_summary, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        `act_${randomToken(10)}`,
        entry.tenantId,
        entry.actorUserId ?? null,
        entry.action,
        entry.issueKey ?? null,
        entry.outcome,
        entry.errorSummary ? entry.errorSummary.slice(0, 500) : null,
        JSON.stringify(entry.metadata ?? {}),
      ],
    );
  } catch (err) {
    console.error("Failed to record activity log:", err instanceof Error ? err.message : "unknown");
  }
}

export async function recordTrafficEvent(entry: {
  request: Request;
  path: string;
  statusCode: number;
  durationMs: number;
  tenantId?: string | null;
  userId?: string | null;
  clientTimezone?: string | null;
}): Promise<void> {
  if (!hasDatabaseUrl()) return;
  try {
    await ensureSchema();
    const h = entry.request.headers;
    const country = h.get("x-vercel-ip-country") ?? h.get("cf-ipcountry") ?? h.get("x-country") ?? null;
    const region = h.get("x-vercel-ip-country-region") ?? h.get("x-region") ?? null;
    const city = h.get("x-vercel-ip-city") ?? h.get("x-city") ?? null;
    const timezone =
      entry.clientTimezone ??
      h.get("x-vercel-ip-timezone") ??
      h.get("x-client-timezone") ??
      null;
    const rawIp =
      h.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      h.get("x-real-ip")?.trim() ??
      "unknown";
    const userAgent = (h.get("user-agent") ?? "").slice(0, 240);

    await dbQuery(
      `INSERT INTO traffic_events
         (id, tenant_id, user_id, path, method, status_code, duration_ms, country, region, city, timezone, user_agent, ip_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        `trf_${randomToken(10)}`,
        entry.tenantId ?? null,
        entry.userId ?? null,
        entry.path.slice(0, 200),
        entry.request.method,
        entry.statusCode,
        Math.max(0, Math.round(entry.durationMs)),
        country ? country.slice(0, 64) : null,
        region ? region.slice(0, 64) : null,
        city ? decodeSafe(city).slice(0, 120) : null,
        timezone ? timezone.slice(0, 64) : null,
        userAgent || null,
        rawIp !== "unknown" ? hashIp(rawIp) : null,
      ],
    );
  } catch (err) {
    console.error("Failed to record traffic event:", err instanceof Error ? err.message : "unknown");
  }
}

export async function pruneExpiredRecords(retentionDays = 30): Promise<{
  deletedTraffic: number;
  deletedSessions: number;
  deletedOauthStates: number;
}> {
  if (!hasDatabaseUrl()) {
    return { deletedTraffic: 0, deletedSessions: 0, deletedOauthStates: 0 };
  }
  await ensureSchema();
  const days = Math.max(1, Math.min(365, Math.floor(retentionDays)));
  const interval = `${days} days`;

  const [traffic, sessions, oauth] = await Promise.all([
    dbQuery(`DELETE FROM traffic_events WHERE created_at < NOW() - $1::interval`, [interval]),
    dbQuery(`DELETE FROM sessions WHERE expires_at < NOW()`),
    dbQuery(`DELETE FROM oauth_states WHERE expires_at < NOW()`),
  ]);

  return {
    deletedTraffic: traffic.rowCount ?? 0,
    deletedSessions: sessions.rowCount ?? 0,
    deletedOauthStates: oauth.rowCount ?? 0,
  };
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
