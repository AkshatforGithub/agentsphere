import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { me } from "@/lib/services/org";

export const GET = handle(async (req) => me(await currentUser(req)));
