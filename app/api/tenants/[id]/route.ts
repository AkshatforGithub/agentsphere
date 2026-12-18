import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { setTenantStatus } from "@/lib/services/ops";

export const PATCH = handle(async (req, ctx: RouteContext<"/api/tenants/[id]">) => setTenantStatus(await currentUser(req), (await ctx.params).id, await body(req)));
