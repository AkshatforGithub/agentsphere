import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { createRelease } from "@/lib/services/agents";

export const POST = handle(async (req, ctx: RouteContext<"/api/agents/[id]/releases">) =>
  Response.json(await createRelease(await currentUser(req), idParam((await ctx.params).id), await body(req)), { status: 201 }));
