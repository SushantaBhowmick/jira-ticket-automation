"use client";

import {
  Activity,
  AlertTriangle,
  Building2,
  Database,
  Globe2,
  LifeBuoy,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  RefreshCw,
  Send,
  Shield,
  Trash2,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

type AdminSection = "overview" | "geo" | "tenants" | "support" | "retention";

type AdminOverview = {
  range: string;
  summary: {
    tenants: number;
    users: number;
    connectedSites: number;
    requestsInRange: number;
    uniqueVisitors: number;
    avgLatencyMs: number;
    errorRatePct?: number;
    openSupportTickets: number;
  };
  storage: {
    totalTrafficRows: number;
    oldestRecordAt: string | null;
    retentionDays: number;
  };
  statusBreakdown: Array<{ bucket: string; count: number }>;
  deviceBreakdown: Array<{ device: string; count: number }>;
  trafficSeries: Array<{ bucket: string; hits: number; errors: number }>;
  locations: Array<{ country: string; city: string; timezone: string; hits: number }>;
  topRoutes: Array<{ path: string; method: string; hits: number; avgMs: number; maxMs: number }>;
  tenants: Array<{
    id: string;
    name: string;
    slug: string;
    timezone: string;
    members: number;
    connectedSites: number;
    createdAt: string;
  }>;
  recentTraffic: Array<{
    id: string;
    path: string;
    method: string;
    status_code: number;
    duration_ms: number;
    country: string | null;
    city: string | null;
    timezone: string | null;
    created_at: string;
  }>;
};

type AdminSupportTicket = {
  id: string;
  tenant_name: string | null;
  user_email: string;
  subject: string;
  category: string;
  status: "open" | "in_progress" | "resolved";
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

let cachedAdminUnlocked: boolean | null = null;
let cachedAdminData: AdminOverview | null = null;
let cachedAdminFetchedAt = 0;
let cachedAdminRange: string | null = null;

export function AdminDashboard({ section = "overview" }: { section?: AdminSection }) {
  const [unlocked, setUnlocked] = useState<boolean | null>(() => cachedAdminUnlocked);
  const [password, setPassword] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [range, setRange] = useState<"24h" | "7d" | "30d">("7d");
  const [data, setData] = useState<AdminOverview | null>(() => cachedAdminData);
  const [loading, setLoading] = useState(() => !cachedAdminData);
  const [error, setError] = useState<string | null>(null);
  const [pruneNote, setPruneNote] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);

  // Support chat state
  const [supportTickets, setSupportTickets] = useState<AdminSupportTicket[]>([]);
  const [supportFilter, setSupportFilter] = useState<"all" | "open" | "in_progress" | "resolved">("all");
  const [activeTicketId, setActiveTicketId] = useState<string | null>(null);
  const [supportRefreshing, setSupportRefreshing] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const [supportBusy, setSupportBusy] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const loadOverview = useCallback(async (selectedRange: "24h" | "7d" | "30d") => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/overview?range=${selectedRange}`);
      if (res.status === 401) {
        cachedAdminUnlocked = false;
        cachedAdminData = null;
        setUnlocked(false);
        return;
      }
      const payload = (await res.json()) as AdminOverview & { error?: string };
      if (!res.ok) {
        setError(payload.error ?? "Could not load admin telemetry.");
        return;
      }
      cachedAdminUnlocked = true;
      cachedAdminData = payload;
      cachedAdminFetchedAt = Date.now();
      cachedAdminRange = selectedRange;
      setUnlocked(true);
      setData(payload);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSupport = useCallback(async (status: "all" | "open" | "in_progress" | "resolved") => {
    setSupportRefreshing(true);
    try {
      const qs = status === "all" ? "" : `?status=${status}`;
      const res = await fetch(`/api/admin/support${qs}`);
      if (res.ok) {
        const payload = (await res.json()) as { tickets?: AdminSupportTicket[] };
        const list = payload.tickets ?? [];
        setSupportTickets(list);
        setActiveTicketId((curr) =>
          curr && list.some((t) => t.id === curr) ? curr : (list[0]?.id ?? null),
        );
      }
    } finally {
      setSupportRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const isFresh =
      cachedAdminData !== null &&
      cachedAdminRange === range &&
      Date.now() - cachedAdminFetchedAt < 30_000;
    if (isFresh) return;
    void loadOverview(range);
  }, [range, loadOverview]);

  useEffect(() => {
    if (unlocked && section === "support") {
      void loadSupport(supportFilter);
    }
  }, [unlocked, section, supportFilter, loadSupport]);

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    setUnlocking(true);
    setUnlockError(null);
    try {
      const res = await fetch("/api/admin/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const payload = (await res.json()) as {
        unlocked?: boolean;
        error?: string;
        pruned?: { deletedTraffic: number; deletedSessions: number };
      };
      if (!res.ok) {
        setUnlockError(payload.error ?? "Invalid admin password.");
        return;
      }
      setPassword("");
      setUnlocked(true);
      if (payload.pruned && payload.pruned.deletedTraffic > 0) {
        setPruneNote(
          `Auto-cleaned ${payload.pruned.deletedTraffic} traffic records older than 30 days on sign-in.`,
        );
      }
      await loadOverview(range);
    } catch {
      setUnlockError("Could not reach the server.");
    } finally {
      setUnlocking(false);
    }
  }

  async function handleLock() {
    cachedAdminUnlocked = false;
    cachedAdminData = null;
    await fetch("/api/admin/logout", { method: "POST" });
    setUnlocked(false);
    setData(null);
  }

  async function handleManualPrune() {
    setPruning(true);
    setPruneNote(null);
    try {
      const res = await fetch("/api/admin/retention", { method: "POST" });
      const payload = (await res.json()) as {
        deletedTraffic?: number;
        deletedSessions?: number;
        deletedOauthStates?: number;
        error?: string;
      };
      if (!res.ok) {
        setPruneNote(payload.error ?? "Could not prune records.");
        return;
      }
      setPruneNote(
        `Pruned ${payload.deletedTraffic ?? 0} traffic rows (>30d), ${payload.deletedSessions ?? 0} expired sessions, and ${payload.deletedOauthStates ?? 0} expired OAuth states.`,
      );
      await loadOverview(range);
    } finally {
      setPruning(false);
    }
  }

  async function handleSupportAction(ticketId: string, nextStatus?: "open" | "in_progress" | "resolved") {
    const reply = chatInput.trim();
    if (!reply && !nextStatus) return;

    // Optimistic instant update so chat feels snappy
    const optimisticId = `opt_${Date.now()}`;
    if (reply) {
      setChatInput("");
      setSupportTickets((prev) =>
        prev.map((t) =>
          t.id === ticketId
            ? {
                ...t,
                status: nextStatus ?? t.status,
                updated_at: new Date().toISOString(),
                messages: [
                  ...t.messages,
                  {
                    id: optimisticId,
                    sender_type: "admin",
                    sender_label: "Platform Admin",
                    body: reply,
                    created_at: new Date().toISOString(),
                  },
                ],
              }
            : t,
        ),
      );
      window.setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: "smooth" }), 20);
    } else if (nextStatus) {
      setSupportTickets((prev) =>
        prev.map((t) => (t.id === ticketId ? { ...t, status: nextStatus } : t)),
      );
    }

    setSupportBusy(true);
    try {
      const res = await fetch(`/api/admin/support/${ticketId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(reply ? { reply } : {}),
          ...(nextStatus ? { status: nextStatus } : {}),
        }),
      });
      if (!res.ok) {
        await loadSupport(supportFilter);
      } else if (nextStatus) {
        void loadOverview(range);
      }
    } finally {
      setSupportBusy(false);
    }
  }

  if (unlocked === null) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#d7e3df] px-4">
        <p className="text-sm text-[#3d534f]">Checking admin session…</p>
      </main>
    );
  }

  if (!unlocked) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[linear-gradient(180deg,#c9ddd8_0%,#dfe8e2_45%,#efe8dc_100%)] px-4">
        <form
          onSubmit={handleUnlock}
          className="w-full max-w-md rounded-3xl border border-white/70 bg-[#fffdf8] p-7 shadow-xl"
        >
          <div className="flex items-center gap-2 text-[#0f5f5a]">
            <Lock className="size-5" />
            <span className="font-mono text-xs tracking-[0.16em] uppercase">FlowDesk Admin</span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold">Protected Admin Portal</h1>
          <p className="mt-1 text-sm text-[#5c5348]">
            Enter the server <code className="rounded bg-[#f3efe6] px-1.5 py-0.5 text-xs">SETUP_PASSWORD</code> to access traffic analytics, 30-day retention controls, and global support tickets.
          </p>
          <label className="mt-5 block text-xs font-medium text-[#5c5348]">
            Admin password
            <input
              type="password"
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter SETUP_PASSWORD"
              className="mt-1.5 h-11 w-full rounded-xl border border-[#d9cdb8] bg-white px-3 text-sm outline-none focus:border-[#0f5f5a]"
            />
          </label>
          {unlockError ? (
            <p className="mt-3 rounded-lg bg-[#fff1e8] px-3 py-2 text-xs text-[#9a3412]" role="alert">
              {unlockError}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={unlocking}
            className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-full bg-[#0f5f5a] text-sm font-medium text-white hover:bg-[#0c4c48] disabled:opacity-60"
          >
            {unlocking ? "Unlocking…" : "Unlock Admin Dashboard"}
          </button>
        </form>
      </main>
    );
  }

  const maxHits = Math.max(1, ...(data?.trafficSeries.map((p) => p.hits) ?? [1]));
  const activeTicket = supportTickets.find((t) => t.id === activeTicketId) ?? null;

  const navItems: Array<{ id: AdminSection; href: string; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: "overview", href: "/admin", label: "Traffic & Health", icon: <Activity className="size-4" /> },
    { id: "geo", href: "/admin/geo", label: "Geo & Devices", icon: <Globe2 className="size-4" /> },
    { id: "tenants", href: "/admin/tenants", label: "Workspaces", icon: <Building2 className="size-4" />, badge: data?.summary.tenants },
    {
      id: "support",
      href: "/admin/support",
      label: "Support Chat",
      icon: <LifeBuoy className="size-4" />,
      badge: data?.summary.openSupportTickets,
    },
    { id: "retention", href: "/admin/retention", label: "30d Retention", icon: <Database className="size-4" /> },
  ];

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div>
        <div className="px-2 py-2">
          <p className="font-mono text-[11px] font-semibold tracking-[0.18em] text-[#0f5f5a] uppercase">
            FlowDesk
          </p>
          <p className="mt-0.5 text-base font-semibold text-[#1c1915]">Admin Operations</p>
          <span className="mt-1 inline-flex rounded-full bg-[#123d3a] px-2.5 py-0.5 text-[11px] font-medium text-white">
            Platform Admin
          </span>
        </div>

        <nav className="mt-5 space-y-1">
          {navItems.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              onClick={() => setMobileMenuOpen(false)}
              className={cn(
                "flex w-full items-center justify-between rounded-2xl px-3.5 py-2.5 text-sm font-medium transition",
                section === item.id
                  ? "bg-[#0f5f5a] text-white shadow-sm"
                  : "text-[#3d534f] hover:bg-white/80",
              )}
            >
              <span className="flex items-center gap-2.5">
                {item.icon}
                {item.label}
              </span>
              {item.badge !== undefined && item.badge > 0 ? (
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs",
                    section === item.id ? "bg-white/20 text-white" : "bg-[#fff1e8] text-[#9a3412]",
                  )}
                >
                  {item.badge}
                </span>
              ) : null}
            </Link>
          ))}
        </nav>
      </div>

      <button
        type="button"
        onClick={handleLock}
        className="mt-6 inline-flex w-full items-center justify-center gap-1.5 rounded-2xl border border-[#e4d9c8] bg-white py-2.5 text-xs font-medium text-[#9a3412] hover:bg-[#fff1e8]"
      >
        <LogOut className="size-3.5" />
        Lock Admin Portal
      </button>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[linear-gradient(180deg,#c9ddd8_0%,#dfe8e2_38%,#efe8dc_100%)]">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-white/60 bg-[#f6f4ee]/80 backdrop-blur lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-black/35" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative z-10 flex w-72 max-w-[82vw] flex-col bg-[#f6f4ee] shadow-2xl">
            <div className="flex items-center justify-end p-3">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-full p-1.5 text-[#3d534f] hover:bg-white"
              >
                <X className="size-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">{sidebarContent}</div>
          </div>
        </div>
      ) : null}

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-white/60 bg-[#eef3ef]/85 px-4 py-3 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="inline-flex size-9 items-center justify-center rounded-xl border border-[#d9cdb8] bg-white lg:hidden"
            >
              <Menu className="size-4" />
            </button>
            <div>
              <h1 className="text-lg font-semibold sm:text-xl">
                {navItems.find((n) => n.id === section)?.label}
              </h1>
              <p className="text-xs text-[#5c5348]">Global multi-tenant operations & telemetry</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(["24h", "7d", "30d"] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setRange(opt)}
                className={cn(
                  "rounded-full px-3 py-1 text-xs font-medium",
                  range === opt ? "bg-[#1c1915] text-white" : "border border-white/80 bg-white/80 text-[#3d534f]",
                )}
              >
                {opt}
              </button>
            ))}
            <button
              type="button"
              onClick={() => loadOverview(range)}
              disabled={loading}
              className="inline-flex h-7 items-center gap-1 rounded-full border border-[#d9cdb8] bg-white px-3 text-xs font-medium"
            >
              <RefreshCw className={cn("size-3", loading && "animate-spin")} />
              Refresh
            </button>
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6">
          {pruneNote ? (
            <div className="rounded-2xl border border-[#cfe3df] bg-[#f3faf8] px-4 py-3 text-xs text-[#0f5f5a]">
              {pruneNote}
            </div>
          ) : null}
          {error ? (
            <div className="rounded-2xl bg-[#fff1e8] p-4 text-sm text-[#9a3412]" role="alert">
              {error}
            </div>
          ) : null}

          {section === "overview" && data ? (
            <>
              <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <KpiCard icon={<Activity className="size-4" />} label={`Requests (${range})`} value={String(data.summary.requestsInRange)} />
                <KpiCard icon={<Globe2 className="size-4" />} label="Unique visitors" value={String(data.summary.uniqueVisitors)} />
                <KpiCard icon={<Activity className="size-4" />} label="Avg latency" value={`${data.summary.avgLatencyMs}ms`} />
                <KpiCard icon={<AlertTriangle className="size-4" />} label="Error rate" value={`${data.summary.errorRatePct ?? 0}%`} />
                <KpiCard icon={<Building2 className="size-4" />} label="Workspaces" value={String(data.summary.tenants)} />
                <KpiCard icon={<Users className="size-4" />} label="Users" value={String(data.summary.users)} />
                <KpiCard icon={<Shield className="size-4" />} label="Connected Jira sites" value={String(data.summary.connectedSites)} />
                <KpiCard icon={<LifeBuoy className="size-4" />} label="Open support" value={String(data.summary.openSupportTickets)} />
              </section>

              <section className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                  <h2 className="text-base font-semibold">Traffic over time ({range})</h2>
                  {data.trafficSeries.length === 0 ? (
                    <p className="mt-4 text-sm text-[#5c5348]">No traffic recorded in this period.</p>
                  ) : (
                    <div className="mt-4 space-y-2">
                      {data.trafficSeries.map((point) => (
                        <div key={point.bucket} className="grid grid-cols-[96px_1fr_68px] items-center gap-2 text-xs">
                          <span className="font-mono text-[#5c5348]">{point.bucket}</span>
                          <div className="h-3 overflow-hidden rounded-full bg-[#efe6d8]">
                            <div
                              className="h-full rounded-full bg-[#0f5f5a]"
                              style={{ width: `${Math.max(4, Math.round((point.hits / maxHits) * 100))}%` }}
                            />
                          </div>
                          <span className="text-right font-mono">
                            {point.hits}
                            {point.errors > 0 ? <span className="text-[#9a3412]"> ({point.errors}e)</span> : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                  <h2 className="text-base font-semibold">Top routes & latency</h2>
                  <ul className="mt-3 divide-y divide-[#f3efe6] text-xs">
                    {data.topRoutes.map((r) => (
                      <li key={`${r.method}-${r.path}`} className="flex items-center justify-between gap-2 py-2">
                        <span className="truncate font-mono">
                          <span className="mr-2 rounded bg-[#e7f3f1] px-1.5 py-0.5 text-[#0f5f5a]">{r.method}</span>
                          {r.path}
                        </span>
                        <span className="shrink-0 font-mono text-[#5c5348]">
                          {r.hits} · avg {r.avgMs}ms · max {r.maxMs}ms
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>

              <section className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                <h2 className="text-base font-semibold">Live traffic stream</h2>
                <div className="mt-3 max-h-80 overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#efe6d8] text-[#8a7d6b] uppercase">
                        <th className="py-2">Time</th>
                        <th className="py-2">Route</th>
                        <th className="py-2">Status</th>
                        <th className="py-2">Location / TZ</th>
                        <th className="py-2 text-right">ms</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f3efe6]">
                      {data.recentTraffic.map((ev) => (
                        <tr key={ev.id}>
                          <td className="py-1.5 font-mono text-[#5c5348]">{new Date(ev.created_at).toLocaleTimeString()}</td>
                          <td className="py-1.5 font-mono">{ev.method} {ev.path}</td>
                          <td className={cn("py-1.5 font-mono font-semibold", ev.status_code >= 400 ? "text-[#9a3412]" : "text-[#0f5f5a]")}>
                            {ev.status_code}
                          </td>
                          <td className="py-1.5 text-[#5c5348]">
                            {[ev.city, ev.country, ev.timezone].filter(Boolean).join(" · ") || "Local"}
                          </td>
                          <td className="py-1.5 text-right font-mono">{ev.duration_ms}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          ) : null}

          {section === "geo" && data ? (
            <section className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                <h2 className="text-base font-semibold">Visitor locations & timezones ({range})</h2>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#efe6d8] text-[#8a7d6b] uppercase">
                        <th className="py-2">Country</th>
                        <th className="py-2">City</th>
                        <th className="py-2">Timezone</th>
                        <th className="py-2 text-right">Hits</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f3efe6]">
                      {data.locations.map((loc, idx) => (
                        <tr key={`${loc.country}-${loc.city}-${idx}`}>
                          <td className="py-2 font-medium">{loc.country}</td>
                          <td className="py-2">{loc.city}</td>
                          <td className="py-2 font-mono text-[#5c5348]">{loc.timezone}</td>
                          <td className="py-2 text-right font-mono font-semibold text-[#0f5f5a]">{loc.hits}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
                <h2 className="text-base font-semibold">HTTP health & client devices</h2>
                <div className="mt-4 space-y-5">
                  <div>
                    <p className="text-xs font-semibold text-[#8a7d6b] uppercase">HTTP Status</p>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {data.statusBreakdown.map((s) => (
                        <li key={s.bucket} className="flex justify-between rounded-xl bg-white px-3 py-2 ring-1 ring-[#efe6d8]">
                          <span>{s.bucket}</span>
                          <span className="font-mono font-semibold text-[#0f5f5a]">{s.count}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-[#8a7d6b] uppercase">Devices</p>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {data.deviceBreakdown.map((d) => (
                        <li key={d.device} className="flex justify-between rounded-xl bg-white px-3 py-2 ring-1 ring-[#efe6d8]">
                          <span>{d.device}</span>
                          <span className="font-mono font-semibold text-[#0f5f5a]">{d.count}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          {section === "tenants" && data ? (
            <section className="rounded-3xl border border-white/70 bg-[#fffdf8] p-5 shadow-sm">
              <h2 className="text-base font-semibold">Registered workspaces ({data.tenants.length})</h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#efe6d8] text-[#8a7d6b] uppercase">
                      <th className="py-2">Workspace</th>
                      <th className="py-2">Slug</th>
                      <th className="py-2">Timezone</th>
                      <th className="py-2 text-right">Users</th>
                      <th className="py-2 text-right">Jira Sites</th>
                      <th className="py-2 text-right">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f3efe6]">
                    {data.tenants.map((t) => (
                      <tr key={t.id}>
                        <td className="py-2.5 font-medium text-sm">{t.name}</td>
                        <td className="py-2.5 font-mono text-[#5c5348]">{t.slug}</td>
                        <td className="py-2.5 font-mono text-[#5c5348]">{t.timezone}</td>
                        <td className="py-2.5 text-right font-mono font-semibold text-[#0f5f5a]">{t.members}</td>
                        <td className="py-2.5 text-right font-mono font-semibold text-[#0f5f5a]">{t.connectedSites}</td>
                        <td className="py-2.5 text-right text-[#5c5348]">{new Date(t.createdAt).toLocaleDateString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {section === "retention" && data ? (
            <section className="rounded-3xl border border-white/70 bg-[#fffdf8] p-6 shadow-sm">
              <div className="flex items-center gap-2">
                <Database className="size-5 text-[#0f5f5a]" />
                <h2 className="text-lg font-semibold">30-Day Database Retention (Vercel-Safe)</h2>
              </div>
              <p className="mt-2 max-w-2xl text-sm text-[#5c5348]">
                FlowDesk automatically prunes traffic logs older than 30 days plus expired sessions and OAuth states whenever an admin unlocks this portal (and every 6 hours on load) — no cron jobs required.
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <KpiCard icon={<Database className="size-4" />} label="Stored traffic rows" value={String(data.storage.totalTrafficRows)} />
                <KpiCard
                  icon={<Activity className="size-4" />}
                  label="Oldest record"
                  value={data.storage.oldestRecordAt ? new Date(data.storage.oldestRecordAt).toLocaleDateString() : "None"}
                />
                <KpiCard icon={<Shield className="size-4" />} label="Retention window" value="30 days" />
              </div>
              <button
                type="button"
                disabled={pruning}
                onClick={handleManualPrune}
                className="mt-5 inline-flex h-10 items-center gap-2 rounded-full bg-[#9a3412] px-5 text-xs font-medium text-white hover:bg-[#7c2d12] disabled:opacity-60"
              >
                <Trash2 className="size-4" />
                {pruning ? "Pruning old records…" : "Prune records older than 30 days now"}
              </button>
            </section>
          ) : null}

          {section === "support" ? (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(["all", "open", "in_progress", "resolved"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setSupportFilter(st)}
                      className={cn(
                        "rounded-full px-3.5 py-1.5 text-xs font-medium capitalize",
                        supportFilter === st ? "bg-[#0f5f5a] text-white" : "border border-white/80 bg-white/80 text-[#3d534f]",
                      )}
                    >
                      {st.replace("_", " ")}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => loadSupport(supportFilter)}
                  disabled={supportRefreshing}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#d9cdb8] bg-white px-3 text-xs font-medium"
                >
                  <RefreshCw className={cn("size-3.5", supportRefreshing && "animate-spin")} />
                  Refresh chat
                </button>
              </div>

              <div className="grid h-[calc(100vh-220px)] min-h-[480px] max-h-[760px] overflow-hidden rounded-3xl border border-white/70 bg-[#fffdf8] shadow-sm lg:grid-cols-[320px_1fr]">
                {/* Ticket List */}
                <div className="min-h-0 divide-y divide-[#efe6d8] overflow-y-auto border-b border-[#efe6d8] bg-[#f8f5ef] lg:border-r lg:border-b-0">
                  {supportTickets.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#5c5348]">No support tickets in this view.</div>
                  ) : (
                    supportTickets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setActiveTicketId(t.id)}
                        className={cn(
                          "flex w-full flex-col gap-1 p-3.5 text-left transition",
                          activeTicketId === t.id ? "bg-white shadow-xs" : "hover:bg-white/60",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-[11px] text-[#0f5f5a]">
                            {t.tenant_name ?? "Workspace"}
                          </span>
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
                        <p className="truncate text-[11px] text-[#5c5348]">{t.user_email}</p>
                      </button>
                    ))
                  )}
                </div>

                {/* Chat Thread */}
                <div className="flex min-h-0 flex-col bg-[#fffdf8]">
                  {activeTicket ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#efe6d8] px-5 py-3.5">
                        <div className="min-w-0">
                          <h3 className="truncate text-base font-semibold">{activeTicket.subject}</h3>
                          <p className="text-xs text-[#5c5348]">
                            {activeTicket.user_email} · {activeTicket.category.replace("_", " ")}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => loadSupport(supportFilter)}
                            disabled={supportRefreshing}
                            className="inline-flex h-8 items-center gap-1 rounded-full border border-[#d9cdb8] bg-white px-3 text-xs font-medium"
                          >
                            <RefreshCw className={cn("size-3", supportRefreshing && "animate-spin")} />
                            Refresh
                          </button>
                          {activeTicket.status !== "in_progress" ? (
                            <button
                              type="button"
                              disabled={supportBusy}
                              onClick={() => handleSupportAction(activeTicket.id, "in_progress")}
                              className="h-8 rounded-full border border-[#d9cdb8] bg-white px-3 text-xs hover:bg-[#f7f1e6]"
                            >
                              In progress
                            </button>
                          ) : null}
                          {activeTicket.status !== "resolved" ? (
                            <button
                              type="button"
                              disabled={supportBusy}
                              onClick={() => handleSupportAction(activeTicket.id, "resolved")}
                              className="h-8 rounded-full bg-[#0f5f5a] px-3.5 text-xs font-medium text-white hover:bg-[#0c4c48]"
                            >
                              Resolve
                            </button>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex-1 space-y-3 overflow-y-auto p-5">
                        {activeTicket.messages.map((m) => (
                          <div
                            key={m.id}
                            className={cn("flex", m.sender_type === "admin" ? "justify-end" : "justify-start")}
                          >
                            <div
                              className={cn(
                                "max-w-[80%] rounded-2xl px-4 py-2.5 text-sm shadow-xs",
                                m.sender_type === "admin"
                                  ? "rounded-br-sm bg-[#0f5f5a] text-white"
                                  : "rounded-bl-sm bg-[#f3efe6] text-[#1c1915]",
                              )}
                            >
                              <p
                                className={cn(
                                  "text-[11px] font-semibold",
                                  m.sender_type === "admin" ? "text-white/80" : "text-[#0f5f5a]",
                                )}
                              >
                                {m.sender_label}
                              </p>
                              <p className="mt-1 whitespace-pre-wrap">{m.body}</p>
                              <p
                                className={cn(
                                  "mt-1 text-right text-[10px]",
                                  m.sender_type === "admin" ? "text-white/70" : "text-[#8a7d6b]",
                                )}
                              >
                                {new Date(m.created_at).toLocaleTimeString()}
                              </p>
                            </div>
                          </div>
                        ))}
                        <div ref={chatEndRef} />
                      </div>

                      <div className="flex items-end gap-2 border-t border-[#efe6d8] bg-[#faf7f2] p-3.5">
                        <textarea
                          rows={1}
                          value={chatInput}
                          onChange={(e) => setChatInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              void handleSupportAction(
                                activeTicket.id,
                                activeTicket.status === "open" ? "in_progress" : undefined,
                              );
                            }
                          }}
                          placeholder="Reply to user… (Press Enter to send, Shift+Enter for new line)"
                          className="max-h-28 min-h-10 flex-1 resize-none rounded-2xl border border-[#d9cdb8] bg-white px-3.5 py-2 text-sm outline-none focus:border-[#0f5f5a]"
                        />
                        <button
                          type="button"
                          disabled={supportBusy || !chatInput.trim()}
                          onClick={() =>
                            handleSupportAction(
                              activeTicket.id,
                              activeTicket.status === "open" ? "in_progress" : undefined,
                            )
                          }
                          className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[#0f5f5a] px-4 text-xs font-medium text-white hover:bg-[#0c4c48] disabled:opacity-50"
                        >
                          <Send className="size-3.5" />
                          Send
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-sm text-[#5c5348]">
                      <MessageSquare className="size-8 text-[#b7c9c4]" />
                      <p className="mt-2 font-medium">Select a support ticket to view conversation</p>
                    </div>
                  )}
                </div>
              </div>
            </section>
          ) : null}
        </div>
      </main>
    </div>
  );
}

function KpiCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-white/70 bg-[#fffdf8] p-4 shadow-sm">
      <div className="flex items-center gap-1.5 text-xs text-[#5c5348]">
        <span className="text-[#0f5f5a]">{icon}</span>
        <span>{label}</span>
      </div>
      <p className="mt-2 text-2xl font-semibold text-[#1c1915]">{value}</p>
    </div>
  );
}
