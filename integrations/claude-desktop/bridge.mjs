#!/usr/bin/env node
// Memory Passport bridge for the Claude desktop app. Zero dependencies.
// Claude desktop talks MCP over stdin/stdout; this forwards each message to the Memory Passport
// app running on this computer (http://localhost:4319/mcp) with this assistant's token.
// Config via env: PASSPORT_URL, PASSPORT_TOKEN.

import readline from "node:readline";

const url = (process.env.PASSPORT_URL ?? "http://localhost:4319").replace(/\/$/, "") + "/mcp";
const token = process.env.PASSPORT_TOKEN ?? "";

const write = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");

async function forward(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: line,
    });
    if (r.status === 202 || r.status === 204) return; // notification acknowledged
    const text = await r.text();
    if (!text) return;
    if ((r.headers.get("content-type") ?? "").includes("text/event-stream")) {
      for (const l of text.split("\n")) if (l.startsWith("data:")) process.stdout.write(l.slice(5).trim() + "\n");
    } else {
      process.stdout.write(text.trim() + "\n");
    }
  } catch (e) {
    if (msg && msg.id !== undefined) {
      write({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: "Memory Passport isn't running on this computer. Open the Memory Passport app and try again." },
      });
    }
  }
}

// Handle messages in order so replies come back in the order Claude sent them.
let chain = Promise.resolve();
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim()) chain = chain.then(() => forward(line));
});
