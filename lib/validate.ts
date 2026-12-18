import { z } from "zod";
import { badRequest } from "./errors";

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue.path.length ? `${issue.path.join(".")}: ` : "";
    throw badRequest(`${path}${issue.message}`);
  }
  return result.data;
}

export async function body(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw badRequest("Body must be JSON");
  }
}

export const idParam = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw badRequest("Invalid id");
  return n;
};

export type Page = { page: number; limit: number; offset: number };

/** ?page=1&limit=25, limit capped at 100. */
export function pageParams(url: URL, defaultLimit = 25): Page {
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page")) || 1));
  const limit = Math.min(100, Math.max(1, Math.floor(Number(url.searchParams.get("limit")) || defaultLimit)));
  return { page, limit, offset: (page - 1) * limit };
}

export function paged<T>(items: T[], total: number, p: Page) {
  return { items, page: p.page, limit: p.limit, total, pages: Math.max(1, Math.ceil(total / p.limit)) };
}

