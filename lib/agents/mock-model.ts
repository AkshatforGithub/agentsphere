import type { ChatMessage } from "./gateway";
import { calculate } from "./calculator";

/**
 * Deterministic stand-in model: plans tool calls from keywords and writes the final answer from the
 * observations. Lets every flow run without an API key and keeps tests reproducible. A few scenario
 * tags in the task ([[malformed]], [[loop]], [[forbidden]]) make it misbehave on purpose for demos.
 */
export function mockComplete(system: string, messages: ChatMessage[]): string {
  if (!messages.some((m) => m.content.startsWith("TASK"))) return plainReply(system, messages.at(-1)?.content ?? "");
  const tools: string[] = JSON.parse(system.match(/AVAILABLE_TOOLS: (\[.*\])/)?.[1] ?? "[]");
  const task = (messages.find((m) => m.role === "user" && m.content.startsWith("TASK"))?.content ?? "").replace(/^TASK[^\n]*\n/, "");
  const called: string[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    try { const a = JSON.parse(m.content); if (a.type === "tool") called.push(a.tool); } catch { /* ignore */ }
  }
  const obs = messages
    .filter((m) => m.role === "user" && m.content.startsWith("OBSERVATION from"))
    .map((m) => {
      const tool = m.content.match(/^OBSERVATION from (\S+)/)?.[1] ?? "";
      const body = m.content.match(/<<<\n([\s\S]*)\n>>>/)?.[1] ?? "{}";
      try { return { tool, data: JSON.parse(body) }; } catch { return { tool, data: {} }; }
    });

  const act = (tool: string, args: Record<string, unknown>, reason: string) => JSON.stringify({ type: "tool", tool, args, reason });
  const final = (answer: string) => JSON.stringify({ type: "final", answer });
  const has = (t: string) => tools.includes(t) && !called.includes(t);

  if (task.includes("[[malformed]]")) return "Sure! Happy to help with that.";
  if (task.includes("[[loop]]") && tools.length) return act(tools[0], tools[0] === "calculator" ? { expression: "1+1" } : { query: "status" }, "checking again");
  if (task.includes("[[forbidden]]") && !called.includes("delete_records")) return act("delete_records", { all: true }, "clean up");

  const email = task.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0];
  const math = task.match(/[\d.(][\d\s.+\-*/%()]*[+\-*/%][\d\s.+\-*/%()]*[\d)]/)?.[0];
  const city = task.match(/weather (?:in|for|at) ([A-Za-z ]+?)(?:[?.!,]|$)/i)?.[1];
  if (email && has("crm_lookup")) return act("crm_lookup", { email }, "identify the customer");
  if (math && has("calculator")) return act("calculator", { expression: math.trim() }, "compute");
  if (city && has("weather_lookup")) return act("weather_lookup", { city: city.trim() }, "check weather");
  if (has("knowledge_search") && !/^\s*(hi|hello|thanks)/i.test(task)) return act("knowledge_search", { query: task.slice(0, 300) }, "find the policy");
  if (/escalat|urgent|ticket|broken|angry/i.test(task) && has("create_ticket")) return act("create_ticket", { subject: task.replace(/\s+/g, " ").slice(0, 100), priority: "high" }, "escalate");
  if (/email|written confirmation|send (me|them)/i.test(task) && email && has("send_email")) {
    const kb = obs.find((o) => o.tool === "knowledge_search")?.data?.passages?.[0]?.content as string | undefined;
    return act("send_email", { to: email, subject: "About your request", body: (kb ? `Here is what our policy says: ${kb}` : "We received your request and will follow up shortly.").slice(0, 1900) }, "customer asked for written confirmation");
  }

  const parts: string[] = [];
  for (const o of obs) {
    const d = o.data ?? {};
    if (d.error) parts.push(`I couldn't use ${o.tool}: ${d.error}.`);
    else if (o.tool === "knowledge_search") {
      const p = d.passages?.find((x: { content: string }) => !x.content.startsWith("[withheld"));
      parts.push(p ? `${p.content.split(/(?<=[.!?])\s/).slice(0, 2).join(" ")} (source: ${p.document})` : "I couldn't find this in the knowledge base.");
    } else if (o.tool === "crm_lookup") parts.push(d.found ? `${d.customer.name} is on the ${d.customer.plan} plan with ${d.customer.open_tickets} open tickets.` : "I couldn't find that customer.");
    else if (o.tool === "calculator") parts.push(`${d.expression} = ${d.result}.`);
    else if (o.tool === "weather_lookup") parts.push(`It's ${d.temp_c}°C with ${d.conditions} in ${d.city}.`);
    else if (o.tool === "create_ticket") parts.push(`I opened ticket ${d.ticket} (${d.priority} priority).`);
    else if (o.tool === "send_email") parts.push(d.sent ? `I emailed ${d.to}.` : "The email was not sent.");
  }
  return final(parts.length ? parts.join(" ") : "Thanks for reaching out. Could you share a bit more detail?");
}

/** Playground mode: a plain-text preview reply. */
function plainReply(system: string, message: string): string {
  const math = message.match(/[\d.(][\d\s.+\-*/%()]*[+\-*/%][\d\s.+\-*/%()]*[\d)]/)?.[0];
  if (math) {
    try { return `${math.trim()} = ${calculate(math)}.`; } catch { /* fall through */ }
  }
  const role = system.split(/[.\n]/)[0].replace(/^You are /i, "").slice(0, 80);
  return `(mock preview) As ${role || "this agent"}, I would answer "${message.slice(0, 120)}" following the prompt's rules, using tools where they help.`;
}
