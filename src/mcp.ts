import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { AgentApi } from './agentApi.ts';
import type { Agent, Store } from './store.ts';

const INSTRUCTIONS = `Memory Passport holds the user's personal context, shared across all their AI apps.
At the start of a conversation, call recall (optionally with a query) to load what you are allowed to know.
When you learn something durable about the user (preferences, projects, background), call remember.
Writes usually wait in the user's inbox for approval; tell the user when that happens.
If access is denied, do not guess: tell the user, or call request_access with a clear reason.`;

function json(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

export function buildMcpServer(store: Store, agent: Agent): McpServer {
  const api = new AgentApi(store, agent);
  const server = new McpServer({ name: 'memory-passport', version: '0.1.0' }, { instructions: INSTRUCTIONS });

  server.registerTool('recall', {
    description: 'Retrieve memories about the user that you are permitted to read. Optional keyword query and category filter.',
    inputSchema: { query: z.string().optional(), category: z.string().optional() },
  }, ({ query, category }) => json(api.recall(query, category).map((m) => ({ id: m.id, category: m.category, content: m.content, updated: new Date(m.updated_at).toISOString() }))));

  server.registerTool('remember', {
    description: 'Store a new durable fact about the user in a category (e.g. "work", "preferences", "projects/foo").',
    inputSchema: { category: z.string(), content: z.string().min(1) },
  }, ({ category, content }) => json(api.remember(category, content)));

  server.registerTool('update_memory', {
    description: 'Replace the content of an existing memory (by id from recall).',
    inputSchema: { id: z.string(), content: z.string().min(1) },
  }, ({ id, content }) => json(api.updateMemory(id, content)));

  server.registerTool('forget', {
    description: 'Delete a memory (by id from recall).',
    inputSchema: { id: z.string() },
  }, ({ id }) => json(api.forget(id)));

  server.registerTool('my_access', {
    description: 'Show what this app is allowed to do in Memory Passport and which categories exist.',
    inputSchema: {},
  }, () => json(api.myAccess()));

  server.registerTool('request_access', {
    description: 'Ask the user for more access. Creates an approval request in their Memory Passport inbox. perms: any of r (read), w (write), m (modify), d (delete).',
    inputSchema: { category: z.string(), perms: z.string(), reason: z.string().min(1), ttl_hours: z.number().positive().optional() },
  }, ({ category, perms, reason, ttl_hours }) => json(api.requestAccess(category, perms, reason, ttl_hours ?? null)));

  return server;
}
