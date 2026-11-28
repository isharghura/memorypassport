const KEY_STORE = "memoryPassport.adminKey";

export function adminKey(): string {
  const m = location.hash.match(/key=([\w-]+)/);
  if (m) {
    try {
      localStorage.setItem(KEY_STORE, m[1]);
    } catch {}
    history.replaceState(null, "", location.pathname);
    return m[1];
  }
  try {
    return localStorage.getItem(KEY_STORE) ?? "";
  } catch {
    return "";
  }
}

export function setAdminKey(k: string) {
  try {
    localStorage.setItem(KEY_STORE, k);
  } catch {}
}

export async function call<T = any>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method,
    headers: { "content-type": "application/json", "x-passport-admin": adminKey() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}

export interface Grants {
  db_read: boolean;
  db_write: boolean;
  db_tables: string[];
  files_read: boolean;
  files_write: boolean;
  file_paths: string[];
  email_send: boolean;
  email_domains: string[];
  issues_read: boolean;
}
export interface Agent { id: string; name: string; taint: string[]; token_hint: string }
export interface Lease {
  id: string; agent_id: string; task: string; grants: Grants; rationale: string;
  status: string; duration_minutes: number; expires_at: number | null; created_at: number; source?: string;
}
export interface Event {
  id: number; agent_name: string; tool: string; args: string; action: string; decision: string;
  reason: string; result: string | null; snapshot_id: number | null; undone_at: number | null;
  outbox_id: number | null; outbox_status: string | null; created_at: number;
}
export interface OutboxItem {
  id: number; agent_name: string; kind: "email" | "sql"; payload: any; risk: "normal" | "high";
  risk_reasons: string[]; status: string; release_at: number | null; result: string | null; created_at: number;
}
export interface AccessRequest { id: number; agent_id: string; need: string; reason: string; status: string; created_at: number }
export interface Mail { id: number; to: string; subject: string; body: string; sent_at: number }
export interface State {
  agents: Agent[]; leases: Lease[]; events: Event[]; outbox: OutboxItem[]; mailbox: Mail[];
  access_requests: AccessRequest[]; auto_release_seconds: number | null; now: number;
}
