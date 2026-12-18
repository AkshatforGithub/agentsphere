"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { setUser, type DemoUser } from "@/components/api";

const ROLE_NOTE: Record<string, string> = {
  owner: "reviews prompts, approves actions, billing, keys",
  builder: "builds agents, prompts, tools, knowledge",
  operator: "runs agents and workflows, approves actions",
  auditor: "read-only: traces, audit log, security events",
  admin: "platform ops: provider health, incidents, kill switch",
};

export default function Login() {
  const router = useRouter();
  const [users, setUsers] = useState<DemoUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/demo-users").then((r) => r.json()).then(setUsers).catch(() => setError("Could not load demo accounts"));
  }, []);

  const groups = new Map<string, DemoUser[]>();
  for (const u of users ?? []) {
    const k = u.tenant_name ?? "Platform";
    groups.set(k, [...(groups.get(k) ?? []), u]);
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <div className="mb-8 flex items-center gap-2">
        <span aria-hidden className="grid h-8 w-8 place-items-center rounded-md bg-accent font-mono text-white">◇</span>
        <div>
          <h1 className="text-xl font-semibold tracking-tight">AgentSphere</h1>
          <p className="text-sm text-muted">Multi-tenant AI agents, knowledge and workflow automation</p>
        </div>
      </div>
      <p className="mb-4 text-sm">Pick a demo account. Two separate workspaces show tenant isolation; the platform admin sees operations.</p>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {!users && !error && <p className="text-sm text-muted">Loading…</p>}
      <div className="space-y-6">
        {[...groups.entries()].map(([tenant, list]) => (
          <section key={tenant}>
            <h2 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">{tenant}</h2>
            <div className="grid gap-2 sm:grid-cols-2">
              {list.map((u) => (
                <button key={u.id} onClick={() => { setUser(u); router.push("/"); }}
                  className="card flex flex-col items-start px-4 py-3 text-left transition-colors hover:border-accent focus-visible:outline-2 focus-visible:outline-accent">
                  <span className="flex w-full items-center justify-between">
                    <span className="font-medium">{u.name}</span>
                    <span className="mono rounded bg-panel px-1.5 text-muted">{u.role}</span>
                  </span>
                  <span className="text-xs text-muted">{u.title}</span>
                  <span className="mt-1 text-xs text-faint">{ROLE_NOTE[u.role]}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
