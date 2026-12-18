import { after } from "next/server";
import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, pageParams } from "@/lib/validate";
import { advance } from "@/lib/agents/engine";
import { listRuns, startRun } from "@/lib/services/runs";

export const maxDuration = 60;

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return listRuns(await currentUser(req), url, pageParams(url));
});

/** Starts a run and returns at once; the engine keeps working after the response (watch /api/runs/:id/events). */
export const POST = handle(async (req) => {
  const user = await currentUser(req);
  const key = req.headers.get("idempotency-key")?.slice(0, 100) || null;
  const r = await startRun(user, await body(req), key);
  if (!r.replayed) after(() => advance(user.tenant_id!, r.id));
  return Response.json(r, { status: r.replayed ? 200 : 202 });
});
