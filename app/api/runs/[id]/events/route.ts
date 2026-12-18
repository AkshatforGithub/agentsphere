import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { runProgress } from "@/lib/services/runs";

export const maxDuration = 60;

/**
 * Server-sent events for a run's live trace: a `step` event per new trace step and a `status` event
 * whenever the run's status changes. Stays open while the run waits for approval; closes when it ends, or after ~50s
 * (the browser's EventSource reconnects with Last-Event-ID).
 */
export const GET = handle(async (req, ctx: RouteContext<"/api/runs/[id]/events">) => {
  const user = await currentUser(req);
  const url = new URL(req.url);
  const id = idParam((await ctx.params).id);
  let last = Number(req.headers.get("last-event-id") ?? url.searchParams.get("after") ?? 0) || 0;
  await runProgress(user, url, id, last); // 404 before the stream opens
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (event: string, data: unknown, eventId?: number) =>
        ctrl.enqueue(enc.encode(`${eventId ? `id: ${eventId}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      const started = Date.now();
      let status = "";
      try {
        while (Date.now() - started < 50_000 && !req.signal.aborted) {
          const p = await runProgress(user, url, id, last);
          for (const s of p.steps) { last = s.ord as number; send("step", s, last); }
          if (p.run.status !== status) { status = p.run.status; send("status", p.run); }
          if (["succeeded", "failed", "cancelled"].includes(status)) break;
          await new Promise((r) => setTimeout(r, 700));
        }
      } catch {
        send("error", { message: "stream interrupted" });
      }
      ctrl.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" } });
});
