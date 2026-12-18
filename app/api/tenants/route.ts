import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { listTenants } from "@/lib/services/org";

export const GET = handle(async (req) => listTenants(await currentUser(req)));
