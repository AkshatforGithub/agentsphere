import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { revokeKey } from "@/lib/services/keys";

export const DELETE = handle(async (req, ctx: RouteContext<"/api/keys/[id]">) => revokeKey(await currentUser(req), idParam((await ctx.params).id)));
