import { connection } from "next/server";
import { errorResponse } from "@/lib/errors";
import { resolveTenantJiraRuntime } from "@/lib/jira-runtime";
import { hasCapability } from "@/lib/permissions";
import { recordTrafficEvent } from "@/services/activity.service";
import type { SprintIssue } from "@/services/jira.client";

const STALE_DAYS = 5;

export async function GET(request: Request) {
  await connection();
  const started = Date.now();
  try {
    const { auth, client } = await resolveTenantJiraRuntime("view_own_tickets");
    const url = new URL(request.url);
    const projectKey = url.searchParams.get("projectKey")?.trim() || "";
    const scope =
      url.searchParams.get("scope") === "team" && hasCapability(auth.permissions, "view_team_metrics")
        ? "team"
        : "personal";

    const projectClause = projectKey ? `project = "${projectKey}" AND ` : "";
    const jql =
      scope === "team"
        ? `${projectClause}updated >= -30d ORDER BY updated DESC`
        : `${projectClause}assignee = currentUser() AND updated >= -30d ORDER BY updated DESC`;

    const issues = await client.searchIssues(jql, 100);

    const byStatus: Record<string, number> = {};
    const byType: Record<string, number> = {};
    const byAssignee: Record<string, number> = {};
    let activeCount = 0;
    let completedCount = 0;
    const needsAttention: Array<{ key: string; summary: string; status: string; reasons: string[] }> = [];

    const nowMs = Date.now();
    for (const issue of issues) {
      byStatus[issue.status] = (byStatus[issue.status] ?? 0) + 1;
      byType[issue.issueType] = (byType[issue.issueType] ?? 0) + 1;
      if (scope === "team" && issue.assignee) {
        byAssignee[issue.assignee] = (byAssignee[issue.assignee] ?? 0) + 1;
      }

      const done = isCompletedStatus(issue.status);
      if (done) completedCount += 1;
      else activeCount += 1;

      if (!done) {
        const reasons = evaluateTicketHealth(issue, nowMs);
        if (reasons.length > 0) {
          needsAttention.push({
            key: issue.key,
            summary: issue.summary,
            status: issue.status,
            reasons,
          });
        }
      }
    }

    await recordTrafficEvent({
      request,
      path: "/api/jira/metrics",
      statusCode: 200,
      durationMs: Date.now() - started,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
    });

    return Response.json({
      scope,
      timezone: auth.tenant.timezone,
      totalIssues: issues.length,
      activeCount,
      completedCount,
      byStatus,
      byType,
      ...(scope === "team" ? { byAssignee } : {}),
      needsAttention: needsAttention.slice(0, 20),
      note:
        scope === "team"
          ? "Metrics cover up to 100 recently updated tickets visible to your Jira account. Team coverage depends on Jira project permissions."
          : "Metrics cover up to 100 of your recently updated tickets.",
    });
  } catch (error) {
    return errorResponse(error);
  }
}

function isCompletedStatus(status: string): boolean {
  return /\b(done|closed|resolved|prod|stage|live|completed)\b/i.test(status);
}

function evaluateTicketHealth(issue: SprintIssue, nowMs: number): string[] {
  const reasons: string[] = [];
  if (issue.updated) {
    const updatedMs = new Date(issue.updated).getTime();
    if (Number.isFinite(updatedMs)) {
      const days = Math.floor((nowMs - updatedMs) / 86_400_000);
      if (days >= STALE_DAYS) {
        reasons.push(`No update for ${days} days`);
      }
    }
  }
  if (issue.dueDate) {
    const dueMs = new Date(`${issue.dueDate}T23:59:59Z`).getTime();
    if (Number.isFinite(dueMs) && dueMs < nowMs) {
      reasons.push(`Past due date (${issue.dueDate})`);
    }
  }
  if (!issue.originalEstimate) {
    reasons.push("Missing original estimate");
  }
  if (/re\s*-?\s*open/i.test(issue.status)) {
    reasons.push("Currently reopened");
  }
  return reasons;
}
