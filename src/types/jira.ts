export type IssueSnapshot = {
  key: string;
  summary: string;
  issueType: string;
  status: string;
  assignee?: string | null;
  updated?: string | null;
  dueDate?: string | null;
  originalEstimate: string | null;
  timeSpent: string | null;
  remainingEstimate: string | null;
};

export type AvailableTransition = {
  id: string;
  name: string;
  toStatus: string;
};

export type ExistingWorklog = {
  id: string;
  started: string;
  timeSpentSeconds: number;
  commentText: string;
  authorName?: string | null;
  authorAccountId?: string | null;
};

export type NewWorklog = {
  timeSpentSeconds: number;
  started: string;
  comment?: string;
};

export type IssueCommentRecord = {
  id: string;
  bodyText: string;
  authorName: string | null;
  created: string;
};

export type DiscoveredProject = {
  id: string;
  key: string;
  name: string;
};

export type DiscoveredBoard = {
  id: string;
  name: string;
  type: string;
};

export type DiscoveredSprint = {
  id: string;
  name: string;
  state: string;
  startDate: string | null;
  endDate: string | null;
};

export interface JiraGateway {
  getIssue(issueKey: string): Promise<IssueSnapshot>;
  getTransitions(issueKey: string): Promise<AvailableTransition[]>;
  transitionIssue(issueKey: string, transitionId: string): Promise<void>;
  findWorklogsOnDate(
    issueKey: string,
    range: { startedAfterMs: number; startedBeforeMs: number },
  ): Promise<ExistingWorklog[]>;
  addWorklog(issueKey: string, entry: NewWorklog): Promise<{ id: string }>;
  addIssueComment?(issueKey: string, comment: string): Promise<IssueCommentRecord>;
  getIssueComments?(issueKey: string): Promise<IssueCommentRecord[]>;
}
