import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { listUsers } from "@/lib/services/org";

export const GET = handle(async (req) => listUsers(await currentUser(req), new URL(req.url)));
