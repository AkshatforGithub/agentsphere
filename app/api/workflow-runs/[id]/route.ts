import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { getWorkflowRun } from "@/lib/services/workflows";

export const GET = handle(async (req, ctx: RouteContext<"/api/workflow-runs/[id]">) => getWorkflowRun(await currentUser(req), new URL(req.url), idParam((await ctx.params).id)));
