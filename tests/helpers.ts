import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Airlock } from "../gateway/src/airlock.js";
import { Workspace } from "../gateway/src/files.js";
import { Pg } from "../gateway/src/pg.js";
import { heuristicProposal } from "../gateway/src/propose.js";
import { seedDatabase, seedIssues, seedWorkspace } from "../gateway/src/seed.js";
import { openStore } from "../gateway/src/store.js";
import type { Grants } from "../gateway/src/policy.js";
import { NO_GRANTS } from "../gateway/src/policy.js";

export async function makeAirlock(autoReleaseMs = 60_000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airlock-test-"));
  const store = openStore(path.join(dir, "a.db"));
  const pg = await Pg.open(); // in-memory
  const ws = new Workspace(path.join(dir, "ws"));
  await seedDatabase(pg);
  seedIssues(store);
  seedWorkspace(ws.root);
  const airlock = new Airlock(store, pg, ws, async (task, ctx) => heuristicProposal(task, ctx), { autoReleaseMs, maxHeldPerAgent: 25 });
  const agent = airlock.createAgent("test-agent");
  return { airlock, agent, dir, ws, pg };
}

/** Create and approve a lease with explicit grants. */
export async function lease(airlock: Airlock, agentId: string, grants: Partial<Grants>, minutes = 30) {
  const p = await airlock.proposeLease(agentId, "test task");
  return airlock.approveLease(p.id, { grants: { ...NO_GRANTS, ...grants }, duration_minutes: minutes });
}

export async function count(pg: Pg, sql: string) {
  const r = await pg.admin<{ n: number }>(sql);
  return Number(r.rows[0].n);
}
