"use client";

import Link from "next/link";
import { useData, useMe, num, usd } from "@/components/api";
import { Badge, Bar, ErrorBox, Loading, PageHeader, Section, Stat } from "@/components/ui";
import { RunsTable, type RunRow } from "@/components/runs-table";
import { OpsView } from "@/components/ops-view";

type Agent = { id: number; name: string; published_version: number | null; latest_version: number; in_review: number; runs: number; provider: string; tools: string[] | null };
type Approval = { id: number; summary: string; agent: string | null; requested_by: string; created_at: string };
type Usage = { quota: { tokens_used: number; monthly_tokens: number; token_pct: number; runs_today: number; runs_per_day: number; cost_month: number; plan_id: string } };

const INTRO: Record<string, string> = {
  owner: "Review behavior changes, approve sensitive actions and keep spend inside the plan.",
  builder: "Build agents, version their prompts and wire tools and knowledge.",
  operator: "Run agents and workflows, and approve the actions they propose.",
  auditor: "Read-only view of traces, approvals, audit history and security events.",
};

export default function Home() {
  const me = useMe();
  if (!me) return null;
  if (me.role === "admin") return <OpsView />;
  return <TenantHome role={me.role} name={me.name} />;
}

function TenantHome({ role, name }: { role: string; name: string }) {
  const agents = useData<Agent[]>("/api/agents");
  const runs = useData<{ items: RunRow[] }>("/api/runs?limit=8");
  const approvals = useData<Approval[]>("/api/approvals");
  const usage = useData<Usage>("/api/usage");
  const q = usage.data?.quota;
  const inReview = (agents.data ?? []).filter((a) => a.in_review > 0);

  return (
    <div className="space-y-6">
      <PageHeader title={`Hello, ${name.split(" ")[0]}`} sub={INTRO[role]} />
      <ErrorBox error={agents.error || runs.error} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Tokens this month" value={q ? num(q.tokens_used) : "…"} sub={q && <span className="block pt-1"><Bar pct={q.token_pct} /><span className="mt-1 block">{q.token_pct}% of {num(q.monthly_tokens)} · {q.plan_id}</span></span>} />
        <Stat label="Runs today" value={q ? `${q.runs_today}` : "…"} sub={q && `limit ${q.runs_per_day}/day`} />
        <Stat label="Pending approvals" value={approvals.data ? approvals.data.length : "…"} sub={<Link href="/approvals" className="text-accent hover:underline">open queue</Link>} />
        <Stat label="Spend this month" value={q ? usd(q.cost_month, 4) : "…"} sub="model cost" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Section title="Agents" className="lg:col-span-1" actions={<Link href="/agents" className="text-xs text-accent hover:underline">All agents</Link>}>
          {agents.loading ? <Loading /> : (
            <ul className="divide-y divide-line">
              {(agents.data ?? []).map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <div className="min-w-0">
                    <Link href={`/agents/${a.id}`} className="font-medium hover:text-accent">{a.name}</Link>
                    <div className="mono truncate text-muted">{a.provider} · {(a.tools ?? []).length} tools · {a.runs} runs</div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {a.published_version ? <Badge tone="ok">{`v${a.published_version} live`}</Badge> : <Badge tone="neutral">unpublished</Badge>}
                    {a.in_review > 0 && <Badge tone="accent">in review</Badge>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title={role === "owner" ? "Needs your review" : "Waiting on people"} className="lg:col-span-2">
          <ul className="divide-y divide-line">
            {inReview.map((a) => (
              <li key={`r${a.id}`} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                <span><Badge tone="accent">prompt review</Badge> <span className="ml-1">{a.name} v{a.latest_version}</span></span>
                <Link href={`/agents/${a.id}`} className="btn btn-sm">Open</Link>
              </li>
            ))}
            {(approvals.data ?? []).slice(0, 5).map((ap) => (
              <li key={`a${ap.id}`} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                <span className="min-w-0 truncate"><Badge tone="warn">approval</Badge> <span className="ml-1">{ap.summary}</span> <span className="text-muted">· by {ap.requested_by}</span></span>
                <Link href="/approvals" className="btn btn-sm shrink-0">Review</Link>
              </li>
            ))}
            {!inReview.length && !(approvals.data ?? []).length && <li className="px-4 py-3 text-sm text-muted">Nothing is waiting.</li>}
          </ul>
        </Section>
      </div>

      <Section title="Recent runs" actions={<Link href="/runs" className="text-xs text-accent hover:underline">All runs</Link>}>
        {runs.loading ? <Loading /> : <RunsTable runs={runs.data?.items ?? []} />}
      </Section>
    </div>
  );
}
