import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { playground } from "@/lib/services/providers";

export const maxDuration = 60;

/** Server-sent events: `token` events with text, then one `done` event. */
export const POST = handle(async (req) => {
  const r = await playground(await currentUser(req), await body(req));
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (event: string, data: unknown) => ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      send("meta", { provider: r.provider, model: r.model, flagged: r.flagged });
      try {
        for await (const t of r.tokens) send("token", t);
        send("done", {});
      } catch {
        send("error", { message: "The model stopped responding" });
      }
      ctrl.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
});
