#!/usr/bin/env node
// Memory Passport TEST CLIENT — a developer/demo MCP client, NOT a commercial AI app.
// Spawns the bridge with its own token (MP_TEST_TOKEN) and calls one tool.
// Usage:
//   MP_TEST_TOKEN=mp_... MEMORY_PASSPORT_URL=https://xyz.base44.app node test-client.mjs list
//   ... node test-client.mjs <tool> '<json args>'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [cmd, rawArgs] = process.argv.slice(2);
if (!cmd) {
  console.error("Memory Passport test client (not a commercial AI app)\nUsage: node test-client.mjs list | <tool> '<json args>'\nEnv: MP_TEST_TOKEN, MEMORY_PASSPORT_URL, optional MP_BRIDGE_PATH");
  process.exit(2);
}
const token = process.env.MP_TEST_TOKEN;
const url = process.env.MEMORY_PASSPORT_URL;
if (!token || !url) {
  console.error("Set MP_TEST_TOKEN and MEMORY_PASSPORT_URL.");
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const bridge = process.env.MP_BRIDGE_PATH ?? [join(here, "memory-passport-mcp.mjs"), join(here, "../dist/memory-passport-mcp.mjs")].find(existsSync);
if (!bridge) {
  console.error("Bridge bundle not found; set MP_BRIDGE_PATH.");
  process.exit(2);
}

let args: Record<string, unknown> = {};
if (rawArgs) {
  try {
    args = JSON.parse(rawArgs);
  } catch {
    console.error("Args must be valid JSON.");
    process.exit(2);
  }
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [bridge],
  env: { ...(process.env as Record<string, string>), MEMORY_PASSPORT_TOKEN: token, MEMORY_PASSPORT_URL: url },
  stderr: "inherit",
});
const client = new Client({ name: "memory-passport-test-client", version: "0.1.0" });

try {
  await client.connect(transport);
  if (cmd === "list") {
    const { tools } = await client.listTools();
    for (const t of tools) console.log(`${t.name}\n  ${t.description}\n`);
    console.log(`${tools.length} tools`);
  } else {
    const res = await client.callTool({ name: cmd, arguments: args });
    const content = Array.isArray(res.content) ? (res.content as { type: string; text?: string }[]) : [];
    for (const c of content) console.log(c.type === "text" ? c.text : JSON.stringify(c));
    if (res.isError) process.exitCode = 1;
  }
} catch (e) {
  console.error(`Test client error: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await client.close();
}
