import { handle } from "@/lib/errors";
import { demoUsers } from "@/lib/services/org";

export const GET = handle(async () => demoUsers());
