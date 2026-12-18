"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { can, type Permission } from "@/lib/permissions";
import { getUser, setUser, type DemoUser } from "./api";

const NAV: { href: string; label: string; perm?: Permission; adminOnly?: boolean; tenantOnly?: boolean }[] = [
  { href: "/", label: "Home" },
  { href: "/agents", label: "Agents", tenantOnly: true },
  { href: "/runs", label: "Runs", tenantOnly: true },
  { href: "/approvals", label: "Approvals", tenantOnly: true },
  { href: "/workflows", label: "Workflows", tenantOnly: true },
  { href: "/knowledge", label: "Knowledge", tenantOnly: true },
  { href: "/tools", label: "Tools", tenantOnly: true },
  { href: "/usage", label: "Usage & billing", tenantOnly: true },
  { href: "/keys", label: "API keys", perm: "keys.manage" },
  { href: "/audit", label: "Audit", perm: "audit.view" },
  { href: "/ops", label: "Ops", perm: "ops.manage" },
  { href: "/docs", label: "API docs" },
];

export function Shell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [user, setU] = useState<DemoUser | null>(null);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    const u = getUser();
    if (!u) router.replace("/login");
    else setU(u); // eslint-disable-line react-hooks/set-state-in-effect -- read once from localStorage after mount
  }, [router]);

  if (!user) return null;
  const items = NAV.filter((n) => (!n.perm || can(user, n.perm)) && (!n.tenantOnly || user.tenant_id));
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  const signOut = () => { setUser(null); router.push("/login"); };

  const links = (onClick?: () => void) =>
    items.map((n) => (
      <Link key={n.href} href={n.href} onClick={onClick} aria-current={active(n.href) ? "page" : undefined}
        className={`block rounded-md px-2.5 py-1.5 text-sm ${active(n.href) ? "bg-accent-soft font-medium text-accent" : "text-ink hover:bg-panel"}`}>
        {n.label}
      </Link>
    ));

  return (
    <div className="min-h-screen md:flex">
      <aside className="hidden w-56 shrink-0 flex-col border-r border-line md:flex">
        <div className="flex h-14 items-center gap-2 border-b border-line px-4">
          <span aria-hidden className="grid h-6 w-6 place-items-center rounded bg-accent font-mono text-xs text-white">◇</span>
          <span className="font-semibold tracking-tight">AgentSphere</span>
        </div>
        <div className="border-b border-line px-4 py-3 text-xs">
          <div className="text-muted">Workspace</div>
          <div className="font-medium">{user.tenant_name ?? "Platform"}</div>
        </div>
        <nav className="flex-1 space-y-0.5 p-2" aria-label="Main">{links()}</nav>
        <div className="border-t border-line p-3 text-xs">
          <div className="font-medium">{user.name}</div>
          <div className="text-muted">{user.title} · <span className="mono">{user.role}</span></div>
          <button className="btn btn-sm mt-2 w-full" onClick={signOut}>Switch user</button>
        </div>
      </aside>

      <header className="sticky top-0 z-10 flex h-12 items-center gap-2 border-b border-line bg-white px-4 md:hidden">
        <span aria-hidden className="grid h-6 w-6 place-items-center rounded bg-accent font-mono text-xs text-white">◇</span>
        <span className="font-semibold">AgentSphere</span>
        <span className="truncate text-xs text-muted">· {user.tenant_name ?? "Platform"}</span>
        <button className="btn btn-sm ml-auto" aria-expanded={menu} aria-controls="mobile-nav" onClick={() => setMenu(!menu)}>Menu</button>
      </header>
      {menu && (
        <nav id="mobile-nav" className="border-b border-line bg-white p-2 md:hidden" aria-label="Main">
          <div className="grid grid-cols-2 gap-0.5">{links(() => setMenu(false))}</div>
          <div className="mt-2 flex items-center justify-between border-t border-line px-2 pt-2 text-xs">
            <span>{user.name} · <span className="mono">{user.role}</span></span>
            <button className="btn btn-sm" onClick={signOut}>Switch user</button>
          </div>
        </nav>
      )}

      <main className="min-w-0 flex-1 px-4 py-6 md:px-8">{children}</main>
    </div>
  );
}
