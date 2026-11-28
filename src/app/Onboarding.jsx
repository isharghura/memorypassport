import { useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Check, FileJson, Plus, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { call, list } from '@/api/passport';
import { Button, Card, CopyButton, ErrorState, Field, PageHeader, cx } from '@/components/ui';
import { useToast } from '@/components/toast';
import { CATEGORIES, PROMPT_IMPORT } from '@/lib/constants';
import { readFileText } from '@/lib/format';
import { usePassport } from './AppShell';
import ConnectFlow from './ConnectFlow';

export function CategorySelect({ value, onChange, className }) {
  return (
    <select className={cx('input w-auto pr-8', className)} value={value} onChange={(e) => onChange(e.target.value)}>
      {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
    </select>
  );
}

/** Parse a Memory Passport export file and commit it. Returns committed result. */
export async function importPassportFile(file) {
  const text = await readFileText(file);
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('That file isn’t valid JSON.'); }
  if (json?.format !== 'memory-passport/v1') throw new Error('Not a Memory Passport export (expected format "memory-passport/v1").');
  return call('import.commit', { passport: json });
}

export function importSummary(r) {
  const parts = [`Imported ${r?.imported ?? 0} memories`];
  if (r?.deduplicated) parts.push(`${r.deduplicated} duplicates skipped`);
  if (r?.instructions_imported) parts.push(`${r.instructions_imported} instructions`);
  if (r?.failed) parts.push(`${r.failed} failed${r.errors?.[0] ? ` (${r.errors[0]})` : ''}`);
  return parts.join(' · ');
}

function ImportStep({ onDone }) {
  const toast = useToast();
  const { refresh } = usePassport();
  const [text, setText] = useState('');
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [manual, setManual] = useState({ content: '', category: 'preferences' });
  const fileRef = useRef(null);

  const wrap = async (key, fn) => {
    setBusy(key);
    setError(null);
    try { return await fn(); } catch (e) { setError(e); return undefined; } finally { setBusy(null); }
  };

  const parse = () => wrap('parse', async () => {
    const d = await call('import.parse', { text });
    const parsed = list(d, 'items');
    if (!parsed.length) throw new Error('No memories found in that text. Try pasting the full summary.');
    setItems(parsed.map((it, i) => ({ key: i, content: it.content, category: it.category || 'custom', sensitivity: it.sensitivity || 'normal' })));
  });

  const commit = () => wrap('commit', async () => {
    const payload = items.filter((i) => i.content.trim()).map(({ content, category, sensitivity }) => ({
      content: content.trim(), category, sensitivity: category === 'health' || category === 'financial' ? 'sensitive' : sensitivity,
    }));
    const r = await call('import.commit', { items: payload });
    toast.success(importSummary(r));
    setItems(null);
    setText('');
    await refresh();
    onDone?.();
  });

  const addManual = () => wrap('manual', async () => {
    await call('memories.create', { content: manual.content.trim(), category: manual.category });
    toast.success('Memory added');
    setManual((m) => ({ ...m, content: '' }));
    await refresh();
  });

  const seed = () => wrap('seed', async () => {
    await call('demo.seed');
    toast.success('Demo data loaded (synthetic)');
    await refresh();
  });

  const onFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    await wrap('file', async () => {
      const r = await importPassportFile(f);
      toast.success(`${f.name}: ${importSummary(r)}`);
      await refresh();
      onDone?.();
    });
  };

  const update = (key, patch) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  return (
    <div className="space-y-5">
      <ErrorState error={error} />
      {!items ? (
        <Card className="p-5">
          <div className="flex items-start gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-indigo-50 text-indigo-600"><Sparkles className="h-4 w-4" /></span>
            <div className="flex-1">
              <h3 className="text-[14px] font-semibold">Ask your current AI for a portable summary</h3>
              <p className="mt-0.5 text-[13px] text-zinc-500">Paste this prompt into ChatGPT, Claude or any assistant you’ve been using, then paste its answer below. Nothing is saved until you review it.</p>
            </div>
          </div>
          <div className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-3.5">
            <p className="text-[13px] leading-relaxed text-zinc-700">{PROMPT_IMPORT}</p>
            <div className="mt-2.5 flex justify-end"><CopyButton text={PROMPT_IMPORT} label="Copy prompt" /></div>
          </div>
          <Field label="Paste the answer">
            <textarea className="input mt-4 min-h-[160px] font-normal" placeholder="e.g. Confirmed: prefers TypeScript and concise answers. Working on a hackathon project called Memory Passport…" value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <div className="mt-3 flex items-center justify-between">
            <p className="text-[12px] text-zinc-500">We’ll split it into individual memories and suggest a category for each.</p>
            <Button variant="primary" icon={Wand2} onClick={parse} loading={busy === 'parse'} disabled={text.trim().length < 10}>Review memories</Button>
          </div>
        </Card>
      ) : (
        <Card>
          <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-3">
            <div>
              <h3 className="text-[14px] font-semibold">Review {items.length} memories</h3>
              <p className="text-[12.5px] text-zinc-500">Edit, re-categorize or remove anything before it’s saved. Health and financial are marked sensitive.</p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setItems(null)}>Back</Button>
              <Button size="sm" variant="primary" icon={Check} onClick={commit} loading={busy === 'commit'} disabled={!items.length}>Save {items.length} to passport</Button>
            </div>
          </div>
          <div className="max-h-[460px] divide-y divide-zinc-100 overflow-y-auto scrollbar-thin">
            {items.map((it) => (
              <div key={it.key} className="flex items-start gap-3 px-5 py-2.5">
                <textarea
                  rows={Math.min(4, Math.max(1, Math.ceil(it.content.length / 90)))}
                  className="input flex-1 resize-none"
                  value={it.content}
                  onChange={(e) => update(it.key, { content: e.target.value })}
                />
                <CategorySelect value={it.category} onChange={(category) => update(it.key, { category })} className="h-9 w-36" />
                <button className="mt-1.5 rounded-md p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => setItems((xs) => xs.filter((x) => x.key !== it.key))} aria-label="Remove">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-3 gap-4">
        <Card className="col-span-2 p-5">
          <h3 className="text-[13.5px] font-semibold">Add a memory manually</h3>
          <div className="mt-3 flex gap-2">
            <input className="input" placeholder="e.g. Prefers pnpm over npm" value={manual.content} onChange={(e) => setManual({ ...manual, content: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && manual.content.trim() && addManual()} />
            <CategorySelect value={manual.category} onChange={(category) => setManual({ ...manual, category })} className="w-36" />
            <Button icon={Plus} onClick={addManual} loading={busy === 'manual'} disabled={!manual.content.trim()}>Add</Button>
          </div>
        </Card>
        <Card className="flex flex-col justify-between gap-3 p-5">
          <div>
            <h3 className="text-[13.5px] font-semibold">Other ways in</h3>
            <p className="mt-0.5 text-[12.5px] text-zinc-500">Restore an export, or try the product with synthetic data.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onFile} />
            <Button size="sm" icon={FileJson} onClick={() => fileRef.current?.click()} loading={busy === 'file'}>Import .json</Button>
            <Button size="sm" variant="ghost" onClick={seed} loading={busy === 'seed'}>Load demo data</Button>
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function Onboarding() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { boot, updateSettings } = usePassport();
  const step = params.get('step') === '2' ? 2 : 1;
  const go = (s) => {
    setParams(s === 2 ? { step: '2' } : {}, { replace: true });
    updateSettings({ onboarding_step: s }).catch(() => {});
  };
  const memCount = boot?.counts?.memories ?? 0;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Set up your passport" description="Bring your context in, then connect the AI apps you use. You can come back to this any time." />
      <div className="mb-6 flex items-center gap-3">
        {[{ n: 1, t: 'Import your context' }, { n: 2, t: 'Connect an app' }].map((s, i) => (
          <div key={s.n} className="flex items-center gap-3">
            {i > 0 && <div className="h-px w-10 bg-zinc-200" />}
            <button onClick={() => go(s.n)} className={cx('flex items-center gap-2 rounded-full border px-3 py-1.5 text-[13px] font-medium', step === s.n ? 'border-indigo-600 bg-indigo-50 text-indigo-700' : 'border-zinc-200 text-zinc-600 hover:bg-zinc-50')}>
              <span className={cx('flex h-5 w-5 items-center justify-center rounded-full text-[11px]', step === s.n ? 'bg-indigo-600 text-white' : 'bg-zinc-100')}>{s.n === 1 && memCount > 0 ? <Check className="h-3 w-3" /> : s.n}</span>
              {s.t}
            </button>
          </div>
        ))}
        <div className="flex-1" />
        {step === 1 && <Button size="sm" variant="ghost" onClick={() => go(2)}>{memCount > 0 ? 'Next: connect an app →' : 'Skip for now →'}</Button>}
      </div>

      {step === 1 ? (
        <ImportStep onDone={() => go(2)} />
      ) : (
        <Card className="p-5">
          <ConnectFlow inline onDone={() => navigate('/app')} />
        </Card>
      )}
    </div>
  );
}
