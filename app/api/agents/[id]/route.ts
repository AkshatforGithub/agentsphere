import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { getAgent, updateAgent } from "@/lib/services/agents";

type Ctx = RouteContext<"/api/agents/[id]">;

export const GET = handle(async (req, ctx: Ctx) => getAgent(await currentUser(req), new URL(req.url), idParam((await ctx.params).id)));
export const PATCH = handle(async (req, ctx: Ctx) => updateAgent(await currentUser(req), idParam((await ctx.params).id), await body(req)));
