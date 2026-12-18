import { query } from "./db";
import { AppError, unauthorized } from "./errors";

export type Role = "owner" | "builder" | "operator" | "auditor" | "admin";
export type User = { id: string; name: string; title: string; role: Role; tenant_id: string | null };

export async function currentUser(req: Request): Promise<User> {
  const id = req.headers.get("x-demo-user");
  if (!id) throw unauthorized();
  const [user] = await query<User>("SELECT id, name, title, role, tenant_id FROM users WHERE id = $1", [id]);
  if (!user) throw new AppError(401, "UNKNOWN_USER", "Unknown user");
  return user;
}
