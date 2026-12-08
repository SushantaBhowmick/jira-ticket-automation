import { describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret, hashPassword, verifyPassword } from "@/lib/crypto";
import { assertCapability, hasCapability, STARTER_ROLE_TEMPLATES } from "@/lib/permissions";
import { signAdminToken, verifyAdminToken, verifySetupPassword } from "@/lib/session";
import {
  assertTransitionAllowedByRules,
  detectStaleRules,
  resolveTicketActions,
  type TenantWorkflowRule,
} from "@/services/action-resolver.service";
import { JiraClient } from "@/services/jira.client";
import { executeNormalTicket } from "@/services/workflow.service";

describe("v2 security: crypto & password hashing", () => {
  it("encrypts and decrypts OAuth tokens with AES-256-GCM", () => {
    process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const secret = "atlassian-access-token-xyz-12345";
    const encrypted = encryptSecret(secret);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted)).toBe(secret);
  });

  it("rejects tampered ciphertext", () => {
    process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const encrypted = encryptSecret("secret-value");
    const tampered = `${encrypted.slice(0, -2)}AA`;
    expect(() => decryptSecret(tampered)).toThrow();
  });

  it("hashes and verifies passwords with scrypt", () => {
    const hash = hashPassword("StrongPass!2026");
    expect(verifyPassword("StrongPass!2026", hash)).toBe(true);
    expect(verifyPassword("WrongPass!2026", hash)).toBe(false);
  });
});

describe("v2 permissions & roles", () => {
  it("grants developer default capabilities and denies admin capabilities", () => {
    const dev = STARTER_ROLE_TEMPLATES.find((r) => r.key === "developer")!;
    expect(hasCapability(dev.permissions, "view_own_tickets")).toBe(true);
    expect(hasCapability(dev.permissions, "execute_transitions")).toBe(true);
    expect(hasCapability(dev.permissions, "add_worklogs")).toBe(true);
    expect(hasCapability(dev.permissions, "add_issue_comments")).toBe(true);
    expect(hasCapability(dev.permissions, "manage_roles_settings")).toBe(false);
    expect(() => assertCapability(dev.permissions, "manage_roles_settings")).toThrow(/does not allow/);
  });

  it("grants project_admin full workspace management", () => {
    const admin = STARTER_ROLE_TEMPLATES.find((r) => r.key === "project_admin")!;
    expect(hasCapability(admin.permissions, "manage_roles_settings")).toBe(true);
    expect(hasCapability(admin.permissions, "run_bulk_operations")).toBe(true);
    expect(hasCapability(admin.permissions, "view_team_tickets")).toBe(true);
  });
});

describe("v2 JiraClient bearer mode & separate issue comments", () => {
  it("uses Bearer auth header and sends ADF issue comment", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "c-101" }), { status: 201 }),
    );
    const client = new JiraClient(
      {
        authMode: "bearer",
        baseUrl: "https://api.atlassian.com/ex/jira/cloud-123",
        apiToken: "oauth-token-abc",
      },
      fetchMock as unknown as typeof fetch,
    );

    const res = await client.addIssueComment("PROJ-42", "Deployed to staging.");
    expect(res.id).toBe("c-101");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/issue/PROJ-42/comment");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer oauth-token-abc");
  });
});

describe("v2 workflow: dynamic targetStatus & separate issueComment vs worklogComment", () => {
  it("posts separate Jira issue comment distinct from worklog comment and transitions dynamically", async () => {
    let currentStatus = "To Do";
    const worklogs: Array<{ id: string; timeSpentSeconds: number; started: string; startedMs: number; comment: string }> = [];
    const addWorklog = vi.fn().mockImplementation(async (_key: string, payload: { timeSpentSeconds?: number; comment: string }) => {
      const created = {
        id: "wl-1",
        timeSpentSeconds: payload.timeSpentSeconds ?? 3600,
        started: "2026-12-08T09:00:00.000+0000",
        startedMs: Date.parse("2026-12-08T09:00:00.000Z"),
        comment: payload.comment,
      };
      worklogs.push(created);
      return created;
    });
    const addIssueComment = vi.fn().mockResolvedValue({ id: "cm-9" });
    const transitionIssue = vi.fn().mockImplementation(async () => {
      currentStatus = "In Progress";
    });

    const mockClient = {
      getIssue: vi.fn().mockImplementation(async () => ({
        key: "ACME-7",
        summary: "Dynamic transition test",
        issueType: "Task",
        status: currentStatus,
      })),
      getTransitions: vi.fn().mockResolvedValue([
        { id: "21", name: "Start Work", toStatus: "In Progress" },
      ]),
      transitionIssue,
      addWorklog,
      findWorklogsOnDate: vi.fn().mockImplementation(async () => [...worklogs]),
      addIssueComment,
    } as unknown as JiraClient;

    const { status, body } = await executeNormalTicket(
      {
        ticketKey: "ACME-7",
        targetStatus: "In Progress",
        executeWorkflow: true,
        hours: 1,
        workDate: "2026-12-08",
        worklogComment: "Worked on API integration",
        issueComment: "Ready for review on PR #12",
        dryRun: false,
      },
      mockClient,
      { timeZone: "UTC", worklogStartTime: "09:00:00" },
    );

    expect(status).toBe(200);
    expect(body.workflowExecution.finalStatus).toBe("In Progress");
    expect(transitionIssue).toHaveBeenCalledWith("ACME-7", "21");
    expect(addWorklog).toHaveBeenCalledWith(
      "ACME-7",
      expect.objectContaining({ comment: "Worked on API integration" }),
    );
    expect(addIssueComment).toHaveBeenCalledWith("ACME-7", "Ready for review on PR #12");
    expect(body.issueComment?.jiraCommentId).toBe("cm-9");
  });
});

describe("v2.1 admin SETUP_PASSWORD & signed cookie token", () => {
  it("verifies SETUP_PASSWORD and signs/validates admin cookies", () => {
    process.env.SETUP_PASSWORD = "MySuperSecretAdminPassword!";
    process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    expect(verifySetupPassword("MySuperSecretAdminPassword!")).toBe(true);
    expect(verifySetupPassword("wrong-password")).toBe(false);

    const token = signAdminToken(Date.now() + 60_000);
    expect(verifyAdminToken(token)).toBe(true);
    expect(verifyAdminToken(`${token}tampered`)).toBe(false);

    const expired = signAdminToken(Date.now() - 10_000);
    expect(verifyAdminToken(expired)).toBe(false);
  });
});

describe("v2.1 dynamic role-based action resolver", () => {
  const sampleRules: TenantWorkflowRule[] = [
    {
      id: "r1",
      key: "DEV_FLOW",
      label: "Developer Flow",
      projectKey: "ACME",
      issueTypes: ["Task"],
      allowedStartStatuses: ["To Do"],
      targetStatuses: ["To Do", "In Progress", "Code Review"],
      allowedTargetStatuses: ["In Progress", "Code Review"],
      allowedRoleKeys: ["developer"],
      requiresApproval: false,
      isStale: false,
    },
  ];

  it("intersects company role rules with live Jira transitions and blocks disallowed targets", () => {
    const dev = STARTER_ROLE_TEMPLATES.find((r) => r.key === "developer")!;
    const actions = resolveTicketActions({
      issue: {
        key: "ACME-42",
        summary: "Dynamic action test",
        issueType: "Task",
        status: "To Do",
        originalEstimate: null,
        timeSpent: null,
        remainingEstimate: null,
      },
      liveTransitions: [
        { id: "1", name: "Start", toStatus: "In Progress" },
        { id: "2", name: "Force Close", toStatus: "Done" },
      ],
      permissions: dev.permissions,
      roleKey: "developer",
      rules: sampleRules,
      liveJiraStatuses: ["To Do", "In Progress", "Done"],
    });

    expect(actions.availableTransitions.map((t) => t.toStatus)).toEqual(["In Progress"]);
    expect(actions.matchingPresets.map((p) => p.key)).toEqual(["DEV_FLOW"]);
    expect(actions.staleWarnings.length).toBe(1);
    expect(actions.staleWarnings[0]).toContain("Code Review");

    expect(() =>
      assertTransitionAllowedByRules({ actions, targetStatus: "In Progress" }),
    ).not.toThrow();
    expect(() =>
      assertTransitionAllowedByRules({ actions, targetStatus: "Done" }),
    ).toThrow(/not permitted/);
  });

  it("detects stale workflow mappings when Jira statuses are removed", () => {
    const stale = detectStaleRules(sampleRules, ["To Do", "In Progress"]);
    expect(stale).toEqual([{ ruleKey: "DEV_FLOW", missingStatuses: ["Code Review"] }]);
  });
});
