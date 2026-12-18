import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { overview } from "@/lib/services/ops";

export const GET = handle(async (req) => overview(await currentUser(req)));
