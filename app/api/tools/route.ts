import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { listTools } from "@/lib/services/tools";

export const GET = handle(async (req) => listTools(await currentUser(req), new URL(req.url)));
