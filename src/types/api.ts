export type ExecuteTicketInput = {
  ticketKey: string;
  hours?: number;
  workDate?: string;
  worklogComment?: string;
  issueComment?: string;
  executeWorkflow: boolean;
  dryRun: boolean;
  targetStatus?: string;
  presetKey?: string;
};

export type WorkflowStepResult = {
  status: string;
  success: boolean;
  transitionId?: string;
  transitionName?: string;
};

export type WorklogResult = {
  success: boolean;
  hours?: number;
  workDate?: string;
  timeSpent?: string;
  timeSpentSeconds?: number;
  started?: string;
  jiraWorklogId?: string;
  skipped?: boolean;
  wouldCreate?: boolean;
  uncertain?: boolean;
  reason?: string;
  message?: string;
  error?: string;
};

export type IssueCommentResult = {
  success: boolean;
  skipped?: boolean;
  wouldCreate?: boolean;
  verified?: boolean;
  jiraCommentId?: string;
  message?: string;
  error?: string;
};

export type WorkflowExecutionResult = {
  success: boolean;
  completedSteps: WorkflowStepResult[];
  finalStatus?: string;
  plannedSteps?: string[];
  verifiedNextStep?: string | null;
  failedAt?: string;
  currentStatus?: string;
  availableTransitions?: string[];
  noop?: boolean;
  skipped?: boolean;
  uncertain?: boolean;
  message?: string;
  limitation?: string;
  error?: string;
};

export type ExecuteResponse = {
  success: boolean;
  dryRun: boolean;
  ticketKey: string;
  workflow: string | null;
  executionOrder: "workflow_then_worklog";
  worklogPolicy: "after_successful_workflow" | "worklog_only";
  issue: {
    summary: string;
    issueType: string;
    currentStatus: string;
  };
  worklog: WorklogResult;
  issueComment?: IssueCommentResult;
  workflowExecution: WorkflowExecutionResult;
};

export type InspectResponse = {
  ticketKey: string;
  summary: string;
  issueType: string;
  currentStatus: string;
  assignee?: string | null;
  originalEstimate: string | null;
  timeSpent: string | null;
  remainingEstimate: string | null;
  workflow: string | null;
  workflowLabel: string | null;
  statusInWorkflow: boolean;
  workflowIndex: number | null;
  workflowStatuses: string[];
  nextStatuses: string[];
  transitions: Array<{ id: string; name: string; toStatus: string }>;
  comments?: Array<{ id: string; bodyText: string; authorName: string | null; created: string }>;
  availableActions?: {
    roleKey: string;
    jiraIdentityMode: "per_user_oauth";
    canTransition: boolean;
    canLogWork: boolean;
    canComment: boolean;
    availableTransitions: Array<{ id: string; name: string; toStatus: string; requiresApproval: boolean }>;
    matchingPresets: Array<{ key: string; label: string; statuses: string[]; requiresApproval: boolean }>;
    staleWarnings: string[];
  };
  note: string;
};
