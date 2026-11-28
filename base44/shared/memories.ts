// Memory lifecycle shared by agentApi and app: provider first, then entity, with rollback.
import { isCategory, CATEGORIES, SENSITIVE_CATEGORIES } from "./authz.ts";
import type { BackboardProvider } from "./memoryProvider.ts";
import type { Rec, Store } from "./store.ts";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export const FREE_LIMITS = { agents: 2, memories: 250 };
export const MAX_CONTENT = 4000;

export const normalizeContent = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function validContent(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new ApiError(400, "validation", "content must be a non-empty string");
  const t = v.trim();
  if (t.length > MAX_CONTENT) throw new ApiError(400, "validation", `content must be ≤ ${MAX_CONTENT} characters`);
  return t;
}
export function validCategory(v: unknown): string {
  if (!isCategory(v)) throw new ApiError(400, "validation", `category must be one of: ${CATEGORIES.join(", ")}`);
  return v;
}
export function validTags(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 20 || v.some((t) => typeof t !== "string" || t.length > 50)) {
    throw new ApiError(400, "validation", "tags must be an array of ≤20 strings (≤50 chars each)");
  }
  return [...new Set(v.map((t: string) => t.trim()).filter(Boolean))];
}
export function validSensitivity(v: unknown, category: string): "normal" | "sensitive" {
  if (v === undefined || v === null) return SENSITIVE_CATEGORIES.includes(category as never) ? "sensitive" : "normal";
  if (v !== "normal" && v !== "sensitive") throw new ApiError(400, "validation", "sensitivity must be normal or sensitive");
  return v;
}

export async function assertMemoryQuota(store: Store, settings: Rec | null, adding = 1): Promise<void> {
  if ((settings?.plan ?? "free") !== "free") return;
  const n = await store.count("Memory", { status: "active" });
  if (n + adding > FREE_LIMITS.memories) {
    throw new ApiError(403, "plan_limit", `Free plan allows ${FREE_LIMITS.memories} active memories. Upgrade to Passport Pro for more.`);
  }
}

export async function createMemory(
  store: Store, provider: BackboardProvider, settings: Rec | null,
  input: { content: unknown; category: unknown; tags?: unknown; sensitivity?: unknown; source_app: string; source_agent_id: string | null; shared_agent_ids?: string[] },
  /** batch callers pass `existing` (active memories loaded once) to avoid one list call per item */
  opts: { dedupe?: boolean; skipQuota?: boolean; existing?: Rec[] } = {},
): Promise<{ memory: Rec; deduplicated: boolean }> {
  const content = validContent(input.content);
  const category = validCategory(input.category);
  const tags = validTags(input.tags);
  const sensitivity = validSensitivity(input.sensitivity, category);
  if (opts.dedupe !== false) {
    const norm = normalizeContent(content);
    const pool = opts.existing ?? await store.list("Memory", { category, status: "active" });
    const dup = pool.find((m) => m.category === category && m.status === "active" && normalizeContent(String(m.content)) === norm);
    if (dup) return { memory: dup, deduplicated: true };
  }
  if (!opts.skipQuota) await assertMemoryQuota(store, settings);
  let ref;
  try {
    ref = await provider.add(category, content, { category, source_app: input.source_app });
  } catch (e) {
    throw new ApiError(502, "provider_error", `Memory provider unavailable; nothing was stored (${(e as Error).message})`);
  }
  try {
    const memory = await store.create("Memory", {
      category, content, tags, sensitivity, status: "active",
      source_app: input.source_app, source_agent_id: input.source_agent_id ?? "",
      shared_agent_ids: input.shared_agent_ids ?? [],
      ...ref,
    });
    return { memory, deduplicated: false };
  } catch (e) {
    await provider.delete(ref.provider_namespace, ref.provider_ref).catch(() => {});
    throw new ApiError(500, "storage_error", `Failed to save memory metadata; provider copy rolled back (${(e as Error).message})`);
  }
}

/** Update content/category. Provider is updated first; entity after. Category move = re-add in new namespace. */
export async function updateMemory(
  store: Store, provider: BackboardProvider, mem: Rec,
  patch: { content?: string; category?: string; tags?: string[]; sensitivity?: string; status?: string; shared_agent_ids?: string[] },
): Promise<Rec> {
  const next: Record<string, unknown> = { ...patch };
  const content = patch.content ?? mem.content;
  if (patch.category && patch.category !== mem.category) {
    const ref = await provider.add(patch.category, content, { category: patch.category, source_app: mem.source_app });
    try {
      Object.assign(next, ref);
      const r = await store.update("Memory", mem.id, next, mem);
      if (mem.provider_ref) await provider.delete(mem.provider_namespace, mem.provider_ref).catch(() => {});
      return r;
    } catch (e) {
      await provider.delete(ref.provider_namespace, ref.provider_ref).catch(() => {});
      throw e;
    }
  }
  if (patch.content !== undefined && patch.content !== mem.content && mem.provider_ref) {
    await provider.update(mem.provider_namespace, mem.provider_ref, patch.content);
  }
  return store.update("Memory", mem.id, next, mem);
}

export async function deleteMemory(store: Store, provider: BackboardProvider, mem: Rec): Promise<void> {
  if (mem.provider_ref && mem.provider_namespace) {
    await provider.delete(mem.provider_namespace, mem.provider_ref).catch((e) => {
      // 404 = already gone; any other error must not leave a retrievable provider copy without an entity.
      if (!String(e).includes("404")) throw new ApiError(502, "provider_error", "Could not delete from memory provider; try again");
    });
  }
  await store.remove("Memory", mem.id);
}

/** Public shape of a memory returned to agents (no provider internals beyond ids the contract exposes). */
export function agentMemoryView(m: Rec) {
  return { id: m.id, category: m.category, content: m.content, source_app: m.source_app || "You", updated_date: m.updated_date, tags: m.tags ?? [] };
}
