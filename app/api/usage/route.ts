import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { usageSummary } from "@/lib/services/billing";

export const GET = handle(async (req) => usageSummary(await currentUser(req), new URL(req.url)));
