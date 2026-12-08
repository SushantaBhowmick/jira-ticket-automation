"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { stashFlash, ToastStack, useToasts } from "@/components/toast-stack";

export function SetupGate() {
  const router = useRouter();
  const { toasts, notify, dismiss } = useToasts();
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    void fetch("/api/telemetry/pageview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/", timezone: tz }),
    }).catch(() => {});

    let cancelled = false;
    fetch("/api/auth/me")
      .then((res) => res.json())
      .then((data: { authenticated?: boolean }) => {
        if (cancelled) return;
        if (data.authenticated) {
          router.replace("/dashboard");
          return;
        }
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const payloadBody =
        mode === "login"
          ? { email: email.trim(), password, timezone: tz }
          : {
              email: email.trim(),
              password,
              displayName: displayName.trim(),
              companyName: companyName.trim(),
              timezone: tz,
            };

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadBody),
      });
      const data = (await response.json()) as {
        success?: boolean;
        user?: { displayName?: string };
        error?: string;
      };
      if (!response.ok || !data.success) {
        const message = data.error ?? "Authentication failed.";
        setError(message);
        notify(message, "bad");
        return;
      }
      stashFlash(
        mode === "login"
          ? `Signed in as ${data.user?.displayName ?? email.trim()}.`
          : `Workspace created for ${data.user?.displayName ?? displayName.trim()}. Connect Jira next.`,
        "ok",
      );
      router.push("/dashboard");
    } catch {
      const message = "The browser could not reach this app.";
      setError(message);
      notify(message, "bad");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      {!ready ? (
        <main className="mx-auto flex w-full max-w-3xl flex-1 items-center px-4 py-16">
          <p className="text-sm text-[#5c5348]">Opening FlowDesk…</p>
        </main>
      ) : (
        <main className="mx-auto flex w-full max-w-2xl flex-1 items-center px-4 py-12 sm:px-6">
          <div className="w-full overflow-hidden rounded-3xl border border-[#e4d9c8] bg-[#fffdf8] shadow-[0_14px_40px_rgba(28,25,21,0.08)]">
            <div className="bg-[#123d3a] px-6 py-7 text-[#f7fffc] sm:px-8">
              <p className="font-mono text-xs tracking-[0.2em] text-[#9ed2ca] uppercase">FlowDesk</p>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight">Jira workflow automation</h1>
              <p className="mt-2 text-sm leading-6 text-[#d5e8e4]">
                Sign in to your company workspace, connect Jira Cloud securely via Atlassian OAuth, and move tickets or log time without hardcoded rules.
              </p>
              <div className="mt-5 flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMode("login");
                    setError(null);
                  }}
                  className={`rounded-full px-4 py-1.5 text-xs font-medium ${
                    mode === "login" ? "bg-[#f7fffc] text-[#123d3a]" : "bg-white/10 text-[#d5e8e4] hover:bg-white/20"
                  }`}
                >
                  Sign in
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode("register");
                    setError(null);
                  }}
                  className={`rounded-full px-4 py-1.5 text-xs font-medium ${
                    mode === "register" ? "bg-[#f7fffc] text-[#123d3a]" : "bg-white/10 text-[#d5e8e4] hover:bg-white/20"
                  }`}
                >
                  Create workspace
                </button>
              </div>
            </div>

            <form className="p-6 sm:p-8" onSubmit={submit}>
              <h2 className="text-xl font-semibold">
                {mode === "login" ? "Sign in to your workspace" : "Create your company workspace"}
              </h2>
              <p className="mt-1 text-sm text-[#5c5348]">
                {mode === "login"
                  ? "Use your FlowDesk account email and password."
                  : "After signing up, connect your Jira Cloud site with Atlassian authorization — no manual Jira URL needed."}
              </p>

              <div className="mt-5 space-y-4">
                {mode === "register" ? (
                  <>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium tracking-wide text-[#5c5348] uppercase">
                        Your name
                      </span>
                      <input
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Alex Rivera"
                        required
                        className="h-11 w-full rounded-xl border border-[#e4d9c8] bg-white px-3 text-sm outline-none focus:border-[#0f5f5a]"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium tracking-wide text-[#5c5348] uppercase">
                        Company / workspace name
                      </span>
                      <input
                        value={companyName}
                        onChange={(e) => setCompanyName(e.target.value)}
                        placeholder="Acme Engineering"
                        required
                        className="h-11 w-full rounded-xl border border-[#e4d9c8] bg-white px-3 text-sm outline-none focus:border-[#0f5f5a]"
                      />
                    </label>
                  </>
                ) : null}

                <label className="block">
                  <span className="mb-1 block text-xs font-medium tracking-wide text-[#5c5348] uppercase">
                    Work email
                  </span>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    autoComplete="email"
                    required
                    className="h-11 w-full rounded-xl border border-[#e4d9c8] bg-white px-3 text-sm outline-none focus:border-[#0f5f5a]"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium tracking-wide text-[#5c5348] uppercase">
                    Password
                  </span>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === "register" ? "At least 8 characters" : "Enter your password"}
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    required
                    className="h-11 w-full rounded-xl border border-[#e4d9c8] bg-white px-3 text-sm outline-none focus:border-[#0f5f5a]"
                  />
                </label>
              </div>

              {error ? (
                <p className="mt-4 rounded-xl bg-[#fff1e8] px-3 py-2 text-sm text-[#9a3412]" role="alert">
                  {error}
                </p>
              ) : null}

              <div className="mt-6 flex items-center justify-between gap-3">
                <button
                  type="submit"
                  disabled={pending}
                  className="inline-flex h-11 items-center justify-center rounded-full bg-[#0f5f5a] px-6 text-sm font-medium text-white hover:bg-[#0c4c48]"
                >
                  {pending
                    ? mode === "login"
                      ? "Signing in…"
                      : "Creating workspace…"
                    : mode === "login"
                      ? "Sign in"
                      : "Create workspace"}
                </button>
              </div>
            </form>
          </div>
        </main>
      )}
      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </>
  );
}
