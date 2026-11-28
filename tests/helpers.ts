import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Passport } from "../gateway/src/passport.js";
import { Workspace } from "../gateway/src/files.js";
import { simpleSuggestion } from "../gateway/src/propose.js";
import { seedDemo, seedFiles } from "../gateway/src/seed.js";
import { openStore } from "../gateway/src/store.js";
import type { AppAccess, AppId } from "../gateway/src/policy.js";

export async function makePassport(autoSendMs = 60_000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "passport-test-"));
  const db = openStore(path.join(dir, "p.db"));
  const ws = new Workspace(path.join(dir, "files"));
  seedDemo(db);
  seedFiles(ws.root);
  const passport = new Passport(db, ws, async (t) => simpleSuggestion(t), { autoSendMs, maxWaiting: 25 });
  const agent = passport.createAgent("Claude");
  return { passport, agent, dir, ws, db };
}

export function allow(p: Passport, agentId: string, apps: Partial<Record<AppId, Partial<AppAccess>>>, minutes: number | null = 60) {
  const full = Object.fromEntries(Object.entries(apps).map(([k, v]) => [k, { level: "off", scope: [], ...v }]));
  return p.setPassport(agentId, { apps: full, purpose: "test", valid_minutes: minutes });
}

export const count = (db: any, table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as any).n as number;
