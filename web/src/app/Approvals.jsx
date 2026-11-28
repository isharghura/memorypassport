import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, BedDouble, Check, Clock, Inbox, KeyRound, Mail, ShieldAlert, SlidersHorizontal, X } from 'lucide-react';
import { call, list } from '@/api/passport';
import { AppAvatar, Badge, Button, Card, EmptyState, ErrorState, PageHeader, SkeletonRows, Tabs, cx } from '@/components/ui';
import { useToast } from '@/components/toast';
import { actionLabel, categoryLabel } from '@/lib/constants';
import { countdown, fmtDateTime, timeAgo } from '@/lib/format';
import { useAction, useNow, useOp } from '@/lib/hooks';
import { usePassport } from './AppShell';
import { StatusPill } from './common';

const TARGET = { self: 'this app', all: 'all apps', coding_agents: 'all coding agents', global: 'global (all apps)' };
const tgt = (t) => TARGET[t] || t;

export function describeChange(c) {
  if (c.type === 'category_access') {
    const parts = [];
    if (c.read !== undefined) parts.push(`${c.read ? 'grant' : 'remove'} read`);
    if (c.write !== undefined) parts.push(`${c.write ? 'grant' : 'remove'} write`);
    return `${parts.join(' and ') || 'change access'} on ${categoryLabel(c.category)} for ${tgt(c.target)}${c.duration_minutes ? ` for ${c.duration_minutes} minutes` : ''}`;
  }
  if (c.type === 'action_policy') return `set “${actionLabel(c.action_type)}” to ${c.policy} for ${tgt(c.target)}`;
  return JSON.stringify(c);
}

function EmailPreview({ p }) {
  return (
    <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white">
      <div className="space-y-1 border-b border-zinc-100 bg-zinc-50/70 px-4 py-2.5 text-[12.5px]">
        <div className="flex gap-2"><span className="w-14 text-zinc-500">To</span><span className="font-medium text-zinc-900">{p.to}</span></div>
        <div className="flex gap-2"><span className="w-14 text-zinc-500">Subject</span><span className="font-medium text-zinc-900">{p.subject}</span></div>
      </div>
      <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap px-4 py-3 font-sans text-[13px] leading-relaxed text-zinc-800 scrollbar-thin">{p.body}</pre>
    </div>
  );
}

function StayPreview({ p }) {
  return (
    <div className="grid grid-cols-4 gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 text-[12.5px]">
      <div className="col-span-4 flex items-center gap-2"><BedDouble className="h-4 w-4 text-zinc-400" /><span className="font-medium text-zinc-900">{p.listing}</span><Badge tone="amber">Sandbox — no real booking</Badge></div>
      <div><p className="text-zinc-500">Check-in</p><p className="font-medium">{p.check_in}</p></div>
      <div><p className="text-zinc-500">Check-out</p><p className="font-medium">{p.check_out}</p></div>
      <div><p className="text-zinc-500">Total</p><p className="font-medium">${Number(p.total_usd).toLocaleString()} USD</p></div>
    </div>
  );
}

function LinkedInPreview({ p }) {
  return (
    <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white">
      <div className="space-y-1 border-b border-zinc-100 bg-zinc-50/70 px-4 py-2.5 text-[12.5px]">
        <div className="flex gap-2"><span className="w-14 text-zinc-500">To</span><span className="font-medium text-zinc-900">{p.recipient_name}</span><span className="truncate text-zinc-500">{p.profile_url}</span></div>
        <div className="flex items-center gap-2"><span className="w-14 text-zinc-500">Via</span><span className="text-zinc-800">LinkedIn, sent by Memory Passport on this Mac from your signed-in Safari</span></div>
      </div>
      <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap px-4 py-3 font-sans text-[13px] leading-relaxed text-zinc-800 scrollbar-thin">{p.message}</pre>
    </div>
  );
}

function Details({ a }) {
  const p = a.params || {};
  if (a.kind === 'action' && a.action_type === 'email.send') return <EmailPreview p={p} />;
  if (a.kind === 'action' && a.action_type === 'travel.book_stay') return <StayPreview p={p} />;
  if (a.kind === 'action' && a.action_type === 'linkedin.send_message') return <LinkedInPreview p={p} />;
  if (a.kind === 'memory_access') {
    return (
      <div className="rounded-lg border border-zinc-200 bg-white px-4 py-3 text-[13px]">
        Wants <span className="font-semibold">{p.access === 'write' ? 'write' : 'read'}</span> access to your <span className="font-semibold">{categoryLabel(p.category)}</span> memories
        {p.duration_minutes ? <> for <span className="font-semibold">{p.duration_minutes} minutes</span></> : null}.
      </div>
    );
  }
  if (a.kind === 'permission_change') {
    const changes = p.changes || [];
    return (
      <ul className="space-y-1.5 rounded-lg border border-zinc-200 bg-white px-4 py-3 text-[13px]">
        {changes.map((c, i) => <li key={i} className="flex gap-2"><SlidersHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" /><span className="first-letter:uppercase">{describeChange(c)}</span></li>)}
        {!changes.length && <li className="text-zinc-500">No changes listed</li>}
      </ul>
    );
  }
  return <pre className="overflow-x-auto rounded-lg border border-zinc-200 bg-zinc-50 p-3 font-mono text-[12px]">{JSON.stringify(p, null, 2)}</pre>;
}

function title(a) {
  if (a.kind === 'action') return actionLabel(a.action_type);
  if (a.kind === 'memory_access') return `Memory access · ${categoryLabel(a.params?.category)}`;
  return 'Permission change';
}
const KIND_ICON = { action: Mail, memory_access: KeyRound, permission_change: SlidersHorizontal };

function PendingCard({ a, now, onDecide, busy, highlight, innerRef }) {
  const left = countdown(a.expires_at, now);
  const Icon = a.action_type === 'travel.book_stay' ? BedDouble : KIND_ICON[a.kind] || ShieldAlert;
  const mins = a.params?.duration_minutes || 60;
  return (
    <div ref={innerRef} className="scroll-mt-6">
    <Card className={cx('overflow-hidden transition-shadow', highlight && 'ring-2 ring-indigo-500')}>
      <div className="flex items-start gap-3 px-5 pt-4">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-50 text-amber-700"><Icon className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-[14.5px] font-semibold text-zinc-900">{title(a)}</h3>
            <Badge tone="outline" className="font-mono">{a.kind === 'action' ? a.action_type : a.kind}</Badge>
          </div>
          <p className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-zinc-500">
            Requested by <span className="font-medium text-zinc-800">{a.agent_name || 'an app'}</span> · {timeAgo(a.created_date)}
          </p>
        </div>
        <div className={cx('flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[12px]', left ? 'bg-zinc-100 text-zinc-700' : 'bg-rose-50 text-rose-700')}>
          <Clock className="h-3.5 w-3.5" />{left ? `expires in ${left}` : 'expired'}
        </div>
      </div>
      <div className="space-y-3 px-5 py-4">
        <Details a={a} />
        {a.reason && (
          <div className="rounded-lg border border-dashed border-zinc-300 bg-zinc-50/60 px-4 py-2.5">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-500"><AlertTriangle className="h-3 w-3 text-amber-500" />Reason (provided by the agent) · unverified</p>
            <p className="mt-1 text-[13px] italic text-zinc-700">“{a.reason}”</p>
          </div>
        )}
        {a.consequences && (
          <p className="flex gap-2 text-[12.5px] text-zinc-600"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" /><span><span className="font-medium text-zinc-800">If approved: </span>{a.consequences}</span></p>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-zinc-100 bg-zinc-50/60 px-5 py-3">
        <p className="text-[12px] text-zinc-500">
          {a.kind === 'action' ? 'Approval is single-use and bound to exactly these parameters. Our server executes it — the app can’t change them.' : a.kind === 'memory_access' ? 'You can grant it temporarily or permanently.' : 'Changes apply immediately when approved.'}
        </p>
        <div className="flex shrink-0 gap-2">
          <Button variant="secondary" icon={X} onClick={() => onDecide(a, 'deny')} loading={busy === `${a.id}-deny`} disabled={!!busy}>Deny</Button>
          {a.kind === 'memory_access' ? (
            <>
              <Button variant="secondary" onClick={() => onDecide(a, 'approve', 'persistent')} loading={busy === `${a.id}-persistent`} disabled={!!busy || !left}>Always allow</Button>
              <Button variant="success" icon={Check} onClick={() => onDecide(a, 'approve', 'once')} loading={busy === `${a.id}-once`} disabled={!!busy || !left}>Allow for {mins} minutes</Button>
            </>
          ) : (
            <Button variant="success" icon={Check} onClick={() => onDecide(a, 'approve', 'once')} loading={busy === `${a.id}-once`} disabled={!!busy || !left}>Approve once</Button>
          )}
        </div>
      </div>
    </Card>
    </div>
  );
}

function HistoryRow({ a }) {
  const r = a.result;
  return (
    <div className="flex items-start gap-4 px-5 py-3.5">
      <AppAvatar name={a.agent_name} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] text-zinc-900"><span className="font-medium">{a.agent_name}</span> · {title(a)}</p>
        <p className="mt-0.5 truncate text-[12px] text-zinc-500">
          {a.kind === 'action' && a.action_type === 'email.send' && a.params ? `To ${a.params.to} — “${a.params.subject}”` : null}
          {a.kind === 'action' && a.action_type === 'travel.book_stay' && a.params ? `${a.params.listing}, ${a.params.check_in} → ${a.params.check_out} (sandbox)` : null}
          {a.kind === 'action' && a.action_type === 'linkedin.send_message' && a.params ? `To ${a.params.recipient_name} on LinkedIn — “${a.params.message.slice(0, 80)}”` : null}
          {a.kind === 'memory_access' && a.params ? `${a.params.access} ${categoryLabel(a.params.category)}${a.decision_mode ? ` · ${a.decision_mode === 'persistent' ? 'always' : 'temporary'}` : ''}` : null}
          {a.kind === 'permission_change' && (a.params?.changes || []).map(describeChange).join('; ')}
        </p>
        {a.error && <p className="mt-1 text-[12px] text-rose-700">Error: {a.error}</p>}
        {a.status === 'approved' && r?.awaiting_device && <p className="mt-1 text-[12px] text-indigo-700">Approved, waiting for the Memory Passport app on your Mac to run it</p>}
        {a.status === 'executing' && <p className="mt-1 text-[12px] text-indigo-700">Running on your Mac…</p>}
        {r && a.status === 'executed' && (
          <p className="mt-1 text-[12px] text-emerald-700">
            {r.sent ? `Email sent to ${r.to}` : r.sandbox ? `Sandbox booking recorded (${r.booking_id})` : r.device ? (r.detail || 'Done on your Mac') : `Result: ${JSON.stringify(r).slice(0, 160)}`}
          </p>
        )}
      </div>
      <div className="flex flex-col items-end gap-1">
        <StatusPill status={a.status} />
        <span className="text-[11.5px] text-zinc-400">{fmtDateTime(a.decided_at || a.executed_at || a.updated_date || a.created_date)}</span>
      </div>
    </div>
  );
}

export default function Approvals() {
  const toast = useToast();
  const now = useNow(1000);
  const { setPending, revs } = usePassport();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState('pending');
  const pending = useOp('approvals.list', { status: 'pending' }, { watch: revs?.ApprovalRequest });
  const history = useOp('approvals.list', {}, { watch: revs?.ApprovalRequest, enabled: tab === 'history' });
  const [busy, run] = useAction(toast);
  const items = list(pending.data, 'approvals', 'requests').filter((a) => a.status === 'pending')
    .sort((x, y) => new Date(y.created_date) - new Date(x.created_date));
  const past = list(history.data, 'approvals', 'requests').filter((a) => a.status !== 'pending')
    .sort((x, y) => new Date(y.updated_date || y.created_date) - new Date(x.updated_date || x.created_date));
  const focus = params.get('focus');
  const focusRef = useRef(null);
  const focusId = focus ? (focus === 'newest' ? items[0]?.id : focus) : null;

  useEffect(() => { if (pending.data) setPending(items.length); }, [pending.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!focusId || !focusRef.current) return undefined;
    setTab('pending');
    focusRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const t = setTimeout(() => setParams({}, { replace: true }), 4000);
    return () => clearTimeout(t);
  }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps

  const decide = (a, decision, mode) => run(`${a.id}-${decision === 'deny' ? 'deny' : mode}`, async () => {
    const r = await call('approvals.decide', { id: a.id, decision, mode });
    await Promise.all([pending.reload(), history.reload()]);
    return r;
  }, (r) => {
    const s = r?.status || r?.approval?.status;
    if (decision === 'deny') return 'Denied — the app has been told';
    if (s === 'executed') return a.action_type === 'email.send' ? 'Approved and email sent' : 'Approved and executed';
    if (s === 'approved' && (r?.result?.awaiting_device || r?.approval?.result?.awaiting_device)) return 'Approved — your Mac is sending it now';
    if (s === 'failed') return `Approved, but execution failed: ${r?.error || r?.approval?.error || 'see history'}`;
    return 'Approved';
  });

  return (
    <div>
      <PageHeader title="Approvals" description="Apps ask; you decide. Nothing in this list happens until you approve it." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'pending', label: 'Pending', count: items.length }, { value: 'history', label: 'History' }]} />
      <div className="mt-5">
        {tab === 'pending' ? (
          <>
            <ErrorState error={pending.error} onRetry={pending.reload} className="mb-4" />
            {pending.loading && !pending.data ? <SkeletonRows rows={2} /> : items.length === 0 ? (
              <Card><EmptyState icon={Inbox} title="No pending approvals" description="When a connected app requests an action, memory access or a permission change, it appears here within seconds." /></Card>
            ) : (
              <div className="space-y-4">
                {items.map((a) => (
                  <PendingCard key={a.id} a={a} now={now} onDecide={decide} busy={busy?.startsWith(a.id) ? busy : null} highlight={a.id === focusId} innerRef={a.id === focusId ? focusRef : undefined} />
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <ErrorState error={history.error} onRetry={history.reload} className="mb-4" />
            <Card>
              {history.loading && !history.data ? <SkeletonRows rows={4} className="p-4" /> : past.length === 0 ? (
                <EmptyState title="No decisions yet" description="Approved, denied, expired and executed requests are kept here." />
              ) : <div className="divide-y divide-zinc-100">{past.map((a) => <HistoryRow key={a.id} a={a} />)}</div>}
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
