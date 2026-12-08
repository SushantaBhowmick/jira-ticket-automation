import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { errorResponse } from "@/lib/errors";
import { requireAuth } from "@/lib/session";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireAuth();
    await ensureSchema();
    const url = new URL(request.url);
    const limit = Math.min(Math.max(1, Number(url.searchParams.get("limit") ?? "50") || 50), 100);

    const res = await dbQuery<{
      id: string;
      action: string;
      issue_key: string | null;
      outcome: string;
      error_summary: string | null;
      metadata: Record<string, unknown>;
      created_at: string;
      actor_name: string | null;
      actor_email: string | null;
    }>(
      `SELECT a.id, a.action, a.issue_key, a.outcome, a.error_summary, a.metadata, a.created_at,
              u.display_name AS actor_name, u.email AS actor_email
       FROM activity_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.tenant_id = $1
       ORDER BY a.created_at DESC
       LIMIT $2`,
      [auth.tenant.id, limit],
    );

    return Response.json({
      activities: res.rows,
      note: "Shows actions performed through this product. Direct changes in Jira are not listed here.",
    });
  } catch (error) {
    return errorResponse(error);
  }
}
