import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, Info, Lock, LockOpen, ShieldCheck, Timer, X } from 'lucide-react';
import { call, list } from '@/api/passport';
import { AppAvatar, Badge, Button, Card, CardHeader, EmptyState, ErrorState, PageHeader, Segmented, SkeletonRows, Switch, cx } from '@/components/ui';
import { useToast } from '@/components/toast';
import { ACTIONS, CATEGORIES, CATEGORY, PLANNED_ACTIONS, POLICY_STYLES, strictest } from '@/lib/constants';
import { countdown } from '@/lib/format';
import { useAction, useNow, useOp } from '@/lib/hooks';
import { usePassport } from './AppShell';

function cellState(agent, cat) {
  const r = (agent.read_categories || []).includes(cat);
  const w = (agent.write_categories || []).includes(cat);
  if (r && w) return 'rw';
  if (r) return 'r';
  if (w) return 'w';
  return 'none';
}
const NEXT = { none: 'r', r: 'rw', rw: 'none', w: 'none' };

function AccessCell({ state, locked, busy, onClick }) {
  const style = {
    none: 'border-zinc-200 bg-white text-zinc-300 hover:border-zinc-300 hover:text-zinc-500',
    r: 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:border-indigo-300',
    rw: 'border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-700',
    w: 'border-amber-300 bg-amber-50 text-amber-800',
  }[state];
  const label = { none: '—', r: 'Read', rw: 'Read + Write', w: 'Write' }[state];
  return (
    <button
      onClick={onClick}
      disabled={busy || locked}
      title={locked ? 'Category locked — no app can access' : 'Click to cycle: none → read → read + write'}
      className={cx('h-8 w-full rounded-md border text-[11.5px] font-medium transition-colors disabled:cursor-not-allowed', locked ? 'border-dashed border-rose-200 bg-rose-50/50 text-rose-300' : style, busy && 'opacity-60')}
    >
      {locked ? <Lock className="mx-auto h-3.5 w-3.5" /> : label}
    </button>
  );
}

function PolicyControl({ value, inherited, onChange, busy }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <Segmented
        size="xs"
        value={value}
        disabled={busy}
        onChange={onChange}
        options={['ALLOW', 'ASK', 'DENY'].map((p) => ({ value: p, label: p === 'ALLOW' ? 'Allow' : p === 'ASK' ? 'Ask' : 'Deny', activeClass: POLICY_STYLES[p] }))}
      />
      {inherited && <span className="text-[11px] text-zinc-400">{inherited}</span>}
    </div>
  );
}

export default function Permissions() {
  const toast = useToast();
  const now = useNow(1000);
  const { agents, setAgents, settings, updateSettings, revs } = usePassport();
  const grants = useOp('grants.list', {}, { watch: revs?.Grant });
  const policies = useOp('policies.list', {}, { watch: revs?.ActionPolicy });
  const [busy, run] = useAction(toast);
  const live = agents.filter((a) => a.status !== 'revoked');
  const locked = settings?.locked_categories || [];
  const activeGrants = list(grants.data, 'grants').filter((g) => g.status !== 'revoked' && (!g.expires_at || new Date(g.expires_at).getTime() > now));
  const pols = list(policies.data, 'policies');
  const policyOf = (agentId, action) => pols.find((p) => p.agent_id === agentId && p.action_type === action)?.policy;

  const setCell = (agent, cat) => {
    const next = NEXT[cellState(agent, cat)];
    const read = new Set(agent.read_categories || []);
    const write = new Set(agent.write_categories || []);
    read.delete(cat); write.delete(cat);
    if (next === 'r' || next === 'rw') read.add(cat);
    if (next === 'rw') write.add(cat);
    return run(`c-${agent.id}-${cat}`, async () => {
      const d = await call('agents.update', { id: agent.id, read_categories: [...read], write_categories: [...write] });
      const updated = d?.agent || d || { ...agent, read_categories: [...read], write_categories: [...write] };
      setAgents((xs) => xs.map((x) => (x.id === agent.id ? { ...x, ...updated } : x)));
    });
  };

  const setActions = (agent, v) => run(`a-${agent.id}`, async () => {
    const d = await call('agents.update', { id: agent.id, can_request_actions: v });
    setAgents((xs) => xs.map((x) => (x.id === agent.id ? { ...x, ...(d?.agent || d || {}), can_request_actions: v } : x)));
  }, v ? `${agent.name} may now request actions` : `${agent.name} can no longer request actions`);

  const toggleLock = (cat) => {
    const isLocked = locked.includes(cat);
    const next = isLocked ? locked.filter((c) => c !== cat) : [...locked, cat];
    return run(`l-${cat}`, () => updateSettings({ locked_categories: next }), isLocked ? `${CATEGORY[cat].label} unlocked` : `${CATEGORY[cat].label} locked — no app can access it`);
  };

  const setPolicy = (agentId, action, policy) => run(`p-${agentId}-${action}`, async () => {
    await call('policies.set', { agent_id: agentId, action_type: action, policy });
    await policies.reload();
  }, 'Policy updated');

  const revokeGrant = (g) => run(`g-${g.id}`, async () => { await call('grants.revoke', { id: g.id }); await grants.reload(); }, 'Temporary access revoked');
  const agentName = (id) => agents.find((a) => a.id === id)?.name || 'Unknown app';

  return (
    <div>
      <PageHeader
        title="Permissions"
        description="What each connected app can read, write and do. Enforced on our server for every request."
        actions={<Badge tone="green" className="py-1"><ShieldCheck className="h-3 w-3" />Enforced</Badge>}
      />

      <Card>
        <CardHeader
          title="Memory access"
          description="Click a cell to cycle none → read → read + write. Lock a column to block every app."
        />
        {live.length === 0 ? (
          <EmptyState title="No connected apps" description="Connect an app to manage what it can access." action={<Link to="/app/apps?add=1"><Button variant="primary">Connect an app</Button></Link>} className="border-t border-zinc-100" />
        ) : (
          <div className="overflow-x-auto border-t border-zinc-100 scrollbar-thin">
            <table className="w-full min-w-[920px] border-separate border-spacing-0 text-[12.5px]">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 w-[190px] bg-white px-4 py-2.5 text-left font-medium text-zinc-500">App</th>
                  {CATEGORIES.map((c) => {
                    const isLocked = locked.includes(c.id);
                    return (
                      <th key={c.id} className="px-1 py-2 text-center font-medium">
                        <div className="flex flex-col items-center gap-1">
                          <span className={cx('flex items-center gap-1', c.sensitive ? 'text-zinc-700' : 'text-zinc-600')}>
                            <span className={cx('h-1.5 w-1.5 rounded-full', c.dot)} />{c.label}
                          </span>
                          <button
                            onClick={() => toggleLock(c.id)}
                            disabled={busy === `l-${c.id}`}
                            className={cx('flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium', isLocked ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' : 'text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600')}
                            title={isLocked ? 'Locked: no app can access. Click to unlock.' : 'Lock: no app can access'}
                          >
                            {isLocked ? <Lock className="h-3 w-3" /> : <LockOpen className="h-3 w-3" />}
                            {isLocked ? 'Locked' : 'Lock'}
                          </button>
                        </div>
                      </th>
                    );
                  })}
                  <th className="px-3 py-2 text-center font-medium text-zinc-500">Actions</th>
                </tr>
              </thead>
              <tbody>
                {live.map((a) => (
                  <tr key={a.id}>
                    <td className="sticky left-0 z-10 border-t border-zinc-100 bg-white px-4 py-2">
                      <div className="flex items-center gap-2">
                        <AppAvatar clientType={a.client_type} name={a.name} size="sm" />
                        <span className="truncate font-medium text-zinc-900">{a.name}</span>
                      </div>
                    </td>
                    {CATEGORIES.map((c) => (
                      <td key={c.id} className="border-t border-zinc-100 px-1 py-2">
                        <AccessCell state={cellState(a, c.id)} locked={locked.includes(c.id)} busy={busy === `c-${a.id}-${c.id}`} onClick={() => setCell(a, c.id)} />
                      </td>
                    ))}
                    <td className="border-t border-zinc-100 px-3 py-2 text-center">
                      <div className="flex justify-center"><Switch checked={!!a.can_request_actions} onChange={(v) => setActions(a, v)} disabled={busy === `a-${a.id}`} label={`${a.name} may request actions`} /></div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-4 border-t border-zinc-100 px-5 py-2.5 text-[11.5px] text-zinc-500">
          <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-indigo-200 bg-indigo-50" /> Read</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-indigo-600" /> Read + Write</span>
          <span className="flex items-center gap-1.5"><Lock className="h-3 w-3 text-rose-400" /> Locked: no app can access</span>
          <span>Health and financial are never granted by presets.</span>
        </div>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Temporary access" description="Time-limited grants you approved from an app’s request. They expire automatically." />
        <div className="border-t border-zinc-100">
          <ErrorState error={grants.error} onRetry={grants.reload} className="m-4" />
          {grants.loading && !grants.data ? <SkeletonRows rows={2} className="p-4" /> : activeGrants.length === 0 ? (
            <p className="px-5 py-4 text-[13px] text-zinc-500">No active temporary grants.</p>
          ) : activeGrants.map((g) => (
            <div key={g.id} className="flex items-center gap-3 border-b border-zinc-100 px-5 py-3 last:border-0">
              <Timer className="h-4 w-4 text-indigo-500" />
              <p className="flex-1 text-[13px]">
                <span className="font-medium">{agentName(g.agent_id)}</span> can <span className="font-medium">{g.access}</span> <span className="font-medium">{CATEGORY[g.category]?.label || g.category}</span>
              </p>
              <span className="flex items-center gap-1 font-mono text-[12px] text-zinc-600"><Clock className="h-3.5 w-3.5" />{g.expires_at ? (countdown(g.expires_at, now) || 'expired') : 'no expiry'}</span>
              <Button size="xs" variant="danger-ghost" icon={X} onClick={() => revokeGrant(g)} loading={busy === `g-${g.id}`}>Revoke</Button>
            </div>
          ))}
        </div>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Action policies" description="Allow runs immediately, Ask requires your approval, Deny blocks the action." />
        <div className="mx-5 mb-3 flex items-center gap-2 rounded-md bg-zinc-50 px-3 py-2 text-[12.5px] text-zinc-600">
          <Info className="h-3.5 w-3.5 text-zinc-400" />
          Strictest rule wins: an agent rule can’t loosen a global rule. An app also needs “Actions” enabled above to request anything.
        </div>
        <ErrorState error={policies.error} onRetry={policies.reload} className="mx-5 mb-3" />
        <div className="overflow-x-auto border-t border-zinc-100 scrollbar-thin">
          <table className="w-full border-separate border-spacing-0 text-[12.5px]">
            <thead>
              <tr>
                <th className="w-[230px] px-5 py-2.5 text-left font-medium text-zinc-500">Action</th>
                <th className="px-3 py-2.5 text-left font-medium text-zinc-900">Global</th>
                {live.map((a) => <th key={a.id} className="whitespace-nowrap px-3 py-2.5 text-left font-medium text-zinc-500">{a.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {ACTIONS.map((act) => {
                const global = policyOf('*', act.id) || 'ASK';
                return (
                  <tr key={act.id}>
                    <td className="border-t border-zinc-100 px-5 py-3 align-top">
                      <p className="flex items-center gap-1.5 font-medium text-zinc-900">{act.label}{act.sandbox && <Badge tone="amber">Sandbox</Badge>}</p>
                      <p className="mt-0.5 text-[11.5px] leading-snug text-zinc-500">{act.desc}</p>
                    </td>
                    <td className="border-t border-zinc-100 px-3 py-3 align-top">
                      <PolicyControl value={global} onChange={(p) => setPolicy('*', act.id, p)} busy={busy === `p-*-${act.id}`} />
                    </td>
                    {live.map((a) => {
                      const own = policyOf(a.id, act.id);
                      const eff = strictest(global, own);
                      const inherited = !own ? `Inherits global · effective ${eff}` : eff !== own ? `Global is stricter · effective ${eff}` : `Effective ${eff}`;
                      return (
                        <td key={a.id} className="border-t border-zinc-100 px-3 py-3 align-top">
                          <PolicyControl value={own} inherited={a.can_request_actions ? inherited : 'Actions disabled for this app'} onChange={(p) => setPolicy(a.id, act.id, p)} busy={busy === `p-${a.id}-${act.id}`} />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {PLANNED_ACTIONS.map((p) => (
                <tr key={p.label} className="opacity-50">
                  <td className="border-t border-zinc-100 px-5 py-3">
                    <p className="flex items-center gap-1.5 font-medium text-zinc-700">{p.label}<Badge tone="outline">Coming soon</Badge></p>
                    <p className="mt-0.5 text-[11.5px] text-zinc-500">{p.desc}</p>
                  </td>
                  <td colSpan={live.length + 1} className="border-t border-zinc-100 px-3 py-3 text-[12px] text-zinc-400">Planned — not available yet</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
