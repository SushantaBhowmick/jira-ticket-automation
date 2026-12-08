import { connection } from "next/server";
import { hasDatabaseUrl } from "@/db/pool";
import { errorResponse } from "@/lib/errors";
import { loadTenantWorkflowPresets } from "@/lib/jira-runtime";
import { getOptionalAuth } from "@/lib/session";
import { isAtlassianOAuthConfigured } from "@/services/atlassian-oauth.service";
import { WORKFLOWS } from "@/workflows/normal.workflow";

export async function GET() {
  await connection();
  try {
    const auth = hasDatabaseUrl() ? await getOptionalAuth() : null;
    const workflows = auth
      ? await loadTenantWorkflowPresets(auth.tenant.id, auth.role.key)
      : Object.values(WORKFLOWS);

    return Response.json({
      configured: hasDatabaseUrl(),
      oauthConfigured: isAtlassianOAuthConfigured(),
      timeZone: auth?.tenant.timezone ?? process.env.JIRA_TIMEZONE ?? "UTC",
      worklogStartTime: auth?.tenant.worklogStartTime ?? process.env.JIRA_WORKLOG_START_TIME ?? "09:00:00",
      workflows: workflows.map((workflow) => ({
        key: workflow.key,
        label: workflow.label,
        statuses: workflow.statuses,
      })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
