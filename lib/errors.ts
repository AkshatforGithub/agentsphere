import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new AppError(400, "BAD_REQUEST", msg, details);
export const unauthorized = (msg = "Pick a demo user first") => new AppError(401, "NO_USER", msg);
export const forbidden = (msg = "You don't have access to this") => new AppError(403, "FORBIDDEN", msg);
export const notFound = (msg = "Not found") => new AppError(404, "NOT_FOUND", msg);
export const conflict = (code: string, msg: string, details?: unknown) => new AppError(409, code, msg, details);
export const unprocessable = (code: string, msg: string) => new AppError(422, code, msg);

const requestStore = new AsyncLocalStorage<{ requestId: string }>();

/** The id of the request being handled, for audit rows and logs. */
export function currentRequestId(): string | null {
  return requestStore.getStore()?.requestId ?? null;
}

export function log(level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, msg, request_id: currentRequestId(), ...fields, at: new Date().toISOString() });
  if (level === "error") console.error(line);
  else if (process.env.NODE_ENV !== "test") console.log(line);
}

/**
 * Wraps a route handler: gives every request an id, returns JSON with an x-request-id header,
 * and turns errors into one safe shape: { error: { code, message, request_id } }.
 */
export function handle<C>(fn: (req: Request, ctx: C) => Promise<unknown>) {
  return async (req: Request, ctx: C) => {
    const requestId = req.headers.get("x-request-id")?.slice(0, 64) || randomUUID();
    const started = Date.now();
    return requestStore.run({ requestId }, async () => {
      const path = new URL(req.url).pathname;
      try {
        const data = await fn(req, ctx);
        const res = data instanceof Response ? data : Response.json(data ?? { ok: true });
        res.headers.set("x-request-id", requestId);
        log("info", "request", { method: req.method, path, status: res.status, ms: Date.now() - started });
        return res;
      } catch (err) {
        if (err instanceof AppError) {
          log("warn", "request failed", { method: req.method, path, status: err.status, code: err.code });
          return Response.json(
            { error: { code: err.code, message: err.message, request_id: requestId, ...(err.details ? { details: err.details } : {}) } },
            { status: err.status, headers: { "x-request-id": requestId } },
          );
        }
        log("error", "unhandled error", { method: req.method, path, error: err instanceof Error ? err.message : String(err) });
        return Response.json(
          { error: { code: "INTERNAL", message: "Something went wrong", request_id: requestId } },
          { status: 500, headers: { "x-request-id": requestId } },
        );
      }
    });
  };
}
