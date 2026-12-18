import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { createWorkflow, listWorkflows } from "@/lib/services/workflows";

export const GET = handle(async (req) => listWorkflows(await currentUser(req), new URL(req.url)));
export const POST = handle(async (req) => Response.json(await createWorkflow(await currentUser(req), await body(req)), { status: 201 }));
