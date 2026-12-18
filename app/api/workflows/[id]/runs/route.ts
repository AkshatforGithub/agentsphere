import { after } from "next/server";
import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { resumeWorkflow, startWorkflow } from "@/lib/services/workflows";

export const maxDuration = 60;

export const POST = handle(async (req, ctx: RouteContext<"/api/workflows/[id]/runs">) => {
  const { id, tenant } = await startWorkflow(await currentUser(req), idParam((await ctx.params).id), await body(req));
  after(() => resumeWorkflow(tenant, id));
  return Response.json({ id, status: "running" }, { status: 202 });
});
