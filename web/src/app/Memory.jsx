import { useEffect, useMemo, useState } from 'react';
import { Archive, ArchiveRestore, Brain, Database, Eye, Lock, Plus, Search, Share2, Sparkles, Trash2, X } from 'lucide-react';
import { call, list } from '@/api/passport';
import {
  AppAvatar, Badge, Button, Card, CategoryBadge, Drawer, EmptyState, ErrorState, Field, Modal, PageHeader, Segmented, SkeletonRows, cx,
} from '@/components/ui';
import { useToast } from '@/components/toast';
import { CATEGORIES, CATEGORY } from '@/lib/constants';
import { fmtDateTime, timeAgo } from '@/lib/format';
import { useAction, useOp } from '@/lib/hooks';
import { usePassport } from './AppShell';
import { CategorySelect } from './Onboarding';

const isSensitive = (m) => m.sensitivity === 'sensitive' || CATEGORY[m.category]?.sensitive;

function MemoryContent({ memory, revealed, onReveal, className }) {
  if (isSensitive(memory) && !revealed) {
    return (
      <button onClick={(e) => { e.stopPropagation(); onReveal(); }} className={cx('group relative block w-full text-left', className)} title="Click to reveal">
        <span className="block select-none text-[13.5px] text-zinc-800 blur-[5px]">{memory.content}</span>
        <span className="absolute inset-0 flex items-center gap-1.5 text-[12px] font-medium text-zinc-600"><Eye className="h-3.5 w-3.5" /> Sensitive — click to reveal</span>
      </button>
    );
  }
  return <p className={cx('text-[13.5px] leading-relaxed text-zinc-800', className)}>{memory.content}</p>;
}

function AddMemoryModal({ open, onClose, onCreated, defaultCategory }) {
  const toast = useToast();
  const [form, setForm] = useState({ content: '', category: 'preferences', tags: '', sensitivity: 'normal' });
  const [busy, run] = useAction(toast);
  useEffect(() => { if (open) setForm((f) => ({ ...f, content: '', tags: '', category: defaultCategory || f.category })); }, [open, defaultCategory]);
  const save = () => run('save', async () => {
    const m = await call('memories.create', {
      content: form.content.trim(),
      category: form.category,
      tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean),
      sensitivity: CATEGORY[form.category]?.sensitive ? 'sensitive' : form.sensitivity,
    });
    onCreated(m?.memory || m);
    onClose();
  }, 'Memory saved to your passport');
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add memory"
      description="A durable fact or preference you want connected AIs to know (if they have access)."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} loading={busy === 'save'} disabled={!form.content.trim()}>Save memory</Button></>}
    >
      <div className="space-y-4">
        <Field label="Memory"><textarea autoFocus className="input min-h-[96px]" value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} placeholder="e.g. Prefers TypeScript with strict mode" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category"><CategorySelect value={form.category} onChange={(category) => setForm({ ...form, category })} className="w-full" /></Field>
          <Field label="Tags" hint="Comma separated"><input className="input" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} /></Field>
        </div>
        {!CATEGORY[form.category]?.sensitive && (
          <label className="flex items-center gap-2 text-[13px] text-zinc-700">
            <input type="checkbox" checked={form.sensitivity === 'sensitive'} onChange={(e) => setForm({ ...form, sensitivity: e.target.checked ? 'sensitive' : 'normal' })} />
            Mark as sensitive (hidden in the dashboard until revealed)
          </label>
        )}
        <p className="text-[12px] text-zinc-500">Don’t store passwords, API keys or other secrets.</p>
      </div>
    </Modal>
  );
}

function MemoryDrawer({ memory, onClose, onChanged, onDeleted }) {
  const toast = useToast();
  const { agents } = usePassport();
  const [draft, setDraft] = useState(null);
  const [shared, setShared] = useState([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, run] = useAction(toast);
  useEffect(() => {
    if (!memory) return;
    setDraft({ content: memory.content, category: memory.category, tags: (memory.tags || []).join(', '), sensitivity: memory.sensitivity || 'normal' });
    setShared(memory.shared_agent_ids || []);
    setConfirmDelete(false);
  }, [memory]);
  if (!memory || !draft) return null;
  const dirty = draft.content !== memory.content || draft.category !== memory.category || draft.tags !== (memory.tags || []).join(', ') || draft.sensitivity !== (memory.sensitivity || 'normal');
  const sharedDirty = JSON.stringify([...shared].sort()) !== JSON.stringify([...(memory.shared_agent_ids || [])].sort());
  const liveAgents = agents.filter((a) => a.status !== 'revoked');
  const archived = memory.status === 'archived';

  const save = () => run('save', async () => {
    const r = await call('memories.update', {
      id: memory.id,
      content: draft.content.trim(),
      category: draft.category,
      tags: draft.tags.split(',').map((t) => t.trim()).filter(Boolean),
      sensitivity: draft.sensitivity,
    });
    onChanged(r?.memory || { ...memory, ...draft, tags: draft.tags.split(',').map((t) => t.trim()).filter(Boolean) });
  }, 'Memory updated');
  const toggleArchive = () => run('archive', async () => {
    const r = await call('memories.update', { id: memory.id, status: archived ? 'active' : 'archived' });
    onChanged(r?.memory || { ...memory, status: archived ? 'active' : 'archived' });
  }, archived ? 'Memory restored' : 'Memory archived — connected apps won’t see it');
  const share = () => run('share', async () => {
    const r = await call('memories.share', { id: memory.id, agent_ids: shared });
    onChanged(r?.memory || { ...memory, shared_agent_ids: shared });
  }, 'Sharing updated');
  const del = () => run('delete', async () => {
    await call('memories.delete', { id: memory.id });
    onDeleted(memory.id);
  }, 'Memory deleted from your passport and Backboard');

  return (
    <Drawer
      open
      onClose={onClose}
      title="Memory"
      footer={confirmDelete ? (
        <>
          <span className="flex-1 text-[12.5px] text-rose-700">Delete permanently?</span>
          <Button size="sm" onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button size="sm" variant="danger" onClick={del} loading={busy === 'delete'}>Delete</Button>
        </>
      ) : (
        <>
          <Button size="sm" variant="ghost" icon={archived ? ArchiveRestore : Archive} onClick={toggleArchive} loading={busy === 'archive'}>{archived ? 'Restore' : 'Archive'}</Button>
          <Button size="sm" variant="danger-ghost" icon={Trash2} onClick={() => setConfirmDelete(true)}>Delete</Button>
          <div className="flex-1" />
          <Button size="sm" variant="primary" onClick={save} loading={busy === 'save'} disabled={!dirty || !draft.content.trim()}>Save changes</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <CategoryBadge category={memory.category} />
          {archived && <Badge>Archived</Badge>}
          {isSensitive(memory) && <Badge tone="red"><Lock className="h-3 w-3" />Sensitive</Badge>}
        </div>
        <Field label="Content"><textarea className="input min-h-[120px]" value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category"><CategorySelect value={draft.category} onChange={(category) => setDraft({ ...draft, category })} className="w-full" /></Field>
          <Field label="Sensitivity">
            <select className="input" value={draft.sensitivity} onChange={(e) => setDraft({ ...draft, sensitivity: e.target.value })}>
              <option value="normal">Normal</option>
              <option value="sensitive">Sensitive</option>
            </select>
          </Field>
        </div>
        <Field label="Tags" hint="Comma separated"><input className="input" value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} /></Field>

        <dl className="grid grid-cols-2 gap-3 rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 text-[12.5px]">
          <div><dt className="text-zinc-500">Source</dt><dd className="mt-0.5 font-medium">{memory.source_app || 'You'}</dd></div>
          <div><dt className="text-zinc-500">Storage</dt><dd className="mt-0.5 font-medium">{memory.provider === 'local' ? 'Local index' : 'Stored in Backboard'}</dd></div>
          <div><dt className="text-zinc-500">Created</dt><dd className="mt-0.5">{fmtDateTime(memory.created_date)}</dd></div>
          <div><dt className="text-zinc-500">Updated</dt><dd className="mt-0.5">{fmtDateTime(memory.updated_date)}</dd></div>
        </dl>

        <div className="rounded-lg border border-zinc-200 p-3.5">
          <div className="flex items-center gap-2 text-[13px] font-medium"><Share2 className="h-4 w-4 text-zinc-500" /> Share this fact with specific apps</div>
          <p className="mt-0.5 text-[12px] text-zinc-500">Lets an app read just this memory, even without access to the whole <span className="font-medium">{CATEGORY[memory.category]?.label}</span> category.</p>
          {liveAgents.length === 0 ? <p className="mt-2 text-[12.5px] text-zinc-400">No connected apps yet.</p> : (
            <div className="mt-2.5 space-y-1.5">
              {liveAgents.map((a) => (
                <label key={a.id} className="flex items-center gap-2.5 text-[13px]">
                  <input type="checkbox" checked={shared.includes(a.id)} onChange={(e) => setShared((s) => (e.target.checked ? [...s, a.id] : s.filter((x) => x !== a.id)))} />
                  <AppAvatar clientType={a.client_type} name={a.name} size="sm" />
                  {a.name}
                </label>
              ))}
              <div className="flex justify-end pt-1"><Button size="xs" onClick={share} loading={busy === 'share'} disabled={!sharedDirty}>Update sharing</Button></div>
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
}

export default function Memory() {
  const toast = useToast();
  const { settings, refresh, revs } = usePassport();
  const [status, setStatus] = useState('active');
  const { data, error, loading, reload, setData } = useOp('memories.list', { status }, { watch: revs?.Memory });
  const memories = list(data, 'memories');
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const [semantic, setSemantic] = useState(null);
  const [searching, setSearching] = useState(false);
  const [revealed, setRevealed] = useState({});
  const [selected, setSelected] = useState(null);
  const [adding, setAdding] = useState(false);
  const locked = settings?.locked_categories || [];

  const counts = useMemo(() => {
    const c = {};
    for (const m of memories) c[m.category] = (c[m.category] || 0) + 1;
    return c;
  }, [memories]);

  const visible = useMemo(() => {
    let xs = memories;
    if (cat !== 'all') xs = xs.filter((m) => m.category === cat);
    if (q.trim() && !semantic) {
      const needle = q.trim().toLowerCase();
      xs = xs.filter((m) => m.content?.toLowerCase().includes(needle) || (m.tags || []).some((t) => t.toLowerCase().includes(needle)));
    }
    return xs;
  }, [memories, cat, q, semantic]);

  const runSemantic = async () => {
    if (!q.trim()) return;
    setSearching(true);
    try {
      const d = await call('memories.search', { query: q.trim() });
      const results = list(d, 'memories', 'results');
      const byId = Object.fromEntries(memories.map((m) => [m.id, m]));
      setSemantic(results.map((r) => ({ ...(byId[r.id] || {}), ...r })));
    } catch (e) {
      toast.error(e);
    } finally {
      setSearching(false);
    }
  };

  const patchLocal = (m) => {
    setData((d) => {
      const xs = list(d, 'memories');
      const next = m.status && m.status !== status ? xs.filter((x) => x.id !== m.id) : xs.map((x) => (x.id === m.id ? { ...x, ...m } : x));
      return Array.isArray(d) ? next : { ...(d || {}), memories: next };
    });
    setSelected((s) => (s && s.id === m.id && (!m.status || m.status === status) ? { ...s, ...m } : null));
    setSemantic(null);
  };

  const shownList = semantic || visible;

  return (
    <div>
      <PageHeader
        title="Memory"
        description="Everything connected AIs may know about you — only within the categories you allow."
        actions={<>
          <Badge tone="outline" className="py-1"><Database className="h-3 w-3" />Stored in Backboard</Badge>
          <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add memory</Button>
        </>}
      />

      <div className="grid grid-cols-[208px_1fr] gap-6">
        <nav className="space-y-0.5">
          <button onClick={() => setCat('all')} className={cx('flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px]', cat === 'all' ? 'bg-white font-medium text-zinc-900 shadow-card ring-1 ring-zinc-200' : 'text-zinc-600 hover:bg-white')}>
            <span className="flex items-center gap-2"><Brain className="h-4 w-4 text-zinc-400" />All memories</span>
            <span className="text-[12px] text-zinc-400">{memories.length}</span>
          </button>
          <div className="pt-2" />
          {CATEGORIES.map((c) => {
            const isLocked = locked.includes(c.id);
            return (
              <button key={c.id} onClick={() => setCat(c.id)} className={cx('flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px]', cat === c.id ? 'bg-white font-medium text-zinc-900 shadow-card ring-1 ring-zinc-200' : 'text-zinc-600 hover:bg-white')}>
                <span className="flex items-center gap-2">
                  <span className={cx('h-2 w-2 rounded-full', c.dot)} />
                  {c.label}
                  {(c.sensitive || isLocked) && <Lock className={cx('h-3 w-3', isLocked ? 'text-rose-500' : 'text-zinc-400')} />}
                </span>
                <span className="text-[12px] text-zinc-400">{counts[c.id] || 0}</span>
              </button>
            );
          })}
          <div className="mt-4 rounded-lg border border-zinc-200 bg-white p-3 text-[12px] leading-snug text-zinc-500">
            <Lock className="mb-1 h-3.5 w-3.5 text-zinc-400" />
            Health and financial are sensitive by default: never granted by presets and hidden here until you click.
          </div>
        </nav>

        <div className="min-w-0">
          <div className="mb-3 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
              <input
                className="input pl-9 pr-8"
                placeholder="Filter, or press Enter for semantic search…"
                value={q}
                onChange={(e) => { setQ(e.target.value); setSemantic(null); }}
                onKeyDown={(e) => e.key === 'Enter' && runSemantic()}
              />
              {q && <button className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:text-zinc-700" onClick={() => { setQ(''); setSemantic(null); }} aria-label="Clear"><X className="h-3.5 w-3.5" /></button>}
            </div>
            <Button icon={Sparkles} onClick={runSemantic} loading={searching} disabled={!q.trim()}>Semantic search</Button>
            <Segmented value={status} onChange={(v) => { setStatus(v); setSemantic(null); }} options={[{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }]} />
          </div>

          {cat !== 'all' && locked.includes(cat) && (
            <div className="mb-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-800"><Lock className="h-3.5 w-3.5" /> {CATEGORY[cat]?.label} is locked — no app can read or write it.</div>
          )}
          {semantic && (
            <div className="mb-3 flex items-center justify-between rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[12.5px] text-indigo-800">
              <span><Sparkles className="mr-1 inline h-3.5 w-3.5" /> {semantic.length} semantic matches for “{q}” via Backboard</span>
              <button className="font-medium underline" onClick={() => setSemantic(null)}>Clear</button>
            </div>
          )}

          <ErrorState error={error} onRetry={reload} className="mb-3" />
          <Card>
            {loading && !data ? <SkeletonRows rows={6} className="p-4" /> : shownList.length === 0 ? (
              <EmptyState
                icon={Brain}
                title={memories.length === 0 ? 'Your passport is empty' : 'No memories match'}
                description={memories.length === 0 ? 'Import a summary from your current AI, add one by hand, or load demo data from Setup.' : 'Try a different filter or category.'}
                action={memories.length === 0 && <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add memory</Button>}
              />
            ) : (
              <ul className="divide-y divide-zinc-100">
                {shownList.map((m) => (
                  <li key={m.id}>
                    <div role="button" tabIndex={0} onClick={() => m.category && setSelected(m)} onKeyDown={(e) => e.key === 'Enter' && m.category && setSelected(m)} className="flex cursor-pointer items-start gap-4 px-4 py-3 hover:bg-zinc-50/70 focus-visible:bg-zinc-50">
                      <div className="min-w-0 flex-1">
                        {m.category ? (
                          <MemoryContent memory={m} revealed={revealed[m.id]} onReveal={() => setRevealed((r) => ({ ...r, [m.id]: true }))} />
                        ) : <p className="text-[13.5px] text-zinc-800">{m.content}</p>}
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-500">
                          {m.category && <CategoryBadge category={m.category} />}
                          <span className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-600">{m.source_app || 'You'}</span>
                          {(m.tags || []).slice(0, 4).map((t) => <span key={t} className="text-zinc-400">#{t}</span>)}
                          {(m.shared_agent_ids || []).length > 0 && <span className="inline-flex items-center gap-1 text-indigo-600"><Share2 className="h-3 w-3" />shared with {m.shared_agent_ids.length}</span>}
                          {m.score != null && <span className="font-mono text-indigo-600">score {Number(m.score).toFixed(2)}</span>}
                        </div>
                      </div>
                      <span className="shrink-0 pt-0.5 text-[12px] text-zinc-400" title={m.updated_date}>{timeAgo(m.updated_date || m.created_date)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <AddMemoryModal
        open={adding}
        onClose={() => setAdding(false)}
        defaultCategory={cat !== 'all' ? cat : undefined}
        onCreated={() => { reload(); refresh(); }}
      />
      <MemoryDrawer
        memory={selected}
        onClose={() => setSelected(null)}
        onChanged={patchLocal}
        onDeleted={(id) => {
          setData((d) => { const xs = list(d, 'memories').filter((x) => x.id !== id); return Array.isArray(d) ? xs : { ...(d || {}), memories: xs }; });
          setSelected(null);
          setSemantic(null);
          refresh();
        }}
      />
    </div>
  );
}
