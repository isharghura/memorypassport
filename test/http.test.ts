// Real HTTP: owner API protection and the Streamable HTTP MCP endpoint with a real client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startHttp } from '../src/http.ts';
import { Store } from '../src/store.ts';

test('HTTP server: owner key, host guard, import, MCP over HTTP', async (t) => {
  const store = new Store(':memory:');
  const server = await startHttp(store, 0);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const owner = store.ownerSecret();
  const api = (path: string, init: RequestInit = {}, key: string | null = owner) =>
    fetch(base + '/api/' + path, { ...init, headers: { 'content-type': 'application/json', ...(key ? { 'x-passport-owner': key } : {}) } });

  assert.equal((await api('state', {}, null)).status, 403);
  assert.equal((await api('state', {}, 'wrong')).status, 403);
  const page = await (await fetch(base + '/')).text();
  assert.ok(page.includes(owner), 'dashboard page carries the owner key');
  // fetch() can't override Host, so use node:http to simulate a DNS-rebinding request.
  const rebound = await new Promise<number>((resolve, reject) => {
    request(base + '/', { headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject).end();
  });
  assert.equal(rebound, 421);

  const imp = await api('import', { method: 'POST', body: JSON.stringify({ format: 'text', data: '- Lives in Ottawa\n- Prefers dark mode' }) });
  assert.deepEqual(await imp.json(), { candidates: 2 });
  for (const p of store.listPending()) assert.equal((await api(`pending/${p.id}/approve`, { method: 'POST' })).status, 200);
  assert.equal(store.listMemories().length, 2);

  const created = await (await api('agents', { method: 'POST', body: JSON.stringify({ name: 'Remote app' }) })).json() as { agent: { id: string }; token: string };
  assert.equal((await api('grants', { method: 'PUT', body: JSON.stringify({ agent_id: created.agent.id, category: 'preferences', perms: 'r', ttl_hours: null }) })).status, 200);

  assert.equal((await fetch(base + '/mcp', { method: 'POST', body: '{}' })).status, 401);
  const client = new Client({ name: 'remote', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${created.token}` } } }));
  const r = await client.callTool({ name: 'recall', arguments: {} });
  const mems = JSON.parse((r.content as { text: string }[])[0].text) as { content: string }[];
  assert.deepEqual(mems.map((m) => m.content), ['Prefers dark mode']);
  await client.close();
});
