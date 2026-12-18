import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { searchAsUser } from "@/lib/services/knowledge";

export const POST = handle(async (req) => searchAsUser(await currentUser(req), new URL(req.url), await body(req)));
