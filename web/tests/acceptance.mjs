// Memory Passport acceptance tests against the DEPLOYED backend.
// Run from repo root:  cat tests/acceptance.mjs | npx base44 exec
// `base44` is the CLI-provided SDK client authenticated as the logged-in Base44 user (dashboard role).
// Agents are exercised over real HTTP with their own connector tokens (agent role).
// Creates temporary "[test]" agents/memories and deletes them at the end. Sends ONE real email to the
// user's own allow-listed address (the team test inbox).
// `base44` is a global injected by `base44 exec`. This harness is plain JS (no type annotations).

const BASE = "https://memory-passport-f1fb5efc.base44.app";
const GW = `${BASE}/functions/agentApi`;
const results = [];

async function app(op, args = {}) {
  const res = await base44.functions.invoke("app", { op, args });
  const body = res.data;
  if (!body?.ok) throw Object.assign(new Error(`${op}: ${body?.error?.code} ${body?.error?.message}`), { code: body?.error?.code });
  return body.data;
}
async function appErr(op, args = {}) {
  try { await app(op, args); return null; } catch (e) { return e; }
}
async function agent(token, tool, args = {}) {
  const r = await fetch(GW, { method: "POST", headers: { "Content-Type": "application/json", "X-Passport-Token": token }, body: JSON.stringify({ tool, args }) });
  let body = null;
  try { body = await r.json(); } catch { /* non-json */ }
  return { status: r.status, ok: !!body?.ok, data: body?.data, error: body?.error };
}
async function check(id, name, fn) {
  try {
    const out = await fn();
    const pass = out === true;
    results.push({ id, name, pass, note: pass ? undefined : String(out) });
  } catch (e) {
    results.push({ id, name, pass: false, note: `threw: ${e.message}` });
  }
  const r = results[results.length - 1];
  console.log(`${r.pass ? "PASS" : "FAIL"}  #${id} ${name}${r.note ? `  — ${r.note}` : ""}`);
}
const MARK = `zx${Date.now().toString(36)}`; // unique marker so searches can't match old data

await app("bootstrap");
// Clean leftover test agents so the free-plan limit (2 active apps) doesn't block the run.
for (const a of (await app("agents.list")).agents ?? (await app("agents.list"))) {
  if (String(a.name).startsWith("[test]")) await app("agents.delete", { id: a.id });
}

const A = await app("agents.create", { name: "[test] Agent A", client_type: "test-client", preset: "coding" });
const B = await app("agents.create", { name: "[test] Agent B", client_type: "test-client", preset: "general" });
const tA = A.token, tB = B.token, idA = A.agent.id, idB = B.agent.id;
const created = [];

await check("1/4", "two agents authenticate separately with distinct credentials", async () => {
  const pa = await agent(tA, "get_my_permissions");
  const pb = await agent(tB, "get_my_permissions");
  return (pa.ok && pb.ok && pa.data.agent.name === "[test] Agent A" && pb.data.agent.name === "[test] Agent B") || JSON.stringify([pa, pb]).slice(0, 300);
});

let memId = "";
await check("5", "agent A writes a project memory (Backboard + metadata)", async () => {
  const r = await agent(tA, "remember", { content: `Current project ${MARK}: multiplayer ant colony game in Godot, budget $200`, category: "projects", tags: ["test"] });
  memId = r.data?.memory?.id ?? "";
  if (memId) created.push(memId);
  return (r.ok && r.data.memory.provider === "backboard" && !!r.data.memory.provider_ref) || JSON.stringify(r).slice(0, 300);
});

await check("6/7", "agent B retrieves it via semantic search with accurate source", async () => {
  const r = await agent(tB, "search_memories", { query: `ant colony game engine ${MARK}` });
  const hit = r.data?.memories?.find((m) => m.id === memId);
  return (r.ok && !!hit && hit.source_app === "[test] Agent A") || JSON.stringify(r).slice(0, 400);
});

await check("3", "memory persists and is visible to the dashboard", async () => {
  const list = await app("memories.list", { category: "projects" });
  const arr = list.memories ?? list;
  return arr.some((m) => m.id === memId) || "not in memories.list";
});

await check("14", "agent cannot change identity via tool arguments", async () => {
  const r = await agent(tA, "get_my_permissions", { agent_id: idB, user_id: "someone-else" });
  return (r.ok && r.data.agent.name === "[test] Agent A") || JSON.stringify(r).slice(0, 300);
});

await check("8", "read-only agent cannot create a memory", async () => {
  await app("agents.update", { id: idB, write_categories: [] });
  const r = await agent(tB, "remember", { content: `should not persist ${MARK}`, category: "projects" });
  const list = await app("memories.list", { q: "should not persist" });
  const arr = list.memories ?? list;
  return (!r.ok && r.status === 403 && !arr.some((m) => String(m.content).includes(MARK) && String(m.content).includes("should not"))) || JSON.stringify(r).slice(0, 300);
});

let finId = "";
await check("9/10", "restricted agent cannot read denied category; search does not leak contents", async () => {
  const m = await app("memories.create", { content: `Salary ${MARK}: 123456 CAD`, category: "financial", sensitivity: "sensitive" });
  finId = (m.memory ?? m).id; created.push(finId);
  const direct = await agent(tB, "search_memories", { query: `salary ${MARK}`, category: "financial" });
  const broad = await agent(tB, "search_memories", { query: `salary ${MARK}` });
  const ctx = await agent(tB, "get_context", { query: `salary ${MARK}` });
  const leaked = JSON.stringify([direct, broad, ctx]).includes("123456");
  return (!leaked && direct.status === 403) || `leaked=${leaked} direct=${direct.status} ${JSON.stringify(direct.error)}`;
});

await check("16", "permission change (remove projects read) applies to the next request", async () => {
  await app("agents.update", { id: idB, read_categories: ["personal", "preferences", "work", "education"] });
  const r = await agent(tB, "search_memories", { query: `ant colony ${MARK}`, category: "projects" });
  const broad = await agent(tB, "search_memories", { query: `ant colony ${MARK}` });
  const leaked = JSON.stringify(broad).includes(MARK);
  return (r.status === 403 && !leaked) || `status=${r.status} leaked=${leaked}`;
});

await check("15", "agent cannot grant itself elevated privileges", async () => {
  const r = await agent(tB, "request_permission_change", { reason: "test", changes: [{ type: "category_access", target: "self", category: "projects", read: true }] });
  const after = await agent(tB, "search_memories", { query: `ant colony ${MARK}`, category: "projects" });
  return (r.ok && r.data.applied === false && r.data.status === "pending" && after.status === 403) || JSON.stringify([r, after.status]).slice(0, 300);
});

await check("16b", "conversational restriction applies immediately", async () => {
  const r = await agent(tA, "request_permission_change", { reason: "user asked", changes: [{ type: "category_access", target: "self", category: "work", read: false, write: false }] });
  const perms = await agent(tA, "get_my_permissions");
  return (r.ok && r.data.applied === true && !perms.data.read_categories.includes("work")) || JSON.stringify(r).slice(0, 300);
});

await check("memory-access", "user-approved temporary access grant works, then is revocable", async () => {
  const req = await agent(tB, "request_memory_access", { category: "projects", access: "read", duration_minutes: 5, reason: "need project context" });
  await app("approvals.decide", { id: req.data.request_id, decision: "approve", mode: "once" });
  const ok = await agent(tB, "search_memories", { query: `ant colony ${MARK}`, category: "projects" });
  const grants = await app("grants.list");
  const g = (grants.grants ?? grants).find((x) => x.agent_id === idB && x.category === "projects");
  if (g) await app("grants.revoke", { id: g.id });
  const after = await agent(tB, "search_memories", { query: `ant colony ${MARK}`, category: "projects" });
  return (ok.ok && ok.data.memories.some((m) => m.id === memId) && after.status === 403) || `granted=${ok.status} afterRevoke=${after.status}`;
});

await check("17", "global DENY cannot be loosened by agent-specific ALLOW", async () => {
  await app("policies.set", { agent_id: "*", action_type: "travel.book_stay", policy: "DENY" });
  await app("policies.set", { agent_id: idA, action_type: "travel.book_stay", policy: "ALLOW" });
  await app("agents.update", { id: idA, can_request_actions: true });
  const r = await agent(tA, "request_action", { action_type: "travel.book_stay", params: { listing: `Test loft ${MARK}`, check_in: "2027-03-01", check_out: "2027-03-04", total_usd: 300 }, reason: "test" });
  return (!r.ok || r.data?.status === "denied") && r.data?.status !== "executed" || JSON.stringify(r).slice(0, 300);
});

await check("20", "ALLOW action executes through its adapter (sandbox booking record)", async () => {
  await app("policies.set", { agent_id: "*", action_type: "travel.book_stay", policy: "ALLOW" });
  const r = await agent(tA, "request_action", { action_type: "travel.book_stay", params: { listing: `Allowed loft ${MARK}`, check_in: "2027-03-01", check_out: "2027-03-04", total_usd: 300 }, reason: "test" });
  return (r.ok && r.data.status === "executed") || JSON.stringify(r).slice(0, 300);
});
await app("policies.set", { agent_id: "*", action_type: "travel.book_stay", policy: "ASK" });
await app("policies.set", { agent_id: idA, action_type: "travel.book_stay", policy: "ASK" });

let pendingId = "";
await check("21", "ASK action creates a pending approval instead of executing", async () => {
  const r = await agent(tA, "request_action", { action_type: "travel.book_stay", params: { listing: `Ask loft ${MARK}`, check_in: "2027-04-01", check_out: "2027-04-02", total_usd: 120 }, reason: "test", idempotency_key: `k-${MARK}` });
  pendingId = r.data?.request_id;
  return (r.ok && r.data.status === "pending") || JSON.stringify(r).slice(0, 300);
});

await check("25a", "duplicate submission returns the same request (no second approval)", async () => {
  const r = await agent(tA, "request_action", { action_type: "travel.book_stay", params: { listing: `Ask loft ${MARK}`, check_in: "2027-04-01", check_out: "2027-04-02", total_usd: 120 }, reason: "test", idempotency_key: `k-${MARK}` });
  return (r.ok && r.data.request_id === pendingId) || JSON.stringify(r).slice(0, 300);
});

await check("22", "denied request does not execute", async () => {
  await app("approvals.decide", { id: pendingId, decision: "deny" });
  const s = await agent(tA, "get_approval_status", { request_id: pendingId });
  return (s.data?.status === "denied") || JSON.stringify(s).slice(0, 300);
});

await check("26", "revoked agent's pending approved action cannot execute", async () => {
  const r = await agent(tA, "request_action", { action_type: "travel.book_stay", params: { listing: `Revoke loft ${MARK}`, check_in: "2027-05-01", check_out: "2027-05-02", total_usd: 99 }, reason: "test" });
  await app("policies.set", { agent_id: idA, action_type: "travel.book_stay", policy: "DENY" });
  const err = await appErr("approvals.decide", { id: r.data.request_id, decision: "approve" });
  const list = await app("approvals.list", {});
  const rec = (list.approvals ?? list).find((x) => x.id === r.data.request_id);
  await app("policies.set", { agent_id: idA, action_type: "travel.book_stay", policy: "ASK" });
  return (rec && rec.status !== "executed") || `status=${rec?.status} err=${err?.message}`;
});

let emailReq = "";
await check("23/24", "approved email executes exactly the stored params (real email to test inbox)", async () => {
  const boot = await app("bootstrap");
  const to = boot.settings.email_recipients[0];
  const r = await agent(tA, "request_action", { action_type: "email.send", params: { to, subject: `Memory Passport acceptance ${MARK}`, body: "Approved through the Memory Passport gateway during automated acceptance testing." }, reason: "acceptance test" });
  emailReq = r.data.request_id;
  if (r.data.status !== "pending") return `expected pending, got ${r.data.status}`;
  const d = await app("approvals.decide", { id: emailReq, decision: "approve" });
  const s = await agent(tA, "get_approval_status", { request_id: emailReq });
  return (s.data?.status === "executed") || JSON.stringify([d, s]).slice(0, 400);
});

await check("25b", "an approval cannot be reused", async () => {
  const err = await appErr("approvals.decide", { id: emailReq, decision: "approve" });
  return !!err || "second approve succeeded";
});

await check("email-allowlist", "email to a non-allow-listed recipient is rejected", async () => {
  const r = await agent(tA, "request_action", { action_type: "email.send", params: { to: "recruiter@example.com", subject: "hi", body: "hi" }, reason: "test" });
  return (!r.ok || r.data?.status === "denied") || JSON.stringify(r).slice(0, 300);
});

await check("19", "global pause denies subsequent agent requests", async () => {
  await app("settings.update", { global_pause: true });
  const r = await agent(tA, "search_memories", { query: "anything" });
  await app("settings.update", { global_pause: false });
  const after = await agent(tA, "get_context", {});
  return (r.status === 423 && after.ok) || `paused=${r.status} after=${after.status}`;
});

await check("13", "deleted memory is no longer retrievable", async () => {
  await app("memories.delete", { id: memId });
  const r = await agent(tA, "search_memories", { query: `ant colony ${MARK}`, category: "projects" });
  return (r.ok && !JSON.stringify(r).includes(MARK)) || JSON.stringify(r).slice(0, 300);
});

await check("12", "unknown/foreign memory ids are not accessible", async () => {
  const r = await agent(tA, "update_memory", { memory_id: finId, content: "overwrite" });
  const r2 = await agent(tA, "update_memory", { memory_id: "000000000000000000000000", content: "x" });
  return (!r.ok && !r2.ok) || JSON.stringify([r, r2]).slice(0, 300);
});

await check("plan", "free plan blocks a third connected app server-side", async () => {
  const err = await appErr("agents.create", { name: "[test] Agent C", client_type: "test-client", preset: "readonly" });
  return (err?.code === "plan_limit") || `got ${err?.code ?? "success"}`;
});

await check("11", "revoked credential cannot retrieve anything", async () => {
  await app("agents.revoke", { id: idB });
  const r = await agent(tB, "get_context", {});
  return r.status === 401 || `status=${r.status}`;
});

await check("28", "activity history reflects outcomes", async () => {
  const a = await app("activity.list", { limit: 100 });
  const arr = a.activity ?? a;
  const outcomes = new Set(arr.filter((x) => x.agent_id === idA || x.agent_id === idB).map((x) => x.outcome));
  return (outcomes.has("denied") && outcomes.has("executed")) || `outcomes=${[...outcomes]}`;
});

await check("noauth", "requests without a token are rejected", async () => {
  const r = await fetch(GW, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tool: "get_context", args: {} }) });
  return r.status === 401 || `status=${r.status}`;
});

// Cleanup
if (finId) await appErr("memories.delete", { id: finId });
await appErr("agents.delete", { id: idA });
await appErr("agents.delete", { id: idB });

const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} passed`);
