import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { createPromptDraft } from "@/lib/services/agents";

export const POST = handle(async (req, ctx: RouteContext<"/api/agents/[id]/prompts">) =>
  Response.json(await createPromptDraft(await currentUser(req), idParam((await ctx.params).id), await body(req)), { status: 201 }));
