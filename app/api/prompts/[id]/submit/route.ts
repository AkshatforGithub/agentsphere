import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { submitPrompt } from "@/lib/services/agents";

export const POST = handle(async (req, ctx: RouteContext<"/api/prompts/[id]/submit">) => submitPrompt(await currentUser(req), idParam((await ctx.params).id)));
