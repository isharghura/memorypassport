// Memory provider abstraction. Backboard: one assistant per (owner, category) = hard namespace isolation.
import type { Rec, Store } from "./store.ts";

export interface ProviderRef { provider: "backboard"; provider_ref: string; provider_namespace: string }

export interface SearchResult { memories: (Rec & { score?: number })[]; retrieval: "semantic" | "keyword-fallback" }

export interface MemoryProvider {
  add(category: string, content: string, metadata: Record<string, unknown>): Promise<ProviderRef>;
  update(namespace: string, ref: string, content: string): Promise<void>;
  delete(namespace: string, ref: string): Promise<void>;
  /** Searches ONLY the given (already authorized) categories. Results are active Memory entities of this owner. */
  search(categories: string[], query: string, limit: number): Promise<SearchResult>;
  deleteNamespace(namespace: string): Promise<void>;
}

const BB = "https://app.backboard.io/api";

export class BackboardProvider implements MemoryProvider {
  private nsCache = new Map<string, string>();
  private nsLoaded = false;
  constructor(private store: Store, private apiKey: string) {}

  private async call(method: string, path: string, body?: unknown): Promise<any> {
    if (!this.apiKey) throw new Error("Backboard API key missing");
    const res = await fetch(BB + path, {
      method,
      headers: { "X-API-Key": this.apiKey, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Backboard ${method} ${path.split("/").slice(0, 3).join("/")} → ${res.status}`);
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return {};
    }
  }

  /** Existing namespace (assistant id) for a category, or null. Never creates. Loads all namespaces once per request. */
  async findNamespace(category: string): Promise<string | null> {
    if (!this.nsLoaded) {
      // oldest record per category wins (matches ensureNamespace race resolution)
      for (const ns of await this.store.list("Namespace", { provider: "backboard" }, "-created_date", 100)) {
        if (ns.provider_namespace) this.nsCache.set(ns.category, ns.provider_namespace);
      }
      this.nsLoaded = true;
    }
    return this.nsCache.get(category) ?? null;
  }

  async ensureNamespace(category: string): Promise<string> {
    const existing = await this.findNamespace(category);
    if (existing) return existing;
    const a = await this.call("POST", "/assistants", {
      name: `memory-passport:${this.store.ownerId}:${category}`,
      system_prompt: `Memory store for one Memory Passport user, category "${category}". Storage only.`,
    });
    const id = a?.assistant_id ?? a?.id;
    if (!id) throw new Error("Backboard did not return an assistant id");
    await this.store.create("Namespace", { category, provider: "backboard", provider_namespace: id });
    // Resolve races deterministically: oldest namespace record wins.
    const winner = await this.store.first("Namespace", { category, provider: "backboard" });
    const ns = winner?.provider_namespace ?? id;
    if (ns !== id) await this.call("DELETE", `/assistants/${id}`).catch(() => {});
    this.nsCache.set(category, ns);
    return ns;
  }

  async add(category: string, content: string, metadata: Record<string, unknown>): Promise<ProviderRef> {
    const ns = await this.ensureNamespace(category);
    const r = await this.call("POST", `/assistants/${ns}/memories`, { content, metadata });
    const ref = r?.memory_id ?? r?.id;
    if (!ref) throw new Error("Backboard did not return a memory id");
    return { provider: "backboard", provider_ref: String(ref), provider_namespace: ns };
  }

  async update(namespace: string, ref: string, content: string): Promise<void> {
    await this.call("PUT", `/assistants/${namespace}/memories/${ref}`, { content });
  }

  async delete(namespace: string, ref: string): Promise<void> {
    await this.call("DELETE", `/assistants/${namespace}/memories/${ref}`);
  }

  async deleteNamespace(namespace: string): Promise<void> {
    await this.call("DELETE", `/assistants/${namespace}`);
  }

  async search(categories: string[], query: string, limit: number): Promise<SearchResult> {
    const cats = [...new Set(categories)];
    if (!cats.length) return { memories: [], retrieval: "semantic" };
    const entities = (await this.store.list("Memory", { status: "active" }, "-updated_date", 2000))
      .filter((m) => cats.includes(m.category));
    if (!query.trim()) return { memories: entities.slice(0, limit), retrieval: "semantic" };
    try {
      const nss = (await Promise.all(cats.map(async (c) => ({ c, ns: await this.findNamespace(c) })))).filter((x) => x.ns);
      const hits = (await Promise.all(nss.map(async ({ c, ns }) => {
        const r = await this.call("POST", `/assistants/${ns}/memories/search`, { query, limit: Math.min(50, Math.max(limit, 10)) });
        return ((r?.memories ?? []) as { id: string; score?: number }[]).map((h) => ({ ...h, c, ns }));
      }))).flat();
      const byRef = new Map(entities.map((m) => [`${m.provider_namespace}|${m.provider_ref}`, m]));
      const out: (Rec & { score?: number })[] = [];
      const seen = new Set<string>();
      // Backboard `score` is a distance (verified: exact topical match 0.40 vs unrelated 0.93) → ascending
      for (const h of hits.sort((a, b) => (a.score ?? 1) - (b.score ?? 1))) {
        const m = byRef.get(`${h.ns}|${h.id}`);
        // re-filter: owner (store-scoped), status active (entities list), authorized category, matching namespace
        if (!m || m.category !== h.c || !cats.includes(m.category) || seen.has(m.id)) continue;
        seen.add(m.id);
        out.push({ ...m, score: h.score });
        if (out.length >= limit) break;
      }
      return { memories: out, retrieval: "semantic" };
    } catch (e) {
      console.error("backboard search failed, keyword fallback", String(e));
      return { memories: keywordSearch(entities, query, limit), retrieval: "keyword-fallback" };
    }
  }
}

export function keywordSearch(memories: Rec[], query: string, limit: number): Rec[] {
  const terms = query.toLowerCase().split(/[^\p{L}\p{N}$]+/u).filter((t) => t.length > 1);
  if (!terms.length) return memories.slice(0, limit);
  return memories
    .map((m) => {
      const hay = `${m.content} ${(m.tags ?? []).join(" ")} ${m.category}`.toLowerCase();
      return { m, s: terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0) };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.m);
}
