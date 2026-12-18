import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { reviewToolVersion } from "@/lib/services/tools";

export const POST = handle(async (req, ctx: RouteContext<"/api/tool-versions/[id]/review">) => reviewToolVersion(await currentUser(req), idParam((await ctx.params).id), await body(req)));
