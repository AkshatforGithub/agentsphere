import { query } from "@/lib/db";

/** Liveness + readiness: the database answers and the provider registry is reported. */
export async function GET() {
  const started = Date.now();
  try {
    const [p] = await query<{ n: number }>("SELECT count(*)::int AS n FROM provider_health WHERE NOT forced_outage");
    return Response.json({ status: "ok", db: "up", providers_available: p.n, groq_configured: Boolean(process.env.GROQ_API_KEY), ms: Date.now() - started });
  } catch {
    return Response.json({ status: "degraded", db: "down" }, { status: 503 });
  }
}
