import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { errorResponse } from "@/lib/errors";
import { requirePlatformAdmin } from "@/lib/session";
import { pruneExpiredRecords } from "@/services/activity.service";

let lastAutoPruneMs = 0;
const AUTO_PRUNE_INTERVAL_MS = 6 * 3_600_000;

export async function GET(request: Request) {
  await connection();
  try {
    await requirePlatformAdmin();
    await ensureSchema();

    if (Date.now() - lastAutoPruneMs > AUTO_PRUNE_INTERVAL_MS) {
      lastAutoPruneMs = Date.now();
      await pruneExpiredRecords(30).catch(() => {});
    }

    const url = new URL(request.url);
    const range = url.searchParams.get("range") ?? "7d";
    const intervalSql =
      range === "24h" ? "24 hours" : range === "30d" ? "30 days" : "7 days";

    const [
      countsRes,
      trafficByDayRes,
      locationsRes,
      routesRes,
      tenantsRes,
      recentTrafficRes,
      statusRes,
      devicesRes,
      storageRes,
    ] = await Promise.all([
      dbQuery<{
        tenants: string;
        users: string;
        connected_sites: string;
        requests_in_range: string;
        unique_visitors: string;
        avg_latency_ms: string;
        open_support: string;
      }>(
        `SELECT
           (SELECT COUNT(*)::text FROM tenants) AS tenants,
           (SELECT COUNT(*)::text FROM users) AS users,
           (SELECT COUNT(*)::text FROM jira_connections WHERE revoked_at IS NULL) AS connected_sites,
           (SELECT COUNT(*)::text FROM traffic_events WHERE created_at >= NOW() - $1::interval) AS requests_in_range,
           (SELECT COUNT(DISTINCT COALESCE(user_id, ip_hash))::text FROM traffic_events WHERE created_at >= NOW() - $1::interval) AS unique_visitors,
           (SELECT COALESCE(ROUND(AVG(duration_ms))::text, '0') FROM traffic_events WHERE created_at >= NOW() - $1::interval) AS avg_latency_ms,
           (SELECT COUNT(*)::text FROM support_tickets WHERE status <> 'resolved') AS open_support`,
        [intervalSql],
      ),
      dbQuery<{ bucket: string; hits: string; errors: string }>(
        `SELECT
           TO_CHAR(DATE_TRUNC($2, created_at), CASE WHEN $2 = 'hour' THEN 'MM-DD HH24:00' ELSE 'YYYY-MM-DD' END) AS bucket,
           COUNT(*)::text AS hits,
           COUNT(*) FILTER (WHERE status_code >= 400)::text AS errors
         FROM traffic_events
         WHERE created_at >= NOW() - $1::interval
         GROUP BY 1
         ORDER BY 1 ASC`,
        [intervalSql, range === "24h" ? "hour" : "day"],
      ),
      dbQuery<{ country: string; city: string; timezone: string; hits: string }>(
        `SELECT
           COALESCE(country, 'Local / Unknown') AS country,
           COALESCE(city, 'Unknown') AS city,
           COALESCE(timezone, 'Unknown') AS timezone,
           COUNT(*)::text AS hits
         FROM traffic_events
         WHERE created_at >= NOW() - $1::interval
         GROUP BY 1, 2, 3
         ORDER BY COUNT(*) DESC
         LIMIT 25`,
        [intervalSql],
      ),
      dbQuery<{ path: string; method: string; hits: string; avg_ms: string; max_ms: string }>(
        `SELECT path, method, COUNT(*)::text AS hits, ROUND(AVG(duration_ms))::text AS avg_ms, MAX(duration_ms)::text AS max_ms
         FROM traffic_events
         WHERE created_at >= NOW() - $1::interval
         GROUP BY 1, 2
         ORDER BY COUNT(*) DESC
         LIMIT 15`,
        [intervalSql],
      ),
      dbQuery<{
        id: string;
        name: string;
        slug: string;
        timezone: string;
        member_count: string;
        site_count: string;
        created_at: string;
      }>(
        `SELECT
           t.id, t.name, t.slug, t.timezone, t.created_at,
           (SELECT COUNT(*)::text FROM tenant_memberships m WHERE m.tenant_id = t.id) AS member_count,
           (SELECT COUNT(*)::text FROM jira_connections c WHERE c.tenant_id = t.id AND c.revoked_at IS NULL) AS site_count
         FROM tenants t
         ORDER BY t.created_at DESC
         LIMIT 30`,
      ),
      dbQuery<{
        id: string;
        path: string;
        method: string;
        status_code: number;
        duration_ms: number;
        country: string | null;
        city: string | null;
        timezone: string | null;
        created_at: string;
      }>(
        `SELECT id, path, method, status_code, duration_ms, country, city, timezone, created_at
         FROM traffic_events
         ORDER BY created_at DESC
         LIMIT 40`,
      ),
      dbQuery<{ bucket: string; count: string }>(
        `SELECT
           CASE
             WHEN status_code >= 500 THEN '5xx Server Error'
             WHEN status_code >= 400 THEN '4xx Client Error'
             WHEN status_code >= 300 THEN '3xx Redirect'
             ELSE '2xx Success'
           END AS bucket,
           COUNT(*)::text AS count
         FROM traffic_events
         WHERE created_at >= NOW() - $1::interval
         GROUP BY 1
         ORDER BY 1 ASC`,
        [intervalSql],
      ),
      dbQuery<{ device: string; count: string }>(
        `SELECT
           CASE
             WHEN user_agent ILIKE '%mobile%' OR user_agent ILIKE '%android%' OR user_agent ILIKE '%iphone%' THEN 'Mobile'
             WHEN user_agent ILIKE '%bot%' OR user_agent ILIKE '%crawler%' OR user_agent ILIKE '%spider%' THEN 'Bot / Crawler'
             WHEN user_agent IS NULL OR user_agent = '' THEN 'API / Unknown'
             ELSE 'Desktop Browser'
           END AS device,
           COUNT(*)::text AS count
         FROM traffic_events
         WHERE created_at >= NOW() - $1::interval
         GROUP BY 1
         ORDER BY COUNT(*) DESC`,
        [intervalSql],
      ),
      dbQuery<{ total_rows: string; oldest_record: string | null }>(
        `SELECT COUNT(*)::text AS total_rows, MIN(created_at)::text AS oldest_record FROM traffic_events`,
      ),
    ]);

    const c = countsRes.rows[0];
    const st = storageRes.rows[0];
    const totalReqs = Number(c?.requests_in_range ?? 0);
    const totalErrors = trafficByDayRes.rows.reduce((acc, r) => acc + Number(r.errors), 0);
    const errorRatePct = totalReqs > 0 ? Math.round((totalErrors / totalReqs) * 1000) / 10 : 0;
    return Response.json({
      range,
      summary: {
        tenants: Number(c?.tenants ?? 0),
        users: Number(c?.users ?? 0),
        connectedSites: Number(c?.connected_sites ?? 0),
        requestsInRange: totalReqs,
        uniqueVisitors: Number(c?.unique_visitors ?? 0),
        avgLatencyMs: Number(c?.avg_latency_ms ?? 0),
        errorRatePct,
        openSupportTickets: Number(c?.open_support ?? 0),
      },
      storage: {
        totalTrafficRows: Number(st?.total_rows ?? 0),
        oldestRecordAt: st?.oldest_record ?? null,
        retentionDays: 30,
      },
      statusBreakdown: statusRes.rows.map((r) => ({ bucket: r.bucket, count: Number(r.count) })),
      deviceBreakdown: devicesRes.rows.map((r) => ({ device: r.device, count: Number(r.count) })),
      trafficSeries: trafficByDayRes.rows.map((r) => ({
        bucket: r.bucket,
        hits: Number(r.hits),
        errors: Number(r.errors),
      })),
      locations: locationsRes.rows.map((r) => ({
        country: r.country,
        city: r.city,
        timezone: r.timezone,
        hits: Number(r.hits),
      })),
      topRoutes: routesRes.rows.map((r) => ({
        path: r.path,
        method: r.method,
        hits: Number(r.hits),
        avgMs: Number(r.avg_ms),
        maxMs: Number(r.max_ms),
      })),
      tenants: tenantsRes.rows.map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        timezone: t.timezone,
        members: Number(t.member_count),
        connectedSites: Number(t.site_count),
        createdAt: t.created_at,
      })),
      recentTraffic: recentTrafficRes.rows,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
