import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, KeyRound, Loader2 } from 'lucide-react';
import { call, list } from '@/api/passport';
import { AppAvatar, Badge, Button, CodeBlock, CopyButton, ErrorState, Field, cx } from '@/components/ui';
import { useToast } from '@/components/toast';
import { CLIENTS, CLIENT, PRESETS } from '@/lib/constants';
import { fmtTime } from '@/lib/format';
import { usePassport } from './AppShell';

const INSTRUCTIONS_MD = `## Memory Passport
- At the start of each task, call \`get_context\` (memory-passport MCP) and follow the returned instructions.
- Before asking me to repeat preferences or project details, call \`search_memories\`.
- Use \`remember\` only for durable facts, preferences and project decisions I'd want any AI to know. Never store
  secrets or whole conversations. Pick the most specific category.
- If access is denied, tell me; you may call \`request_memory_access\`. Never work around a denial.
- For consequential actions (email, bookings), prepare the content and call \`request_action\`; if pending, tell me
  to approve it in the dashboard and check \`get_approval_status\`.
- If I ask to change what an AI may do, use \`request_permission_change\`.
- For multi-step work, keep the shared task updated with \`update_task\` so another AI can continue.`;

function useConnectorInfo() {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    call('connector.info').then(setInfo).catch(setError);
  }, []);
  const origin = window.location.origin;
  const appUrl = info?.gateway_url ? info.gateway_url.replace(/\/functions\/agentApi\/?$/, '') : origin;
  const connectorUrl = info?.connector_url || `${origin}/connector/memory-passport-mcp.mjs`;
  return { info, error, appUrl, connectorUrl };
}

export function setupSnippets({ client, token, appUrl, connectorUrl, home }) {
  const abs = `${home.replace(/\/$/, '')}/.memory-passport/memory-passport-mcp.mjs`;
  const download = `mkdir -p ~/.memory-passport && curl -fsSL ${connectorUrl} -o ~/.memory-passport/memory-passport-mcp.mjs`;
  const json = (extra = {}) => JSON.stringify({
    mcpServers: {
      'memory-passport': {
        ...extra,
        command: 'node',
        args: [abs],
        env: { MEMORY_PASSPORT_TOKEN: token, MEMORY_PASSPORT_URL: appUrl },
      },
    },
  }, null, 2);
  const out = [{ title: '1 · Download the connector (Node 18+)', code: download }];
  switch (client) {
    case 'claude-code':
      out.push({
        title: '2 · Add to Claude Code',
        code: `claude mcp add memory-passport --scope user \\\n  -e MEMORY_PASSPORT_TOKEN=${token} \\\n  -e MEMORY_PASSPORT_URL=${appUrl} \\\n  -- node ~/.memory-passport/memory-passport-mcp.mjs`,
        note: 'Check with `claude mcp list`.',
      });
      break;
    case 'claude-desktop':
      out.push({
        title: '2 · ~/Library/Application Support/Claude/claude_desktop_config.json',
        code: json(),
        note: 'Windows: %APPDATA%\\Claude\\claude_desktop_config.json. Merge into existing "mcpServers", then restart Claude Desktop.',
      });
      break;
    case 'cursor':
      out.push({ title: '2 · ~/.cursor/mcp.json (or .cursor/mcp.json in a project)', code: json(), note: 'Merge into existing "mcpServers" if the file already exists.' });
      break;
    case 'codex':
      out.push({
        title: '2 · Add to Codex',
        code: `codex mcp add memory-passport --env MEMORY_PASSPORT_TOKEN=${token} --env MEMORY_PASSPORT_URL=${appUrl} -- node ${abs}`,
      });
      out.push({
        title: 'or · ~/.codex/config.toml',
        code: `[mcp_servers.memory-passport]\ncommand = "node"\nargs = ["${abs}"]\nenv = { MEMORY_PASSPORT_TOKEN = "${token}", MEMORY_PASSPORT_URL = "${appUrl}" }`,
      });
      break;
    case 'omp':
      out.push({ title: '2 · ~/.omp/agent/mcp.json (or .omp/mcp.json in a project)', code: json({ type: 'stdio' }) });
      break;
    case 'test-client':
      out.push({
        title: '2 · Run the test client (from the repo’s connector/ folder)',
        code: `export MP_TEST_TOKEN=${token} MEMORY_PASSPORT_URL=${appUrl}\nnode dist/test-client.mjs get_my_permissions\nnode dist/test-client.mjs get_context '{"query":"current projects"}'`,
        note: 'Development/demo client — not a commercial AI app.',
      });
      break;
    default:
      out.push({ title: '2 · Generic MCP config (stdio)', code: json() });
  }
  return out;
}

const TEST_HINT = {
  'claude-code': 'Start Claude Code and ask: “What does my Memory Passport know about my preferences?”',
  'claude-desktop': 'Restart Claude Desktop, then ask: “Check my Memory Passport permissions.”',
  cursor: 'Open Cursor’s agent chat and ask: “Use memory-passport to get my context.”',
  codex: 'Run codex and ask: “Call get_context from memory-passport.”',
  omp: 'Start omp and ask: “What does my Memory Passport say about me?”',
  'test-client': 'Run one of the test-client commands above.',
};

/** Poll agents.list until the agent has verified_at. */
export function useVerification(agentId, active) {
  const { setAgents } = usePassport();
  const [agent, setAgent] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!agentId || !active) return undefined;
    let stop = false;
    const tick = async () => {
      try {
        const all = list(await call('agents.list'), 'agents');
        if (stop) return;
        setAgents(all);
        const a = all.find((x) => x.id === agentId);
        setAgent(a || null);
        setError(null);
        if (a?.verified_at) stop = true;
      } catch (e) { setError(e); }
    };
    tick();
    const t = setInterval(() => { if (!stop) tick(); }, 2500);
    return () => { stop = true; clearInterval(t); };
  }, [agentId, active, setAgents]);
  return { agent, error };
}

export function VerificationStatus({ agentId, clientType, name }) {
  const { agent, error } = useVerification(agentId, true);
  const label = name || CLIENT[clientType]?.label || 'your app';
  if (agent?.verified_at) {
    return (
      <div className="flex items-center gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-[13px] text-emerald-800">
        <CheckCircle2 className="h-4 w-4" />
        <span><span className="font-medium">Connected ✓</span> first request at {fmtTime(agent.verified_at)}{agent.last_tool && <> · <span className="font-mono">{agent.last_tool}</span></>}</span>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 text-[13px]">
      <div className="flex items-center gap-2.5 text-zinc-700">
        <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
        <span>Waiting for first request from <span className="font-medium">{label}</span>…</span>
      </div>
      {TEST_HINT[clientType] && <p className="mt-1.5 pl-[26px] text-[12.5px] text-zinc-500">{TEST_HINT[clientType]}</p>}
      {error && <p className="mt-1.5 pl-[26px] text-[12px] text-rose-600">Status check failed: {error.message}</p>}
    </div>
  );
}

export default function ConnectFlow({ initialClient, onDone, inline }) {
  const toast = useToast();
  const { agents, setAgents } = usePassport();
  const [client, setClient] = useState(initialClient || null);
  const [name, setName] = useState('');
  const [preset, setPreset] = useState(CLIENT[initialClient]?.defaultPreset || 'coding');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState(null);
  const [created, setCreated] = useState(null);
  const [home, setHome] = useState('/Users/you');
  const conn = useConnectorInfo();

  useEffect(() => {
    if (!client) return;
    setPreset(CLIENT[client]?.defaultPreset || 'coding');
    const base = CLIENT[client]?.label || 'App';
    const n = agents.filter((a) => a.name?.startsWith(base)).length;
    setName(n ? `${base} ${n + 1}` : base);
  }, [client]); // eslint-disable-line react-hooks/exhaustive-deps

  const snippets = useMemo(() => (created ? setupSnippets({
    client: created.agent.client_type, token: created.token, appUrl: conn.appUrl, connectorUrl: conn.connectorUrl, home,
  }) : []), [created, conn.appUrl, conn.connectorUrl, home]);

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const d = await call('agents.create', { name: name.trim(), client_type: client, preset });
      if (!d?.token || !d?.agent) throw new Error('Backend did not return a token');
      setCreated(d);
      setAgents((prev) => [d.agent, ...prev.filter((a) => a.id !== d.agent.id)]);
      toast.success(`${d.agent.name} created — copy the token now`);
    } catch (e) {
      setError(e);
    } finally {
      setCreating(false);
    }
  };

  if (created) {
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
          <div className="flex items-center gap-2 text-[13px] font-medium text-amber-900"><KeyRound className="h-4 w-4" /> Connection token for {created.agent.name}</div>
          <p className="mt-0.5 text-[12.5px] text-amber-800">Shown once. It’s stored only as a hash — if you lose it, revoke this app and create a new one.</p>
          <div className="mt-2.5 flex items-center gap-2">
            <code className="flex-1 truncate rounded-md border border-amber-200 bg-white px-3 py-1.5 font-mono text-[12.5px] text-zinc-900">{created.token}</code>
            <CopyButton text={created.token} size="sm" label="Copy token" />
          </div>
        </div>

        {conn.error && <p className="text-[12px] text-amber-700"><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />Couldn’t load connector info ({conn.error.message}); using this site’s URL.</p>}

        {created.agent.client_type !== 'claude-code' && created.agent.client_type !== 'test-client' && (
          <Field label="Your home folder" hint="JSON/TOML configs don’t expand ~ — run `echo $HOME` to find yours.">
            <input className="input font-mono" value={home} onChange={(e) => setHome(e.target.value)} />
          </Field>
        )}

        {snippets.map((s) => (
          <div key={s.title}>
            <CodeBlock title={s.title} code={s.code} />
            {s.note && <p className="mt-1 text-[12px] text-zinc-500">{s.note}</p>}
          </div>
        ))}

        <details className="rounded-lg border border-zinc-200 px-4 py-2.5">
          <summary className="cursor-pointer text-[13px] font-medium text-zinc-800">Recommended: add to CLAUDE.md / AGENTS.md</summary>
          <p className="mt-1 text-[12.5px] text-zinc-500">The connector already sends these as MCP server instructions; adding them to your project instructions makes behavior more reliable.</p>
          <CodeBlock className="mt-2" title="instructions.md" code={INSTRUCTIONS_MD} />
        </details>

        <div>
          <p className="label">3 · Test the connection</p>
          <VerificationStatus agentId={created.agent.id} clientType={created.agent.client_type} name={created.agent.name} />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="primary" onClick={() => onDone?.(created.agent)}>Done</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="label">Choose the AI app</p>
        <div className={cx('grid gap-2', inline ? 'grid-cols-3' : 'grid-cols-3')}>
          {CLIENTS.map((c) => (
            <button
              key={c.id}
              onClick={() => setClient(c.id)}
              className={cx(
                'flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
                client === c.id ? 'border-indigo-500 bg-indigo-50/60 ring-1 ring-indigo-500' : 'border-zinc-200 hover:border-zinc-300 hover:bg-zinc-50',
              )}
            >
              <AppAvatar clientType={c.id} size="sm" />
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium text-zinc-900">{c.label}</span>
                {c.id === 'test-client' && <span className="block text-[11px] text-zinc-500">Dev / demo only</span>}
              </span>
            </button>
          ))}
        </div>
      </div>

      {client && (
        <>
          <Field label="Name" hint="Shown in approvals and activity.">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </Field>
          <div>
            <p className="label">Starting permissions</p>
            <div className="grid grid-cols-2 gap-2">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => setPreset(p.id)}
                  className={cx('rounded-lg border px-3 py-2.5 text-left transition-colors', preset === p.id ? 'border-indigo-500 bg-indigo-50/60 ring-1 ring-indigo-500' : 'border-zinc-200 hover:border-zinc-300')}
                >
                  <span className="flex items-center gap-2 text-[13px] font-medium text-zinc-900">
                    {p.label}
                    {p.id === CLIENT[client]?.defaultPreset && <Badge tone="outline">Recommended</Badge>}
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-zinc-500">{p.desc}</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-[12px] text-zinc-500">Health and financial are never granted by a preset. You can fine-tune everything in Permissions.</p>
          </div>
          <ErrorState error={error} />
          <div className="flex justify-end">
            <Button variant="primary" onClick={create} loading={creating} disabled={!name.trim()}>Create connection token</Button>
          </div>
        </>
      )}
    </div>
  );
}
