import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { setAgentTools } from "@/lib/services/agents";

export const PUT = handle(async (req, ctx: RouteContext<"/api/agents/[id]/tools">) => setAgentTools(await currentUser(req), idParam((await ctx.params).id), await body(req)));
