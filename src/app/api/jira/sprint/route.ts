import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { errorResponse } from "@/lib/errors";
import { resolveTenantJiraRuntime } from "@/lib/jira-runtime";
import { hasCapability } from "@/lib/permissions";
import { recordTrafficEvent } from "@/services/activity.service";
import type { SprintIssue } from "@/services/jira.client";

function sumLoggedSeconds(issues: SprintIssue[]): number {
  return issues.reduce((acc, issue) => acc + (issue.timeSpentSeconds ?? 0), 0);
}

export async function GET(request: Request) {
  await connection();
  const started = Date.now();
  let tenantId: string | null = null;
  let userId: string | null = null;
  try {
    const { auth, client, connection: conn } = await resolveTenantJiraRuntime("view_own_tickets");
    tenantId = auth.tenant.id;
    userId = auth.user.id;

    const url = new URL(request.url);
    let projectKey = url.searchParams.get("projectKey")?.trim() || "";
    const boardIdParam = url.searchParams.get("boardId")?.trim() || "";
    const sprintIdParam = url.searchParams.get("sprintId")?.trim() || "";
    const scope = url.searchParams.get("scope") === "team" ? "team" : "mine";

    const onlyCurrentUser =
      scope === "team" && hasCapability(auth.permissions, "view_team_tickets") ? false : true;

    if (!projectKey && !boardIdParam) {
      await ensureSchema();
      const saved = await dbQuery<{ project_key: string; board_id: string | null }>(
        `SELECT project_key, board_id FROM tenant_jira_contexts
         WHERE tenant_id = $1 AND connection_id = $2
         ORDER BY is_default DESC, updated_at DESC LIMIT 1`,
        [auth.tenant.id, conn.id],
      );
      if (saved.rows[0]) {
        projectKey = saved.rows[0].project_key;
      } else {
        const projects = await client.listProjects();
        projectKey = projects[0]?.key ?? "";
      }
    }

    // Best-effort list of sprints for the project so user can switch sprints
    let availableSprints: Array<{ id: string; name: string; state: string }> = [];
    if (projectKey) {
      try {
        const boards = await client.listBoards(projectKey);
        if (boards[0]) {
          availableSprints = await client.listSprints(boards[0].id);
        }
      } catch {
        // Board/sprint discovery is best-effort
      }
    }

    if (sprintIdParam) {
      const issues = await client.getSprintIssuesById(sprintIdParam, {
        onlyCurrentUser,
        excludeDeployed: false,
      });
      const matchedSprint = availableSprints.find((s) => s.id === sprintIdParam);
      await recordTrafficEvent({
        request,
        path: "/api/jira/sprint",
        statusCode: 200,
        durationMs: Date.now() - started,
        tenantId,
        userId,
      });
      return Response.json({
        projectKey,
        boardName: boardIdParam ? `Board ${boardIdParam}` : conn.siteName,
        sprintId: sprintIdParam,
        sprintName: matchedSprint?.name ?? `Sprint ${sprintIdParam}`,
        startDate: null,
        endDate: null,
        totalLoggedSeconds: sumLoggedSeconds(issues),
        availableSprints,
        issues,
      });
    }

    if (!projectKey) {
      return Response.json({
        projectKey: "",
        boardName: conn.siteName,
        sprintId: null,
        sprintName: "No accessible projects",
        startDate: null,
        endDate: null,
        totalLoggedSeconds: 0,
        availableSprints: [],
        issues: [],
      });
    }

    try {
      const sprint = await client.getActiveSprint(projectKey);
      const issues = !onlyCurrentUser
        ? await client.getSprintIssuesById(sprint.sprintId, {
            onlyCurrentUser: false,
            excludeDeployed: false,
          })
        : sprint.issues;

      await recordTrafficEvent({
        request,
        path: "/api/jira/sprint",
        statusCode: 200,
        durationMs: Date.now() - started,
        tenantId,
        userId,
      });
      return Response.json({
        ...sprint,
        totalLoggedSeconds: sumLoggedSeconds(issues),
        availableSprints,
        issues,
      });
    } catch {
      // Fallback strictly to open/active sprint tickets via JQL (never silently dump backlog/old sprints)
      const safeProject = projectKey.replace(/[^A-Za-z0-9_-]/g, "");
      const openSprintJql = onlyCurrentUser
        ? `project = "${safeProject}" AND sprint in openSprints() AND assignee = currentUser() ORDER BY updated DESC`
        : `project = "${safeProject}" AND sprint in openSprints() ORDER BY updated DESC`;

      try {
        const allOpenIssues = await client.searchIssues(openSprintJql, 100);
        const discoveredMap = new Map<string, { id: string; name: string; state: string }>();
        for (const item of allOpenIssues) {
          if (item.activeSprintId && item.activeSprintName) {
            discoveredMap.set(item.activeSprintId, {
              id: item.activeSprintId,
              name: item.activeSprintName,
              state: "active",
            });
          }
        }
        const discoveredSprints = [...discoveredMap.values()].sort(
          (a, b) => Number(b.id) - Number(a.id),
        );
        const mergedSprints = availableSprints.length > 0 ? availableSprints : discoveredSprints;
        const selectedSprint = sprintIdParam
          ? discoveredSprints.find((s) => s.id === sprintIdParam)
          : discoveredSprints[0];
        const issues = selectedSprint
          ? allOpenIssues.filter((item) => item.activeSprintId === selectedSprint.id)
          : allOpenIssues;

        await recordTrafficEvent({
          request,
          path: "/api/jira/sprint",
          statusCode: 200,
          durationMs: Date.now() - started,
          tenantId,
          userId,
        });
        return Response.json({
          projectKey,
          boardName: conn.siteName,
          sprintId: selectedSprint?.id ?? "open-sprints",
          sprintName: selectedSprint?.name ?? `${projectKey} · Active sprint`,
          startDate: null,
          endDate: null,
          totalLoggedSeconds: sumLoggedSeconds(issues),
          availableSprints: mergedSprints,
          issues,
        });
      } catch {
        // Pure Kanban project without sprints — show only unresolved/in-flight tickets clearly labeled
        const kanbanJql = onlyCurrentUser
          ? `project = "${safeProject}" AND resolution = Unresolved AND assignee = currentUser() ORDER BY updated DESC`
          : `project = "${safeProject}" AND resolution = Unresolved ORDER BY updated DESC`;
        const issues = await client.searchIssues(kanbanJql, 50);
        return Response.json({
          projectKey,
          boardName: conn.siteName,
          sprintId: null,
          sprintName: `${projectKey} · Open board issues (no sprints)`,
          startDate: null,
          endDate: null,
          totalLoggedSeconds: sumLoggedSeconds(issues),
          availableSprints,
          issues,
        });
      }
    }
  } catch (error) {
    return errorResponse(error);
  }
}
