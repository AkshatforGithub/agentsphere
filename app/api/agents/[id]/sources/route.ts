import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { setAgentSources } from "@/lib/services/agents";

export const PUT = handle(async (req, ctx: RouteContext<"/api/agents/[id]/sources">) => setAgentSources(await currentUser(req), idParam((await ctx.params).id), await body(req)));
