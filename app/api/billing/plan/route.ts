import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { changePlan } from "@/lib/services/billing";

export const PUT = handle(async (req) => changePlan(await currentUser(req), await body(req)));
