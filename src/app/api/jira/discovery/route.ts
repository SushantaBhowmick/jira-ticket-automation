import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { errorResponse } from "@/lib/errors";
import { resolveTenantJiraRuntime } from "@/lib/jira-runtime";

export async function GET(request: Request) {
  await connection();
  try {
    const { auth, client, connection: conn } = await resolveTenantJiraRuntime("view_own_tickets");
    await ensureSchema();

    const url = new URL(request.url);
    const projectKey = url.searchParams.get("projectKey")?.trim() || undefined;
    const boardId = url.searchParams.get("boardId")?.trim() || undefined;

    const [projects, statuses, savedRes] = await Promise.all([
      client.listProjects().catch(() => []),
      client.listStatuses().catch(() => []),
      dbQuery<{ project_key: string; board_id: string | null; board_name: string | null }>(
        `SELECT project_key, board_id, board_name
         FROM tenant_jira_contexts
         WHERE tenant_id = $1 AND connection_id = $2
         ORDER BY is_default DESC, updated_at DESC LIMIT 1`,
        [auth.tenant.id, conn.id],
      ),
    ]);

    const selectedProject = projectKey ?? savedRes.rows[0]?.project_key ?? projects[0]?.key;
    const boards = selectedProject ? await client.listBoards(selectedProject).catch(() => []) : [];
    const selectedBoard = boardId ?? savedRes.rows[0]?.board_id ?? boards[0]?.id;
    const sprints = selectedBoard ? await client.listSprints(selectedBoard).catch(() => []) : [];

    return Response.json({
      site: conn,
      defaultContext: savedRes.rows[0]
        ? {
            projectKey: savedRes.rows[0].project_key,
            boardId: savedRes.rows[0].board_id,
            boardName: savedRes.rows[0].board_name,
          }
        : null,
      projects,
      boards,
      sprints,
      statuses,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
