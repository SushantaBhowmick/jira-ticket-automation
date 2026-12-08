"use client";

import { Clock, Layers, X } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import type { SprintIssue } from "@/services/jira.client";
import type { InspectResponse } from "@/types/api";

export type BulkResultItem = {
  ticketKey: string;
  status: "eligible" | "ineligible" | "uncertain" | "succeeded" | "failed";
  currentStatus?: string;
  finalStatus?: string;
  plannedSteps?: string[];
  verifiedNextStep?: string | null;
  worklogMessage?: string;
  error?: string;
};

type RowDraft = {
  ticketKey: string;
  summary: string;
  currentStatus: string;
  workflowLabel: string | null;
  nextStatuses: string[];
  inspecting: boolean;
  targetStatus: string;
  hours: string;
  workDate: string;
  worklogComment: string;
};

function estimateToHours(estimate?: string | null): string {
  if (!estimate) return "";
  let totalHours = 0;
  const dayMatch = estimate.match(/(\d+(?:\.\d+)?)d/i);
  const hrMatch = estimate.match(/(\d+(?:\.\d+)?)h/i);
  const minMatch = estimate.match(/(\d+(?:\.\d+)?)m/i);
  if (dayMatch) totalHours += Number(dayMatch[1]) * 8;
  if (hrMatch) totalHours += Number(hrMatch[1]);
  if (minMatch) totalHours += Number(minMatch[1]) / 60;
  if (totalHours <= 0) return "";
  return String(Math.round(totalHours * 100) / 100);
}

export function BulkDialog({
  open,
  issues,
  onClose,
  onDone,
  onNotify,
}: {
  open: boolean;
  issues: SprintIssue[];
  onClose: () => void;
  onDone: () => void;
  onNotify: (text: string, tone: "ok" | "bad") => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [sharedDate, setSharedDate] = useState(today);
  const [sharedComment, setSharedComment] = useState("");
  const [rows, setRows] = useState<RowDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<BulkResultItem[] | null>(null);
  const [hasPreviewed, setHasPreviewed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setResults(null);
    setHasPreviewed(false);

    const initialRows: RowDraft[] = issues.map((issue) => ({
      ticketKey: issue.key,
      summary: issue.summary,
      currentStatus: issue.status,
      workflowLabel: null,
      nextStatuses: [],
      inspecting: true,
      targetStatus: "",
      hours: estimateToHours(issue.remainingEstimate ?? issue.originalEstimate),
      workDate: today,
      worklogComment: "",
    }));
    setRows(initialRows);

    // Fetch live validated transitions & workflow options per ticket (same as Move Ticket module)
    void Promise.all(
      issues.map(async (issue) => {
        try {
          const res = await fetch(`/api/jira/tickets/${encodeURIComponent(issue.key)}/inspect`);
          if (!res.ok) return { key: issue.key, inspected: null };
          const inspected = (await res.json()) as InspectResponse;
          return { key: issue.key, inspected };
        } catch {
          return { key: issue.key, inspected: null };
        }
      }),
    ).then((loaded) => {
      if (cancelled) return;
      const byKey = new Map(loaded.map((l) => [l.key, l.inspected]));
      setRows((curr) =>
        curr.map((row) => {
          const info = byKey.get(row.ticketKey);
          if (!info) return { ...row, inspecting: false };
          const permitted = info.availableActions?.availableTransitions.map((t) => t.toStatus) ?? [];
          const options = Array.from(new Set([...(info.nextStatuses ?? []), ...permitted]));
          return {
            ...row,
            inspecting: false,
            currentStatus: info.currentStatus,
            workflowLabel: info.workflowLabel,
            nextStatuses: options,
          };
        }),
      );
    });

    return () => {
      cancelled = true;
    };
  }, [open, issues, today]);

  if (!open) return null;

  function applyShared() {
    setRows((curr) =>
      curr.map((row) => ({
        ...row,
        workDate: sharedDate || today,
        ...(sharedComment.trim() ? { worklogComment: sharedComment.trim() } : {}),
      })),
    );
    setHasPreviewed(false);
  }

  function updateRow(ticketKey: string, patch: Partial<RowDraft>) {
    setRows((curr) => curr.map((r) => (r.ticketKey === ticketKey ? { ...r, ...patch } : r)));
    setHasPreviewed(false);
  }

  async function runBulk(dryRun: boolean) {
    setBusy(true);
    try {
      const res = await fetch("/api/jira/tickets/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dryRun,
          confirmed: !dryRun,
          items: rows.map((r) => ({
            ticketKey: r.ticketKey,
            executeWorkflow: true,
            ...(r.targetStatus ? { targetStatus: r.targetStatus } : {}),
            ...(r.hours.trim() ? { hours: Number(r.hours), workDate: r.workDate || today } : {}),
            ...(r.hours.trim() && r.worklogComment.trim() ? { worklogComment: r.worklogComment.trim() } : {}),
          })),
        }),
      });
      const data = (await res.json()) as { results?: BulkResultItem[]; error?: string };
      if (!res.ok) {
        onNotify(data.error ?? "Bulk request failed.", "bad");
        return;
      }
      setResults(data.results ?? []);
      if (dryRun) {
        setHasPreviewed(true);
        onNotify(`Previewed ${rows.length} tickets.`, "ok");
      } else {
        const okCount = (data.results ?? []).filter((r) => r.status === "succeeded").length;
        onNotify(`Bulk update finished: ${okCount}/${rows.length} succeeded.`, okCount > 0 ? "ok" : "bad");
        onDone();
      }
    } finally {
      setBusy(false);
    }
  }

  const resultByKey = new Map((results ?? []).map((r) => [r.ticketKey, r]));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-6">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/70 bg-[#fffdf8] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#efe6d8] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Layers className="size-5 text-[#0f5f5a]" />
            <div>
              <h2 className="text-lg font-semibold">Bulk Move & Log Work ({rows.length} tickets)</h2>
              <p className="text-xs text-[#5c5348]">
                Target status defaults to the end of each ticket&apos;s workflow (or pick a validated stop per ticket).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1.5 text-[#5c5348] hover:bg-[#f3efe6]"
            aria-label="Close bulk dialog"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* Compact shared date + comment bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[#efe6d8] bg-[#f3faf8] px-5 py-3">
          <span className="text-xs font-semibold text-[#0f5f5a]">Apply to all:</span>
          <input
            type="date"
            value={sharedDate}
            onChange={(e) => setSharedDate(e.target.value)}
            className="h-9 rounded-xl border border-[#d9cdb8] bg-white px-2.5 text-xs"
          />
          <input
            value={sharedComment}
            onChange={(e) => setSharedComment(e.target.value)}
            placeholder="Shared worklog comment (optional)"
            className="h-9 min-w-[200px] flex-1 rounded-xl border border-[#d9cdb8] bg-white px-3 text-xs"
          />
          <button
            type="button"
            onClick={applyShared}
            className="h-9 rounded-full bg-[#0f5f5a] px-4 text-xs font-medium text-white hover:bg-[#0c4c48]"
          >
            Apply to all
          </button>
        </div>

        {/* Per-ticket rows */}
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {rows.map((row) => {
            const res = resultByKey.get(row.ticketKey);
            return (
              <div
                key={row.ticketKey}
                className="rounded-2xl border border-[#e4d9c8] bg-white p-3.5 shadow-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-mono text-xs font-semibold text-[#0f5f5a]">{row.ticketKey}</span>
                    <span className="ml-2 rounded-full bg-[#f3efe6] px-2 py-0.5 text-[11px] text-[#5c5348]">
                      {row.currentStatus}
                    </span>
                    <p className="mt-0.5 truncate text-sm font-medium">{row.summary}</p>
                  </div>
                </div>

                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <select
                    value={row.targetStatus}
                    disabled={row.inspecting}
                    onChange={(e) => updateRow(row.ticketKey, { targetStatus: e.target.value })}
                    className="h-9 rounded-xl border border-[#d9cdb8] bg-[#fffdf8] px-2.5 text-xs"
                  >
                    <option value="">
                      {row.inspecting
                        ? "Checking transitions…"
                        : row.nextStatuses.length === 0
                          ? "End of workflow"
                          : `End of ${row.workflowLabel ?? "workflow"}`}
                    </option>
                    {row.nextStatuses.map((st) => (
                      <option key={st} value={st}>
                        Stop at: {st}
                      </option>
                    ))}
                  </select>

                  <label className="relative flex items-center">
                    <Clock className="pointer-events-none absolute left-2.5 size-3.5 text-[#8a7d6b]" />
                    <input
                      type="number"
                      step="0.25"
                      min="0"
                      value={row.hours}
                      onChange={(e) => updateRow(row.ticketKey, { hours: e.target.value })}
                      placeholder="Hours"
                      className="h-9 w-full rounded-xl border border-[#d9cdb8] bg-[#fffdf8] pr-2.5 pl-8 text-xs"
                    />
                  </label>

                  <input
                    type="date"
                    value={row.workDate}
                    onChange={(e) => updateRow(row.ticketKey, { workDate: e.target.value })}
                    className="h-9 rounded-xl border border-[#d9cdb8] bg-[#fffdf8] px-2.5 text-xs"
                  />

                  <input
                    value={row.worklogComment}
                    onChange={(e) => updateRow(row.ticketKey, { worklogComment: e.target.value })}
                    placeholder="Worklog comment"
                    className="h-9 rounded-xl border border-[#d9cdb8] bg-[#fffdf8] px-2.5 text-xs"
                  />
                </div>

                {res ? (
                  <div
                    className={cn(
                      "mt-2.5 rounded-xl px-3 py-2 text-xs",
                      res.status === "eligible" || res.status === "succeeded"
                        ? "bg-[#e7f3f1] text-[#0f5f5a]"
                        : "bg-[#fff1e8] text-[#9a3412]",
                    )}
                  >
                    <strong className="uppercase">{res.status}</strong>
                    {res.finalStatus ? ` · Final: ${res.finalStatus}` : ""}
                    {res.plannedSteps && res.plannedSteps.length > 0
                      ? ` · Plan: ${res.plannedSteps.join(" → ")}`
                      : ""}
                    {res.worklogMessage ? ` · ${res.worklogMessage}` : ""}
                    {res.error ? ` · ${res.error}` : ""}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#efe6d8] bg-[#f9f6f0] px-5 py-3.5">
          <p className="text-xs text-[#5c5348]">
            Preview validates each ticket&apos;s live Jira transitions before execution.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-full border border-[#d9cdb8] bg-white px-4 text-xs font-medium"
            >
              Close
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => runBulk(true)}
              className="h-10 rounded-full border border-[#0f5f5a] bg-white px-5 text-xs font-medium text-[#0f5f5a] hover:bg-[#f3faf8] disabled:opacity-50"
            >
              {busy ? "Checking…" : "Preview all"}
            </button>
            <button
              type="button"
              disabled={busy || !hasPreviewed}
              onClick={() => runBulk(false)}
              className="h-10 rounded-full bg-[#9a3412] px-5 text-xs font-medium text-white hover:bg-[#7c2d12] disabled:opacity-50"
            >
              {busy ? "Running…" : `Execute all (${rows.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
