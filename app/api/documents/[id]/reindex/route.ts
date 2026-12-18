import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { reindexDocument } from "@/lib/services/knowledge";

export const POST = handle(async (req, ctx: RouteContext<"/api/documents/[id]/reindex">) => reindexDocument(await currentUser(req), idParam((await ctx.params).id)));
