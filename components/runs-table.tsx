"use client";

import Link from "next/link";
import { Badge } from "./ui";
import { num, usd, when } from "./api";

export type RunRow = { id: number; agent: string; input: string; status: string; step_count: number; max_steps: number; cost_usd: number; tokens: number; error_code: string | null; via: string; created_by: string; created_at: string };

export function RunsTable({ runs }: { runs: RunRow[] }) {
  if (!runs.length) return <p className="p-4 text-sm text-muted">No runs yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr><th>Run</th><th>Agent</th><th className="hidden sm:table-cell">Input</th><th>Status</th><th className="hidden md:table-cell text-right">Steps</th><th className="hidden md:table-cell text-right">Tokens</th><th className="text-right">Cost</th><th className="hidden lg:table-cell">Started</th></tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id} className="hover:bg-panel">
              <td><Link href={`/runs/${r.id}`} className="mono text-accent hover:underline">#{r.id}</Link></td>
              <td className="whitespace-nowrap">{r.agent}</td>
              <td className="hidden max-w-xs truncate text-muted sm:table-cell" title={r.input}>{r.input}</td>
              <td><Badge>{r.status}</Badge>{r.error_code && <span className="mono ml-1 text-[11px] text-bad">{r.error_code}</span>}</td>
              <td className="mono hidden text-right md:table-cell">{r.step_count}/{r.max_steps}</td>
              <td className="mono hidden text-right md:table-cell">{num(r.tokens)}</td>
              <td className="mono text-right">{usd(r.cost_usd)}</td>
              <td className="hidden whitespace-nowrap text-muted lg:table-cell">{when(r.created_at)} · <span className="mono">{r.via === "api_key" ? "api" : r.created_by}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
