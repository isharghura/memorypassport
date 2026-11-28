#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { startHttp } from './http.ts';
import { buildMcpServer } from './mcp.ts';
import { Store } from './store.ts';

const USAGE = `memory-passport <command>
  serve [port]          dashboard + HTTP MCP endpoint (default port 4747)
  mcp                   stdio MCP server for one agent (needs MP_AGENT_TOKEN)
  agent add <name>      create an agent and print its token (shown once)
  demo                  seed a demo vault with two agents
env: MP_DB (default ~/.memory-passport/passport.db)`;

function openStore(): Store {
  const path = process.env.MP_DB ?? join(homedir(), '.memory-passport', 'passport.db');
  mkdirSync(dirname(path), { recursive: true });
  return new Store(path);
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  if (cmd === 'serve') {
    const port = Number(rest[0] ?? process.env.PORT ?? 4747);
    await startHttp(openStore(), port);
    console.log(`Memory Passport dashboard: http://localhost:${port}\nMCP endpoint:  http://localhost:${port}/mcp  (Authorization: Bearer <agent token>)`);
    return;
  }
  if (cmd === 'mcp') {
    const token = process.env.MP_AGENT_TOKEN;
    if (!token) throw new Error('MP_AGENT_TOKEN is not set; create one with "agent add <name>" or in the dashboard');
    const store = openStore();
    const agent = store.agentByToken(token);
    if (!agent) throw new Error('MP_AGENT_TOKEN does not match any agent (it may have been revoked)');
    await buildMcpServer(store, agent).connect(new StdioServerTransport());
    return;
  }
  if (cmd === 'agent' && rest[0] === 'add' && rest[1]) {
    const { agent, token } = openStore().createAgent(rest.slice(1).join(' '));
    console.log(`agent ${agent.name} (${agent.id})\ntoken: ${token}\nIt has no permissions yet; grant some in the dashboard.`);
    return;
  }
  if (cmd === 'demo') {
    const store = openStore();
    const facts: [string, string, boolean][] = [
      ['work', 'Backend engineer at a 12-person fintech startup; main stack is TypeScript + Postgres', false],
      ['projects', 'Building "Ledgerly", an invoicing app; currently migrating auth to passkeys', false],
      ['preferences', 'Prefers concise answers with code first, explanation after', false],
      ['preferences', 'Uses British spelling', false],
      ['health', 'Allergic to penicillin', false],
      ['finance', 'Saving for a house deposit, target 2028', true],
    ];
    for (const [c, t, p] of facts) store.addMemory(c, t, 'owner', p);
    const claude = store.createAgent('Claude Desktop', true);
    store.setGrant(claude.agent.id, '*', 'rwm', null);
    const gpt = store.createAgent('ChatGPT');
    store.setGrant(gpt.agent.id, 'work', 'r', null);
    store.setGrant(gpt.agent.id, 'preferences', 'rw', 24);
    console.log(`Seeded ${facts.length} memories.\nClaude Desktop token (all categories, auto-approve): ${claude.token}\nChatGPT token (work:r, preferences:rw for 24h): ${gpt.token}`);
    return;
  }
  console.log(USAGE);
  if (cmd !== undefined && cmd !== 'help') process.exitCode = 1;
}

main(process.argv.slice(2)).catch((e: unknown) => {
  console.error(`error: ${(e as Error).message}`);
  process.exit(1);
});
