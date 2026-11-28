import { useState } from 'react';
import { ArrowRight, CheckCircle2, Circle, ListTodo, Trash2, Users } from 'lucide-react';
import { call, list } from '@/api/passport';
import { Badge, Button, Card, EmptyState, ErrorState, Modal, PageHeader, SkeletonRows } from '@/components/ui';
import { useToast } from '@/components/toast';
import { timeAgo } from '@/lib/format';
import { useAction, useOp } from '@/lib/hooks';
import { usePassport } from './AppShell';

const STATUS_TONE = { active: 'indigo', blocked: 'amber', done: 'green' };

function Steps({ title, items, done }) {
  if (!items?.length) return null;
  return (
    <div>
      <p className="mb-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-zinc-500">{title}</p>
      <ul className="space-y-1">
        {items.map((s, i) => (
          <li key={i} className="flex gap-2 text-[13px] text-zinc-700">
            {done ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> : <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-300" />}
            <span>{s}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Tasks() {
  const toast = useToast();
  const { revs } = usePassport();
  const { data, error, loading, reload } = useOp('tasks.list', {}, { watch: revs?.Task });
  const tasks = list(data, 'tasks');
  const [confirm, setConfirm] = useState(null);
  const [busy, run] = useAction(toast);

  const del = () => {
    const t = confirm;
    setConfirm(null);
    run(t.id, async () => { await call('tasks.delete', { id: t.id }); await reload(); }, 'Task deleted');
  };

  return (
    <div>
      <PageHeader title="Tasks" description="Shared, multi-step work that any connected app can pick up where another left off (via update_task)." />
      <ErrorState error={error} onRetry={reload} className="mb-4" />
      {loading && !data ? <SkeletonRows rows={3} /> : tasks.length === 0 ? (
        <Card><EmptyState icon={ListTodo} title="No shared tasks yet" description="Ask a connected app to “track this in my Memory Passport task” — it will create one with update_task, and another app can continue it." /></Card>
      ) : (
        <div className="grid grid-cols-2 gap-4">
          {tasks.map((t) => (
            <Card key={t.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate text-[14.5px] font-semibold text-zinc-900">{t.title || 'Untitled task'}</h3>
                    <Badge tone={STATUS_TONE[t.status] || 'zinc'} className="capitalize">{t.status || 'active'}</Badge>
                  </div>
                  {t.objective && <p className="mt-1 text-[13px] text-zinc-600">{t.objective}</p>}
                </div>
                <Button size="xs" variant="ghost" icon={Trash2} onClick={() => setConfirm(t)} loading={busy === t.id} aria-label="Delete task" />
              </div>
              <div className="mt-4 space-y-4">
                {t.decisions?.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-zinc-500">Decisions</p>
                    <ul className="list-disc space-y-0.5 pl-4 text-[13px] text-zinc-700">{t.decisions.map((d, i) => <li key={i}>{d}</li>)}</ul>
                  </div>
                )}
                <Steps title="Completed" items={t.completed_steps} done />
                <Steps title="Next steps" items={t.next_steps} />
                {t.handoff_note && (
                  <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 px-3 py-2.5">
                    <p className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-indigo-700"><ArrowRight className="h-3 w-3" />Handoff note</p>
                    <p className="mt-1 text-[13px] text-indigo-900">{t.handoff_note}</p>
                  </div>
                )}
              </div>
              <div className="mt-auto flex items-center justify-between gap-3 border-t border-zinc-100 pt-3 text-[12px] text-zinc-500" style={{ marginTop: 16 }}>
                <span className="flex items-center gap-1.5 truncate"><Users className="h-3.5 w-3.5" />{(t.contributors || []).join(', ') || 'No contributors yet'}</span>
                <span className="shrink-0">{t.last_agent ? `${t.last_agent} · ` : ''}{timeAgo(t.updated_date || t.created_date)}</span>
              </div>
            </Card>
          ))}
        </div>
      )}
      <Modal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={`Delete “${confirm?.title || 'task'}”?`}
        footer={<><Button onClick={() => setConfirm(null)}>Cancel</Button><Button variant="danger" onClick={del}>Delete task</Button></>}
      >
        <p className="text-[13.5px] text-zinc-600">Connected apps will no longer see this task or its handoff notes.</p>
      </Modal>
    </div>
  );
}
