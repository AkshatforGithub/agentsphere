"use client";

import { useState } from "react";
import { api, cents, num, usd, useData, useMe } from "@/components/api";
import { Badge, Bar, ErrorBox, Loading, Notice, PageHeader, Section, Stat } from "@/components/ui";
import { can } from "@/lib/permissions";

type Plan = { id: string; name: string; price_cents: number; monthly_tokens: number; runs_per_day: number; max_cost_per_run: number; max_steps: number };
type Usage = {
  quota: { plan_id: string; status: string; monthly_tokens: number; runs_per_day: number; tokens_used: number; runs_today: number; runs_month: number; cost_month: number; token_pct: number; max_cost_per_run: number; max_steps: number };
  preview: { period: string; base_cents: number; usage_cents: number; total_cents: number };
  daily: { day: string; tokens: number; cost_usd: number }[];
  byAgent: { agent: string; tokens: number; cost_usd: number; runs: number }[];
  byProvider: { provider: string; model: string; tokens_in: number; tokens_out: number; cost_usd: number }[];
  plans: Plan[];
  invoices: { id: number; period: string; plan_id: string; base_cents: number; usage_cents: number; total_cents: number; tokens: number; runs: number; status: string }[];
};

export default function UsagePage() {
  const me = useMe();
  const { data, error, loading, reload } = useData<Usage>("/api/usage");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>, ok: string) {
    setErr(null);
    setMsg(null);
    try { await fn(); setMsg(ok); reload(); } catch (e) { setErr((e as Error).message); }
  }
  if (loading || !me) return <Loading />;
  if (!data) return <ErrorBox error={error} />;
  const { quota: q } = data;
  const max = Math.max(1, ...data.daily.map((d) => d.tokens));
  const billing = can(me, "billing.manage");

  return (
    <div className="space-y-6">
      <PageHeader title="Usage & billing" sub="Quotas are checked before every model call. Billing is simulated: plan price plus model cost with a 20% margin." />
      {msg && <Notice>{msg}</Notice>}
      <ErrorBox error={err} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Tokens this month" value={num(q.tokens_used)} sub={<span className="block pt-1"><Bar pct={q.token_pct} /><span className="mt-1 block">{q.token_pct}% of {num(q.monthly_tokens)}</span></span>} />
        <Stat label="Runs today" value={q.runs_today} sub={<span className="block pt-1"><Bar pct={(q.runs_today / q.runs_per_day) * 100} /><span className="mt-1 block">limit {q.runs_per_day}/day · {q.runs_month} this month</span></span>} />
        <Stat label="Model cost this month" value={usd(q.cost_month)} sub={`cap per run ${usd(q.max_cost_per_run, 2)}`} />
        <Stat label={`Invoice preview ${data.preview.period}`} value={cents(data.preview.total_cents)} sub={`${cents(data.preview.base_cents)} plan + ${cents(data.preview.usage_cents)} usage`} />
      </div>

      <Section title="Tokens per day (last 14 days)">
        <div className="flex h-44 items-end gap-1 px-4 pt-4 pb-2" role="img" aria-label="Daily token usage bar chart">
          {data.daily.map((d) => (
            <div key={d.day} className="group relative flex h-full flex-1 flex-col justify-end">
              <div className="rounded-t bg-accent/80 transition-colors group-hover:bg-accent" style={{ height: `${(d.tokens / max) * 100}%`, minHeight: d.tokens ? 2 : 0 }} />
              <span className="mono pointer-events-none absolute -top-5 left-1/2 hidden -translate-x-1/2 rounded bg-ink px-1.5 text-white group-hover:block whitespace-nowrap">{num(d.tokens)}</span>
            </div>
          ))}
        </div>
        <div className="mono flex justify-between px-4 pb-3 text-faint"><span>{data.daily[0]?.day}</span><span>{data.daily.at(-1)?.day}</span></div>
      </Section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="By agent (this month)">
          <table className="table"><thead><tr><th>Agent</th><th className="text-right">Runs</th><th className="text-right">Tokens</th><th className="text-right">Cost</th></tr></thead>
            <tbody>{data.byAgent.map((a) => <tr key={a.agent}><td>{a.agent}</td><td className="mono text-right">{a.runs}</td><td className="mono text-right">{num(a.tokens)}</td><td className="mono text-right">{usd(a.cost_usd)}</td></tr>)}</tbody>
          </table>
        </Section>
        <Section title="By provider (this month)">
          <table className="table"><thead><tr><th>Provider</th><th className="text-right">In</th><th className="text-right">Out</th><th className="text-right">Cost</th></tr></thead>
            <tbody>{data.byProvider.map((p) => <tr key={p.provider + p.model}><td>{p.provider}<div className="mono text-muted">{p.model}</div></td><td className="mono text-right">{num(p.tokens_in)}</td><td className="mono text-right">{num(p.tokens_out)}</td><td className="mono text-right">{usd(p.cost_usd)}</td></tr>)}</tbody>
          </table>
        </Section>
      </div>

      <Section title="Plans">
        <div className="grid gap-3 p-4 md:grid-cols-3">
          {data.plans.map((p) => (
            <div key={p.id} className={`card p-4 ${p.id === q.plan_id ? "border-accent ring-2 ring-accent-soft" : ""}`}>
              <div className="flex items-center justify-between"><span className="font-semibold">{p.name}</span>{p.id === q.plan_id && <Badge tone="accent">current</Badge>}</div>
              <div className="mono mt-1 text-lg">{cents(p.price_cents)}<span className="text-xs text-muted">/mo</span></div>
              <ul className="mono mt-2 space-y-0.5 text-muted">
                <li>{num(p.monthly_tokens)} tokens/mo</li><li>{num(p.runs_per_day)} runs/day</li><li>≤{p.max_steps} steps · ≤{usd(p.max_cost_per_run, 2)}/run</li>
              </ul>
              {billing && p.id !== q.plan_id && <button className="btn btn-sm mt-3 w-full" onClick={() => act(() => api("/api/billing/plan", { method: "PUT", json: { plan_id: p.id } }), `Switched to ${p.name}`)}>Switch to {p.name}</button>}
            </div>
          ))}
        </div>
      </Section>

      <Section title="Invoices" actions={billing && <button className="btn btn-sm" onClick={() => act(() => api("/api/billing/invoices", { method: "POST", json: { period: data.preview.period } }), `Invoice for ${data.preview.period} issued`)}>Issue {data.preview.period}</button>}>
        {!data.invoices.length ? <p className="p-4 text-sm text-muted">No invoices issued yet.</p> : (
          <table className="table"><thead><tr><th>Period</th><th>Plan</th><th className="text-right">Tokens</th><th className="text-right">Runs</th><th className="text-right">Plan</th><th className="text-right">Usage</th><th className="text-right">Total</th><th>Status</th></tr></thead>
            <tbody>{data.invoices.map((i) => <tr key={i.id}><td className="mono">{i.period}</td><td>{i.plan_id}</td><td className="mono text-right">{num(i.tokens)}</td><td className="mono text-right">{i.runs}</td><td className="mono text-right">{cents(i.base_cents)}</td><td className="mono text-right">{cents(i.usage_cents)}</td><td className="mono text-right font-medium">{cents(i.total_cents)}</td><td><Badge>{i.status}</Badge></td></tr>)}</tbody>
          </table>
        )}
      </Section>
    </div>
  );
}
