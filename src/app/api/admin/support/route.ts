import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { errorResponse } from "@/lib/errors";
import { requirePlatformAdmin } from "@/lib/session";

export async function GET(request: Request) {
  await connection();
  try {
    await requirePlatformAdmin();
    await ensureSchema();

    const url = new URL(request.url);
    const statusFilter = url.searchParams.get("status");

    const ticketsRes = await dbQuery<{
      id: string;
      tenant_id: string;
      tenant_name: string | null;
      user_email: string;
      subject: string;
      category: string;
      status: string;
      context_json: Record<string, unknown>;
      created_at: string;
      updated_at: string;
    }>(
      statusFilter && ["open", "in_progress", "resolved"].includes(statusFilter)
        ? `SELECT s.id, s.tenant_id, t.name AS tenant_name, s.user_email, s.subject, s.category, s.status, s.context_json, s.created_at, s.updated_at
           FROM support_tickets s
           LEFT JOIN tenants t ON t.id = s.tenant_id
           WHERE s.status = $1
           ORDER BY s.updated_at DESC
           LIMIT 100`
        : `SELECT s.id, s.tenant_id, t.name AS tenant_name, s.user_email, s.subject, s.category, s.status, s.context_json, s.created_at, s.updated_at
           FROM support_tickets s
           LEFT JOIN tenants t ON t.id = s.tenant_id
           ORDER BY CASE WHEN s.status = 'open' THEN 0 WHEN s.status = 'in_progress' THEN 1 ELSE 2 END, s.updated_at DESC
           LIMIT 100`,
      statusFilter && ["open", "in_progress", "resolved"].includes(statusFilter) ? [statusFilter] : [],
    );

    const ids = ticketsRes.rows.map((t) => t.id);
    const messagesMap = new Map<
      string,
      Array<{ id: string; sender_type: string; sender_label: string; body: string; created_at: string }>
    >();

    if (ids.length > 0) {
      const msgRes = await dbQuery<{
        id: string;
        ticket_id: string;
        sender_type: string;
        sender_label: string;
        body: string;
        created_at: string;
      }>(
        `SELECT id, ticket_id, sender_type, sender_label, body, created_at
         FROM support_messages
         WHERE ticket_id = ANY($1::text[])
         ORDER BY created_at ASC`,
        [ids],
      );
      for (const m of msgRes.rows) {
        const list = messagesMap.get(m.ticket_id) ?? [];
        list.push(m);
        messagesMap.set(m.ticket_id, list);
      }
    }

    return Response.json({
      tickets: ticketsRes.rows.map((t) => ({
        ...t,
        messages: messagesMap.get(t.id) ?? [],
      })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
