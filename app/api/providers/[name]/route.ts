import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { setOutage } from "@/lib/services/providers";

export const PATCH = handle(async (req, ctx: RouteContext<"/api/providers/[name]">) => setOutage(await currentUser(req), (await ctx.params).name, await body(req)));
