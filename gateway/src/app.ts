import { serve } from "@hono/node-server";
import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Passport } from "./passport.js";
import { buildApi, connectInfo, type ApiContext } from "./api.js";
import type { BridgeCommand } from "./claude-desktop.js";
import { Workspace } from "./files.js";
import { agentFromRequest, handleMcp } from "./mcp.js";
import { makeSuggester } from "./propose.js";
import { seedDemo, seedFiles } from "./seed.js";
import { openStore } from "./store.js";

export interface GatewayOptions {
  dataDir: string;
  webDir: string; // built window UI (web/dist)
  port?: number; // 0 = any free port
  allowPortFallback?: boolean;
  filesDir?: string; // the "Files" app root
  autoSendSeconds?: number; // negative = never auto-send
  /** How the Claude desktop app should launch the bridge (defaults to this Node + bridge.mjs). */
  bridge?: BridgeCommand;
  guardScript?: string;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export async function startGateway(opts: GatewayOptions) {
  const DATA = path.resolve(opts.dataDir);
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });

  // The admin key lives outside the assistant's files, readable only by this user.
  const keyFile = path.join(DATA, "admin.key");
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(24).toString("base64url"), { mode: 0o600 });
  const adminKey = fs.readFileSync(keyFile, "utf8").trim();

  const db = openStore(path.join(DATA, "passport.db"));
  const ws = new Workspace(path.resolve(opts.filesDir ?? path.join(DATA, "files")));
  seedDemo(db);
  seedFiles(ws.root);

  const passport = new Passport(db, ws, makeSuggester(), {
    autoSendMs: (opts.autoSendSeconds ?? 60) * 1000,
    maxWaiting: 25,
  });
  if (passport.agents().length === 0) passport.createAgent("Claude");
  const timer = setInterval(() => passport.tick(), 2000);

  let publicUrl = "";
  const ctx: ApiContext = {
    passport,
    adminKey,
    url: () => publicUrl,
    bridge: opts.bridge ?? { command: process.execPath, args: [path.resolve("integrations/claude-desktop/bridge.mjs")] },
    guardScript: path.resolve(opts.guardScript ?? "integrations/claude-code/passport-guard.mjs"),
  };

  const webRoot = path.resolve(opts.webDir);
  const app = new Hono();
  app.all("/mcp", (c) => handleMcp(passport, c.req.raw));
  // Claude Code guard hook (advanced). Uses the assistant's own token, like /mcp.
  app.post("/hook/claude-code", async (c) => {
    const agent = agentFromRequest(passport, c.req.raw);
    if (!agent) return c.json({ error: "unknown token" }, 401);
    const input = await c.req.json().catch(() => null);
    if (!input || typeof input.tool_name !== "string") return c.json({ decision: "deny", reason: "malformed hook event" });
    return c.json(passport.claudeHook(agent, input));
  });
  app.route("/api", buildApi(ctx));
  app.get("*", (c) => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    let file = path.resolve(webRoot, rel || "index.html");
    if (!file.startsWith(webRoot + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(webRoot, "index.html");
    if (!fs.existsSync(file)) return c.text("Window UI not built. Run: npm run build", 500);
    return c.body(fs.readFileSync(file), 200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  });

  const listen = (port: number) =>
    new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const s = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, () => resolve(s));
      s.once("error", reject);
    });
  const wanted = opts.port ?? 4319;
  const server = await listen(wanted).catch((e) => (opts.allowPortFallback && wanted !== 0 ? listen(0) : Promise.reject(e)));
  const port = (server.address() as AddressInfo).port;
  publicUrl = `http://localhost:${port}`;

  return {
    passport,
    port,
    url: publicUrl,
    adminKey,
    dashboardUrl: `${publicUrl}/#key=${adminKey}`,
    filesDir: ws.root,
    connect: () => connectInfo(ctx, passport.agents()[0].token),
    async stop() {
      clearInterval(timer);
      await new Promise((r) => server.close(() => r(undefined)));
      db.close();
    },
  };
}
