import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { pageParams } from "@/lib/validate";
import { securityEvents } from "@/lib/services/org";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return securityEvents(await currentUser(req), url, pageParams(url));
});
