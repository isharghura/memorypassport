import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Brain, Check, Inbox, Plug, ScrollText } from 'lucide-react';
import { list } from '@/api/passport';
import PassportHub from '@/components/PassportHub';
import { AppAvatar, Button, Card, CardHeader, EmptyState, ErrorState, PageHeader, SkeletonRows, cx } from '@/components/ui';
import { actionLabel, categoryLabel, clientLabel } from '@/lib/constants';
import { timeAgo } from '@/lib/format';
import { useOp } from '@/lib/hooks';
import { usePassport } from './AppShell';
import { ActivityRow, AgentStatusBadge, hubNodes } from './common';

export default function Overview() {
  const { boot, agents, user, settings, revs } = usePassport();
  const navigate = useNavigate();
  const approvals = useOp('approvals.list', { status: 'pending' }, { watch: revs?.ApprovalRequest });
  const activity = useOp('activity.list', { limit: 8 }, { poll: 20000, watch: `${revs?.ApprovalRequest}|${revs?.Memory}|${revs?.Grant}` });
  const pending = list(approvals.data, 'approvals', 'requests');
  const acts = activity.data ? list(activity.data, 'activity', 'items') : list(boot?.recent_activity);
  const counts = boot?.counts || {};
  const memCount = counts.memories ?? 0;
  const liveAgents = agents.filter((a) => a.status !== 'revoked');

  const steps = [
    { label: 'Import your context', done: memCount > 0, to: '/app/onboarding', cta: 'Import' },
    { label: 'Connect your first app', done: liveAgents.length >= 1, to: '/app/onboarding?step=2', cta: 'Connect' },
    { label: 'Test the connection', done: agents.some((a) => a.verified_at), to: '/app/apps', cta: 'Test' },
    { label: 'Connect a second app', done: liveAgents.length >= 2, to: '/app/apps?add=1', cta: 'Connect' },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const name = settings?.display_name || user?.full_name?.split(' ')[0];

  return (
    <div>
      <PageHeader
        title={name ? `Welcome back, ${name}` : 'Overview'}
        description="One passport for every AI you use. Here’s what’s connected and what needs your attention."
        actions={<Button variant="primary" icon={Plug} onClick={() => navigate('/app/apps?add=1')}>Connect an app</Button>}
      />

      <div className="grid grid-cols-4 gap-3">
        {[
          { label: 'Memories', value: memCount, to: '/app/memory', icon: Brain },
          { label: 'Connected apps', value: liveAgents.length, to: '/app/apps', icon: Plug },
          { label: 'Pending approvals', value: approvals.data ? pending.length : counts.pending ?? 0, to: '/app/approvals', icon: Inbox, hot: pending.length > 0 },
          { label: 'Locked categories', value: (settings?.locked_categories || []).length, to: '/app/permissions', icon: ScrollText },
        ].map((s) => (
          <Link key={s.label} to={s.to} className={cx('group rounded-xl border bg-white p-4 shadow-card transition-colors hover:border-zinc-300', s.hot ? 'border-indigo-300' : 'border-zinc-200')}>
            <div className="flex items-center justify-between text-[12.5px] text-zinc-500">
              {s.label}
              <s.icon className={cx('h-4 w-4', s.hot ? 'text-indigo-600' : 'text-zinc-300 group-hover:text-zinc-400')} />
            </div>
            <p className="mt-2 text-[26px] font-semibold tracking-tight text-zinc-900">{s.value}</p>
          </Link>
        ))}
      </div>

      {doneCount < steps.length && (
        <Card className="mt-6">
          <CardHeader
            title="Get set up"
            description={`${doneCount} of ${steps.length} done`}
            action={<Button size="sm" onClick={() => navigate('/app/onboarding')}>Open setup guide</Button>}
          />
          <div className="grid grid-cols-4 gap-px border-t border-zinc-100 bg-zinc-100">
            {steps.map((s, i) => (
              <div key={s.label} className="flex items-center justify-between gap-2 bg-white px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className={cx('flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold', s.done ? 'bg-emerald-600 text-white' : 'border border-zinc-300 text-zinc-500')}>
                    {s.done ? <Check className="h-3 w-3" /> : i + 1}
                  </span>
                  <span className={cx('text-[13px]', s.done ? 'text-zinc-400 line-through' : 'font-medium text-zinc-800')}>{s.label}</span>
                </div>
                {!s.done && <Link to={s.to} className="text-[12px] font-medium text-indigo-600 hover:text-indigo-700">{s.cta} →</Link>}
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="mt-6 grid grid-cols-[1.25fr_1fr] gap-6">
        <Card>
          <CardHeader title="Your passport" description="Live view of connected apps and the permission boundary they go through." />
          <div className="px-3 pb-3">
            {agents.length ? (
              <PassportHub nodes={hubNodes(agents.slice(0, 8))} />
            ) : (
              <div className="relative">
                <PassportHub nodes={[]} animate={false} />
                <div className="absolute inset-x-0 bottom-6 text-center">
                  <Button size="sm" variant="primary" icon={Plug} onClick={() => navigate('/app/apps?add=1')}>Connect your first app</Button>
                </div>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Connected apps" action={<Link to="/app/apps" className="text-[12.5px] font-medium text-indigo-600">Manage →</Link>} />
          <div className="border-t border-zinc-100">
            {agents.length === 0 ? (
              <EmptyState icon={Plug} title="No apps connected" description="Create a connection token and add the connector to Claude Code, Cursor, Codex, Claude Desktop or Oh My Pi." />
            ) : (
              agents.slice(0, 6).map((a) => (
                <div key={a.id} className="flex items-center gap-3 border-b border-zinc-100 px-5 py-3 last:border-0">
                  <AppAvatar clientType={a.client_type} name={a.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-zinc-900">{a.name}</p>
                    <p className="truncate text-[12px] text-zinc-500">
                      {clientLabel(a.client_type)} · {a.last_seen_at ? `last seen ${timeAgo(a.last_seen_at)}` : 'never seen'}
                      {a.last_tool && <span className="font-mono"> · {a.last_tool}</span>}
                    </p>
                  </div>
                  <AgentStatusBadge agent={a} />
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-6">
        <Card>
          <CardHeader title="Pending approvals" action={<Link to="/app/approvals" className="text-[12.5px] font-medium text-indigo-600">Review →</Link>} />
          <div className="border-t border-zinc-100 px-5">
            <ErrorState error={approvals.error} onRetry={approvals.reload} className="my-3" />
            {approvals.loading && !approvals.data ? <SkeletonRows rows={2} className="py-3" /> : pending.length === 0 ? (
              <EmptyState icon={Inbox} title="Nothing waiting" description="When an app asks to send an email, book something or access a category, it shows up here." />
            ) : pending.slice(0, 4).map((p) => (
              <Link to="/app/approvals" key={p.id} className="flex items-center gap-3 border-b border-zinc-100 py-3 last:border-0 hover:bg-zinc-50/50">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-zinc-900">
                    {p.kind === 'action' ? actionLabel(p.action_type) : p.kind === 'memory_access' ? `Access to ${categoryLabel(p.params?.category)}` : 'Permission change'}
                  </p>
                  <p className="text-[12px] text-zinc-500">{p.agent_name} · {timeAgo(p.created_date)}</p>
                </div>
                <ArrowRight className="h-4 w-4 text-zinc-300" />
              </Link>
            ))}
          </div>
        </Card>

        <Card>
          <CardHeader title="Recent activity" action={<Link to="/app/activity" className="text-[12.5px] font-medium text-indigo-600">All activity →</Link>} />
          <div className="divide-y divide-zinc-100 border-t border-zinc-100 px-5">
            {activity.loading && !acts.length ? <SkeletonRows rows={3} className="py-3" /> : acts.length === 0 ? (
              <EmptyState title="No activity yet" description="Requests from connected apps appear here — every read, write, denial and action." />
            ) : acts.slice(0, 7).map((a) => <ActivityRow key={a.id} item={a} compact />)}
          </div>
        </Card>
      </div>
    </div>
  );
}
