import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { getRun } from "@/lib/services/runs";

export const GET = handle(async (req, ctx: RouteContext<"/api/runs/[id]">) => getRun(await currentUser(req), new URL(req.url), idParam((await ctx.params).id)));
