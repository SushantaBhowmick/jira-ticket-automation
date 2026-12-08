import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { resolveTenantJiraRuntime } from "@/lib/jira-runtime";
import { assertSameOrigin } from "@/lib/session";
import { recordActivity } from "@/services/activity.service";

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    const { auth, connection: conn } = await resolveTenantJiraRuntime("manage_jira_connections");
    await ensureSchema();

    const body = (await readJsonBody(request)) as {
      projectKey?: unknown;
      boardId?: unknown;
      boardName?: unknown;
    };
    const projectKey = typeof body?.projectKey === "string" ? body.projectKey.trim().toUpperCase() : "";
    if (!projectKey) {
      throw new AppError(400, "projectKey is required.");
    }
    const boardId = typeof body?.boardId === "string" && body.boardId.trim() ? body.boardId.trim() : null;
    const boardName = typeof body?.boardName === "string" && body.boardName.trim() ? body.boardName.trim() : null;

    await dbQuery(
      `UPDATE tenant_jira_contexts SET is_default = FALSE WHERE tenant_id = $1 AND connection_id = $2`,
      [auth.tenant.id, conn.id],
    );

    await dbQuery(
      `INSERT INTO tenant_jira_contexts (id, tenant_id, connection_id, project_key, board_id, board_name, is_default, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, NOW())
       ON CONFLICT (tenant_id, connection_id, project_key)
       DO UPDATE SET board_id = EXCLUDED.board_id, board_name = EXCLUDED.board_name, is_default = TRUE, updated_at = NOW()`,
      [`ctx_${randomToken(8)}`, auth.tenant.id, conn.id, projectKey, boardId, boardName],
    );

    await recordActivity({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "jira.context_saved",
      outcome: "success",
      metadata: { projectKey, boardId, boardName },
    });

    return Response.json({ success: true, projectKey, boardId, boardName });
  } catch (error) {
    return errorResponse(error);
  }
}
