import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { createKey, listKeys } from "@/lib/services/keys";

export const GET = handle(async (req) => listKeys(await currentUser(req), new URL(req.url)));
export const POST = handle(async (req) => Response.json(await createKey(await currentUser(req), await body(req)), { status: 201 }));
