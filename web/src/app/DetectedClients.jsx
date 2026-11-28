import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Laptop, RefreshCw, Unplug, Wand2 } from 'lucide-react';
import { call } from '@/api/passport';
import { AppAvatar, Badge, Button, Card, ErrorState, Modal } from '@/components/ui';
import { useToast } from '@/components/toast';
import { CLIENT } from '@/lib/constants';
import { PRODUCTION_URL, invoke } from '@/lib/desktop';
import { usePassport } from './AppShell';
import { VerificationStatus } from './ConnectFlow';

const MAP_KEY = 'mp.desktop_agents';
const readMap = () => { try { return JSON.parse(localStorage.getItem(MAP_KEY) || '{}'); } catch { return {}; } };
const writeMap = (m) => localStorage.setItem(MAP_KEY, JSON.stringify(m));
const errMsg = (e) => (typeof e === 'string' ? e : e?.message || 'Unknown error');

/** Desktop only: detect MCP clients on this Mac and configure them with explicit consent. */
export default function DetectedClients() {
  const toast = useToast();
  const { agents, refreshAgents } = usePassport();
  const [clients, setClients] = useState(null);
  const [error, setError] = useState(null);
  const [consent, setConsent] = useState(null);
  const [working, setWorking] = useState(null);
  const [connected, setConnected] = useState(null); // { client, agent, result }
  const [confirmDisconnect, setConfirmDisconnect] = useState(null);

  const detect = useCallback(async () => {
    setError(null);
    try {
      const r = await invoke('detect_clients');
      setClients(Array.isArray(r) ? r : []);
    } catch (e) { setError({ message: errMsg(e), code: 'desktop' }); setClients([]); }
  }, []);
  useEffect(() => { detect(); }, [detect]);

  const connect = async (c) => {
    setConsent(null);
    setWorking(c.client_type);
    let created = null;
    try {
      const label = CLIENT[c.client_type]?.label || c.name;
      created = await call('agents.create', { name: label, client_type: c.client_type, preset: CLIENT[c.client_type]?.defaultPreset || 'coding' });
      if (!created?.token) throw new Error('Backend did not return a token');
      const result = await invoke('configure_client', { clientType: c.client_type, token: created.token, baseUrl: PRODUCTION_URL });
      writeMap({ ...readMap(), [c.client_type]: created.agent.id });
      setConnected({ client: c, agent: created.agent, result });
      toast.success(`${label} configured`);
      await Promise.all([refreshAgents(), detect()]);
    } catch (e) {
      if (created?.agent?.id) {
        await call('agents.revoke', { id: created.agent.id }).catch(() => {});
        refreshAgents().catch(() => {});
      }
      toast.error(`Couldn’t configure ${c.name}: ${errMsg(e)}${created ? ' (the unused token was revoked)' : ''}`);
    } finally {
      setWorking(null);
    }
  };

  const disconnect = async (c) => {
    setConfirmDisconnect(null);
    setWorking(c.client_type);
    try {
      await invoke('unconfigure_client', { clientType: c.client_type });
      const map = readMap();
      let agentId = map[c.client_type];
      if (!agentId) {
        const candidates = agents.filter((a) => a.client_type === c.client_type && a.status !== 'revoked');
        if (candidates.length === 1) agentId = candidates[0].id;
      }
      if (agentId) {
        await call('agents.revoke', { id: agentId });
        delete map[c.client_type];
        writeMap(map);
        toast.success(`${c.name} disconnected and its token revoked`);
      } else {
        toast.info(`${c.name} config removed. Revoke its connection in the list below if it’s still active.`);
      }
      await Promise.all([refreshAgents(), detect()]);
    } catch (e) {
      toast.error(`Couldn’t disconnect ${c.name}: ${errMsg(e)}`);
    } finally {
      setWorking(null);
    }
  };

  return (
    <section className="mb-8">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[13px] font-semibold text-zinc-900"><Laptop className="h-4 w-4 text-zinc-500" />Detected on this Mac</h2>
        <Button size="xs" variant="ghost" icon={RefreshCw} onClick={detect}>Rescan</Button>
      </div>
      <ErrorState error={error} title="Couldn’t scan for AI apps" className="mb-3" />
      <Card>
        {clients === null ? <p className="px-5 py-4 text-[13px] text-zinc-500">Scanning…</p> : clients.length === 0 ? (
          <p className="px-5 py-4 text-[13px] text-zinc-500">No supported MCP clients found. You can still set one up manually below.</p>
        ) : clients.map((c) => (
          <div key={c.client_type} className="flex items-center gap-3 border-b border-zinc-100 px-5 py-3 last:border-0">
            <AppAvatar clientType={c.client_type} name={c.name} />
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-medium text-zinc-900">{c.name}</p>
              <p className="truncate font-mono text-[11.5px] text-zinc-500">{c.config_path || '—'}</p>
            </div>
            {!c.installed ? <Badge tone="zinc">Not installed</Badge> : c.configured ? (
              <>
                <Badge tone="green" dot="bg-emerald-500">Configured</Badge>
                <Button size="sm" variant="danger-ghost" icon={Unplug} loading={working === c.client_type} onClick={() => setConfirmDisconnect(c)}>Disconnect</Button>
              </>
            ) : (
              <Button size="sm" variant="primary" icon={Wand2} loading={working === c.client_type} disabled={!!working} onClick={() => setConsent(c)}>Connect automatically</Button>
            )}
          </div>
        ))}
      </Card>

      {connected && (
        <div className="mt-3 space-y-2">
          <div className="flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-[13px] text-emerald-800">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">{connected.client.name} configured</p>
              <p className="text-[12.5px]">
                {connected.result?.config_path || connected.client.config_path ? <>Updated <span className="font-mono">{connected.result?.config_path || connected.client.config_path}</span>. </> : null}
                {connected.result?.backup_path && <>Backup: <span className="font-mono">{connected.result.backup_path}</span>. </>}
                {connected.result?.message}
                {' '}Restart {connected.client.name} if it was running.
              </p>
            </div>
          </div>
          <VerificationStatus agentId={connected.agent.id} clientType={connected.agent.client_type} name={connected.agent.name} />
          <div className="flex justify-end"><Button size="xs" variant="ghost" onClick={() => setConnected(null)}>Dismiss</Button></div>
        </div>
      )}

      <Modal
        open={!!consent}
        onClose={() => setConsent(null)}
        title={`Connect ${consent?.name} automatically?`}
        description="Memory Passport will make exactly these changes on this Mac:"
        footer={<><Button onClick={() => setConsent(null)}>Cancel</Button><Button variant="primary" onClick={() => connect(consent)}>Allow and connect</Button></>}
      >
        <ul className="space-y-2 text-[13px] text-zinc-700">
          <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" /><span>Creates a new connection for {consent?.name} with the recommended starting permissions.</span></li>
          <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" /><span>Adds a <span className="font-mono">memory-passport</span> entry to <span className="break-all font-mono text-[12px]">{consent?.config_path}</span>; your other MCP servers and settings are preserved.</span></li>
          <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" /><span>A backup of that file is saved first.</span></li>
          <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" /><span>The token is stored in macOS Keychain, not in the config file.</span></li>
        </ul>
        <p className="mt-3 text-[12px] text-zinc-500">You can disconnect at any time — that removes the entry and revokes the token.</p>
      </Modal>

      <Modal
        open={!!confirmDisconnect}
        onClose={() => setConfirmDisconnect(null)}
        title={`Disconnect ${confirmDisconnect?.name}?`}
        footer={<><Button onClick={() => setConfirmDisconnect(null)}>Cancel</Button><Button variant="danger" onClick={() => disconnect(confirmDisconnect)}>Disconnect</Button></>}
      >
        <p className="text-[13.5px] text-zinc-600">Removes the memory-passport entry from its config and revokes its token. Memories it saved stay in your passport.</p>
      </Modal>
    </section>
  );
}
