import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import { createAgent, listAgents } from "@/lib/services/agents";

export const GET = handle(async (req) => listAgents(await currentUser(req), new URL(req.url)));
export const POST = handle(async (req) => Response.json(await createAgent(await currentUser(req), await body(req)), { status: 201 }));
