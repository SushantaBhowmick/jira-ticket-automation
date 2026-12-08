"use client";

import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  BarChart3,
  Check,
  Clock,
  Copy,
  Download,
  KanbanSquare,
  Layers,
  LifeBuoy,
  Link2,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Unlink,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BulkDialog } from "@/components/bulk-dialog";
import { TicketConsole } from "@/components/ticket-console";
import { ToastStack, useToasts } from "@/components/toast-stack";
import { cn } from "@/lib/utils";
import type { ActiveSprintSnapshot, SprintIssue } from "@/services/jira.client";

type DashboardTab = "sprint" | "move" | "metrics" | "workspace" | "support";

type SprintPayload = ActiveSprintSnapshot & {
  totalLoggedSeconds?: number;
  availableSprints?: Array<{ id: string; name: string; state: string }>;
};

type MePayload = {
  authenticated: boolean;
  oauthConfigured?: boolean;
  user?: { id: string; email: string; displayName: string; isPlatformAdmin: boolean };
  tenant?: { id: string; slug: string; name: string; timezone: string; worklogStartTime: string };
  role?: { id: string; key: string; name: string };
  permissions?: string[];
  jiraConnections?: Array<{
    id: string;
    cloudId: string;
    siteName: string;
    siteUrl: string;
    isActive: boolean;
  }>;
  activeConnection?: {
    id: string;
    cloudId: string;
    siteName: string;
    siteUrl: string;
  } | null;
};

type DiscoveryPayload = {
  projects: Array<{ id: string; key: string; name: string }>;
  boards: Array<{ id: string; name: string; type: string }>;
  sprints: Array<{ id: string; name: string; state: string }>;
  statuses: Array<{ id: string; name: string; category: string }>;
  defaultContext: { projectKey: string; boardId: string | null; boardName: string | null } | null;
};

type MetricsPayload = {
  scope: "personal" | "team";
  timezone: string;
  totalIssues: number;
  activeCount: number;
  completedCount: number;
  byStatus: Record<string, number>;
  byType: Record<string, number>;
  byAssignee?: Record<string, number>;
  needsAttention: Array<{ key: string; summary: string; status: string; reasons: string[] }>;
  note: string;
};

type BulkResultItem = {
  ticketKey: string;
  status: "eligible" | "ineligible" | "uncertain" | "succeeded" | "failed";
  currentStatus?: string;
  finalStatus?: string;
  plannedSteps?: string[];
  verifiedNextStep?: string | null;
  error?: string;
};

type SupportTicketItem = {
  id: string;
  subject: string;
  category: string;
  status: string;
  created_at: string;
  updated_at: string;
  messages: Array<{
    id: string;
    sender_type: string;
    sender_label: string;
    body: string;
    created_at: string;
  }>;
};

type SettingsPayload = {
  capabilities: string[];
  roles: Array<{ id: string; key: string; name: string; permissions: string[]; disabled: boolean }>;
  presets: Array<{
    id: string;
    key: string;
    label: string;
    project_key: string | null;
    issue_types: string[];
    target_statuses: string[];
    allowed_role_keys: string[];
    requires_approval: boolean;
    is_stale: boolean;
  }>;
};

let cachedMe: MePayload | null = null;

export function DashboardView({
  section = "sprint",
  initialTicketKey,
}: {
  section?: DashboardTab;
  initialTicketKey?: string;
}) {
  const router = useRouter();
  const { toasts, notify, dismiss } = useToasts();
  const [me, setMe] = useState<MePayload | null>(() => cachedMe);
  const [ready, setReady] = useState(() => Boolean(cachedMe?.authenticated));
  const tab: DashboardTab = section;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Sprint state
  const [discovery, setDiscovery] = useState<DiscoveryPayload | null>(null);
  const [projectKey, setProjectKey] = useState("");
  const [sprintId, setSprintId] = useState("");
  const [scope, setScope] = useState<"mine" | "team">("mine");
  const [hideLogged, setHideLogged] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [sprint, setSprint] = useState<SprintPayload | null>(null);
  const [sprintError, setSprintError] = useState<string | null>(null);
  const [sprintLoading, setSprintLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [focusTicket, setFocusTicket] = useState<{ key: string; nonce: number } | null>(
    initialTicketKey ? { key: initialTicketKey, nonce: 1 } : null,
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Bulk modal state
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);

  // Metrics, Settings & Activity
  const [metrics, setMetrics] = useState<MetricsPayload | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [activities, setActivities] = useState<
    Array<{
      id: string;
      action: string;
      issue_key: string | null;
      outcome: string;
      error_summary: string | null;
      created_at: string;
      actor_name: string | null;
    }>
  >([]);
  const [settingsData, setSettingsData] = useState<SettingsPayload | null>(null);

  // Rule creation form
  const [ruleKey, setRuleKey] = useState("");
  const [ruleLabel, setRuleLabel] = useState("");
  const [ruleProject, setRuleProject] = useState("");
  const [ruleIssueTypes, setRuleIssueTypes] = useState("");
  const [ruleStatuses, setRuleStatuses] = useState("");
  const [ruleSaving, setRuleSaving] = useState(false);

  // Support state
  const [supportTickets, setSupportTickets] = useState<SupportTicketItem[]>([]);
  const [activeSupportId, setActiveSupportId] = useState<string | null>(null);
  const [showNewSupportForm, setShowNewSupportForm] = useState(false);
  const [supportRefreshing, setSupportRefreshing] = useState(false);
  const [supportSubject, setSupportSubject] = useState("");
  const [supportCategory, setSupportCategory] = useState("workflow_unsupported");
  const [supportMessage, setSupportMessage] = useState("");
  const [supportBusy, setSupportBusy] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const loadMe = useCallback(async () => {
    const res = await fetch("/api/auth/me");
    const data = (await res.json()) as MePayload;
    if (!data.authenticated) {
      cachedMe = null;
      router.replace("/");
      return null;
    }
    cachedMe = data;
    setMe(data);
    setReady(true);
    return data;
  }, [router]);

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    void fetch("/api/telemetry/pageview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/dashboard", timezone: tz }),
    }).catch(() => {});

    const params = new URLSearchParams(window.location.search);
    if (params.get("connected")) {
      notify("Jira Cloud site connected.", "ok");
      window.history.replaceState({}, "", "/dashboard");
    } else if (params.get("oauthError")) {
      notify(`Jira connection failed: ${params.get("oauthError")}`, "bad");
      window.history.replaceState({}, "", "/dashboard");
    }

    void loadMe();
  }, [loadMe, notify]);

  const fetchSprint = useCallback(
    async (proj?: string, nextScope?: "mine" | "team", nextSprintId?: string) => {
      setSprintLoading(true);
      setSprintError(null);
      setStatusFilter("all");
      try {
        const params = new URLSearchParams();
        if (proj) params.set("projectKey", proj);
        if ((nextScope ?? scope) === "team") params.set("scope", "team");
        if (nextSprintId) params.set("sprintId", nextSprintId);
        const res = await fetch(`/api/jira/sprint?${params.toString()}`);
        const payload = (await res.json()) as SprintPayload & { error?: string };
        if (!res.ok) {
          const msg = payload.error ?? "Could not load sprint issues.";
          setSprintError(msg);
          notify(msg, "bad");
          return;
        }
        setSprint(payload);
        if (payload.projectKey && !proj) setProjectKey(payload.projectKey);
      } catch {
        setSprintError("Could not reach the server.");
      } finally {
        setSprintLoading(false);
      }
    },
    [notify, scope],
  );

  const loadSettings = useCallback(async () => {
    const [setRes, actRes] = await Promise.all([
      fetch("/api/workspace/settings"),
      fetch("/api/workspace/activity"),
    ]);
    if (setRes.ok) setSettingsData((await setRes.json()) as SettingsPayload);
    if (actRes.ok) {
      const d = (await actRes.json()) as { activities?: typeof activities };
      setActivities(d.activities ?? []);
    }
  }, []);

  const loadSupport = useCallback(async () => {
    setSupportRefreshing(true);
    try {
      const res = await fetch("/api/support/tickets");
      if (res.ok) {
        const d = (await res.json()) as { tickets?: SupportTicketItem[] };
        const list = d.tickets ?? [];
        setSupportTickets(list);
        setActiveSupportId((curr) =>
          curr && list.some((t) => t.id === curr) ? curr : (list[0]?.id ?? null),
        );
      }
    } finally {
      setSupportRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!me?.activeConnection || tab !== "sprint") return;
    fetch("/api/jira/discovery")
      .then((r) => r.json())
      .then((d: DiscoveryPayload) => {
        setDiscovery(d);
        const initialProject = d.defaultContext?.projectKey ?? d.projects?.[0]?.key ?? "";
        setProjectKey(initialProject);
        void fetchSprint(initialProject, "mine");
      })
      .catch(() => {
        void fetchSprint();
      });
  }, [me?.activeConnection?.id, tab, fetchSprint]);

  useEffect(() => {
    if (tab === "metrics" && me?.activeConnection) {
      setMetricsLoading(true);
      const qs = new URLSearchParams();
      if (projectKey) qs.set("projectKey", projectKey);
      if (scope === "team") qs.set("scope", "team");
      fetch(`/api/jira/metrics?${qs.toString()}`)
        .then((r) => r.json())
        .then((d: MetricsPayload) => setMetrics(d))
        .catch(() => {})
        .finally(() => setMetricsLoading(false));
    }
    if (tab === "workspace" && me?.authenticated) {
      void loadSettings();
    }
    if (tab === "support" && me?.authenticated) {
      void loadSupport();
    }
  }, [tab, me?.authenticated, me?.activeConnection, projectKey, scope, loadSettings, loadSupport]);

  // Actionable vs completed/deployed split so active sprint focuses on tickets you can move
  const completedCount = useMemo(
    () => (sprint?.issues ?? []).filter((issue) => !isActionableIssue(issue)).length,
    [sprint],
  );

  // Dynamic-only status chips derived strictly from returned sprint issues
  const statusCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const issue of sprint?.issues ?? []) {
      if (!showCompleted && !isActionableIssue(issue)) continue;
      if (hideLogged && (issue.timeSpentSeconds ?? 0) > 0) continue;
      counts.set(issue.status, (counts.get(issue.status) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [sprint, hideLogged, showCompleted]);

  const visibleIssues = useMemo(() => {
    const issues = sprint?.issues ?? [];
    const needle = query.trim().toLowerCase();
    return issues.filter((issue) => {
      if (!showCompleted && !isActionableIssue(issue)) return false;
      if (hideLogged && (issue.timeSpentSeconds ?? 0) > 0) return false;
      if (statusFilter !== "all" && issue.status !== statusFilter) return false;
      if (!needle) return true;
      return `${issue.key} ${issue.summary} ${issue.status} ${issue.issueType}`.toLowerCase().includes(needle);
    });
  }, [sprint, query, statusFilter, hideLogged, showCompleted]);

  const selectedIssues = useMemo(
    () => (sprint?.issues ?? []).filter((issue) => selectedKeys.includes(issue.key)),
    [sprint, selectedKeys],
  );

  const totalLoggedLabel = useMemo(() => {
    const secs = sprint?.totalLoggedSeconds ?? 0;
    if (secs <= 0) return "0h logged";
    const hrs = Math.round((secs / 3600) * 10) / 10;
    return `${hrs}h logged`;
  }, [sprint]);

  function useTicket(key: string) {
    setMobileMenuOpen(false);
    router.push(`/dashboard/move?ticket=${encodeURIComponent(key)}`);
  }

  async function copyKey(key: string) {
    await navigator.clipboard.writeText(key);
    setCopiedKey(key);
    notify(`Copied ${key}.`, "ok");
    window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1600);
  }

  async function signOut() {
    cachedMe = null;
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/");
  }

  async function switchSite(connectionId: string) {
    const res = await fetch("/api/auth/atlassian/sites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId }),
    });
    if (res.ok) {
      notify("Switched active Jira Cloud site.", "ok");
      await loadMe();
    }
  }

  async function disconnectSite(connectionId: string) {
    const res = await fetch("/api/auth/atlassian/disconnect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId }),
    });
    if (res.ok) {
      notify("Disconnected Jira site.", "ok");
      setSprint(null);
      await loadMe();
    }
  }

  async function saveWorkflowRule(e: React.FormEvent) {
    e.preventDefault();
    const statuses = ruleStatuses
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!ruleKey.trim() || !ruleLabel.trim() || statuses.length === 0) {
      notify("Enter rule key, label, and comma-separated statuses.", "bad");
      return;
    }
    setRuleSaving(true);
    try {
      const res = await fetch("/api/workspace/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "preset",
          key: ruleKey.trim(),
          label: ruleLabel.trim(),
          projectKey: ruleProject.trim() || null,
          issueTypes: ruleIssueTypes
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          statuses,
        }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        notify(payload.error ?? "Could not save workflow rule.", "bad");
        return;
      }
      notify("Workflow rule saved.", "ok");
      setRuleKey("");
      setRuleLabel("");
      setRuleProject("");
      setRuleIssueTypes("");
      setRuleStatuses("");
      await loadSettings();
    } finally {
      setRuleSaving(false);
    }
  }

  async function createSupportTicket(e: React.FormEvent) {
    e.preventDefault();
    if (!supportSubject.trim() || !supportMessage.trim()) return;
    setSupportBusy(true);
    try {
      const res = await fetch("/api/support/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: supportSubject.trim(),
          category: supportCategory,
          message: supportMessage.trim(),
        }),
      });
      const data = (await res.json()) as { id?: string; error?: string };
      if (!res.ok) {
        notify(data.error ?? "Could not raise support ticket.", "bad");
        return;
      }
      notify("Support ticket submitted. Our admin team will respond here.", "ok");
      setSupportSubject("");
      setSupportMessage("");
      setShowNewSupportForm(false);
      await loadSupport();
      if (data.id) setActiveSupportId(data.id);
    } finally {
      setSupportBusy(false);
    }
  }

  async function replySupportTicket(ticketId: string) {
    const msg = chatInput.trim();
    if (!msg) return;

    // Optimistic instant message bubble for smooth chat UX
    setChatInput("");
    setSupportTickets((prev) =>
      prev.map((t) =>
        t.id === ticketId
          ? {
              ...t,
              updated_at: new Date().toISOString(),
              messages: [
                ...t.messages,
                {
                  id: `opt_${Date.now()}`,
                  sender_type: "user",
                  sender_label: me?.user?.displayName ?? "You",
                  body: msg,
                  created_at: new Date().toISOString(),
                },
              ],
            }
          : t,
      ),
    );
    window.setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: "smooth" }), 20);

    setSupportBusy(true);
    try {
      const res = await fetch(`/api/support/tickets/${ticketId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg }),
      });
      if (!res.ok) {
        const payload = (await res.json()) as { error?: string };
        notify(payload.error ?? "Could not send message.", "bad");
        await loadSupport();
      }
    } finally {
      setSupportBusy(false);
    }
  }

  function exportMetricsCsv() {
    if (!metrics) return;
    const rows = [
      ["Category", "Name", "Count"],
      ...Object.entries(metrics.byStatus).map(([k, v]) => ["Status", k, String(v)]),
      ...Object.entries(metrics.byType).map(([k, v]) => ["Issue Type", k, String(v)]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `flowdesk-metrics-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notify("Exported metrics CSV.", "ok");
  }

  if (!ready || !me?.user || !me?.tenant) {
    return (
      <main className="flex min-h-screen flex-1 items-center justify-center bg-[#d7e3df] px-4">
        <p className="text-sm text-[#3d534f]">Opening FlowDesk…</p>
      </main>
    );
  }

  const perms = me.permissions ?? [];
  const canBulk = perms.includes("run_bulk_operations");
  const canTeam = perms.includes("view_team_tickets");
  const canExport = perms.includes("export_reports");
  const canManagePresets = perms.includes("manage_workflow_presets");

  const navItems: Array<{ id: DashboardTab; href: string; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: "sprint", href: "/dashboard", label: "Active Sprint", icon: <KanbanSquare className="size-4" />, badge: tab === "sprint" ? visibleIssues.length : undefined },
    { id: "move", href: "/dashboard/move", label: "Move Ticket", icon: <ArrowRightLeft className="size-4" /> },
    { id: "metrics", href: "/dashboard/metrics", label: "Metrics & Health", icon: <BarChart3 className="size-4" /> },
    { id: "workspace", href: "/dashboard/settings", label: "Settings & Rules", icon: <Settings className="size-4" /> },
    { id: "support", href: "/dashboard/support", label: "Help & Support", icon: <LifeBuoy className="size-4" /> },
  ];

  const activeSupportTicket = supportTickets.find((t) => t.id === activeSupportId) ?? null;

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div>
        <div className="px-2 py-2">
          <p className="font-mono text-[11px] font-semibold tracking-[0.18em] text-[#0f5f5a] uppercase">
            FlowDesk
          </p>
          <p className="mt-0.5 truncate text-base font-semibold text-[#1c1915]">{me.tenant.name}</p>
          <span className="mt-1 inline-flex rounded-full bg-[#e7f3f1] px-2.5 py-0.5 text-[11px] font-medium text-[#0f5f5a]">
            {me.role?.name}
          </span>
        </div>

        <nav className="mt-5 space-y-1" aria-label="Workspace navigation">
          {navItems.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              onClick={() => setMobileMenuOpen(false)}
              className={cn(
                "flex w-full items-center justify-between rounded-2xl px-3.5 py-2.5 text-sm font-medium transition",
                tab === item.id
                  ? "bg-[#0f5f5a] text-white shadow-sm"
                  : "text-[#3d534f] hover:bg-white/80",
              )}
            >
              <span className="flex items-center gap-2.5">
                {item.icon}
                {item.label}
              </span>
              {item.badge !== undefined ? (
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs",
                    tab === item.id ? "bg-white/20 text-white" : "bg-[#e7f3f1] text-[#0f5f5a]",
                  )}
                >
                  {item.badge}
                </span>
              ) : null}
            </Link>
          ))}
        </nav>
      </div>

      <div className="mt-6 rounded-2xl border border-[#e4d9c8] bg-white/90 p-3">
        <div className="flex items-center gap-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#0f5f5a] text-xs font-semibold text-white">
            {initials(me.user.displayName)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-[#1c1915]">{me.user.displayName}</p>
            <p className="truncate text-[11px] text-[#5c5348]">{me.user.email}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={signOut}
          className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#e4d9c8] bg-[#fffdf8] py-1.5 text-xs font-medium text-[#5c5348] hover:bg-[#f7f1e6]"
        >
          <LogOut className="size-3.5" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <>
      <div className="flex min-h-screen bg-[linear-gradient(180deg,#c9ddd8_0%,#dfe8e2_38%,#efe8dc_100%)]">
        {/* Desktop Sidebar */}
        <aside className="hidden w-64 shrink-0 border-r border-white/60 bg-[#f6f4ee]/80 backdrop-blur lg:block">
          <div className="sticky top-0 h-screen">{sidebarContent}</div>
        </aside>

        {/* Mobile Slide-Over Drawer */}
        {mobileMenuOpen ? (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <div className="fixed inset-0 bg-black/35" onClick={() => setMobileMenuOpen(false)} />
            <div className="relative z-10 flex w-72 max-w-[82vw] flex-col bg-[#f6f4ee] shadow-2xl">
              <div className="flex items-center justify-end p-3">
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-full p-1.5 text-[#3d534f] hover:bg-white"
                  aria-label="Close navigation menu"
                >
                  <X className="size-5" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">{sidebarContent}</div>
            </div>
          </div>
        ) : null}

        {/* Main Content */}
        <main className="flex min-w-0 flex-1 flex-col">
          {/* Top Bar */}
          <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-white/60 bg-[#eef3ef]/85 px-4 py-3 backdrop-blur sm:px-6">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="inline-flex size-9 items-center justify-center rounded-xl border border-[#d9cdb8] bg-white text-[#1c1915] lg:hidden"
                aria-label="Open menu"
              >
                <Menu className="size-4" />
              </button>
              <div>
                <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
                  {navItems.find((n) => n.id === tab)?.label}
                </h1>
                <p className="text-xs text-[#5c5348]">
                  {me.activeConnection
                    ? `${me.activeConnection.siteName} · ${me.tenant.timezone}`
                    : "Connect Jira Cloud to get started"}
                </p>
              </div>
            </div>

            {me.activeConnection ? (
              <div className="hidden items-center gap-2 sm:flex">
                <span className="inline-flex items-center rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-[#3d534f] ring-1 ring-[#e4d9c8]">
                  Jira OAuth · {me.role?.name}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-[#0f5f5a] ring-1 ring-[#cfe3df]">
                  <Clock className="size-3.5" />
                  {totalLoggedLabel}
                </span>
              </div>
            ) : null}
          </header>

          <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6">
            {!me.activeConnection ? (
              <section className="rounded-3xl border border-white/70 bg-[#fffdf8] p-6 shadow-sm">
                <h2 className="text-lg font-semibold">Connect Jira Cloud</h2>
                <p className="mt-2 max-w-2xl text-sm text-[#5c5348]">
                  Authorize with Atlassian OAuth 2.0. FlowDesk discovers your Jira Cloud sites, projects, active sprints, and live transitions automatically.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <a
                    href="/api/auth/atlassian/start"
                    className="inline-flex h-11 items-center gap-2 rounded-full bg-[#0f5f5a] px-6 text-sm font-medium text-white hover:bg-[#0c4c48]"
                  >
                    <Link2 className="size-4" />
                    Connect Jira with Atlassian
                  </a>
                  {!me.oauthConfigured ? (
                    <span className="text-xs text-[#9a3412]">
                      Server admin: set ATLASSIAN_CLIENT_ID, ATLASSIAN_CLIENT_SECRET, and ATLASSIAN_REDIRECT_URI.
                    </span>
                  ) : null}
                </div>
              </section>
            ) : null}

            {/* ACTIVE SPRINT TAB */}
            <section className={tab === "sprint" ? "space-y-4" : "hidden"}>
              <div className="rounded-3xl border border-white/70 bg-[#fffdf8]/95 p-5 shadow-[0_10px_30px_rgba(28,25,21,0.06)]">
                <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                  <div>
                    <h2 className="text-lg font-semibold">{sprint?.sprintName ?? "Active sprint"}</h2>
                    <p className="mt-0.5 text-xs text-[#5c5348]">
                      {sprint
                        ? `${sprint.boardName}${sprint.startDate ? ` · ${sprint.startDate} to ${sprint.endDate ?? ""}` : ""} · ${totalLoggedLabel}`
                        : "Select a project to view active sprint tickets."}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {discovery && discovery.projects.length > 0 ? (
                      <select
                        value={projectKey}
                        onChange={(e) => {
                          setProjectKey(e.target.value);
                          setSprintId("");
                          void fetchSprint(e.target.value, scope, "");
                        }}
                        className="h-9 rounded-full border border-[#d9cdb8] bg-white px-3 text-xs font-medium"
                      >
                        {discovery.projects.map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.key} · {p.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {sprint?.availableSprints && sprint.availableSprints.length > 0 ? (
                      <select
                        value={sprintId}
                        onChange={(e) => {
                          setSprintId(e.target.value);
                          void fetchSprint(projectKey, scope, e.target.value);
                        }}
                        className="h-9 rounded-full border border-[#d9cdb8] bg-white px-3 text-xs font-medium"
                      >
                        <option value="">Active sprint (auto)</option>
                        {sprint.availableSprints.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.state})
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {canTeam ? (
                      <select
                        value={scope}
                        onChange={(e) => {
                          const next = e.target.value === "team" ? "team" : "mine";
                          setScope(next);
                          void fetchSprint(projectKey, next, sprintId);
                        }}
                        className="h-9 rounded-full border border-[#d9cdb8] bg-white px-3 text-xs font-medium"
                      >
                        <option value="mine">My tickets</option>
                        <option value="team">Team tickets</option>
                      </select>
                    ) : null}
                    <button
                      type="button"
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-[#d9cdb8] bg-white px-3.5 text-xs font-medium hover:bg-[#f7f1e6]"
                      onClick={() => fetchSprint(projectKey, scope, sprintId)}
                      disabled={sprintLoading || !me.activeConnection}
                    >
                      <RefreshCw className={cn("size-3.5", sprintLoading && "animate-spin")} />
                      Refresh
                    </button>
                  </div>
                </div>

                <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-1 flex-wrap items-center gap-2">
                    <label className="relative block w-full sm:max-w-xs">
                      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[#8a7d6b]" />
                      <input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search key, summary, or status"
                        className="h-10 w-full rounded-xl border border-[#e4d9c8] bg-white pr-3 pl-9 text-sm outline-none focus:border-[#0f5f5a]"
                      />
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#e4d9c8] bg-white px-3 py-1.5 text-xs text-[#5c5348]">
                      <input
                        type="checkbox"
                        checked={hideLogged}
                        onChange={(e) => setHideLogged(e.target.checked)}
                        className="accent-[#0f5f5a]"
                      />
                      Hide already-logged
                    </label>
                    {completedCount > 0 ? (
                      <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#e4d9c8] bg-white px-3 py-1.5 text-xs text-[#5c5348]">
                        <input
                          type="checkbox"
                          checked={showCompleted}
                          onChange={(e) => {
                            setShowCompleted(e.target.checked);
                            setStatusFilter("all");
                          }}
                          className="accent-[#0f5f5a]"
                        />
                        Show deployed / done ({completedCount})
                      </label>
                    ) : null}
                    {canBulk && visibleIssues.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          const selectable = visibleIssues.slice(0, 25).map((i) => i.key);
                          const allSelected =
                            selectable.length > 0 && selectable.every((k) => selectedKeys.includes(k));
                          setSelectedKeys(allSelected ? [] : selectable);
                        }}
                        className="rounded-full border border-[#0f5f5a] bg-white px-3 py-1.5 text-xs font-medium text-[#0f5f5a] hover:bg-[#f3faf8]"
                      >
                        {visibleIssues.slice(0, 25).every((i) => selectedKeys.includes(i.key))
                          ? "Deselect all"
                          : `Select all (${Math.min(visibleIssues.length, 25)})`}
                      </button>
                    ) : null}
                  </div>

                  {/* Dynamic-only status chips */}
                  <div className="flex flex-wrap gap-1.5">
                    <FilterChip
                      active={statusFilter === "all"}
                      onClick={() => setStatusFilter("all")}
                      label={`All ${visibleIssues.length}`}
                    />
                    {statusCounts.map(([status, count]) => (
                      <FilterChip
                        key={status}
                        active={statusFilter === status}
                        onClick={() => setStatusFilter(status)}
                        label={`${status} ${count}`}
                      />
                    ))}
                  </div>
                </div>

                {canBulk && selectedKeys.length > 0 ? (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[#cfe3df] bg-[#f3faf8] px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Layers className="size-4 text-[#0f5f5a]" />
                      <span className="text-sm font-semibold text-[#123d3a]">
                        {selectedKeys.length} ticket{selectedKeys.length === 1 ? "" : "s"} selected
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setBulkModalOpen(true)}
                        className="h-9 rounded-full bg-[#0f5f5a] px-4 text-xs font-medium text-white hover:bg-[#0c4c48]"
                      >
                        Bulk Move, Log & Comment ({selectedKeys.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedKeys([])}
                        className="rounded-full border border-[#d9cdb8] bg-white px-3 py-1.5 text-xs text-[#5c5348]"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                ) : null}

                {sprintLoading ? (
                  <p className="mt-4 flex items-center gap-3 rounded-xl bg-[#0f5f5a] px-4 py-3 text-sm font-medium text-white" role="status">
                    <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                    Loading active sprint tickets…
                  </p>
                ) : null}
                {sprintError ? (
                  <p className="mt-4 rounded-lg bg-[#fff1e8] px-3 py-2 text-sm text-[#9a3412]" role="alert">
                    {sprintError}
                  </p>
                ) : null}
              </div>

              {visibleIssues.length === 0 && !sprintLoading ? (
                <p className="rounded-3xl border border-dashed border-[#b7c9c4] bg-white/50 px-4 py-10 text-center text-sm text-[#5c5348]">
                  No tickets match this sprint view.
                </p>
              ) : (
                <ul className="grid gap-3 md:grid-cols-2">
                  {visibleIssues.map((issue) => (
                    <SprintCard
                      key={issue.key}
                      issue={issue}
                      selected={focusTicket?.key === issue.key}
                      checked={selectedKeys.includes(issue.key)}
                      showCheckbox={canBulk}
                      onToggleCheck={() =>
                        setSelectedKeys((curr) =>
                          curr.includes(issue.key) ? curr.filter((k) => k !== issue.key) : [...curr, issue.key],
                        )
                      }
                      copied={copiedKey === issue.key}
                      onCopy={() => copyKey(issue.key)}
                      onUse={() => useTicket(issue.key)}
                    />
                  ))}
                </ul>
              )}
            </section>

            {/* MOVE TICKET TAB */}
            <section className={tab === "move" ? "" : "hidden"}>
              <TicketConsole
                account={{ email: me.user.email, displayName: me.user.displayName }}
                onSignOut={signOut}
                onNotify={notify}
                focusTicket={focusTicket}
                embedded
              />
            </section>

            {/* METRICS TAB */}
            <section className={tab === "metrics" ? "space-y-4" : "hidden"}>
              <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-semibold">Productivity metrics & ticket health</h2>
                    <p className="text-xs text-[#5c5348]">{metrics?.note ?? "Live summary from Jira."}</p>
                  </div>
                  {canExport && metrics ? (
                    <button
                      type="button"
                      onClick={exportMetricsCsv}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#d9cdb8] bg-white px-4 text-xs font-medium"
                    >
                      <Download className="size-3.5" />
                      Export CSV
                    </button>
                  ) : null}
                </div>

                {metricsLoading ? (
                  <p className="mt-4 text-sm text-[#5c5348]">Loading metrics…</p>
                ) : metrics ? (
                  <>
                    <div className="mt-4 grid gap-3 sm:grid-cols-3">
                      <StatBox label="Total tracked" value={String(metrics.totalIssues)} />
                      <StatBox label="Active / open" value={String(metrics.activeCount)} />
                      <StatBox label="Completed" value={String(metrics.completedCount)} />
                    </div>
                    <div className="mt-5 grid gap-4 md:grid-cols-2">
                      <div className="rounded-2xl border border-[#efe6d8] bg-white p-4">
                        <h3 className="text-xs font-semibold tracking-wide text-[#5c5348] uppercase">By status</h3>
                        <ul className="mt-2 space-y-1 text-sm">
                          {Object.entries(metrics.byStatus).map(([k, v]) => (
                            <li key={k} className="flex justify-between">
                              <span>{k}</span>
                              <span className="font-mono font-semibold text-[#0f5f5a]">{v}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="rounded-2xl border border-[#efe6d8] bg-white p-4">
                        <h3 className="text-xs font-semibold tracking-wide text-[#5c5348] uppercase">Needs attention</h3>
                        {metrics.needsAttention.length === 0 ? (
                          <p className="mt-2 text-sm text-[#5c5348]">No stale or overdue tickets found.</p>
                        ) : (
                          <ul className="mt-2 space-y-2 text-sm">
                            {metrics.needsAttention.map((item) => (
                              <li key={item.key} className="rounded-xl bg-[#fff8f1] p-2.5">
                                <button type="button" onClick={() => useTicket(item.key)} className="text-left">
                                  <span className="flex items-center gap-1.5 font-mono text-xs font-semibold text-[#9a3412]">
                                    <AlertTriangle className="size-3.5" />
                                    {item.key}
                                  </span>
                                  <span className="mt-0.5 block text-xs font-medium">{item.summary}</span>
                                  <span className="mt-1 block text-[11px] text-[#5c5348]">{item.reasons.join(" · ")}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="mt-4 text-sm text-[#5c5348]">Connect Jira to view metrics.</p>
                )}
              </div>
            </section>

            {/* SETTINGS & RULES TAB */}
            <section className={tab === "workspace" ? "space-y-4" : "hidden"}>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                  <h2 className="text-lg font-semibold">Connected Jira sites</h2>
                  <ul className="mt-3 space-y-2">
                    {(me.jiraConnections ?? []).map((conn) => (
                      <li key={conn.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#efe6d8] bg-white p-3 text-sm">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{conn.siteName}</p>
                          <p className="truncate text-xs text-[#5c5348]">{conn.siteUrl}</p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          {!conn.isActive ? (
                            <button type="button" onClick={() => switchSite(conn.id)} className="rounded-full bg-[#0f5f5a] px-3 py-1 text-xs text-white">
                              Use site
                            </button>
                          ) : (
                            <span className="rounded-full bg-[#e7f3f1] px-2.5 py-1 text-xs font-medium text-[#0f5f5a]">Active</span>
                          )}
                          <button type="button" onClick={() => disconnectSite(conn.id)} className="rounded-full border border-[#d9cdb8] p-1.5 text-[#9a3412]" title="Disconnect">
                            <Unlink className="size-3.5" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <a href="/api/auth/atlassian/start" className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-full bg-[#0f5f5a] px-4 text-xs font-medium text-white">
                    <Link2 className="size-3.5" />
                    Connect / reconnect Jira
                  </a>
                </div>

                <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                  <h2 className="text-lg font-semibold">Workspace roles</h2>
                  <p className="mt-1 text-xs text-[#5c5348]">
                    Timezone: {me.tenant.timezone} · Default mode: Developer
                  </p>
                  <div className="mt-3 space-y-2 text-sm">
                    {(settingsData?.roles ?? []).map((r) => (
                      <div key={r.id} className="flex items-center justify-between rounded-xl bg-white px-3 py-2 ring-1 ring-[#efe6d8]">
                        <span className="font-medium">{r.name}</span>
                        <span className="text-xs text-[#5c5348]">{r.permissions.length} capabilities</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Dynamic Company Workflow Rules */}
              <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                <h2 className="text-lg font-semibold">Company workflow rules & presets</h2>
                <p className="mt-1 text-xs text-[#5c5348]">
                  Configure project-specific and issue-type-specific sequences. Rules intersect with live Jira transitions and role permissions.
                </p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {(settingsData?.presets ?? []).map((p) => (
                    <div key={p.id} className="rounded-2xl border border-[#efe6d8] bg-white p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-[#0f5f5a]">{p.key}</span>
                        <span className="text-[#5c5348]">
                          {p.project_key ? `Project ${p.project_key}` : "All projects"}
                          {p.issue_types?.length ? ` · ${p.issue_types.join(", ")}` : ""}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-medium">{p.label}</p>
                      <p className="mt-1 text-[#5c5348]">{p.target_statuses.join(" → ")}</p>
                    </div>
                  ))}
                </div>

                {canManagePresets ? (
                  <form onSubmit={saveWorkflowRule} className="mt-4 grid gap-2.5 rounded-2xl border border-[#cfe3df] bg-[#f3faf8] p-4 sm:grid-cols-2">
                    <input
                      value={ruleKey}
                      onChange={(e) => setRuleKey(e.target.value)}
                      placeholder="Rule key (e.g. QA_VERIFY)"
                      className="h-9 rounded-xl border border-[#d9cdb8] bg-white px-3 text-xs"
                    />
                    <input
                      value={ruleLabel}
                      onChange={(e) => setRuleLabel(e.target.value)}
                      placeholder="Label (e.g. QA Verification Flow)"
                      className="h-9 rounded-xl border border-[#d9cdb8] bg-white px-3 text-xs"
                    />
                    <input
                      value={ruleProject}
                      onChange={(e) => setRuleProject(e.target.value)}
                      placeholder="Project key (blank = all projects)"
                      className="h-9 rounded-xl border border-[#d9cdb8] bg-white px-3 text-xs"
                    />
                    <input
                      value={ruleIssueTypes}
                      onChange={(e) => setRuleIssueTypes(e.target.value)}
                      placeholder="Issue types comma-separated (blank = all)"
                      className="h-9 rounded-xl border border-[#d9cdb8] bg-white px-3 text-xs"
                    />
                    <input
                      value={ruleStatuses}
                      onChange={(e) => setRuleStatuses(e.target.value)}
                      placeholder="Status sequence comma-separated (e.g. In Progress, Code Review, Done)"
                      className="h-9 rounded-xl border border-[#d9cdb8] bg-white px-3 text-xs sm:col-span-2"
                    />
                    <button
                      type="submit"
                      disabled={ruleSaving}
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[#0f5f5a] px-4 text-xs font-medium text-white hover:bg-[#0c4c48] sm:w-fit"
                    >
                      <Plus className="size-3.5" />
                      {ruleSaving ? "Saving…" : "Save workflow rule"}
                    </button>
                  </form>
                ) : null}
              </div>

              <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                <div className="flex items-center gap-2">
                  <Activity className="size-4 text-[#0f5f5a]" />
                  <h2 className="text-lg font-semibold">Activity history</h2>
                </div>
                <ul className="mt-3 divide-y divide-[#efe6d8] text-sm">
                  {activities.length === 0 ? (
                    <li className="py-3 text-[#5c5348]">No recorded activity yet.</li>
                  ) : (
                    activities.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <div>
                          <span className="font-mono text-xs font-semibold text-[#0f5f5a]">{a.action}</span>
                          {a.issue_key ? <span className="ml-2 font-mono text-xs">{a.issue_key}</span> : null}
                          <span className="ml-2 text-xs text-[#5c5348]">{a.actor_name ?? "System"}</span>
                        </div>
                        <span className="text-xs text-[#8a7d6b]">
                          {a.outcome} · {new Date(a.created_at).toLocaleString()}
                        </span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </section>

            {/* HELP & SUPPORT TAB — Professional Split-Pane Support Chat */}
            <section className={tab === "support" ? "space-y-4" : "hidden"}>
              {showNewSupportForm ? (
                <form
                  onSubmit={createSupportTicket}
                  className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <LifeBuoy className="size-4 text-[#0f5f5a]" />
                      <h2 className="text-lg font-semibold">Raise a new support ticket</h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowNewSupportForm(false)}
                      className="rounded-full p-1 text-[#5c5348] hover:bg-[#f3efe6]"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <input
                      required
                      value={supportSubject}
                      onChange={(e) => setSupportSubject(e.target.value)}
                      placeholder="Short summary (e.g. Custom workflow status not moving)"
                      className="h-10 rounded-xl border border-[#d9cdb8] bg-white px-3 text-sm"
                    />
                    <select
                      value={supportCategory}
                      onChange={(e) => setSupportCategory(e.target.value)}
                      className="h-10 rounded-xl border border-[#d9cdb8] bg-white px-3 text-sm"
                    >
                      <option value="workflow_unsupported">Unsupported company workflow</option>
                      <option value="oauth_connection">Jira OAuth connection issue</option>
                      <option value="bug_report">Bug report</option>
                      <option value="feature_request">Feature request</option>
                      <option value="general">General help</option>
                    </select>
                    <textarea
                      required
                      rows={3}
                      value={supportMessage}
                      onChange={(e) => setSupportMessage(e.target.value)}
                      placeholder="Describe your Jira project setup, issue type, or error message…"
                      className="rounded-xl border border-[#d9cdb8] bg-white p-3 text-sm sm:col-span-2"
                    />
                  </div>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="submit"
                      disabled={supportBusy}
                      className="inline-flex h-10 items-center gap-2 rounded-full bg-[#0f5f5a] px-5 text-xs font-medium text-white hover:bg-[#0c4c48] disabled:opacity-50"
                    >
                      <Send className="size-3.5" />
                      {supportBusy ? "Submitting…" : "Submit ticket"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowNewSupportForm(false)}
                      className="h-10 rounded-full border border-[#d9cdb8] bg-white px-4 text-xs font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : null}

              <div className="grid h-[calc(100vh-190px)] min-h-[480px] max-h-[760px] overflow-hidden rounded-3xl border border-white/70 bg-[#fffdf8] shadow-sm lg:grid-cols-[300px_1fr]">
                {/* Ticket List Sidebar */}
                <div className="flex min-h-0 flex-col border-b border-[#efe6d8] bg-[#f8f5ef] lg:border-r lg:border-b-0">
                  <div className="flex items-center justify-between gap-2 border-b border-[#efe6d8] p-3.5">
                    <span className="text-xs font-semibold tracking-wide text-[#5c5348] uppercase">
                      Your Tickets ({supportTickets.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowNewSupportForm(true)}
                      className="inline-flex items-center gap-1 rounded-full bg-[#0f5f5a] px-3 py-1 text-xs font-medium text-white hover:bg-[#0c4c48]"
                    >
                      <Plus className="size-3.5" />
                      New
                    </button>
                  </div>
                  <div className="flex-1 divide-y divide-[#efe6d8] overflow-y-auto">
                    {supportTickets.length === 0 ? (
                      <div className="p-6 text-center text-xs text-[#5c5348]">
                        No tickets yet. Click <strong>New</strong> to contact support.
                      </div>
                    ) : (
                      supportTickets.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setActiveSupportId(t.id)}
                          className={cn(
                            "flex w-full flex-col gap-1 p-3.5 text-left transition",
                            activeSupportId === t.id ? "bg-white shadow-xs" : "hover:bg-white/60",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-[11px] text-[#0f5f5a]">{t.id}</span>
                            <span
                              className={cn(
                                "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium capitalize",
                                t.status === "resolved"
                                  ? "bg-[#e7f3f1] text-[#0f5f5a]"
                                  : t.status === "in_progress"
                                    ? "bg-[#fef3c7] text-[#92400e]"
                                    : "bg-[#fff1e8] text-[#9a3412]",
                              )}
                            >
                              {t.status.replace("_", " ")}
                            </span>
                          </div>
                          <p className="truncate text-sm font-medium text-[#1c1915]">{t.subject}</p>
                          <p className="text-[11px] text-[#8a7d6b]">
                            {new Date(t.updated_at).toLocaleString()}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                </div>

                {/* Chat Thread Panel */}
                <div className="flex min-h-0 flex-col bg-[#fffdf8]">
                  {activeSupportTicket ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#efe6d8] px-5 py-3.5">
                        <div className="min-w-0">
                          <h3 className="truncate text-base font-semibold">{activeSupportTicket.subject}</h3>
                          <p className="text-xs text-[#5c5348]">
                            {activeSupportTicket.id} · {activeSupportTicket.category.replace("_", " ")} ·{" "}
                            <span className="capitalize">{activeSupportTicket.status.replace("_", " ")}</span>
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={loadSupport}
                          disabled={supportRefreshing}
                          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#d9cdb8] bg-white px-3 text-xs font-medium hover:bg-[#f7f1e6]"
                        >
                          <RefreshCw className={cn("size-3.5", supportRefreshing && "animate-spin")} />
                          Refresh
                        </button>
                      </div>

                      <div className="flex-1 space-y-3 overflow-y-auto p-5">
                        {activeSupportTicket.messages.map((m) => (
                          <div
                            key={m.id}
                            className={cn("flex", m.sender_type === "user" ? "justify-end" : "justify-start")}
                          >
                            <div
                              className={cn(
                                "max-w-[80%] rounded-2xl px-4 py-2.5 text-sm shadow-xs",
                                m.sender_type === "user"
                                  ? "rounded-br-sm bg-[#0f5f5a] text-white"
                                  : "rounded-bl-sm bg-[#f3efe6] text-[#1c1915]",
                              )}
                            >
                              <p
                                className={cn(
                                  "text-[11px] font-semibold",
                                  m.sender_type === "user" ? "text-white/80" : "text-[#0f5f5a]",
                                )}
                              >
                                {m.sender_label}
                              </p>
                              <p className="mt-1 whitespace-pre-wrap">{m.body}</p>
                              <p
                                className={cn(
                                  "mt-1 text-right text-[10px]",
                                  m.sender_type === "user" ? "text-white/70" : "text-[#8a7d6b]",
                                )}
                              >
                                {new Date(m.created_at).toLocaleTimeString()}
                              </p>
                            </div>
                          </div>
                        ))}
                        <div ref={chatEndRef} />
                      </div>

                      {activeSupportTicket.status === "resolved" ? (
                        <div className="border-t border-[#efe6d8] bg-[#f3faf8] px-5 py-3.5 text-center text-xs text-[#0f5f5a]">
                          This ticket is <strong>resolved</strong> and closed for new messages. Click <strong>New</strong> to start a new ticket if needed.
                        </div>
                      ) : (
                        <div className="flex items-end gap-2 border-t border-[#efe6d8] bg-[#faf7f2] p-3.5">
                          <textarea
                            rows={1}
                            value={chatInput}
                            onChange={(e) => setChatInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void replySupportTicket(activeSupportTicket.id);
                              }
                            }}
                            placeholder="Type a message… (Press Enter to send, Shift+Enter for new line)"
                            className="max-h-28 min-h-10 flex-1 resize-none rounded-2xl border border-[#d9cdb8] bg-white px-3.5 py-2 text-sm outline-none focus:border-[#0f5f5a]"
                          />
                          <button
                            type="button"
                            disabled={supportBusy || !chatInput.trim()}
                            onClick={() => replySupportTicket(activeSupportTicket.id)}
                            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[#0f5f5a] px-4 text-xs font-medium text-white hover:bg-[#0c4c48] disabled:opacity-50"
                          >
                            <Send className="size-3.5" />
                            Send
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-sm text-[#5c5348]">
                      <MessageSquare className="size-8 text-[#b7c9c4]" />
                      <p className="mt-2 font-medium">Select a ticket or raise a new one</p>
                      <p className="mt-1 text-xs">
                        Need help with your company&apos;s Jira workflow or OAuth setup? Our admin team responds directly here.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>
        </main>
      </div>

      <BulkDialog
        open={bulkModalOpen}
        issues={selectedIssues}
        onClose={() => setBulkModalOpen(false)}
        onDone={() => {
          setSelectedKeys([]);
          void fetchSprint(projectKey, scope, sprintId);
        }}
        onNotify={notify}
      />

      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </>
  );
}

function SprintCard({
  issue,
  selected,
  checked,
  showCheckbox,
  onToggleCheck,
  copied,
  onCopy,
  onUse,
}: {
  issue: SprintIssue;
  selected: boolean;
  checked: boolean;
  showCheckbox: boolean;
  onToggleCheck: () => void;
  copied: boolean;
  onCopy: () => void;
  onUse: () => void;
}) {
  const hasLogged = (issue.timeSpentSeconds ?? 0) > 0;
  return (
    <li
      className={cn(
        "flex flex-col rounded-2xl border bg-[#fffdf8] p-4 shadow-[0_8px_20px_rgba(28,25,21,0.04)] transition hover:-translate-y-0.5 hover:shadow-[0_12px_24px_rgba(15,95,90,0.1)]",
        selected || checked ? "border-[#0f5f5a] ring-2 ring-[#0f5f5a]/20" : "border-[#e4d9c8]",
      )}
    >
      <div className="flex items-start gap-2.5">
        {showCheckbox ? (
          <input
            type="checkbox"
            checked={checked}
            onChange={onToggleCheck}
            aria-label={`Select ${issue.key}`}
            className="mt-1 size-4 accent-[#0f5f5a]"
          />
        ) : null}
        <button type="button" className="min-w-0 flex-1 text-left" onClick={onUse}>
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-sm font-semibold text-[#0f5f5a]">{issue.key}</span>
            <span className="flex items-center gap-1.5">
              {hasLogged ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#e7f3f1] px-2 py-0.5 text-[11px] font-medium text-[#0f5f5a]">
                  <Clock className="size-3" />
                  {issue.timeSpent ?? `${Math.round(((issue.timeSpentSeconds ?? 0) / 3600) * 10) / 10}h`}
                </span>
              ) : null}
              <span className="rounded-full bg-[#f3efe6] px-2 py-0.5 text-[11px] font-medium text-[#5c5348]">
                {issue.issueType}
              </span>
            </span>
          </span>
          <span className="mt-2 block text-sm leading-5 font-medium">{issue.summary}</span>
          <span className="mt-3 inline-flex rounded-full bg-[#f3efe6] px-2.5 py-1 text-xs text-[#5c5348]">
            {issue.status}
          </span>
        </button>
      </div>
      <span className="mt-4 flex gap-2">
        <button
          type="button"
          className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full border border-[#d9cdb8] bg-white text-xs font-medium hover:bg-[#f7f1e6]"
          onClick={onCopy}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? "Copied" : "Copy key"}
        </button>
        <button
          type="button"
          className="inline-flex h-9 flex-1 items-center justify-center rounded-full bg-[#0f5f5a] text-xs font-medium text-white hover:bg-[#0c4c48]"
          onClick={onUse}
        >
          Use ticket
        </button>
      </span>
    </li>
  );
}

function FilterChip({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full px-3 py-1 text-xs font-medium",
        active ? "bg-[#1c1915] text-[#f3efe6]" : "bg-white text-[#5c5348] ring-1 ring-[#e4d9c8] hover:ring-[#0f5f5a]",
      )}
    >
      {label}
    </button>
  );
}

function StatBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-[#efe6d8] bg-white p-4">
      <p className="text-xs tracking-wide text-[#8a7d6b] uppercase">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-[#0f5f5a]">{value}</p>
    </div>
  );
}

function isActionableIssue(issue: SprintIssue): boolean {
  if (issue.statusCategory === "done") return false;
  const normalized = issue.status.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  if (/\bstage\b/.test(normalized) || /\bprod\b/.test(normalized)) return false;
  if (/\bdone\b/.test(normalized) && !/coded/.test(normalized)) return false;
  if (/\bclosed\b|\bresolved\b/.test(normalized)) return false;
  return true;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase() ?? "").join("") || "F";
}
