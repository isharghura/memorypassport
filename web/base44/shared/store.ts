// Owner-scoped data access. Every query is filtered by owner_id.
//
// Rate-limit design: Base44 gives ALL service-role calls of the app ONE shared entity_list allowance (70/min).
// So (a) the dashboard reads through the signed-in user's own client (RLS read = own owner_id; per-user allowance),
// writes always go through the service role (RLS create/update/delete = false); and (b) the agent gateway caches
// owner data per isolate, keyed by PassportSettings.rev_<Entity>, which every writer bumps once per request (flush()).

export type Rec = Record<string, any> & { id: string };
export type EntityName =
  | "Memory" | "Namespace" | "Agent" | "Grant" | "ActionPolicy" | "ApprovalRequest" | "Activity"
  | "Instruction" | "PassportSettings" | "Task" | "UpgradeIntent" | "SandboxBooking";

export const ALL_ENTITIES: EntityName[] = [
  "Memory", "Namespace", "Agent", "Grant", "ActionPolicy", "ApprovalRequest", "Activity",
  "Instruction", "PassportSettings", "Task", "UpgradeIntent", "SandboxBooking",
];

/** Entities whose writes bump PassportSettings.rev_<Entity> and that the gateway may serve from its isolate cache. */
export const CACHEABLE: EntityName[] = ["Memory", "Namespace", "Grant", "ActionPolicy", "ApprovalRequest", "Instruction", "Task"];
const CACHE = new Map<string, { rev: string; rows: Rec[] }>();

function rowsOf(r: unknown): Rec[] {
  return (Array.isArray(r) ? r : (r as { items?: Rec[] })?.items ?? []) as Rec[];
}

export class Store {
  /** service-role entities: all writes; reads too unless a user-scoped reader is given */
  readonly e: any;
  private readonly r: any;
  /** PassportSettings read fresh this request; its rev_<Entity> fields validate the isolate cache. */
  private revs: Rec | undefined;
  settingsId: string | undefined;
  private readonly dirty = new Set<EntityName>();

  constructor(readonly base44: any, readonly ownerId: string, opts: { userScopedReads?: boolean } = {}) {
    if (!ownerId) throw new Error("Store requires ownerId");
    this.e = base44.asServiceRole.entities;
    this.r = opts.userScopedReads ? base44.entities : this.e;
  }

  /** Enable the isolate cache, validated by the given freshly-read settings record. */
  useRevs(settings: Rec | null) {
    this.revs = settings ?? undefined;
    if (settings) this.settingsId = settings.id;
  }

  private revOf(entity: EntityName): string | undefined {
    if (!this.revs || !CACHEABLE.includes(entity) || this.dirty.has(entity)) return undefined;
    return String(this.revs[`rev_${entity}`] ?? "0");
  }

  private cached(entity: EntityName): Rec[] | undefined {
    const rev = this.revOf(entity);
    const c = rev === undefined ? undefined : CACHE.get(`${this.ownerId}|${entity}`);
    return c && c.rev === rev ? c.rows : undefined;
  }

  private async loadAll(entity: EntityName): Promise<Rec[]> {
    const rev = this.revOf(entity);
    const rows = rowsOf(await this.r[entity].filter({ owner_id: this.ownerId }, "-created_date", 5000))
      .filter((r) => r.owner_id === this.ownerId);
    if (rev !== undefined) CACHE.set(`${this.ownerId}|${entity}`, { rev, rows });
    return rows;
  }

  async list(entity: EntityName, query: Record<string, unknown> = {}, sort = "-created_date", limit = 1000): Promise<Rec[]> {
    if (this.revOf(entity) !== undefined) {
      const all = this.cached(entity) ?? await this.loadAll(entity);
      const desc = sort.startsWith("-"), key = sort.replace(/^-/, "");
      return all
        .filter((r) => Object.entries(query).every(([k, v]) => r[k] === v))
        .sort((a, b) => {
          const x = String(a[key] ?? ""), y = String(b[key] ?? "");
          return x === y ? 0 : (x < y) !== desc ? -1 : 1;
        })
        .slice(0, limit);
    }
    const rows = await this.r[entity].filter({ ...query, owner_id: this.ownerId }, sort, limit);
    return rowsOf(rows).filter((r) => r.owner_id === this.ownerId);
  }

  async first(entity: EntityName, query: Record<string, unknown> = {}, sort = "created_date"): Promise<Rec | null> {
    // settings were read fresh at the start of this request (useRevs) and are kept current by update()
    if (entity === "PassportSettings" && this.revs && !Object.keys(query).length) return this.revs;
    return (await this.list(entity, query, sort, 1))[0] ?? null;
  }

  async get(entity: EntityName, id: unknown): Promise<Rec | null> {
    if (typeof id !== "string" || !id || id.length > 100) return null;
    const hit = this.cached(entity)?.find((r) => r.id === id);
    if (hit) return hit;
    try {
      const r = await this.r[entity].get(id);
      return r && r.owner_id === this.ownerId ? r : null;
    } catch (e) {
      if (/rate limit/i.test(String((e as Error)?.message ?? e))) throw e;
      return null;
    }
  }

  async count(entity: EntityName, query: Record<string, unknown> = {}): Promise<number> {
    if (this.revOf(entity) !== undefined) return (await this.list(entity, query, "-created_date", 100000)).length;
    return this.r[entity].count({ ...query, owner_id: this.ownerId });
  }

  private touched(entity: EntityName) {
    if (!CACHEABLE.includes(entity)) return;
    this.dirty.add(entity); // read our own writes directly for the rest of this request
    CACHE.delete(`${this.ownerId}|${entity}`);
  }

  async create(entity: EntityName, data: Record<string, unknown>): Promise<Rec> {
    const r = await this.e[entity].create({ ...data, owner_id: this.ownerId });
    this.touched(entity);
    return r;
  }

  /** Update a record after verifying ownership. Returns the merged record. */
  async update(entity: EntityName, id: string, patch: Record<string, unknown>, existing?: Rec): Promise<Rec> {
    const cur = existing ?? await this.get(entity, id);
    if (!cur || cur.owner_id !== this.ownerId) throw new NotFound(entity);
    const { owner_id: _o, id: _i, ...clean } = patch;
    const r = await this.e[entity].update(id, clean);
    this.touched(entity);
    const merged = { ...cur, ...clean, ...(r && typeof r === "object" ? r : {}) };
    if (entity === "PassportSettings" && this.revs?.id === id) this.revs = merged;
    return merged;
  }

  /**
   * Conditional single-record transition (claim pattern): applies only if `cond` still matches at write time.
   * Returns true if this call won.
   */
  async claim(entity: EntityName, id: string, cond: Record<string, unknown>, set: Record<string, unknown>): Promise<boolean> {
    const r = await this.e[entity].updateMany({ id, owner_id: this.ownerId, ...cond }, { $set: set });
    this.touched(entity);
    return (r?.updated ?? 0) === 1;
  }

  async remove(entity: EntityName, id: string): Promise<boolean> {
    const cur = await this.get(entity, id);
    if (!cur) return false;
    await this.e[entity].delete(id);
    this.touched(entity);
    return true;
  }

  async removeAll(entity: EntityName): Promise<number> {
    let total = 0;
    for (let i = 0; i < 50; i++) {
      const r = await this.e[entity].deleteMany({ owner_id: this.ownerId });
      const n = r?.deleted ?? 0;
      total += n;
      if (!n) break;
    }
    this.touched(entity);
    return total;
  }

  /** Publish this request's writes to other isolates by bumping PassportSettings.rev_<Entity>. Call once per request. */
  async flush(): Promise<void> {
    if (!this.dirty.size) return;
    const patch = Object.fromEntries([...this.dirty].map((e) => [`rev_${e}`, crypto.randomUUID()]));
    this.dirty.clear();
    try {
      const sid = this.settingsId ?? (await this.first("PassportSettings"))?.id;
      if (sid) await this.e.PassportSettings.update(sid, patch);
    } catch (e) {
      console.error("rev bump failed", String(e));
    }
  }
}

export class NotFound extends Error {
  constructor(entity: string) {
    super(`${entity} not found`);
  }
}

export const DEFAULT_GLOBAL_POLICIES: Record<string, "ALLOW" | "ASK" | "DENY"> = {
  "email.send": "ASK",
  "travel.book_stay": "ASK",
  "linkedin.send_message": "ASK",
};

/** Find or create PassportSettings + default global action policies. */
export async function ensureSettings(store: Store, email?: string): Promise<Rec> {
  let s = await store.first("PassportSettings");
  if (!s) {
    s = await store.create("PassportSettings", {
      global_pause: false,
      locked_categories: [],
      email_recipients: email ? [email.toLowerCase()] : [],
      plan: "free",
      onboarding_step: 0,
      display_name: "",
      // unique revs so a re-created passport (after account deletion) never matches stale isolate caches
      ...Object.fromEntries(CACHEABLE.map((e) => [`rev_${e}`, crypto.randomUUID()])),
    });
  }
  store.useRevs(s);
  const existing = await store.list("ActionPolicy", { agent_id: "*" });
  for (const [action_type, policy] of Object.entries(DEFAULT_GLOBAL_POLICIES)) {
    if (!existing.some((p) => p.action_type === action_type)) {
      await store.create("ActionPolicy", { agent_id: "*", action_type, policy });
    }
  }
  return s;
}

/** Upsert an ActionPolicy row for (agent_id, action_type). */
export async function setPolicy(store: Store, agentId: string, actionType: string, policy: string): Promise<Rec> {
  const rows = await store.list("ActionPolicy", { agent_id: agentId, action_type: actionType });
  if (rows.length) {
    for (const extra of rows.slice(1)) await store.remove("ActionPolicy", extra.id);
    return store.update("ActionPolicy", rows[0].id, { policy }, rows[0]);
  }
  return store.create("ActionPolicy", { agent_id: agentId, action_type: actionType, policy });
}
