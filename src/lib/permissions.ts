import { AppError } from "@/lib/errors";

export const CAPABILITIES = [
  "view_own_tickets",
  "view_team_tickets",
  "view_ticket_details",
  "add_issue_comments",
  "add_worklogs",
  "execute_transitions",
  "use_workflow_presets",
  "reopen_tickets",
  "run_bulk_operations",
  "view_team_metrics",
  "export_reports",
  "manage_workflow_presets",
  "manage_roles_settings",
  "manage_jira_connections",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export type RoleTemplate = {
  key: string;
  name: string;
  isDefault: boolean;
  permissions: Capability[];
};

export const STARTER_ROLE_TEMPLATES: RoleTemplate[] = [
  {
    key: "developer",
    name: "Developer",
    isDefault: true,
    permissions: [
      "view_own_tickets",
      "view_ticket_details",
      "add_issue_comments",
      "add_worklogs",
      "execute_transitions",
      "use_workflow_presets",
      "reopen_tickets",
    ],
  },
  {
    key: "qa",
    name: "Tester / QA",
    isDefault: false,
    permissions: [
      "view_own_tickets",
      "view_team_tickets",
      "view_ticket_details",
      "add_issue_comments",
      "add_worklogs",
      "execute_transitions",
      "use_workflow_presets",
      "reopen_tickets",
    ],
  },
  {
    key: "team_lead",
    name: "Team Lead",
    isDefault: false,
    permissions: [
      "view_own_tickets",
      "view_team_tickets",
      "view_ticket_details",
      "add_issue_comments",
      "add_worklogs",
      "execute_transitions",
      "use_workflow_presets",
      "reopen_tickets",
      "run_bulk_operations",
      "view_team_metrics",
      "export_reports",
    ],
  },
  {
    key: "project_admin",
    name: "Project Admin",
    isDefault: false,
    permissions: [...CAPABILITIES],
  },
];

export function hasCapability(permissions: readonly string[], capability: Capability): boolean {
  return permissions.includes(capability);
}

export function assertCapability(permissions: readonly string[], capability: Capability): void {
  if (!hasCapability(permissions, capability)) {
    throw new AppError(403, `Your workspace role does not allow "${capability.replace(/_/g, " ")}".`);
  }
}

export function sanitizeCapabilities(input: unknown): Capability[] {
  if (!Array.isArray(input)) {
    throw new AppError(400, "permissions must be an array of capability keys.");
  }
  const allowed = new Set<string>(CAPABILITIES);
  const unique = new Set<Capability>();
  for (const item of input) {
    if (typeof item !== "string" || !allowed.has(item)) {
      throw new AppError(400, `Unknown permission "${String(item)}".`);
    }
    unique.add(item as Capability);
  }
  return [...unique];
}
