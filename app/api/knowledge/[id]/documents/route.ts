import { badRequest, handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import { MAX_BYTES } from "@/lib/knowledge/pipeline";
import { uploadDocument } from "@/lib/services/knowledge";

/** multipart/form-data with a "file" field. */
export const POST = handle(async (req, ctx: RouteContext<"/api/knowledge/[id]/documents">) => {
  const user = await currentUser(req);
  const sourceId = idParam((await ctx.params).id);
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") throw badRequest("Send the document as a multipart field named file");
  if (file.size > MAX_BYTES) throw badRequest(`File is larger than ${MAX_BYTES / 1000} KB`);
  const text = new TextDecoder("utf-8", { fatal: false }).decode(await file.arrayBuffer());
  const r = await uploadDocument(user, sourceId, file.name, text);
  return Response.json(r, { status: r.duplicate ? 200 : 201 });
});
