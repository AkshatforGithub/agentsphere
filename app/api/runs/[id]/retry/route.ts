import { after } from "next/server";
import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { advance } from "@/lib/agents/engine";
import { retryRun } from "@/lib/services/runs";

export const maxDuration = 60;

export const POST = handle(async (req, ctx: RouteContext<"/api/runs/[id]/retry">) => {
  const id = idParam((await ctx.params).id);
  const { tenant, ...r } = await retryRun(await currentUser(req), id, new URL(req.url));
  after(() => advance(tenant, id));
  return r;
});
