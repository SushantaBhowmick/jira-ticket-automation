import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { assertSameOrigin, requireAuth } from "@/lib/session";

export async function GET() {
  await connection();
  try {
    const auth = await requireAuth();
    await ensureSchema();

    const ticketsRes = await dbQuery<{
      id: string;
      subject: string;
      category: string;
      status: string;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, subject, category, status, created_at, updated_at
       FROM support_tickets
       WHERE tenant_id = $1 AND user_id = $2
       ORDER BY updated_at DESC
       LIMIT 50`,
      [auth.tenant.id, auth.user.id],
    );

    const ticketIds = ticketsRes.rows.map((t) => t.id);
    const messagesByTicket = new Map<
      string,
      Array<{ id: string; sender_type: string; sender_label: string; body: string; created_at: string }>
    >();

    if (ticketIds.length > 0) {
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
        [ticketIds],
      );
      for (const m of msgRes.rows) {
        const list = messagesByTicket.get(m.ticket_id) ?? [];
        list.push(m);
        messagesByTicket.set(m.ticket_id, list);
      }
    }

    return Response.json({
      tickets: ticketsRes.rows.map((t) => ({
        ...t,
        messages: messagesByTicket.get(t.id) ?? [],
      })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    const auth = await requireAuth();
    await ensureSchema();

    const body = (await readJsonBody(request)) as {
      subject?: unknown;
      category?: unknown;
      message?: unknown;
    };
    const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 160) : "";
    const category =
      typeof body.category === "string" &&
      ["workflow_unsupported", "oauth_connection", "bug_report", "feature_request", "general"].includes(body.category)
        ? body.category
        : "general";
    const message = typeof body.message === "string" ? body.message.trim().slice(0, 3000) : "";

    if (!subject || !message) {
      throw new AppError(400, "Subject and message are required.");
    }

    const ticketId = `sup_${randomToken(8)}`;
    const msgId = `msg_${randomToken(8)}`;

    await dbQuery(
      `INSERT INTO support_tickets (id, tenant_id, user_id, user_email, subject, category, status, context_json)
       VALUES ($1, $2, $3, $4, $5, $6, 'open', $7::jsonb)`,
      [
        ticketId,
        auth.tenant.id,
        auth.user.id,
        auth.user.email,
        subject,
        category,
        JSON.stringify({ tenantName: auth.tenant.name, role: auth.role.name }),
      ],
    );

    await dbQuery(
      `INSERT INTO support_messages (id, ticket_id, sender_type, sender_label, body)
       VALUES ($1, $2, 'user', $3, $4)`,
      [msgId, ticketId, auth.user.displayName, message],
    );

    return Response.json({ id: ticketId, status: "open" }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
