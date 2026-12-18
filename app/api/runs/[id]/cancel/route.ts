import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { cancelRun } from "@/lib/services/runs";

export const POST = handle(async (req, ctx: RouteContext<"/api/runs/[id]/cancel">) => cancelRun(await currentUser(req), idParam((await ctx.params).id)));
