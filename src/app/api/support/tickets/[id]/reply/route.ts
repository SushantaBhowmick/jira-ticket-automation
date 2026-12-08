import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { assertSameOrigin, requireAuth } from "@/lib/session";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  try {
    assertSameOrigin(request);
    const auth = await requireAuth();
    await ensureSchema();
    const { id } = await params;

    const body = (await readJsonBody(request)) as { message?: unknown };
    const message = typeof body.message === "string" ? body.message.trim().slice(0, 3000) : "";
    if (!message) throw new AppError(400, "Reply message cannot be empty.");

    const existing = await dbQuery<{ id: string; status: string }>(
      `SELECT id, status FROM support_tickets WHERE id = $1 AND tenant_id = $2 AND user_id = $3 LIMIT 1`,
      [id, auth.tenant.id, auth.user.id],
    );
    const ticket = existing.rows[0];
    if (!ticket) {
      throw new AppError(404, "Support ticket not found.");
    }
    if (ticket.status === "resolved") {
      throw new AppError(
        400,
        "This ticket has been resolved and closed. Raise a new support ticket if you need more help.",
      );
    }

    await dbQuery(
      `INSERT INTO support_messages (id, ticket_id, sender_type, sender_label, body)
       VALUES ($1, $2, 'user', $3, $4)`,
      [`msg_${randomToken(8)}`, id, auth.user.displayName, message],
    );
    await dbQuery(`UPDATE support_tickets SET updated_at = NOW() WHERE id = $1`, [id]);

    return Response.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
