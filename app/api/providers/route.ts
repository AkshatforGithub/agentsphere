import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { health } from "@/lib/services/providers";

export const GET = handle(async (req) => health(await currentUser(req)));
