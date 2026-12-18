import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { deleteDocument, documentChunks } from "@/lib/services/knowledge";

type Ctx = RouteContext<"/api/documents/[id]">;
export const GET = handle(async (req, ctx: Ctx) => documentChunks(await currentUser(req), new URL(req.url), idParam((await ctx.params).id)));
export const DELETE = handle(async (req, ctx: Ctx) => deleteDocument(await currentUser(req), idParam((await ctx.params).id)));
