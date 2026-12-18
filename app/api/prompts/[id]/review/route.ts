import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam } from "@/lib/validate";
import { reviewPrompt } from "@/lib/services/agents";

export const POST = handle(async (req, ctx: RouteContext<"/api/prompts/[id]/review">) => reviewPrompt(await currentUser(req), idParam((await ctx.params).id), await body(req)));
