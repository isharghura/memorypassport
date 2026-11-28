import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Ban, Plug, Plus, Trash2, Zap } from 'lucide-react';
import { call } from '@/api/passport';
import { AppAvatar, Badge, Button, Card, EmptyState, Modal, PageHeader } from '@/components/ui';
import { useToast } from '@/components/toast';
import { CLIENTS, categoryLabel, clientLabel } from '@/lib/constants';
import { fmtDateTime, timeAgo } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { usePassport } from './AppShell';
import ConnectFlow, { VerificationStatus } from './ConnectFlow';
import { AgentStatusBadge } from './common';
import DetectedClients from './DetectedClients';
import { isDesktop } from '@/lib/desktop';

function AgentCard({ agent, onRevoke, onDelete, busy }) {
  const [testing, setTesting] = useState(false);
  const revoked = agent.status === 'revoked';
  const reads = agent.read_categories || [];
  const writes = agent.write_categories || [];
  return (
    <Card className="p-5">
      <div className="flex items-start gap-3">
        <AppAvatar clientType={agent.client_type} name={agent.name} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-[14px] font-semibold text-zinc-900">{agent.name}</h3>
            <AgentStatusBadge agent={agent} />
          </div>
          <p className="mt-0.5 text-[12.5px] text-zinc-500">
            {clientLabel(agent.client_type)}
            {agent.token_prefix && <> · <span className="font-mono">{agent.token_prefix}…</span></>}
          </p>
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-3 text-[12.5px]">
        <div><dt className="text-zinc-500">Last seen</dt><dd className="mt-0.5 font-medium text-zinc-800" title={agent.last_seen_at}>{timeAgo(agent.last_seen_at)}</dd></div>
        <div><dt className="text-zinc-500">Last tool</dt><dd className="mt-0.5 truncate font-mono text-[12px] text-zinc-800">{agent.last_tool || '—'}</dd></div>
        <div><dt className="text-zinc-500">First request</dt><dd className="mt-0.5 font-medium text-zinc-800">{agent.verified_at ? fmtDateTime(agent.verified_at) : '—'}</dd></div>
      </dl>
      <div className="mt-3 flex flex-wrap gap-1">
        {reads.length === 0 && writes.length === 0 && <span className="text-[12px] text-zinc-400">No memory access</span>}
        {reads.map((c) => <Badge key={`r${c}`} tone="outline">{categoryLabel(c)} · {writes.includes(c) ? 'R/W' : 'R'}</Badge>)}
        {writes.filter((c) => !reads.includes(c)).map((c) => <Badge key={`w${c}`} tone="outline">{categoryLabel(c)} · W</Badge>)}
        {agent.can_request_actions && <Badge tone="indigo"><Zap className="h-3 w-3" />Actions</Badge>}
      </div>
      {testing && !revoked && <div className="mt-4"><VerificationStatus agentId={agent.id} clientType={agent.client_type} name={agent.name} /></div>}
      <div className="mt-4 flex items-center justify-end gap-2 border-t border-zinc-100 pt-3">
        {!revoked && !agent.verified_at && !testing && <Button size="sm" onClick={() => setTesting(true)}>Test connection</Button>}
        {!revoked && <Button size="sm" variant="danger-ghost" icon={Ban} loading={busy === `revoke-${agent.id}`} onClick={() => onRevoke(agent)}>Revoke</Button>}
        <Button size="sm" variant="ghost" icon={Trash2} loading={busy === `delete-${agent.id}`} onClick={() => onDelete(agent)}>Delete</Button>
      </div>
    </Card>
  );
}

export default function ConnectedApps() {
  const toast = useToast();
  const { agents, refreshAgents } = usePassport();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(params.get('add') ? (params.get('client') || '') : null);
  const [confirm, setConfirm] = useState(null);
  const [busy, run] = useAction(toast);

  useEffect(() => { refreshAgents().catch((e) => toast.error(e)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const closeAdd = () => {
    setAdding(null);
    if (params.get('add')) setParams({}, { replace: true });
  };

  const doConfirm = async () => {
    const { type, agent } = confirm;
    setConfirm(null);
    await run(`${type}-${agent.id}`, async () => {
      await call(type === 'revoke' ? 'agents.revoke' : 'agents.delete', { id: agent.id });
      await refreshAgents();
    }, type === 'revoke' ? `${agent.name} revoked — its token no longer works` : `${agent.name} deleted`);
  };

  const active = agents.filter((a) => a.status !== 'revoked');
  const revoked = agents.filter((a) => a.status === 'revoked');

  return (
    <div>
      <PageHeader
        title="Connected Apps"
        description="Each app gets its own token, so you can see and revoke it independently. Apps connect through a small local MCP connector."
        actions={<Button variant="primary" icon={Plus} onClick={() => setAdding('')}>Connect an app</Button>}
      />

      {isDesktop && <DetectedClients />}

      <section>
        <h2 className="mb-3 text-[13px] font-semibold text-zinc-900">Supported clients</h2>
        <div className="grid grid-cols-6 gap-2">
          {CLIENTS.map((c) => (
            <button key={c.id} onClick={() => setAdding(c.id)} className="group rounded-xl border border-zinc-200 bg-white p-3 text-left shadow-card transition-colors hover:border-indigo-300">
              <AppAvatar clientType={c.id} />
              <p className="mt-2.5 text-[13px] font-medium text-zinc-900">{c.label}</p>
              <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-zinc-500">{c.blurb}</p>
              <p className="mt-2 text-[11.5px] font-medium text-indigo-600 opacity-0 transition-opacity group-hover:opacity-100">Set up →</p>
            </button>
          ))}
        </div>
        <p className="mt-2 text-[12px] text-zinc-500">ChatGPT, Claude.ai and Gemini web apps aren’t supported yet — they need remote MCP, which we haven’t built.</p>
      </section>

      <section className="mt-8">
        <h2 className="mb-3 text-[13px] font-semibold text-zinc-900">Your connections <span className="font-normal text-zinc-400">· {active.length} active</span></h2>
        {agents.length === 0 ? (
          <Card><EmptyState icon={Plug} title="No apps connected yet" description="Pick a client above to create a token and get exact setup steps." action={<Button variant="primary" onClick={() => setAdding('')}>Connect your first app</Button>} /></Card>
        ) : (
          <div className="grid grid-cols-2 gap-4">
            {[...active, ...revoked].map((a) => (
              <AgentCard key={a.id} agent={a} busy={busy} onRevoke={(agent) => setConfirm({ type: 'revoke', agent })} onDelete={(agent) => setConfirm({ type: 'delete', agent })} />
            ))}
          </div>
        )}
      </section>

      <Modal open={adding !== null} onClose={closeAdd} title="Connect an AI app" description="Creates a per-app token and shows exact setup steps." width="max-w-2xl">
        {adding !== null && <ConnectFlow initialClient={adding || null} onDone={closeAdd} />}
      </Modal>

      <Modal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.type === 'revoke' ? `Revoke ${confirm?.agent.name}?` : `Delete ${confirm?.agent.name}?`}
        footer={<>
          <Button onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant="danger" onClick={doConfirm}>{confirm?.type === 'revoke' ? 'Revoke access' : 'Delete'}</Button>
        </>}
      >
        <p className="text-[13.5px] text-zinc-600">
          {confirm?.type === 'revoke'
            ? 'Its token stops working on the next request. Memories it saved stay in your passport. Anything the app already copied into its own history is outside our control.'
            : 'Removes this connection and its token. Memories it saved stay in your passport.'}
        </p>
      </Modal>
    </div>
  );
}
