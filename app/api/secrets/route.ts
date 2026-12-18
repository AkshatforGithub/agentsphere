import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { listSecrets, putSecret } from "@/lib/services/tools";

export const GET = handle(async (req) => listSecrets(await currentUser(req), new URL(req.url)));
export const PUT = handle(async (req) => putSecret(await currentUser(req), await body(req)));
