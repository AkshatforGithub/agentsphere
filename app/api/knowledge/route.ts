import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { createSource, listSources } from "@/lib/services/knowledge";

export const GET = handle(async (req) => listSources(await currentUser(req), new URL(req.url)));
export const POST = handle(async (req) => Response.json(await createSource(await currentUser(req), await body(req)), { status: 201 }));
