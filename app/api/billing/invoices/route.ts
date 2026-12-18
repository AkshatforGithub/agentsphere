import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { issueInvoice } from "@/lib/services/billing";

export const POST = handle(async (req) => Response.json(await issueInvoice(await currentUser(req), await body(req)), { status: 201 }));
