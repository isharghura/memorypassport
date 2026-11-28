import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import type { Airlock } from "./airlock.js";

/**
 * Dashboard API. Protected by an admin key that is never given to agents.
 * Agent tokens are rejected here, so an agent cannot approve its own lease even if it can reach this port.
 */
export function buildApi(airlock: Airlock, adminKey: string, publicUrl: string) {
  const api = new Hono();
  const keyBuf = Buffer.from(adminKey);

  api.use("*", async (c, next) => {
    const got = Buffer.from(c.req.header("x-airlock-admin") ?? "");
    if (got.length !== keyBuf.length || !timingSafeEqual(got, keyBuf)) return c.json({ error: "admin key required" }, 401);
    await next();
  });

  api.onError((err, c) => c.json({ error: err.message }, 400));

  api.get("/state", async (c) => {
    return c.json({
      agents: airlock.agents().map((a) => ({ ...a, token: undefined, token_hint: a.token.slice(0, 8) + "…" })),
      leases: airlock.leases(),
      events: airlock.events(),
      outbox: airlock.outbox(),
      mailbox: airlock.mailbox(),
      access_requests: airlock.accessRequests(),
      auto_release_seconds: airlock.opts.autoReleaseMs < 0 ? null : Math.round(airlock.opts.autoReleaseMs / 1000),
      now: Date.now(),
    });
  });

  api.post("/agents", async (c) => {
    const { name } = await c.req.json<{ name: string }>();
    if (!name?.trim()) throw new Error("name required");
    const a = airlock.createAgent(name.trim().slice(0, 60));
    return c.json({ ...a, connect: connectInstructions(publicUrl, a.name, a.token) });
  });
  api.get("/agents/:id/connect", (c) => {
    const a = airlock.agent(c.req.param("id"));
    if (!a) throw new Error("unknown agent");
    return c.json(connectInstructions(publicUrl, a.name, a.token));
  });
  api.post("/agents/:id/clear-taint", (c) => {
    airlock.clearTaint(c.req.param("id"));
    return c.json({ ok: true });
  });

  api.post("/leases/propose", async (c) => {
    const { agent_id, task } = await c.req.json<{ agent_id: string; task: string }>();
    if (!task?.trim()) throw new Error("describe the task");
    return c.json(await airlock.proposeLease(agent_id, task.trim().slice(0, 2000)));
  });
  api.post("/leases/:id/approve", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(airlock.approveLease(c.req.param("id"), body));
  });
  api.post("/leases/:id/revoke", (c) => {
    airlock.revokeLease(c.req.param("id"));
    return c.json({ ok: true });
  });

  api.post("/access/:id/:verdict", (c) => {
    airlock.decideAccess(Number(c.req.param("id")), c.req.param("verdict") === "approve");
    return c.json({ ok: true });
  });

  api.post("/outbox/:id/release", async (c) => c.json({ result: await airlock.release(Number(c.req.param("id"))) }));
  api.post("/outbox/:id/reject", (c) => {
    airlock.reject(Number(c.req.param("id")));
    return c.json({ ok: true });
  });

  api.post("/events/:id/undo", async (c) => c.json({ result: await airlock.undoEvent(Number(c.req.param("id"))) }));

  api.get("/data/:table", async (c) => {
    const table = c.req.param("table");
    const tables = await airlock.pg.tables();
    if (!tables.includes(table)) throw new Error("unknown table");
    const r = await airlock.pg.admin(`SELECT * FROM "${table}" ORDER BY 1 LIMIT 200`);
    return c.json({ tables, rows: r.rows, fields: r.fields.map((f) => f.name) });
  });
  api.get("/data", async (c) => c.json({ tables: await airlock.pg.tables() }));

  return api;
}

export function connectInstructions(publicUrl: string, name: string, token: string) {
  const slug = "airlock";
  return {
    claude_code: `claude mcp add --transport http ${slug} ${publicUrl}/mcp --header "Authorization: Bearer ${token}"`,
    json: {
      mcpServers: { [slug]: { type: "http", url: `${publicUrl}/mcp`, headers: { Authorization: `Bearer ${token}` } } },
    },
    note: `Agent "${name}": give it ONLY this token. Do not give it database credentials, SMTP credentials or the Airlock admin key.`,
  };
}
