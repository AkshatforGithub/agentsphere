import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openapi } from "@/lib/openapi";

/** Every route.ts under app/api, as an OpenAPI path with its exported methods. */
function routes(dir = "app/api"): { path: string; methods: string[] }[] {
  const out: { path: string; methods: string[] }[] = [];
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) out.push(...routes(p));
    else if (f === "route.ts") out.push({ path: "/" + path.dirname(p).replace(/\[(\w+)\]/g, "{$1}").replace(/^app\//, ""), methods: [] });
  }
  return out;
}

describe("OpenAPI document", () => {
  it("documents every API route", () => {
    const spec = openapi();
    const missing = routes().map((r) => r.path).filter((p) => p !== "/api/openapi" && !spec.paths[p]);
    expect(missing).toEqual([]);
  });
  it("is structurally valid", () => {
    const spec = openapi();
    expect(spec.openapi).toBe("3.1.0");
    for (const [p, methods] of Object.entries(spec.paths)) {
      for (const op of Object.values(methods) as { parameters?: { in: string; name: string }[] }[]) {
        const pathParams = [...p.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
        const declared = (op.parameters ?? []).filter((x) => x.in === "path").map((x) => x.name);
        expect(declared.sort()).toEqual(pathParams.sort());
      }
    }
  });
});
