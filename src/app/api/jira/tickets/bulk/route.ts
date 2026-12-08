import { connection } from "next/server";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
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
import { validateTicketKey } from "@/validators/ticket.validator";

const MAX_BULK_TICKETS = 25;
const CONCURRENCY = 3;

type BulkItemInput = {
  ticketKey: string;
  executeWorkflow: boolean;
  targetStatus?: string;
  presetKey?: string;
  hours?: number;
  workDate?: string;
  worklogComment?: string;
  issueComment?: string;
};

function parsePositiveHours(value: unknown): number | undefined {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : undefined;
  return num !== undefined && Number.isFinite(num) && num > 0 ? num : undefined;
}

function parseOptionalText(value: unknown, maxLen = 2000): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, maxLen) : undefined;
}

function parseOptionalDate(value: unknown, fallbackToday: boolean): string | undefined {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  return fallbackToday ? new Date().toISOString().slice(0, 10) : undefined;
}

export async function POST(request: Request) {
  await connection();
  const started = Date.now();
  try {
    assertSameOrigin(request);
    const { auth, client, runtime } = await resolveTenantJiraRuntime("run_bulk_operations");
    const body = (await readJsonBody(request)) as {
      items?: unknown;
      ticketKeys?: unknown;
      targetStatus?: unknown;
      presetKey?: unknown;
      hours?: unknown;
      workDate?: unknown;
      worklogComment?: unknown;
      issueComment?: unknown;
      dryRun?: unknown;
      confirmed?: unknown;
    };

    const dryRun = body.dryRun !== false;
    const confirmed = body.confirmed === true;

    if (!dryRun && !confirmed) {
      throw new AppError(400, "Bulk execution requires explicit confirmation after preview.");
    }

    const items: BulkItemInput[] = [];
    if (Array.isArray(body?.items) && body.items.length > 0) {
      const seen = new Set<string>();
      for (const raw of body.items) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const r = raw as Record<string, unknown>;
        const ticketKey = validateTicketKey(r.ticketKey);
        if (seen.has(ticketKey)) continue;
        seen.add(ticketKey);
        const hours = parsePositiveHours(r.hours);
        items.push({
          ticketKey,
          executeWorkflow: r.executeWorkflow !== false,
          targetStatus: parseOptionalText(r.targetStatus, 120),
          presetKey: parseOptionalText(r.presetKey, 64),
          hours,
          workDate: parseOptionalDate(r.workDate, hours !== undefined),
          worklogComment: parseOptionalText(r.worklogComment),
          issueComment: parseOptionalText(r.issueComment),
        });
      }
    } else if (Array.isArray(body?.ticketKeys) && body.ticketKeys.length > 0) {
      const keys = [...new Set(body.ticketKeys.map((k) => validateTicketKey(k)))];
      const hours = parsePositiveHours(body.hours);
      const workDate = parseOptionalDate(body.workDate, hours !== undefined);
      const targetStatus = parseOptionalText(body.targetStatus, 120);
      const presetKey = parseOptionalText(body.presetKey, 64);
      const worklogComment = parseOptionalText(body.worklogComment);
      const issueComment = parseOptionalText(body.issueComment);
      for (const ticketKey of keys) {
        items.push({
          ticketKey,
          executeWorkflow: true,
          targetStatus,
          presetKey,
          hours,
          workDate,
          worklogComment,
          issueComment,
        });
      }
    }

    if (items.length === 0) {
      throw new AppError(400, "Select at least one ticket for bulk operations.");
    }
    if (items.length > MAX_BULK_TICKETS) {
      throw new AppError(400, `Bulk operations are limited to ${MAX_BULK_TICKETS} tickets at a time.`);
    }

    if (items.some((it) => it.hours !== undefined)) {
      assertCapability(auth.permissions, "add_worklogs");
    }
    if (items.some((it) => Boolean(it.issueComment))) {
      assertCapability(auth.permissions, "add_issue_comments");
    }

    const rules = await loadTenantWorkflowRules(auth.tenant.id);

    const results: Array<{
      ticketKey: string;
      status: "eligible" | "ineligible" | "uncertain" | "succeeded" | "failed";
      currentStatus?: string;
      finalStatus?: string;
      plannedSteps?: string[];
      verifiedNextStep?: string | null;
      availableTransitions?: string[];
      worklogMessage?: string;
      commentMessage?: string;
      error?: string;
    }> = [];

    for (let i = 0; i < items.length; i += CONCURRENCY) {
      const batch = items.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async (item) => {
          try {
            const [issue, liveTransitions] = await Promise.all([
              client.getIssue(item.ticketKey),
              item.executeWorkflow ? client.getTransitions(item.ticketKey) : Promise.resolve([]),
            ]);
            const projectKey = extractProjectKey(item.ticketKey);
            const actions = resolveTicketActions({
              issue,
              liveTransitions,
              permissions: auth.permissions,
              roleKey: auth.role.key,
              rules,
            });
            if (item.executeWorkflow) {
              assertTransitionAllowedByRules({
                actions,
                targetStatus: item.targetStatus,
                presetKey: item.presetKey,
              });
            }
            const presets = rulesToWorkflowDefinitions(rules, projectKey, issue.issueType, auth.role.key);

            const res = await executeNormalTicket(
              {
                ticketKey: item.ticketKey,
                executeWorkflow: item.executeWorkflow,
                dryRun,
                ...(item.targetStatus ? { targetStatus: item.targetStatus } : {}),
                ...(item.presetKey ? { presetKey: item.presetKey } : {}),
                ...(item.hours !== undefined
                  ? {
                      hours: item.hours,
                      workDate: item.workDate,
                      ...(item.worklogComment ? { worklogComment: item.worklogComment } : {}),
                    }
                  : {}),
                ...(item.issueComment ? { issueComment: item.issueComment } : {}),
              },
              client,
              { ...runtime, presets },
            );

            const wf = res.body.workflowExecution;
            if (dryRun) {
              const eligible = wf.success && !wf.error;
              return {
                ticketKey: item.ticketKey,
                status: eligible ? ("eligible" as const) : ("ineligible" as const),
                currentStatus: res.body.issue.currentStatus,
                plannedSteps: wf.plannedSteps,
                verifiedNextStep: wf.verifiedNextStep,
                availableTransitions: wf.availableTransitions,
                worklogMessage: res.body.worklog.message,
                commentMessage: res.body.issueComment?.message,
                error: wf.error ?? res.body.worklog.error ?? res.body.issueComment?.error,
              };
            }

            if (wf.uncertain) {
              return {
                ticketKey: item.ticketKey,
                status: "uncertain" as const,
                currentStatus: res.body.issue.currentStatus,
                error: wf.error,
              };
            }

            return {
              ticketKey: item.ticketKey,
              status: res.body.success ? ("succeeded" as const) : ("failed" as const),
              currentStatus: res.body.issue.currentStatus,
              finalStatus: wf.finalStatus,
              availableTransitions: wf.availableTransitions,
              worklogMessage: res.body.worklog.message,
              commentMessage: res.body.issueComment?.message,
              error: wf.error ?? res.body.worklog.error ?? res.body.issueComment?.error,
            };
          } catch (err) {
            const appErr = err instanceof AppError ? err : null;
            return {
              ticketKey: item.ticketKey,
              status: appErr?.uncertain ? ("uncertain" as const) : dryRun ? ("ineligible" as const) : ("failed" as const),
              error: appErr?.message ?? "Ticket operation failed.",
            };
          }
        }),
      );
      results.push(...batchResults);
    }

    if (!dryRun) {
      const succeeded = results.filter((r) => r.status === "succeeded").length;
      const failed = results.length - succeeded;
      await recordActivity({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "ticket.bulk_transition",
        outcome: failed === 0 ? "success" : succeeded === 0 ? "failure" : "partial",
        metadata: { total: results.length, succeeded, failed },
      });
    }

    await recordTrafficEvent({
      request,
      path: "/api/jira/tickets/bulk",
      statusCode: 200,
      durationMs: Date.now() - started,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
    });

    return Response.json({
      dryRun,
      total: results.length,
      results,
      note: dryRun
        ? "Preview only. Available transitions can change after earlier steps."
        : "Each ticket was executed independently. No rollback is performed on partial failure.",
    });
  } catch (error) {
    return errorResponse(error);
  }
}
