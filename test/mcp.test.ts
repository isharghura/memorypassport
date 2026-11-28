// End-to-end through a real MCP client: two apps, different permissions, one shared vault.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '../src/mcp.ts';
import { Store } from '../src/store.ts';

async function connect(store: Store, token: string): Promise<Client> {
  const agent = store.agentByToken(token);
  assert.ok(agent);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(store, agent).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; data: unknown; text: string }> {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0].text;
  let data: unknown = null;
  try { data = JSON.parse(text); } catch { /* error results are plain text */ }
  return { isError: r.isError === true, data, text };
}

function setup() {
  let clock = 1_000_000;
  const store = new Store(':memory:', () => clock);
  const claude = store.createAgent('Claude', true);
  const gpt = store.createAgent('ChatGPT');
  store.setGrant(claude.agent.id, '*', 'rwmd', null);
  store.setGrant(gpt.agent.id, 'work', 'rw', 1);
  return { store, claude, gpt, tick: (ms: number) => { clock += ms; } };
}

test('a fact written by one app is recalled by another', async () => {
  const { store, claude, gpt } = setup();
  const c = await connect(store, claude.token);
  const w = await call(c, 'remember', { category: 'Work', content: 'Building Ledgerly, an invoicing app' });
  assert.deepEqual((w.data as { status: string }).status, 'saved');
  const g = await connect(store, gpt.token);
  const r = await call(g, 'recall', { query: 'ledgerly' });
  assert.equal((r.data as { content: string }[])[0].content, 'Building Ledgerly, an invoicing app');
});

test('categories outside the grant are invisible and explicitly denied', async () => {
  const { store, gpt } = setup();
  store.addMemory('health', 'Allergic to penicillin', 'owner');
  store.addMemory('work', 'Backend engineer', 'owner');
  const g = await connect(store, gpt.token);
  const all = await call(g, 'recall', {});
  assert.deepEqual((all.data as { content: string }[]).map((m) => m.content), ['Backend engineer']);
  const denied = await call(g, 'recall', { category: 'health' });
  assert.equal(denied.isError, true);
  assert.match(denied.text, /no read permission on "health"/);
  assert.ok(store.listAudit().some((e) => e.action === 'recall' && e.allowed === 0 && e.category === 'health'));
});

test('private memories never reach any app, even with full access', async () => {
  const { store, claude } = setup();
  const secret = store.addMemory('finance', 'Salary is 95k', 'owner', true);
  const c = await connect(store, claude.token);
  assert.deepEqual((await call(c, 'recall', { query: 'salary' })).data, []);
  const f = await call(c, 'forget', { id: secret.id });
  assert.equal(f.isError, true);
  assert.match(f.text, /not found/);
  assert.ok(store.getMemory(secret.id));
});

test('writes from a non-auto app wait in the inbox until approved', async () => {
  const { store, gpt } = setup();
  const g = await connect(store, gpt.token);
  const w = await call(g, 'remember', { category: 'work', content: 'Switched team to platform' });
  assert.equal((w.data as { status: string }).status, 'pending');
  assert.equal(store.listMemories().length, 0);
  store.approvePending((w.data as { id: string }).id);
  const m = store.listMemories();
  assert.equal(m.length, 1);
  assert.equal(m[0].source, gpt.agent.id);
});

test('time-boxed grant stops working after it expires', async () => {
  const { store, gpt, tick } = setup();
  store.addMemory('work', 'Backend engineer', 'owner');
  const g = await connect(store, gpt.token);
  assert.equal((await call(g, 'recall', {})).data instanceof Array && ((await call(g, 'recall', {})).data as unknown[]).length, 1);
  tick(3_600_001);
  assert.deepEqual((await call(g, 'recall', {})).data, []);
  const w = await call(g, 'remember', { category: 'work', content: 'x y z' });
  assert.match(w.text, /expired/);
});

test('request_access creates an approval that widens the grant', async () => {
  const { store, gpt } = setup();
  store.addMemory('health', 'Allergic to penicillin', 'owner');
  const g = await connect(store, gpt.token);
  const req = await call(g, 'request_access', { category: 'health', perms: 'r', reason: 'User asked for a meal plan', ttl_hours: 2 });
  assert.equal((await call(g, 'recall', { category: 'health' })).isError, true);
  store.approvePending((req.data as { id: string }).id);
  const r = await call(g, 'recall', { category: 'health' });
  assert.equal((r.data as unknown[]).length, 1);
});

test('kill switch revokes everything at once', async () => {
  const { store, claude } = setup();
  store.addMemory('work', 'Backend engineer', 'owner');
  store.revokeAll();
  const c = await connect(store, claude.token);
  assert.deepEqual((await call(c, 'recall', {})).data, []);
});

test('a deleted agent token no longer resolves', () => {
  const { store, gpt } = setup();
  store.deleteAgent(gpt.agent.id);
  assert.equal(store.agentByToken(gpt.token), undefined);
  assert.equal(store.listGrants().some((g) => g.agent_id === gpt.agent.id), false);
});

test('turning off auto-approve takes effect on an already-connected app', async () => {
  const { store, claude } = setup();
  const c = await connect(store, claude.token);
  store.setAutoApprove(claude.agent.id, false);
  const w = await call(c, 'remember', { category: 'work', content: 'Moved to Berlin' });
  assert.equal((w.data as { status: string }).status, 'pending');
});

test('approving access never makes a time-boxed grant permanent', async () => {
  const { store, gpt } = setup(); // gpt has work:rw expiring in 1h
  const g = await connect(store, gpt.token);
  const req = await call(g, 'request_access', { category: 'work', perms: 'd', reason: 'cleanup' });
  store.approvePending((req.data as { id: string }).id);
  const grant = store.grantsFor(gpt.agent.id).find((x) => x.category === 'work');
  assert.equal(grant?.perms, 'rwd');
  assert.notEqual(grant?.expires_at, null);
});

test('categories holding only locked memories are hidden from my_access', async () => {
  const { store, gpt } = setup();
  store.addMemory('finance', 'Salary is 95k', 'owner', true);
  store.addMemory('work', 'Engineer', 'owner');
  const g = await connect(store, gpt.token);
  assert.deepEqual((await call(g, 'my_access', {})).data && ((await call(g, 'my_access', {})).data as { categories: string[] }).categories, ['work']);
});

test('an edit request cannot be approved after the memory was locked', async () => {
  const { store, claude } = setup();
  const m = store.addMemory('work', 'Engineer', 'owner');
  store.setAutoApprove(claude.agent.id, false);
  const c = await connect(store, claude.token);
  const req = await call(c, 'update_memory', { id: m.id, content: 'Manager' });
  store.updateMemory(m.id, { private: true });
  assert.throws(() => store.approvePending((req.data as { id: string }).id), /locked or moved/);
  assert.equal(store.getMemory(m.id)?.content, 'Engineer');
});
