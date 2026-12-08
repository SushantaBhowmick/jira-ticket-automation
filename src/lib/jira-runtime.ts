import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { AppError } from "@/lib/errors";
import type { Capability } from "@/lib/permissions";
import { requireAuth, type AuthContext } from "@/lib/session";
import { getActiveJiraBearerConfig } from "@/services/atlassian-oauth.service";
import { JiraClient } from "@/services/jira.client";
import type { TenantWorkflowRule } from "@/services/action-resolver.service";
import type { WorkflowDefinition } from "@/workflows/normal.workflow";

export type ResolvedJiraRuntime = {
  auth: AuthContext;
  client: JiraClient;
  connection: {
    id: string;
    cloudId: string;
    siteName: string;
    siteUrl: string;
  };
  runtime: {
    timeZone: string;
    worklogStartTime: string;
  };
};

export async function resolveTenantJiraRuntime(
  capability?: Capability,
): Promise<ResolvedJiraRuntime> {
  const auth = await requireAuth(capability);
  const active = await getActiveJiraBearerConfig(auth.tenant.id, auth.user.id);
  if (!active) {
    throw new AppError(
      400,
      "No Jira Cloud site is connected yet. Connect Jira from your workspace settings first.",
    );
  }

  const timeoutRaw = Number(process.env.JIRA_HTTP_TIMEOUT_MS ?? "20000");
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 1000 ? timeoutRaw : 20_000;

  const client = new JiraClient({
    baseUrl: active.apiBaseUrl,
    email: auth.user.email,
    apiToken: active.accessToken,
    authMode: "bearer",
    timeZone: auth.tenant.timezone,
    worklogStartTime: auth.tenant.worklogStartTime,
    timeoutMs,
  });

  return {
    auth,
    client,
    connection: {
      id: active.connectionId,
      cloudId: active.cloudId,
      siteName: active.siteName,
      siteUrl: active.siteUrl,
    },
    runtime: {
      timeZone: auth.tenant.timezone,
      worklogStartTime: auth.tenant.worklogStartTime,
    },
  };
}

export async function loadTenantWorkflowRules(tenantId: string): Promise<TenantWorkflowRule[]> {
  await ensureSchema();
  const res = await dbQuery<{
    id: string;
    key: string;
    label: string;
    project_key: string | null;
    issue_types: string[];
    allowed_start_statuses: string[];
    target_statuses: string[];
    allowed_target_statuses: string[];
    allowed_role_keys: string[];
    requires_approval: boolean;
    is_stale: boolean;
  }>(
    `SELECT id, key, label, project_key, issue_types, allowed_start_statuses, target_statuses,
            allowed_target_statuses, allowed_role_keys, requires_approval, is_stale
     FROM workflow_presets
     WHERE tenant_id = $1
     ORDER BY key ASC`,
    [tenantId],
  );

  return res.rows.map((row) => ({
    id: row.id,
    key: row.key,
    label: row.label,
    projectKey: row.project_key ?? null,
    issueTypes: Array.isArray(row.issue_types) ? row.issue_types : [],
    allowedStartStatuses: Array.isArray(row.allowed_start_statuses) ? row.allowed_start_statuses : [],
    targetStatuses: Array.isArray(row.target_statuses) ? row.target_statuses : [],
    allowedTargetStatuses: Array.isArray(row.allowed_target_statuses) ? row.allowed_target_statuses : [],
    allowedRoleKeys: Array.isArray(row.allowed_role_keys) ? row.allowed_role_keys : [],
    requiresApproval: Boolean(row.requires_approval),
    isStale: Boolean(row.is_stale),
  }));
}

export async function loadTenantWorkflowPresets(
  tenantId: string,
  roleKey?: string,
): Promise<WorkflowDefinition[]> {
  const rules = await loadTenantWorkflowRules(tenantId);
  return rules
    .filter((row) => {
      if (row.isStale) return false;
      if (!roleKey) return true;
      return row.allowedRoleKeys.length === 0 || row.allowedRoleKeys.includes(roleKey);
    })
    .map((row) => ({
      key: row.key as WorkflowDefinition["key"],
      label: row.label,
      statuses: row.targetStatuses,
    }))
    .filter((w) => w.statuses.length > 0);
}
