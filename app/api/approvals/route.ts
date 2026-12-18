import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { listApprovals } from "@/lib/services/runs";

export const GET = handle(async (req) => listApprovals(await currentUser(req), new URL(req.url)));
