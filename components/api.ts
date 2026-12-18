"use client";

import { useCallback, useEffect, useState } from "react";
import type { Role } from "@/lib/permissions";

export type DemoUser = { id: string; name: string; title: string; role: Role; tenant_id: string | null; tenant_name: string | null };

const KEY = "agentsphere-user";

export function getUser(): DemoUser | null {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}
export const setUser = (u: DemoUser | null) => (u ? localStorage.setItem(KEY, JSON.stringify(u)) : localStorage.removeItem(KEY));

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** Platform admins read a tenant chosen in the ops view; everyone else reads their own. */
export function tenantQuery(path: string) {
  const u = getUser();
  if (u?.role !== "admin") return path;
  const t = (typeof window !== "undefined" && localStorage.getItem("agentsphere-admin-tenant")) || "acme";
  return `${path}${path.includes("?") ? "&" : "?"}tenant=${t}`;
}

/** fetch with the demo user header; throws ApiError carrying the server's safe message. */
export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const u = getUser();
  if (u) headers.set("x-demo-user", u.id);
  if (init.json !== undefined) headers.set("content-type", "application/json");
  if (init.idempotencyKey) headers.set("idempotency-key", init.idempotencyKey);
  const res = await fetch(path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  if (res.status === 401 && !path.startsWith("/api/v1")) {
    setUser(null);
    window.location.assign("/login"); // eslint-disable-line @next/next/no-location-assign-relative-destination -- hard reset after the user is cleared
  }
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "ERROR", data?.error?.message ?? "Request failed");
  return data as T;
}

/** Loads a GET endpoint; reload() refetches. */
export function useData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>(tenantQuery(path))
      .then((d) => { if (live) { setData(d); setError(null); } })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading: !data && !error, reload };
}

/** The signed-in demo user, read after mount (localStorage isn't available during SSR). */
export function useMe() {
  const [u, setU] = useState<DemoUser | null>(null);
  useEffect(() => setU(getUser()), []); // eslint-disable-line react-hooks/set-state-in-effect -- read once from localStorage
  return u;
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
export const usd = (n: number | string | null | undefined, digits = 4) => (n === null || n === undefined ? "—" : `$${Number(n).toFixed(digits)}`);
export const cents = (n: number) => `$${(n / 100).toFixed(2)}`;
export const num = (n: number | string | null | undefined) => (n === null || n === undefined ? "—" : Number(n).toLocaleString("en-US"));
export const when = (d: string | null | undefined) => (d ? new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
