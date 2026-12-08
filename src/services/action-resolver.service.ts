import { AppError } from "@/lib/errors";
import { hasCapability } from "@/lib/permissions";
import type { AvailableTransition, IssueSnapshot } from "@/types/jira";
import { canonicalStatus, type WorkflowDefinition } from "@/workflows/normal.workflow";

export type TenantWorkflowRule = {
  id: string;
  key: string;
  label: string;
  projectKey: string | null;
  issueTypes: string[];
  allowedStartStatuses: string[];
  targetStatuses: string[];
  allowedTargetStatuses: string[];
  allowedRoleKeys: string[];
  requiresApproval: boolean;
  isStale: boolean;
};

export type ResolvedTicketActions = {
  ticketKey: string;
  projectKey: string;
  issueType: string;
  currentStatus: string;
  jiraIdentityMode: "per_user_oauth";
  roleKey: string;
  canTransition: boolean;
  canLogWork: boolean;
  canComment: boolean;
  canReopen: boolean;
  canBulkOperate: boolean;
  availableTransitions: Array<{
    id: string;
    name: string;
    toStatus: string;
    requiresApproval: boolean;
  }>;
  matchingPresets: Array<{
    key: string;
    label: string;
    statuses: string[];
    requiresApproval: boolean;
  }>;
  staleWarnings: string[];
};

export function extractProjectKey(ticketKey: string): string {
  const dash = ticketKey.indexOf("-");
  return dash > 0 ? ticketKey.slice(0, dash).toUpperCase() : ticketKey.toUpperCase();
}

export function ruleMatchesIssue(
  rule: TenantWorkflowRule,
  projectKey: string,
  issueType: string,
  roleKey: string,
): boolean {
  if (rule.isStale) return false;
  if (rule.projectKey && rule.projectKey.toUpperCase() !== projectKey.toUpperCase()) {
    return false;
  }
  if (
    rule.issueTypes.length > 0 &&
    !rule.issueTypes.some((t) => t.toLowerCase() === issueType.toLowerCase())
  ) {
    return false;
  }
  if (rule.allowedRoleKeys.length > 0 && !rule.allowedRoleKeys.includes(roleKey)) {
    return false;
  }
  return true;
}

export function detectStaleRules(
  rules: TenantWorkflowRule[],
  liveJiraStatusNames: string[],
): Array<{ ruleKey: string; missingStatuses: string[] }> {
  if (liveJiraStatusNames.length === 0) return [];
  const liveSet = new Set(liveJiraStatusNames.map((s) => canonicalStatus(s).toLowerCase()));
  const stale: Array<{ ruleKey: string; missingStatuses: string[] }> = [];

  for (const rule of rules) {
    const referenced = new Set([
      ...rule.allowedStartStatuses,
      ...rule.targetStatuses,
      ...rule.allowedTargetStatuses,
    ]);
    const missing = [...referenced].filter((st) => !liveSet.has(canonicalStatus(st).toLowerCase()));
    if (missing.length > 0) {
      stale.push({ ruleKey: rule.key, missingStatuses: missing });
    }
  }
  return stale;
}

export function resolveTicketActions(params: {
  issue: IssueSnapshot;
  liveTransitions: AvailableTransition[];
  permissions: string[];
  roleKey: string;
  rules: TenantWorkflowRule[];
  liveJiraStatuses?: string[];
}): ResolvedTicketActions {
  const { issue, liveTransitions, permissions, roleKey, rules, liveJiraStatuses } = params;
  const projectKey = extractProjectKey(issue.key);
  const canTransition = hasCapability(permissions, "execute_transitions");
  const canUsePresets = hasCapability(permissions, "use_workflow_presets");
  const canLogWork = hasCapability(permissions, "add_worklogs");
  const canComment = hasCapability(permissions, "add_issue_comments");
  const canReopen = hasCapability(permissions, "reopen_tickets");
  const canBulkOperate = hasCapability(permissions, "run_bulk_operations");

  const applicableRules = rules.filter((r) => ruleMatchesIssue(r, projectKey, issue.issueType, roleKey));

  // If project/issue-type rules define explicit allowedTargetStatuses, restrict transitions to that union.
  const explicitTargetRestrictions = applicableRules.flatMap((r) => r.allowedTargetStatuses);
  const restrictedTargetSet =
    explicitTargetRestrictions.length > 0
      ? new Set(explicitTargetRestrictions.map((s) => canonicalStatus(s).toLowerCase()))
      : null;

  const approvalTargetSet = new Set(
    applicableRules
      .filter((r) => r.requiresApproval)
      .flatMap((r) => [...r.targetStatuses, ...r.allowedTargetStatuses])
      .map((s) => canonicalStatus(s).toLowerCase()),
  );

  const availableTransitions = canTransition
    ? liveTransitions
        .filter((t) => {
          const targetLower = canonicalStatus(t.toStatus).toLowerCase();
          if (!canReopen && targetLower.includes("reopen")) return false;
          if (restrictedTargetSet && !restrictedTargetSet.has(targetLower)) return false;
          return true;
        })
        .map((t) => ({
          id: t.id,
          name: t.name,
          toStatus: t.toStatus,
          requiresApproval: approvalTargetSet.has(canonicalStatus(t.toStatus).toLowerCase()),
        }))
    : [];

  const currentCanonical = canonicalStatus(issue.status).toLowerCase();
  const matchingPresets =
    canTransition && canUsePresets
      ? applicableRules
          .filter((r) => {
            if (r.targetStatuses.length === 0) return false;
            if (r.key.toUpperCase() === "REOPEN" && !canReopen) return false;
            if (r.allowedStartStatuses.length === 0) return true;
            return (
              r.allowedStartStatuses.some((s) => canonicalStatus(s).toLowerCase() === currentCanonical) ||
              r.targetStatuses.some((s) => canonicalStatus(s).toLowerCase() === currentCanonical)
            );
          })
          .map((r) => ({
            key: r.key,
            label: r.label,
            statuses: r.targetStatuses,
            requiresApproval: r.requiresApproval,
          }))
      : [];

  const staleEntries = liveJiraStatuses ? detectStaleRules(applicableRules, liveJiraStatuses) : [];
  const staleWarnings = staleEntries.map(
    (entry) =>
      `Preset "${entry.ruleKey}" references Jira statuses no longer found: ${entry.missingStatuses.join(", ")}. Admin review recommended.`,
  );

  return {
    ticketKey: issue.key,
    projectKey,
    issueType: issue.issueType,
    currentStatus: issue.status,
    jiraIdentityMode: "per_user_oauth",
    roleKey,
    canTransition,
    canLogWork,
    canComment,
    canReopen,
    canBulkOperate,
    availableTransitions,
    matchingPresets,
    staleWarnings,
  };
}

export function rulesToWorkflowDefinitions(
  rules: TenantWorkflowRule[],
  projectKey: string,
  issueType: string,
  roleKey: string,
): WorkflowDefinition[] {
  return rules
    .filter((r) => ruleMatchesIssue(r, projectKey, issueType, roleKey) && r.targetStatuses.length > 0)
    .map((r) => ({
      key: r.key as WorkflowDefinition["key"],
      label: r.label,
      statuses: r.targetStatuses,
    }));
}

export function assertTransitionAllowedByRules(params: {
  actions: ResolvedTicketActions;
  targetStatus?: string;
  presetKey?: string;
}): void {
  const { actions, targetStatus, presetKey } = params;
  if (!actions.canTransition) {
    throw new AppError(403, "Your workspace role does not allow executing ticket transitions.");
  }
  if (targetStatus) {
    const normalized = canonicalStatus(targetStatus).toLowerCase();
    const allowed = actions.availableTransitions.some(
      (t) => canonicalStatus(t.toStatus).toLowerCase() === normalized,
    );
    const inMatchingPreset = actions.matchingPresets.some((p) =>
      p.statuses.some((s) => canonicalStatus(s).toLowerCase() === normalized),
    );
    if (!allowed && !inMatchingPreset && actions.availableTransitions.length > 0) {
      throw new AppError(
        403,
        `Transition to "${targetStatus}" is not permitted for your role or current Jira workflow state.`,
      );
    }
  }
  if (presetKey && actions.matchingPresets.length > 0) {
    const exists = actions.matchingPresets.some(
      (p) => p.key.toUpperCase() === presetKey.toUpperCase(),
    );
    if (!exists) {
      throw new AppError(
        403,
        `Workflow preset "${presetKey}" is not enabled for your role on ${actions.projectKey} (${actions.issueType}).`,
      );
    }
  }
}
