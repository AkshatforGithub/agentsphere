"use client";

import { useEffect, useState } from "react";
import { Loading, PageHeader, Section } from "@/components/ui";

type Op = { tags: string[]; summary: string; parameters?: { name: string; in: string; required: boolean }[]; requestBody?: { content: Record<string, { schema?: unknown }> }; security?: unknown[] };
type Spec = { info: { title: string; version: string; description: string }; paths: Record<string, Record<string, Op>> };

const METHOD: Record<string, string> = { get: "text-ok", post: "text-accent", put: "text-warn", patch: "text-warn", delete: "text-bad" };

export default function Docs() {
  const [spec, setSpec] = useState<Spec | null>(null);
  useEffect(() => { fetch("/api/openapi").then((r) => r.json()).then(setSpec); }, []);
  if (!spec) return <Loading />;
  const groups = new Map<string, { path: string; method: string; op: Op }[]>();
  for (const [path, methods] of Object.entries(spec.paths))
    for (const [method, op] of Object.entries(methods)) groups.set(op.tags[0], [...(groups.get(op.tags[0]) ?? []), { path, method, op }]);

  return (
    <div className="space-y-6">
      <PageHeader title="API reference" sub={<>{spec.info.description} <a className="text-accent hover:underline" href="/api/openapi" target="_blank">OpenAPI JSON</a></>} />
      {[...groups.entries()].map(([tag, ops]) => (
        <Section key={tag} title={tag}>
          <ul className="divide-y divide-line">
            {ops.map(({ path, method, op }) => (
              <li key={method + path} className="px-4 py-2">
                <details>
                  <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 text-sm">
                    <span className={`mono w-14 font-semibold uppercase ${METHOD[method]}`}>{method}</span>
                    <span className="mono">{path}</span>
                    <span className="text-muted">{op.summary}</span>
                    {op.security && <span className="mono rounded bg-accent-soft px-1 text-accent">api key</span>}
                  </summary>
                  <div className="mt-2 space-y-2 pl-16">
                    {op.parameters && <div className="mono text-muted">{op.parameters.map((p) => `${p.in}:${p.name}${p.required ? "*" : ""}`).join("  ")}</div>}
                    {op.requestBody && <pre className="mono overflow-x-auto rounded bg-panel p-2 text-[12px]">{JSON.stringify(Object.values(op.requestBody.content)[0]?.schema, null, 2)}</pre>}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}
