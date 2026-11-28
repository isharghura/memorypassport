// Approval execution + permission change application (shared by agentApi and app).
import { ACTIONS } from "./actions.ts";
import { logActivity, catLabel } from "./activity.ts";
import { CODING_CLIENTS, effectivePolicy, type PermissionChange } from "./authz.ts";
import { paramsHash } from "./crypto.ts";
import { ApiError } from "./memories.ts";
import { setPolicy, type Rec, type Store } from "./store.ts";

export const ACTION_APPROVAL_TTL_MS = 15 * 60 * 1000;
export const ACCESS_APPROVAL_TTL_MS = 60 * 60 * 1000;

export type ResolvedChange = PermissionChange & { agent_ids: string[] };

/** Resolve change targets to concrete agent ids (or "*" for global policy). Throws ApiError on unknown targets. */
export async function resolveTargets(store: Store, self: Rec | null, changes: PermissionChange[]): Promise<ResolvedChange[]> {
  const agents = await store.list("Agent", { status: "active" });
  return changes.map((c) => {
    const t = c.target;
    let ids: string[];
    if (c.type === "action_policy" && t === "global") ids = ["*"];
    else if (t === "self") {
      if (!self) throw new ApiError(400, "validation", "target 'self' is only valid for agents");
      ids = [self.id];
    } else if (t === "all" && c.type === "category_access") ids = agents.map((a) => a.id);
    else if (t === "coding_agents" && c.type === "category_access") ids = agents.filter((a) => CODING_CLIENTS.includes(a.client_type)).map((a) => a.id);
    else {
      const a = agents.filter((a) => String(a.name).toLowerCase() === t.toLowerCase() || a.id === t);
      if (a.length !== 1) throw new ApiError(400, "validation", `unknown target "${t.slice(0, 60)}"`);
      ids = [a[0].id];
    }
    return { ...c, agent_ids: ids };
  });
}

/** Applies resolved changes. Used for agent-requested restrictions and for user-approved escalations. */
export async function applyChanges(store: Store, changes: ResolvedChange[], approvalId = ""): Promise<string[]> {
  const summary: string[] = [];
  for (const c of changes) {
    if (c.type === "action_policy") {
      for (const id of c.agent_ids) await setPolicy(store, id, c.action_type, c.policy);
      summary.push(`${c.action_type} → ${c.policy} (${c.target})`);
      continue;
    }
    for (const id of c.agent_ids) {
      const a = await store.get("Agent", id);
      if (!a) continue;
      const read = new Set<string>(a.read_categories ?? []);
      const write = new Set<string>(a.write_categories ?? []);
      const grants = await store.list("Grant", { agent_id: id, category: c.category, status: "active" });
      for (const [access, val, set] of [["read", c.read, read], ["write", c.write, write]] as const) {
        if (val === false) {
          set.delete(c.category);
          for (const g of grants.filter((g) => g.access === access)) await store.update("Grant", g.id, { status: "revoked" }, g);
        } else if (val === true) {
          if (c.duration_minutes) {
            await store.create("Grant", {
              agent_id: id, category: c.category, access, status: "active", approval_id: approvalId,
              expires_at: new Date(Date.now() + c.duration_minutes * 60000).toISOString(),
            });
          } else set.add(c.category);
        }
      }
      await store.update("Agent", id, { read_categories: [...read], write_categories: [...write] }, a);
    }
    const parts = [c.read !== undefined ? `read ${c.read ? "on" : "off"}` : "", c.write !== undefined ? `write ${c.write ? "on" : "off"}` : ""].filter(Boolean);
    summary.push(`${catLabel(c.category)}: ${parts.join(", ")} (${c.target}${c.duration_minutes ? `, ${c.duration_minutes} min` : ""})`);
  }
  return summary;
}

/**
 * Execute an approval whose status is currently "approved". Single-use: claims approved→executed|failed.
 * Re-checks agent active, global pause, effective policy ≠ DENY, params hash. Never retries.
 */
export async function executeApprovedAction(store: Store, approvalId: string): Promise<Rec> {
  const ap = await store.get("ApprovalRequest", approvalId);
  if (!ap || ap.status !== "approved" || ap.kind !== "action") throw new ApiError(409, "conflict", "Approval is not in an executable state");
  const pf = await preflight(store, ap);
  if (!pf.ok) return failApproval(store, ap, "approved", pf.error);
  const { def, agent, settings, params } = pf;
  if (def.local) {
    // Device-executed action: stays "approved" until the user's desktop app claims it (approved → executing, single use).
    const result = { awaiting_device: true };
    await store.update("ApprovalRequest", ap.id, { result });
    await logActivity(store, { agent_id: agent.id, actor: agent.name, type: "action", summary: `${ap.action_type} approved; waiting for the Memory Passport app on your Mac`, outcome: "info", details: { approval_id: ap.id, action_type: ap.action_type } });
    return { ...ap, result };
  }
  // Single use: callers reach here only after winning the pending→approved claim (or creating the record themselves).
  try {
    const result = await def.execute(params, { store, settings, agentName: agent.name, approvalId: ap.id });
    await store.update("ApprovalRequest", ap.id, { status: "executed", result, executed_at: new Date().toISOString() });
    await logActivity(store, { agent_id: agent.id, actor: agent.name, type: "action", summary: `Executed ${ap.action_type}${def.sandbox ? " (sandbox)" : ""}`, outcome: "executed", details: { approval_id: ap.id, action_type: ap.action_type } });
    return { ...ap, status: "executed", result };
  } catch (e) {
    const error = String((e as Error)?.message ?? e).slice(0, 300);
    await store.update("ApprovalRequest", ap.id, { status: "failed", error, executed_at: new Date().toISOString() });
    await logActivity(store, { agent_id: agent.id, actor: agent.name, type: "action", summary: `${ap.action_type} failed`, outcome: "failed", details: { approval_id: ap.id, action_type: ap.action_type } });
    return { ...ap, status: "failed", error };
  }
}

async function failApproval(store: Store, ap: Rec, from: string, error: string): Promise<Rec> {
  await store.claim("ApprovalRequest", ap.id, { status: from }, { status: "failed", error, executed_at: new Date().toISOString() });
  await logActivity(store, { agent_id: ap.agent_id, actor: ap.agent_name, type: "action", summary: `${ap.action_type} failed: ${error.slice(0, 120)}`, outcome: "failed", details: { approval_id: ap.id, action_type: ap.action_type } });
  return { ...ap, status: "failed", error };
}

/** Re-checks run immediately before any execution: agent active, not paused, policy ≠ DENY, not expired, params match the approved hash. */
async function preflight(store: Store, ap: Rec): Promise<
  { ok: true; def: (typeof ACTIONS)[string]; agent: Rec; settings: Rec | null; params: Record<string, unknown> } | { ok: false; error: string }
> {
  const def = ACTIONS[ap.action_type];
  if (!def) return { ok: false, error: "unknown action type" };
  const agent = await store.get("Agent", ap.agent_id);
  if (!agent || agent.status !== "active") return { ok: false, error: "agent is revoked or deleted" };
  const settings = store.settingsId ? await store.get("PassportSettings", store.settingsId) : await store.first("PassportSettings");
  if (settings?.global_pause) return { ok: false, error: "Memory Passport is paused" };
  const policies = await store.list("ActionPolicy", { action_type: ap.action_type });
  if (effectivePolicy(policies, agent.id, ap.action_type).policy === "DENY") return { ok: false, error: "action is now denied by policy" };
  if (ap.expires_at && Date.parse(ap.expires_at) < Date.now() && !ap.decided_at) return { ok: false, error: "approval expired" };
  const v = def.validate(ap.params);
  if (!v.ok) return { ok: false, error: `stored params invalid: ${v.error}` };
  if ((await paramsHash(ap.action_type, v.params)) !== ap.params_hash) return { ok: false, error: "stored params do not match approved hash" };
  const pre = def.precheck(v.params, settings);
  if (pre) return { ok: false, error: pre };
  return { ok: true, def, agent, settings, params: v.params };
}

/** Approved device actions must be claimed within this window after approval. */
export const LOCAL_CLAIM_TTL_MS = 15 * 60 * 1000;

/** Desktop app claims an approved local action (approved → executing, single use) after the same re-checks. Returns stored params. */
export async function claimLocalAction(store: Store, approvalId: unknown): Promise<{ id: string; action_type: string; params: Record<string, unknown> }> {
  const ap = await store.get("ApprovalRequest", approvalId);
  if (!ap || ap.kind !== "action" || !ACTIONS[ap.action_type]?.local) throw new ApiError(404, "not_found", "No such device action");
  if (ap.status !== "approved") throw new ApiError(409, "not_claimable", `Action is ${ap.status}`);
  if (ap.decided_at && Date.now() - Date.parse(ap.decided_at) > LOCAL_CLAIM_TTL_MS) {
    await failApproval(store, ap, "approved", "approval expired before your Mac could run it");
    throw new ApiError(409, "expired", "Approval expired before execution");
  }
  const pf = await preflight(store, ap);
  if (!pf.ok) {
    await failApproval(store, ap, "approved", pf.error);
    throw new ApiError(409, "blocked", pf.error);
  }
  if (!await store.claim("ApprovalRequest", ap.id, { status: "approved" }, { status: "executing", result: { claimed_at: new Date().toISOString() } })) {
    throw new ApiError(409, "not_claimable", "Action was already claimed");
  }
  await logActivity(store, { agent_id: ap.agent_id, actor: ap.agent_name, type: "action", summary: `Your Mac is running ${ap.action_type}`, outcome: "info", details: { approval_id: ap.id, action_type: ap.action_type } });
  return { id: ap.id, action_type: ap.action_type, params: pf.params };
}

/** Desktop app reports the outcome of a claimed local action (executing → executed | failed). Never retried. */
export async function completeLocalAction(store: Store, approvalId: unknown, ok: unknown, detail: unknown): Promise<Rec> {
  const ap = await store.get("ApprovalRequest", approvalId);
  if (!ap || ap.kind !== "action" || !ACTIONS[ap.action_type]?.local) throw new ApiError(404, "not_found", "No such device action");
  const text = typeof detail === "string" ? detail.slice(0, 300) : "";
  const now = new Date().toISOString();
  const patch = ok === true
    ? { status: "executed", result: { device: "mac", detail: text }, executed_at: now }
    : { status: "failed", error: text || "device execution failed", executed_at: now };
  if (!await store.claim("ApprovalRequest", ap.id, { status: "executing" }, patch)) throw new ApiError(409, "not_executing", `Action is ${ap.status}`);
  await logActivity(store, {
    agent_id: ap.agent_id, actor: ap.agent_name, type: "action",
    summary: ok === true ? `Executed ${ap.action_type} on your Mac` : `${ap.action_type} failed on your Mac`,
    outcome: ok === true ? "executed" : "failed", details: { approval_id: ap.id, action_type: ap.action_type },
  });
  return { ...ap, ...patch };
}

export function approvalView(a: Rec) {
  const { owner_id: _o, ...rest } = a;
  return rest;
}
