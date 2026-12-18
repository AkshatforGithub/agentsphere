import { after } from "next/server";
import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { continueAfter, decide } from "@/lib/services/runs";

export const maxDuration = 60;

export const POST = handle(async (req, ctx: RouteContext<"/api/approvals/[id]">) => {
  const user = await currentUser(req);
  const d = await decide(user, idParam((await ctx.params).id), await body(req));
  after(() => continueAfter(user.tenant_id!, d));
  return d;
});
