import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { promptDiff } from "@/lib/services/agents";

export const GET = handle(async (req, ctx: RouteContext<"/api/agents/[id]/diff">) => {
  const url = new URL(req.url);
  return promptDiff(await currentUser(req), url, idParam((await ctx.params).id), idParam(url.searchParams.get("from") ?? ""), idParam(url.searchParams.get("to") ?? ""));
});
