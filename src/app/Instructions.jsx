import { useState } from 'react';
import { Info, Pencil, Plus, ScrollText, ShieldCheck, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { call, list } from '@/api/passport';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Modal, PageHeader, Segmented, SkeletonRows, Switch } from '@/components/ui';
import { useToast } from '@/components/toast';
import { SCOPES, actionLabel } from '@/lib/constants';
import { timeAgo } from '@/lib/format';
import { useAction, useOp } from '@/lib/hooks';

function InstructionModal({ open, initial, onClose, onSaved }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [scope, setScope] = useState('global');
  const [busy, run] = useAction(toast);
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) { setText(initial?.text || ''); setScope(initial?.scope || 'global'); }
  }
  const save = () => run('save', async () => {
    if (initial?.id) await call('instructions.update', { id: initial.id, text: text.trim(), scope });
    else await call('instructions.create', { text: text.trim(), scope, active: true });
    onSaved();
    onClose();
  }, initial?.id ? 'Instruction updated' : 'Instruction added');
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial?.id ? 'Edit instruction' : 'New instruction'}
      description="Guidance every connected AI receives with your context."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} loading={busy === 'save'} disabled={!text.trim()}>Save</Button></>}
    >
      <div className="space-y-4">
        <Field label="Instruction"><textarea autoFocus className="input min-h-[96px]" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Keep answers concise; use bullet points for lists." /></Field>
        <Field label="Scope" hint="Apps get global instructions plus the scopes relevant to them.">
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
            {SCOPES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

export default function Instructions() {
  const toast = useToast();
  const { data, error, loading, reload } = useOp('instructions.list', {});
  const items = list(data, 'instructions');
  const [scope, setScope] = useState('all');
  const [editing, setEditing] = useState(null);
  const [busy, run] = useAction(toast);

  const shown = scope === 'all' ? items : items.filter((i) => i.scope === scope);
  const toggle = (i) => run(`t-${i.id}`, async () => { await call('instructions.update', { id: i.id, active: !i.active }); await reload(); }, i.active ? 'Instruction paused' : 'Instruction active');
  const del = (i) => run(`d-${i.id}`, async () => { await call('instructions.delete', { id: i.id }); await reload(); }, 'Instruction deleted');

  return (
    <div>
      <PageHeader
        title="Instructions"
        description="Tell every connected AI how you like to work — once."
        actions={<Button variant="primary" icon={Plus} onClick={() => setEditing({})}>New instruction</Button>}
      />
      <div className="mb-5 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-900">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <p>Instructions are behavioral guidance shared with connected AIs; they are not enforced. Enforceable rules live in <Link to="/app/permissions" className="font-medium underline">Permissions</Link>.</p>
      </div>
      <div className="mb-3">
        <Segmented value={scope} onChange={setScope} options={[{ value: 'all', label: 'All' }, ...SCOPES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }))]} />
      </div>
      <ErrorState error={error} onRetry={reload} className="mb-3" />
      <Card>
        {loading && !data ? <SkeletonRows rows={4} className="p-4" /> : shown.length === 0 ? (
          <EmptyState icon={ScrollText} title="No instructions yet" description="Add your working style, tone and rules of thumb. Connected AIs read them via get_context." action={<Button variant="primary" icon={Plus} onClick={() => setEditing({})}>New instruction</Button>} />
        ) : (
          <ul className="divide-y divide-zinc-100">
            {shown.map((i) => (
              <li key={i.id} className="group flex items-start gap-4 px-4 py-3.5">
                <Switch checked={!!i.active} onChange={() => toggle(i)} disabled={busy === `t-${i.id}`} label="Active" />
                <div className="min-w-0 flex-1">
                  <p className={i.active ? 'text-[13.5px] text-zinc-900' : 'text-[13.5px] text-zinc-400 line-through'}>{i.text}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <Badge tone="outline" className="capitalize">{i.scope}</Badge>
                    {i.enforced_by && (
                      <Link to="/app/permissions"><Badge tone="indigo"><ShieldCheck className="h-3 w-3" />Enforced by policy · {actionLabel(i.enforced_by)}</Badge></Link>
                    )}
                    <span className="text-[11.5px] text-zinc-400">{timeAgo(i.updated_date || i.created_date)}</span>
                  </div>
                </div>
                <div className="flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                  <Button size="xs" variant="ghost" icon={Pencil} onClick={() => setEditing(i)}>Edit</Button>
                  <Button size="xs" variant="danger-ghost" icon={Trash2} onClick={() => del(i)} loading={busy === `d-${i.id}`}>Delete</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <InstructionModal open={editing !== null} initial={editing} onClose={() => setEditing(null)} onSaved={reload} />
    </div>
  );
}
