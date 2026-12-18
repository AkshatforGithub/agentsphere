import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { updateTool } from "@/lib/services/tools";

export const PATCH = handle(async (req, ctx: RouteContext<"/api/tools/[id]">) => updateTool(await currentUser(req), idParam((await ctx.params).id), await body(req)));
