"use client";

import type { ReactNode } from "react";

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {sub && <p className="mt-0.5 text-sm text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Section({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

const TONES: Record<string, string> = {
  ok: "bg-green-50 text-ok border-green-200",
  warn: "bg-amber-50 text-warn border-amber-200",
  bad: "bg-red-50 text-bad border-red-200",
  accent: "bg-accent-soft text-accent border-indigo-200",
  neutral: "bg-panel text-muted border-line",
};

const STATUS_TONE: Record<string, keyof typeof TONES> = {
  succeeded: "ok", published: "ok", indexed: "ok", approved: "ok", up: "ok", active: "ok", executed: "ok", issued: "ok",
  running: "accent", in_review: "accent", processing: "accent", pending: "warn", awaiting_approval: "warn", waiting: "warn", draft: "neutral", degraded: "warn",
  failed: "bad", rejected: "bad", blocked: "bad", error: "bad", cancelled: "neutral", archived: "neutral", down: "bad", suspended: "bad", revoked: "neutral",
  critical: "bad", warning: "warn", info: "accent",
};

export function Badge({ children, tone }: { children: ReactNode; tone?: keyof typeof TONES }) {
  const t = tone ?? STATUS_TONE[String(children)] ?? "neutral";
  return <span className={`inline-flex items-center rounded border px-1.5 py-px text-[11px] font-medium whitespace-nowrap ${TONES[t]}`}>{String(children).replaceAll("_", " ")}</span>;
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 font-mono text-xl tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

export function Bar({ pct }: { pct: number }) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div className="h-1.5 w-full rounded-full bg-line" role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-1.5 rounded-full ${p > 90 ? "bg-bad" : p > 70 ? "bg-warn" : "bg-accent"}`} style={{ width: `${p}%` }} />
    </div>
  );
}

export const Loading = () => <p className="p-4 text-sm text-muted">Loading…</p>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="p-4 text-sm text-muted">{children}</p>;
export const ErrorBox = ({ error }: { error: string | null }) => (error ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-bad">{error}</p> : null);
export const Notice = ({ children }: { children: ReactNode }) => <p role="status" className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-ok">{children}</p>;

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-faint">{hint}</span>}
    </label>
  );
}

export function Json({ value }: { value: unknown }) {
  if (value === null || value === undefined) return null;
  return <pre className="mono max-h-56 overflow-auto rounded-md bg-panel p-2 leading-relaxed whitespace-pre-wrap break-words text-[12px] text-ink">{JSON.stringify(value, null, 2)}</pre>;
}
