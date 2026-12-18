import { handle } from "@/lib/errors";
import { body } from "@/lib/validate";
import { keyPrincipal } from "@/lib/services/keys";
import { search } from "@/lib/services/knowledge";

/** Public API: vector search over the key's own tenant (scope knowledge:read). */
export const POST = handle(async (req) => {
  const key = await keyPrincipal(req, "knowledge:read");
  return search(key.tenantId, `key:${key.keyId}`, await body(req));
});
