import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { assertSameOrigin, requirePlatformAdmin } from "@/lib/session";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  try {
    assertSameOrigin(request);
    await requirePlatformAdmin();
    await ensureSchema();
    const { id } = await params;

    const body = (await readJsonBody(request)) as {
      reply?: unknown;
      status?: unknown;
    };
    const reply = typeof body.reply === "string" ? body.reply.trim().slice(0, 3000) : "";
    const status =
      typeof body.status === "string" && ["open", "in_progress", "resolved"].includes(body.status)
        ? body.status
        : null;

    if (!reply && !status) {
      throw new AppError(400, "Provide a reply message or a new ticket status.");
    }

    const exists = await dbQuery<{ id: string }>(`SELECT id FROM support_tickets WHERE id = $1`, [id]);
    if (!exists.rows[0]) {
      throw new AppError(404, "Support ticket not found.");
    }

    if (reply) {
      await dbQuery(
        `INSERT INTO support_messages (id, ticket_id, sender_type, sender_label, body)
         VALUES ($1, $2, 'admin', 'Platform Admin', $3)`,
        [`msg_${randomToken(8)}`, id, reply],
      );
    }

    await dbQuery(
      `UPDATE support_tickets
       SET status = COALESCE($2, status), updated_at = NOW()
       WHERE id = $1`,
      [id, status],
    );

    return Response.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
