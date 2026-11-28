import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type Grant, isLive, normalizePerms } from './policy.ts';

export interface Memory {
  id: string;
  category: string;
  content: string;
  private: number; // 1 = never shown to any agent
  source: string; // 'owner', 'import:chatgpt', or an agent id
  created_at: number;
  updated_at: number;
}

export interface Agent {
  id: string;
  name: string;
  auto_approve: number; // 1 = agent writes skip the inbox
  created_at: number;
}

export type PendingKind = 'write' | 'modify' | 'delete' | 'access';

export interface Pending {
  id: string;
  kind: PendingKind;
  agent_id: string; // agent id, or 'import' for importer candidates
  category: string;
  content: string | null;
  memory_id: string | null;
  perms: string | null;
  ttl_hours: number | null;
  reason: string | null;
  created_at: number;
}

export interface AuditEntry {
  id: number;
  ts: number;
  agent_id: string;
  action: string;
  category: string | null;
  memory_id: string | null;
  allowed: number;
  detail: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY, category TEXT NOT NULL, content TEXT NOT NULL,
  private INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  auto_approve INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS grants (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, category TEXT NOT NULL,
  perms TEXT NOT NULL, expires_at INTEGER, PRIMARY KEY (agent_id, category));
CREATE TABLE IF NOT EXISTS pending (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, agent_id TEXT NOT NULL, category TEXT NOT NULL,
  content TEXT, memory_id TEXT, perms TEXT, ttl_hours REAL, reason TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, agent_id TEXT NOT NULL,
  action TEXT NOT NULL, category TEXT, memory_id TEXT, allowed INTEGER NOT NULL, detail TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function normalizeCategory(category: string): string {
  const c = category.trim().toLowerCase();
  if (!c) throw new Error('category must not be empty');
  return c;
}

export class Store {
  db: DatabaseSync;
  now: () => number;

  constructor(path: string, now: () => number = Date.now) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
    this.now = now;
  }

  ownerSecret(): string {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'owner_secret'").get() as { value: string } | undefined;
    if (row) return row.value;
    const secret = randomBytes(24).toString('hex');
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('owner_secret', ?)").run(secret);
    return secret;
  }

  // ---- memories ----
  addMemory(category: string, content: string, source: string, isPrivate = false): Memory {
    const text = content.trim();
    if (!text) throw new Error('content must not be empty');
    const t = this.now();
    const m: Memory = { id: randomUUID(), category: normalizeCategory(category), content: text, private: isPrivate ? 1 : 0, source, created_at: t, updated_at: t };
    this.db.prepare('INSERT INTO memories VALUES (:id, :category, :content, :private, :source, :created_at, :updated_at)').run({ ...m });
    return m;
  }

  getMemory(id: string): Memory | undefined {
    return this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Memory | undefined;
  }

  listMemories(): Memory[] {
    return this.db.prepare('SELECT * FROM memories ORDER BY category, updated_at DESC').all() as unknown as Memory[];
  }

  updateMemory(id: string, fields: { content?: string; category?: string; private?: boolean }): Memory {
    const m = this.getMemory(id);
    if (!m) throw new Error(`memory ${id} not found`);
    const next: Memory = {
      ...m,
      content: fields.content !== undefined ? fields.content.trim() : m.content,
      category: fields.category !== undefined ? normalizeCategory(fields.category) : m.category,
      private: fields.private !== undefined ? (fields.private ? 1 : 0) : m.private,
      updated_at: this.now(),
    };
    if (!next.content) throw new Error('content must not be empty');
    this.db.prepare('UPDATE memories SET content = :content, category = :category, private = :private, updated_at = :updated_at WHERE id = :id')
      .run({ id, content: next.content, category: next.category, private: next.private, updated_at: next.updated_at });
    return next;
  }

  deleteMemory(id: string): void {
    const r = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    if (r.changes === 0) throw new Error(`memory ${id} not found`);
  }

  /** includeLocked=false hides categories that only contain locked memories (what agents may see). */
  categories(includeLocked = true): string[] {
    const sql = `SELECT DISTINCT category FROM memories ${includeLocked ? '' : 'WHERE private = 0 '}ORDER BY category`;
    const rows = this.db.prepare(sql).all() as { category: string }[];
    return rows.map((r) => r.category);
  }

  // ---- agents ----
  createAgent(name: string, autoApprove = false): { agent: Agent; token: string } {
    if (!name.trim()) throw new Error('agent name must not be empty');
    const token = 'mp_' + randomBytes(24).toString('base64url');
    const agent: Agent = { id: randomUUID(), name: name.trim(), auto_approve: autoApprove ? 1 : 0, created_at: this.now() };
    this.db.prepare('INSERT INTO agents VALUES (?, ?, ?, ?, ?)').run(agent.id, agent.name, hashToken(token), agent.auto_approve, agent.created_at);
    return { agent, token };
  }

  agentByToken(token: string): Agent | undefined {
    return this.db.prepare('SELECT id, name, auto_approve, created_at FROM agents WHERE token_hash = ?').get(hashToken(token)) as Agent | undefined;
  }

  getAgent(id: string): Agent | undefined {
    return this.db.prepare('SELECT id, name, auto_approve, created_at FROM agents WHERE id = ?').get(id) as Agent | undefined;
  }

  listAgents(): Agent[] {
    return this.db.prepare('SELECT id, name, auto_approve, created_at FROM agents ORDER BY created_at').all() as unknown as Agent[];
  }

  setAutoApprove(id: string, on: boolean): void {
    const r = this.db.prepare('UPDATE agents SET auto_approve = ? WHERE id = ?').run(on ? 1 : 0, id);
    if (r.changes === 0) throw new Error(`agent ${id} not found`);
  }

  deleteAgent(id: string): void {
    const r = this.db.prepare('DELETE FROM agents WHERE id = ?').run(id);
    if (r.changes === 0) throw new Error(`agent ${id} not found`);
    this.db.prepare('DELETE FROM pending WHERE agent_id = ?').run(id);
  }

  // ---- grants ----
  setGrant(agentId: string, category: string, perms: string, ttlHours: number | null): void {
    if (!this.getAgent(agentId)) throw new Error(`agent ${agentId} not found`);
    const cat = category === '*' ? '*' : normalizeCategory(category);
    const p = normalizePerms(perms);
    if (!p) {
      this.db.prepare('DELETE FROM grants WHERE agent_id = ? AND category = ?').run(agentId, cat);
      return;
    }
    const expires = ttlHours === null ? null : this.now() + Math.round(ttlHours * 3_600_000);
    this.db.prepare('INSERT INTO grants VALUES (?, ?, ?, ?) ON CONFLICT(agent_id, category) DO UPDATE SET perms = excluded.perms, expires_at = excluded.expires_at')
      .run(agentId, cat, p, expires);
  }

  grantsFor(agentId: string): Grant[] {
    return this.db.prepare('SELECT * FROM grants WHERE agent_id = ? ORDER BY category').all(agentId) as unknown as Grant[];
  }

  listGrants(): Grant[] {
    return this.db.prepare('SELECT * FROM grants ORDER BY agent_id, category').all() as unknown as Grant[];
  }

  revokeAll(): number {
    this.db.prepare("DELETE FROM pending WHERE kind = 'access'").run();
    return Number(this.db.prepare('DELETE FROM grants').run().changes);
  }

  // ---- pending inbox ----
  addPending(p: Omit<Pending, 'id' | 'created_at'>): Pending {
    const row: Pending = { ...p, id: randomUUID(), created_at: this.now() };
    this.db.prepare('INSERT INTO pending VALUES (:id, :kind, :agent_id, :category, :content, :memory_id, :perms, :ttl_hours, :reason, :created_at)').run({ ...row });
    return row;
  }

  listPending(): Pending[] {
    return this.db.prepare('SELECT * FROM pending ORDER BY created_at').all() as unknown as Pending[];
  }

  getPending(id: string): Pending | undefined {
    return this.db.prepare('SELECT * FROM pending WHERE id = ?').get(id) as Pending | undefined;
  }

  /** Apply a pending item. Returns a short description of what happened. */
  approvePending(id: string): string {
    const p = this.getPending(id);
    if (!p) throw new Error(`pending item ${id} not found`);
    let result: string;
    this.db.exec('BEGIN');
    try {
      switch (p.kind) {
        case 'write': {
          const source = p.agent_id === 'import' ? `import:${p.reason ?? 'unknown'}` : p.agent_id;
          result = `saved memory ${this.addMemory(p.category, p.content ?? '', source).id}`;
          break;
        }
        case 'modify': {
          const target = this.getMemory(p.memory_id ?? '');
          if (!target) throw new Error(`memory ${p.memory_id} not found`);
          if (target.private || target.category !== p.category) {
            throw new Error('this memory was locked or moved since the app asked; reject the request instead');
          }
          this.updateMemory(p.memory_id ?? '', { content: p.content ?? '' });
          result = `updated memory ${p.memory_id}`;
          break;
        }
        case 'delete':
          this.deleteMemory(p.memory_id ?? '');
          result = `deleted memory ${p.memory_id}`;
          break;
        case 'access': {
          const existing = this.grantsFor(p.agent_id).find((g) => g.category === p.category && isLive(g, this.now()));
          const merged = normalizePerms((existing?.perms ?? '') + (p.perms ?? ''));
          if (existing && merged === existing.perms) {
            result = `already had ${merged} on ${p.category}; nothing changed`;
            break;
          }
          // One expiry per grant row: never extend existing access, so use the earlier of the two expiries.
          const requestedExpiry = p.ttl_hours === null ? null : this.now() + Math.round(p.ttl_hours * 3_600_000);
          const expiries = [existing?.expires_at ?? null, requestedExpiry].filter((e): e is number => e !== null);
          const expiresAt = existing === undefined ? requestedExpiry : expiries.length ? Math.min(...expiries) : null;
          this.setGrant(p.agent_id, p.category, merged, expiresAt === null ? null : (expiresAt - this.now()) / 3_600_000);
          result = `granted ${merged} on ${p.category}${expiresAt === null ? '' : ` until ${new Date(expiresAt).toISOString()}`}`;
          break;
        }
        default:
          throw new Error(`unknown pending kind ${String(p.kind)}`);
      }
      this.db.prepare('DELETE FROM pending WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.audit('owner', `approve:${p.kind}`, p.category, p.memory_id, true, result);
    return result;
  }

  rejectPending(id: string): void {
    const p = this.getPending(id);
    if (!p) throw new Error(`pending item ${id} not found`);
    this.db.prepare('DELETE FROM pending WHERE id = ?').run(id);
    this.audit('owner', `reject:${p.kind}`, p.category, p.memory_id, true, `rejected request from ${p.agent_id}`);
  }

  // ---- audit ----
  audit(agentId: string, action: string, category: string | null, memoryId: string | null, allowed: boolean, detail: string): void {
    this.db.prepare('INSERT INTO audit (ts, agent_id, action, category, memory_id, allowed, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(this.now(), agentId, action, category, memoryId, allowed ? 1 : 0, detail);
  }

  listAudit(limit = 200): AuditEntry[] {
    return this.db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit) as unknown as AuditEntry[];
  }
}
