// Local HTTP server: owner dashboard + REST API + Streamable HTTP MCP endpoint for agents.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcpServer } from './mcp.ts';
import { contextCard, type ImportFormat, importCandidates } from './importer.ts';
import type { Store } from './store.ts';

const INDEX_HTML = new URL('../web/index.html', import.meta.url);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json'): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : String(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 50 * 1024 * 1024) throw new HttpError(413, 'request body too large');
    chunks.push(c as Buffer);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'body is not valid JSON');
  }
}

function str(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== 'string') throw new HttpError(400, `"${key}" must be a string`);
  return v;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function startHttp(store: Store, port: number, host = '127.0.0.1'): Promise<Server> {
  const owner = store.ownerSecret();

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = req.headers.authorization ?? '';
    const agent = auth.startsWith('Bearer ') ? store.agentByToken(auth.slice(7)) : undefined;
    if (!agent) throw new HttpError(401, 'missing or unknown agent token');
    // Stateless: a fresh server + transport per request keeps agents fully isolated.
    const server = buildMcpServer(store, agent);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, await readJson(req));
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    // Owner key is injected into the dashboard page; other websites can't read it, which blocks CSRF from the browser.
    const key = req.headers['x-passport-owner'];
    if (typeof key !== 'string' || !safeEqual(key, owner)) throw new HttpError(403, 'owner key required');
    const method = req.method ?? 'GET';
    const seg = path.split('/').filter(Boolean).slice(1); // drop "api"
    const body = method === 'GET' ? {} : await readJson(req);

    if (method === 'GET' && seg[0] === 'state') {
      return send(res, 200, {
        memories: store.listMemories(), agents: store.listAgents(), grants: store.listGrants(),
        pending: store.listPending(), audit: store.listAudit(), categories: store.categories(), now: store.now(),
      });
    }
    if (seg[0] === 'memories') {
      if (method === 'POST' && !seg[1]) return send(res, 201, store.addMemory(str(body, 'category'), str(body, 'content'), 'owner', body.private === true));
      if (method === 'PATCH' && seg[1]) {
        return send(res, 200, store.updateMemory(seg[1], {
          content: typeof body.content === 'string' ? body.content : undefined,
          category: typeof body.category === 'string' ? body.category : undefined,
          private: typeof body.private === 'boolean' ? body.private : undefined,
        }));
      }
      if (method === 'DELETE' && seg[1]) { store.deleteMemory(seg[1]); store.audit('owner', 'delete', null, seg[1], true, 'deleted from dashboard'); return send(res, 200, { ok: true }); }
    }
    if (seg[0] === 'agents') {
      if (method === 'POST' && !seg[1]) return send(res, 201, store.createAgent(str(body, 'name'), body.auto_approve === true));
      if (method === 'PATCH' && seg[1]) { store.setAutoApprove(seg[1], body.auto_approve === true); return send(res, 200, { ok: true }); }
      if (method === 'DELETE' && seg[1]) { store.deleteAgent(seg[1]); return send(res, 200, { ok: true }); }
    }
    if (method === 'PUT' && seg[0] === 'grants') {
      const ttl = body.ttl_hours;
      if (ttl !== null && ttl !== undefined && (typeof ttl !== 'number' || ttl <= 0)) throw new HttpError(400, '"ttl_hours" must be a positive number or null');
      store.setGrant(str(body, 'agent_id'), str(body, 'category'), str(body, 'perms'), typeof ttl === 'number' ? ttl : null);
      store.audit('owner', 'set_grant', str(body, 'category'), null, true, `${str(body, 'agent_id')} -> "${str(body, 'perms')}"${typeof ttl === 'number' ? ` for ${ttl}h` : ''}`);
      return send(res, 200, { ok: true });
    }
    if (method === 'POST' && seg[0] === 'pending' && seg[1] && seg[2] === 'approve') return send(res, 200, { result: store.approvePending(seg[1]) });
    if (method === 'POST' && seg[0] === 'pending' && seg[1] && seg[2] === 'reject') { store.rejectPending(seg[1]); return send(res, 200, { ok: true }); }
    if (method === 'POST' && seg[0] === 'revoke-all') {
      const n = store.revokeAll();
      store.audit('owner', 'revoke_all', null, null, true, `kill switch: revoked ${n} grants`);
      return send(res, 200, { revoked: n });
    }
    if (method === 'POST' && seg[0] === 'import') {
      const format = str(body, 'format');
      if (format !== 'chatgpt' && format !== 'claude' && format !== 'text') throw new HttpError(400, 'format must be chatgpt, claude or text');
      let candidates;
      try {
        candidates = importCandidates(format as ImportFormat, str(body, 'data'));
      } catch (e) {
        throw new HttpError(400, `could not parse import: ${(e as Error).message}`);
      }
      for (const c of candidates) {
        store.addPending({ kind: 'write', agent_id: 'import', category: c.category, content: c.content, memory_id: null, perms: null, ttl_hours: null, reason: format });
      }
      store.audit('owner', 'import', null, null, true, `${format}: ${candidates.length} candidates sent to inbox`);
      return send(res, 200, { candidates: candidates.length });
    }
    if (method === 'POST' && seg[0] === 'context-card') {
      const cats = Array.isArray(body.categories) ? (body.categories as unknown[]).filter((c): c is string => typeof c === 'string') : null;
      const mems = store.listMemories().filter((m) => !m.private && (cats === null || cats.includes(m.category)));
      store.audit('owner', 'context_card', null, null, true, `exported ${mems.length} memories`);
      return send(res, 200, { markdown: contextCard(mems, typeof body.name === 'string' ? body.name : '') });
    }
    throw new HttpError(404, `no route ${method} ${path}`);
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const hostHeader = (req.headers.host ?? '').replace(/:\d+$/, '');
    const work = (async () => {
      // DNS-rebinding guard: only answer to localhost names unless explicitly bound elsewhere.
      if (host === '127.0.0.1' && hostHeader !== 'localhost' && hostHeader !== '127.0.0.1') throw new HttpError(421, 'unexpected Host header');
      if (url.pathname === '/mcp') return handleMcp(req, res);
      if (url.pathname.startsWith('/api/')) return handleApi(req, res, url.pathname);
      if (req.method === 'GET' && url.pathname === '/') {
        return send(res, 200, readFileSync(INDEX_HTML, 'utf8').replace('__OWNER_KEY__', owner), 'text/html; charset=utf-8');
      }
      throw new HttpError(404, 'not found');
    })();
    work.catch((e: unknown) => {
      // Store/validation errors are plain Errors; surface them to the caller and keep them in the server log.
      if (!(e instanceof HttpError)) console.error(`[passport] ${req.method} ${url.pathname}:`, e);
      const status = e instanceof HttpError ? e.status : /not found/.test((e as Error).message) ? 404 : 400;
      if (!res.headersSent) send(res, status, { error: (e as Error).message });
      else res.end();
    });
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
