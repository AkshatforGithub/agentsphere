import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { proposeToolVersion } from "@/lib/services/tools";

export const POST = handle(async (req, ctx: RouteContext<"/api/tools/[id]/versions">) =>
  Response.json(await proposeToolVersion(await currentUser(req), idParam((await ctx.params).id), await body(req)), { status: 201 }));
