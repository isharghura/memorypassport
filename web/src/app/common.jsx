import { Ban, CheckCircle2, Clock, Info, Play, XCircle } from 'lucide-react';
import { Badge, cx } from '@/components/ui';
import { CATEGORY, CLIENT } from '@/lib/constants';
import { timeAgo } from '@/lib/format';

export function agentState(a) {
  if (!a) return 'idle';
  if (a.status === 'revoked') return 'revoked';
  if (!a.verified_at) return 'waiting';
  return 'active';
}

export function AgentStatusBadge({ agent }) {
  const s = agentState(agent);
  if (s === 'revoked') return <Badge tone="red" dot="bg-rose-500">Revoked</Badge>;
  if (s === 'waiting') return <Badge tone="amber" dot="bg-amber-500">Awaiting first request</Badge>;
  return <Badge tone="green" dot="bg-emerald-500">Connected</Badge>;
}

export const hubNodes = (agents) => agents.map((a) => ({
  id: a.id,
  label: a.name,
  short: CLIENT[a.client_type]?.short || (a.name || '?').slice(0, 2),
  status: agentState(a),
}));

const OUTCOME = {
  allowed: { icon: CheckCircle2, cls: 'text-emerald-600', label: 'Allowed' },
  executed: { icon: Play, cls: 'text-indigo-600', label: 'Executed' },
  denied: { icon: Ban, cls: 'text-rose-600', label: 'Denied' },
  failed: { icon: XCircle, cls: 'text-rose-600', label: 'Failed' },
  pending: { icon: Clock, cls: 'text-amber-600', label: 'Pending' },
  info: { icon: Info, cls: 'text-zinc-400', label: 'Info' },
};

export function OutcomeIcon({ outcome, className }) {
  const o = OUTCOME[outcome] || OUTCOME.info;
  return <o.icon className={cx('h-4 w-4 shrink-0', o.cls, className)} aria-label={o.label} />;
}
export const outcomeLabel = (o) => (OUTCOME[o] || OUTCOME.info).label;

export function ActivityRow({ item, compact }) {
  return (
    <div className={cx('flex items-start gap-3', compact ? 'py-2' : 'py-3')}>
      <OutcomeIcon outcome={item.outcome} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] text-zinc-800">
          <span className="font-medium text-zinc-900">{item.actor || 'You'}</span>
          <span className="text-zinc-600"> · {item.summary}</span>
        </p>
        {!compact && item.type && <p className="mt-0.5 font-mono text-[11px] text-zinc-400">{item.type}</p>}
      </div>
      <span className="shrink-0 text-[12px] text-zinc-400" title={item.created_date}>{timeAgo(item.created_date)}</span>
    </div>
  );
}

const STATUS_TONE = {
  pending: 'amber', approved: 'indigo', executed: 'green', denied: 'red', failed: 'red', expired: 'zinc', cancelled: 'zinc',
};
export function StatusPill({ status }) {
  return <Badge tone={STATUS_TONE[status] || 'zinc'} className="capitalize">{status}</Badge>;
}

/** Generic, non-sensitive description of what an approval asks for (safe for notifications). */
export function kindLabel(a) {
  if (!a) return 'needs your approval';
  if (a.kind === 'action') {
    if (a.action_type === 'email.send') return 'send an email';
    if (a.action_type === 'travel.book_stay') return 'book accommodation (sandbox)';
    if (a.action_type === 'linkedin.send_message') return 'send a LinkedIn message';
    return `run ${a.action_type}`;
  }
  if (a.kind === 'memory_access') {
    const c = a.params?.category;
    return `access your ${c ? (CATEGORY[c]?.label || c).toLowerCase() : ''} memories`.replace('  ', ' ');
  }
  if (a.kind === 'permission_change') return 'change permissions';
  return 'needs your approval';
}
