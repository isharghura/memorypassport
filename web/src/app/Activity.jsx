import { useMemo, useState } from 'react';
import { Activity as ActivityIcon } from 'lucide-react';
import { list } from '@/api/passport';
import { Card, EmptyState, ErrorState, PageHeader, Segmented, SkeletonRows } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';
import { useOp } from '@/lib/hooks';
import { usePassport } from './AppShell';
import { OutcomeIcon, outcomeLabel } from './common';

function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

export default function Activity() {
  const { agents, revs } = usePassport();
  const [agentId, setAgentId] = useState('');
  const [outcome, setOutcome] = useState('all');
  const { data, error, loading, reload } = useOp('activity.list', agentId ? { limit: 200, agent_id: agentId } : { limit: 200 }, { poll: 15000, watch: `${revs?.ApprovalRequest}|${revs?.Memory}|${revs?.Grant}` });
  const items = list(data, 'activity', 'items');
  const filtered = outcome === 'all' ? items : items.filter((i) => (outcome === 'denied' ? ['denied', 'failed'].includes(i.outcome) : i.outcome === outcome));

  const groups = useMemo(() => {
    const g = [];
    for (const it of filtered) {
      const k = dayLabel(it.created_date);
      if (!g.length || g[g.length - 1].k !== k) g.push({ k, items: [] });
      g[g.length - 1].items.push(it);
    }
    return g;
  }, [filtered]);

  return (
    <div>
      <PageHeader title="Activity" description="Every request from a connected app, and every change you make. Memory content is never copied into this log." />
      <div className="mb-4 flex items-center gap-3">
        <select className="input w-56" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
          <option value="">All apps</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.status === 'revoked' ? ' (revoked)' : ''}</option>)}
        </select>
        <Segmented
          value={outcome}
          onChange={setOutcome}
          options={[{ value: 'all', label: 'All' }, { value: 'allowed', label: 'Allowed' }, { value: 'denied', label: 'Denied / failed' }, { value: 'pending', label: 'Pending' }, { value: 'executed', label: 'Executed' }]}
        />
        <span className="ml-auto flex items-center gap-1.5 text-[12px] text-zinc-400"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />Live</span>
      </div>
      <ErrorState error={error} onRetry={reload} className="mb-4" />
      {loading && !data ? <Card className="p-4"><SkeletonRows rows={6} /></Card> : filtered.length === 0 ? (
        <Card><EmptyState icon={ActivityIcon} title="No activity" description={items.length ? 'Nothing matches this filter.' : 'Once an app makes its first request, you’ll see it here within seconds.'} /></Card>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.k}>
              <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-zinc-500">{g.k}</h2>
              <Card>
                <ol className="divide-y divide-zinc-100">
                  {g.items.map((it) => (
                    <li key={it.id} className="flex items-start gap-3 px-4 py-3">
                      <OutcomeIcon outcome={it.outcome} className="mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] text-zinc-800"><span className="font-medium text-zinc-900">{it.actor || 'You'}</span> <span className="text-zinc-600">{it.summary}</span></p>
                        <p className="mt-0.5 flex flex-wrap gap-x-3 text-[11.5px] text-zinc-400">
                          <span className="font-mono">{it.type}</span>
                          <span>{outcomeLabel(it.outcome)}</span>
                          {it.details?.category && <span>category: {it.details.category}</span>}
                          {it.details?.denied_categories?.length > 0 && <span className="text-rose-500">denied: {it.details.denied_categories.join(', ')}</span>}
                          {it.details?.reason && <span className="text-rose-500">{String(it.details.reason)}</span>}
                        </p>
                      </div>
                      <span className="shrink-0 text-[12px] tabular-nums text-zinc-400">{fmtDateTime(it.created_date)}</span>
                    </li>
                  ))}
                </ol>
              </Card>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
