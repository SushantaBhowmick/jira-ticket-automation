import { connection } from "next/server";
import { errorResponse } from "@/lib/errors";
import { loadTenantWorkflowRules, resolveTenantJiraRuntime } from "@/lib/jira-runtime";
import {
  extractProjectKey,
  resolveTicketActions,
  rulesToWorkflowDefinitions,
} from "@/services/action-resolver.service";
import { recordTrafficEvent } from "@/services/activity.service";
import { inspectIssue } from "@/services/workflow.service";
import { validateTicketKey } from "@/validators/ticket.validator";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ ticketKey: string }> },
) {
  await connection();
  const started = Date.now();
  try {
    const { auth, client } = await resolveTenantJiraRuntime("view_ticket_details");
    const { ticketKey: rawKey } = await params;
    const ticketKey = validateTicketKey(decodeURIComponent(rawKey));
    const [rules, issue, liveTransitions] = await Promise.all([
      loadTenantWorkflowRules(auth.tenant.id),
      client.getIssue(ticketKey),
      client.getTransitions(ticketKey),
    ]);

    const projectKey = extractProjectKey(ticketKey);
    const presets = rulesToWorkflowDefinitions(rules, projectKey, issue.issueType, auth.role.key);
    const result = await inspectIssue(ticketKey, client, presets);
    const availableActions = resolveTicketActions({
      issue,
      liveTransitions,
      permissions: auth.permissions,
      roleKey: auth.role.key,
      rules,
    });

    await recordTrafficEvent({
      request,
      path: "/api/jira/tickets/[ticketKey]/inspect",
      statusCode: 200,
      durationMs: Date.now() - started,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
    });
    return Response.json({
      ...result,
      availableActions,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
