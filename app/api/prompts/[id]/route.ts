import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { editPromptDraft } from "@/lib/services/agents";

export const PATCH = handle(async (req, ctx: RouteContext<"/api/prompts/[id]">) => editPromptDraft(await currentUser(req), idParam((await ctx.params).id), await body(req)));
