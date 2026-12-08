import { connection } from "next/server";
import { errorResponse, readJsonBody } from "@/lib/errors";
import { loadTenantWorkflowRules, resolveTenantJiraRuntime } from "@/lib/jira-runtime";
import { assertCapability } from "@/lib/permissions";
import { assertSameOrigin } from "@/lib/session";
import {
  assertTransitionAllowedByRules,
  extractProjectKey,
  resolveTicketActions,
  rulesToWorkflowDefinitions,
} from "@/services/action-resolver.service";
import { recordActivity, recordTrafficEvent } from "@/services/activity.service";
import { executeNormalTicket } from "@/services/workflow.service";
import { validateExecuteRequest } from "@/validators/ticket.validator";

export async function POST(request: Request) {
  await connection();
  const started = Date.now();
  try {
    assertSameOrigin(request);
    const input = validateExecuteRequest(await readJsonBody(request), {
      allowDynamicTargetStatus: true,
    });
    const { auth, client, runtime } = await resolveTenantJiraRuntime();

    if (input.executeWorkflow) {
      assertCapability(auth.permissions, "execute_transitions");
    }
    if (input.hours !== undefined) {
      assertCapability(auth.permissions, "add_worklogs");
    }
    if (input.issueComment) {
      assertCapability(auth.permissions, "add_issue_comments");
    }

    const [rules, issue, liveTransitions] = await Promise.all([
      loadTenantWorkflowRules(auth.tenant.id),
      client.getIssue(input.ticketKey),
      input.executeWorkflow ? client.getTransitions(input.ticketKey) : Promise.resolve([]),
    ]);

    const projectKey = extractProjectKey(input.ticketKey);
    const actions = resolveTicketActions({
      issue,
      liveTransitions,
      permissions: auth.permissions,
      roleKey: auth.role.key,
      rules,
    });

    if (input.executeWorkflow) {
      assertTransitionAllowedByRules({
        actions,
        targetStatus: input.targetStatus,
        presetKey: input.presetKey,
      });
    }

    const presets = rulesToWorkflowDefinitions(rules, projectKey, issue.issueType, auth.role.key);
    const result = await executeNormalTicket(input, client, {
      ...runtime,
      presets,
    });

    if (!input.dryRun) {
      await recordActivity({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: input.executeWorkflow ? "ticket.transition" : "ticket.update",
        issueKey: input.ticketKey,
        outcome: result.body.success ? "success" : "failure",
        errorSummary:
          result.body.workflowExecution.error ??
          result.body.worklog.error ??
          result.body.issueComment?.error ??
          null,
        metadata: {
          stepsCompleted: result.body.workflowExecution.completedSteps.length,
          loggedHours: input.hours ?? null,
          issueCommentCreated: Boolean(result.body.issueComment?.jiraCommentId),
        },
      });
    }

    await recordTrafficEvent({
      request,
      path: "/api/jira/tickets/normal/execute",
      statusCode: result.status,
      durationMs: Date.now() - started,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
    });

    return Response.json(result.body, { status: result.status });
  } catch (error) {
    return errorResponse(error);
  }
}
