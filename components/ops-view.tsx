"use client";

import { useState } from "react";
import { api, num, usd, useData, when } from "./api";
import { Badge, ErrorBox, Loading, PageHeader, Section } from "./ui";

type Provider = { provider: string; model: string; status: string; configured: boolean; forced_outage: boolean; calls: number; failures: number; consecutive_failures: number; avg_latency_ms: number; last_error: string | null; last_ok_at: string | null };
type Tenant = { id: string; name: string; status: string; plan_id: string; tokens_1h: number; avg_hourly_7d: number; tokens_24h: number; cost_24h: number; runs_24h: number; failed_24h: number };
type Alert = { severity: string; kind: string; tenant: string | null; title: string; detail: string; runbook: string };
type Ops = { providers: Provider[]; tenants: Tenant[]; alerts: Alert[]; failures: { tenant_id: string; error_code: string; n: number }[]; stuck: { id: number; tenant_id: string; status: string }[]; recent: { id: number; tenant_id: string | null; run_id: number | null; kind: string; detail: unknown; created_at: string }[] };

export function OpsView() {
  const { data, error, reload } = useData<Ops>("/api/ops");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setActionError(null);
    try { await fn(); reload(); } catch (e) { setActionError((e as Error).message); } finally { setBusy(null); }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Platform operations" sub="Provider health, tenant spend and incidents computed from live data." actions={<button className="btn" onClick={reload}>Refresh</button>} />
      <ErrorBox error={error || actionError} />
      {!data ? <Loading /> : (
        <>
          <Section title={`Alerts (${data.alerts.length})`}>
            {!data.alerts.length ? <p className="p-4 text-sm text-muted">No open alerts.</p> : (
              <ul className="divide-y divide-line">
                {data.alerts.map((a, i) => (
                  <li key={i} className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge>{a.severity}</Badge>
                      <span className="text-sm font-medium">{a.title}</span>
                      {a.tenant && <span className="mono text-muted">{a.tenant}</span>}
                    </div>
                    <p className="mt-1 text-sm text-muted">{a.detail}</p>
                    <details className="mt-1 text-sm">
                      <summary className="cursor-pointer text-accent">Runbook</summary>
                      <p className="mt-1 max-w-3xl">{a.runbook}</p>
                    </details>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section title="Model providers">
              <div className="overflow-x-auto">
                <table className="table">
                  <thead><tr><th>Provider</th><th>Status</th><th className="text-right">Calls</th><th className="text-right">Fail</th><th className="text-right">Latency</th><th /></tr></thead>
                  <tbody>
                    {data.providers.map((p) => (
                      <tr key={p.provider}>
                        <td><div className="font-medium">{p.provider}</div><div className="mono text-muted">{p.model}</div></td>
                        <td><Badge>{p.status}</Badge>{!p.configured && <div className="text-xs text-muted">no key</div>}</td>
                        <td className="mono text-right">{num(p.calls)}</td>
                        <td className="mono text-right">{num(p.failures)}</td>
                        <td className="mono text-right">{p.avg_latency_ms} ms</td>
                        <td className="text-right">
                          <button className={p.forced_outage ? "btn btn-sm" : "btn-danger btn-sm"} disabled={busy === p.provider}
                            onClick={() => act(p.provider, () => api(`/api/providers/${p.provider}`, { method: "PATCH", json: { forced_outage: !p.forced_outage } }))}>
                            {p.forced_outage ? "End outage" : "Simulate outage"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>

            <Section title="Tenants (last 24h)">
              <div className="overflow-x-auto">
                <table className="table">
                  <thead><tr><th>Tenant</th><th className="text-right">Tokens</th><th className="text-right">Cost</th><th className="text-right">Runs</th><th /></tr></thead>
                  <tbody>
                    {data.tenants.map((t) => (
                      <tr key={t.id}>
                        <td><div className="font-medium">{t.name}</div><div className="text-xs text-muted"><span className="mono">{t.plan_id}</span> · <Badge>{t.status}</Badge></div></td>
                        <td className="mono text-right">{num(t.tokens_24h)}<div className="text-[11px] text-muted">{num(t.tokens_1h)} last hr</div></td>
                        <td className="mono text-right">{usd(t.cost_24h)}</td>
                        <td className="mono text-right">{t.runs_24h}{t.failed_24h > 0 && <div className="text-[11px] text-bad">{t.failed_24h} failed</div>}</td>
                        <td className="text-right">
                          <button className={t.status === "active" ? "btn-danger btn-sm" : "btn btn-sm"} disabled={busy === t.id}
                            onClick={() => act(t.id, () => api(`/api/tenants/${t.id}`, { method: "PATCH", json: { status: t.status === "active" ? "suspended" : "active" } }))}>
                            {t.status === "active" ? "Suspend" : "Reactivate"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section title="Failed runs by cause (24h)">
              {!data.failures.length ? <p className="p-4 text-sm text-muted">No failed runs.</p> : (
                <table className="table"><tbody>
                  {data.failures.map((f, i) => <tr key={i}><td className="mono">{f.error_code}</td><td className="mono text-muted">{f.tenant_id}</td><td className="mono text-right">{f.n}</td></tr>)}
                </tbody></table>
              )}
            </Section>
            <Section title="Recent security events">
              <ul className="max-h-80 divide-y divide-line overflow-auto">
                {data.recent.map((e) => (
                  <li key={e.id} className="flex items-start justify-between gap-2 px-4 py-2 text-sm">
                    <span><Badge tone={e.kind === "cross_tenant" ? "bad" : "warn"}>{e.kind}</Badge> <span className="mono text-muted">{e.tenant_id ?? "—"}{e.run_id ? ` · run #${e.run_id}` : ""}</span></span>
                    <span className="shrink-0 text-xs text-muted">{when(e.created_at)}</span>
                  </li>
                ))}
                {!data.recent.length && <li className="px-4 py-3 text-sm text-muted">None.</li>}
              </ul>
            </Section>
          </div>
        </>
      )}
    </div>
  );
}
