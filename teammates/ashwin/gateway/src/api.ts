import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import type { Passport } from "./passport.js";
import { claudeDesktopStatus, connectClaudeDesktop, desktopEntry, type BridgeCommand } from "./claude-desktop.js";

export interface ApiContext {
  passport: Passport;
  adminKey: string;
  url: () => string;
  bridge: BridgeCommand;
  guardScript: string;
}

/**
 * The person's API (used by the Memory Passport window). Protected by an admin key that assistants never get:
 * an assistant's own token is rejected here, so it can't change its own passport.
 */
export function buildApi(c0: ApiContext) {
  const { passport } = c0;
  const api = new Hono();
  const keyBuf = Buffer.from(c0.adminKey);

  api.use("*", async (c, next) => {
    const got = Buffer.from(c.req.header("x-passport-admin") ?? "");
    if (got.length !== keyBuf.length || !timingSafeEqual(got, keyBuf)) return c.json({ error: "admin key required" }, 401);
    await next();
  });
  api.onError((err, c) => c.json({ error: err.message }, 400));

  api.get("/state", (c) =>
    c.json({
      agents: passport.agents().map((a) => ({ id: a.id, name: a.name, flags: a.flags, passport: passport.passport(a.id) })),
      activity: passport.activity(),
      outbox: passport.outbox(),
      requests: passport.requests(),
      auto_send_seconds: passport.opts.autoSendMs < 0 ? null : Math.round(passport.opts.autoSendMs / 1000),
      claude_desktop: claudeDesktopStatus(),
      now: Date.now(),
    }),
  );
  api.get("/apps", (c) => c.json(passport.appData()));

  api.post("/agents", async (c) => {
    const { name } = await c.req.json<{ name: string }>();
    if (!name?.trim()) throw new Error("Give the assistant a name.");
    return c.json(passport.createAgent(name.trim().slice(0, 60)));
  });
  api.put("/agents/:id/passport", async (c) => c.json(passport.setPassport(c.req.param("id"), await c.req.json())));
  api.post("/agents/:id/turn-off", (c) => (passport.turnOff(c.req.param("id")), c.json({ ok: true })));
  api.post("/agents/:id/start-fresh", (c) => (passport.startFresh(c.req.param("id")), c.json({ ok: true })));
  api.post("/agents/:id/suggest", async (c) => {
    const { task } = await c.req.json<{ task: string }>();
    if (!task?.trim()) throw new Error("Describe the task first.");
    return c.json(await passport.suggest(task.trim().slice(0, 1000)));
  });
  api.get("/agents/:id/connect", (c) => {
    const a = passport.agent(c.req.param("id"));
    if (!a) throw new Error("unknown assistant");
    return c.json(connectInfo(c0, a.token));
  });
  api.post("/agents/:id/connect-claude-desktop", (c) => {
    const a = passport.agent(c.req.param("id"));
    if (!a) throw new Error("unknown assistant");
    const file = connectClaudeDesktop(desktopEntry(c0.bridge, c0.url(), a.token));
    return c.json({ ok: true, file });
  });

  api.post("/requests/:id/:verdict", (c) => (passport.decideRequest(Number(c.req.param("id")), c.req.param("verdict") === "allow"), c.json({ ok: true })));
  api.post("/outbox/:id/send", (c) => c.json({ result: passport.release(Number(c.req.param("id"))) }));
  api.post("/outbox/:id/cancel", (c) => (passport.cancel(Number(c.req.param("id"))), c.json({ ok: true })));
  api.post("/activity/:id/undo", (c) => c.json({ result: passport.undo(Number(c.req.param("id"))) }));
  return api;
}

export function connectInfo(c0: ApiContext, token: string) {
  const url = c0.url();
  const script = c0.guardScript.replace(/\\/g, "/");
  return {
    claude_desktop: { mcpServers: { "memory-passport": desktopEntry(c0.bridge, url, token) } },
    claude_code: `claude mcp add --transport http memory-passport ${url}/mcp --header "Authorization: Bearer ${token}"`,
    claude_code_guard: {
      hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `node "${script}" --url ${url} --token ${token}`, timeout: 10 }] }] },
    },
  };
}
