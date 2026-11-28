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

export async function call<T = any>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method,
    headers: { "content-type": "application/json", "x-passport-admin": adminKey() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}

export type AppId = "files" | "email" | "calendar" | "notes";
export type Level = "off" | "view" | "edit" | "send";
export interface AppAccess {
  level: Level;
  scope: string[];
}
export type Apps = Record<AppId, AppAccess>;
export interface PassportDoc {
  agent_id: string;
  purpose: string;
  apps: Apps;
  expires_at: number | null;
  updated_at: number;
}
export interface Agent {
  id: string;
  name: string;
  flags: ("private" | "outside")[];
  passport: PassportDoc;
}
export interface Activity {
  id: number;
  agent_name: string;
  app: string;
  tool: string;
  args: string;
  kind: string;
  decision: "allow" | "save" | "hold" | "deny" | "ask";
  summary: string;
  reason: string;
  result: string | null;
  snapshot_id: number | null;
  undone_at: number | null;
  outbox_status: string | null;
  created_at: number;
}
export interface OutboxItem {
  id: number;
  agent_name: string;
  tool: string;
  payload: any;
  summary: string;
  risky: boolean;
  warnings: string[];
  status: string;
  send_at: number | null;
  result: string | null;
  created_at: number;
}
export interface RequestItem {
  id: number;
  agent_id: string;
  label: string;
  reason: string;
  status: string;
  created_at: number;
}
export interface State {
  agents: Agent[];
  activity: Activity[];
  outbox: OutboxItem[];
  requests: RequestItem[];
  auto_send_seconds: number | null;
  claude_desktop: { file: string; installed: boolean; connected: boolean };
  now: number;
}
export interface Suggestion {
  apps: Apps;
  valid_minutes: number;
  purpose: string;
  explanation: string;
  source: "claude" | "simple";
}
export interface AppData {
  emails: { id: number; folder: string; from_name: string; from_addr: string; to_addr: string; subject: string; body: string; at: number }[];
  events: { id: number; title: string; starts_at: string; ends_at: string; location: string; details: string }[];
  notes: { id: number; title: string; body: string; private: number; updated_at: number }[];
  files: { path: string }[];
}
