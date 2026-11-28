// Everything a connected AI agent can do. Every call is authorized here, server side,
// against that agent's grants, and every call is written to the audit log.
import { authorize, isLive, normalizePerms, readableCategories, type Perm } from './policy.ts';
import { type Agent, type Memory, normalizeCategory, type Store } from './store.ts';

export class AccessDenied extends Error {}

const MAX_RECALL = 50;

function words(s: string): string[] {
  return s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export class AgentApi {
  store: Store;
  agent: Agent;

  constructor(store: Store, agent: Agent) {
    this.store = store;
    this.agent = agent;
  }

  /** Re-read on every call: the owner can flip auto-approve or disconnect the app while a stdio session runs. */
  private autoApprove(): boolean {
    const current = this.store.getAgent(this.agent.id);
    if (!current) throw new AccessDenied('this app has been disconnected from Memory Passport');
    return current.auto_approve === 1;
  }

  private check(perm: Perm, category: string, action: string, memoryId: string | null): void {
    const d = authorize(this.store.grantsFor(this.agent.id), perm, category, this.store.now());
    this.store.audit(this.agent.id, action, category, memoryId, d.ok, d.reason);
    if (!d.ok) throw new AccessDenied(`${d.reason}. Ask the user, or call request_access to send them an approval request.`);
  }

  /** Memories this agent may read. Private memories are never returned. */
  recall(query: string | undefined, category: string | undefined): Memory[] {
    const readable = readableCategories(this.store.grantsFor(this.agent.id), this.store.now());
    if (category !== undefined) {
      this.check('r', normalizeCategory(category), 'recall', null);
    }
    const wanted = category === undefined ? null : normalizeCategory(category);
    let rows = this.store.listMemories().filter(
      (m) => !m.private && (wanted === null || m.category === wanted) && (readable.all || readable.categories.has(m.category)),
    );
    const q = words(query ?? '');
    if (q.length > 0) {
      const scored = rows
        .map((m) => {
          const w = new Set(words(m.content + ' ' + m.category));
          return { m, score: q.filter((t) => w.has(t)).length };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score);
      rows = scored.map((x) => x.m);
    }
    rows = rows.slice(0, MAX_RECALL);
    this.store.audit(this.agent.id, 'recall', wanted, null, true, `returned ${rows.length} memories${q.length ? ` for "${query}"` : ''}: ${rows.map((m) => m.id).join(',')}`);
    return rows;
  }

  remember(category: string, content: string): { status: 'saved' | 'pending'; id: string } {
    const cat = normalizeCategory(category);
    this.check('w', cat, 'remember', null);
    if (this.autoApprove()) {
      return { status: 'saved', id: this.store.addMemory(cat, content, this.agent.id).id };
    }
    return { status: 'pending', id: this.store.addPending({ kind: 'write', agent_id: this.agent.id, category: cat, content: content.trim(), memory_id: null, perms: null, ttl_hours: null, reason: null }).id };
  }

  private visibleMemory(id: string): Memory {
    const m = this.store.getMemory(id);
    // A private memory is reported as missing, so agents can't probe for its existence.
    if (!m || m.private) throw new AccessDenied(`memory ${id} not found`);
    return m;
  }

  updateMemory(id: string, content: string): { status: 'saved' | 'pending'; id: string } {
    const m = this.visibleMemory(id);
    this.check('m', m.category, 'update_memory', id);
    if (this.autoApprove()) {
      this.store.updateMemory(id, { content });
      return { status: 'saved', id };
    }
    return { status: 'pending', id: this.store.addPending({ kind: 'modify', agent_id: this.agent.id, category: m.category, content: content.trim(), memory_id: id, perms: null, ttl_hours: null, reason: null }).id };
  }

  forget(id: string): { status: 'deleted' | 'pending'; id: string } {
    const m = this.visibleMemory(id);
    this.check('d', m.category, 'forget', id);
    if (this.autoApprove()) {
      this.store.deleteMemory(id);
      return { status: 'deleted', id };
    }
    return { status: 'pending', id: this.store.addPending({ kind: 'delete', agent_id: this.agent.id, category: m.category, content: m.content, memory_id: id, perms: null, ttl_hours: null, reason: null }).id };
  }

  /** What this agent is allowed to do, plus category names that exist (no contents). */
  myAccess(): { agent: string; grants: { category: string; perms: string; expires_at: string | null }[]; categories: string[] } {
    const now = this.store.now();
    const grants = this.store.grantsFor(this.agent.id)
      .filter((g) => isLive(g, now))
      .map((g) => ({ category: g.category, perms: g.perms, expires_at: g.expires_at === null ? null : new Date(g.expires_at).toISOString() }));
    this.store.audit(this.agent.id, 'my_access', null, null, true, 'listed own grants');
    return { agent: this.agent.name, grants, categories: this.store.categories(false) };
  }

  requestAccess(category: string, perms: string, reason: string, ttlHours: number | null): { status: 'pending'; id: string } {
    const cat = category === '*' ? '*' : normalizeCategory(category);
    const p = normalizePerms(perms);
    if (!p) throw new Error('perms must contain at least one of r, w, m, d');
    const item = this.store.addPending({ kind: 'access', agent_id: this.agent.id, category: cat, content: null, memory_id: null, perms: p, ttl_hours: ttlHours, reason });
    this.store.audit(this.agent.id, 'request_access', cat, null, true, `asked for ${p}${ttlHours === null ? '' : ` for ${ttlHours}h`}: ${reason}`);
    return { status: 'pending', id: item.id };
  }
}
