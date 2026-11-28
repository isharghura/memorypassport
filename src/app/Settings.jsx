import { useEffect, useRef, useState } from 'react';
import { Check, Download, FileJson, Mail, OctagonPause, Plus, Power, Sparkles, X } from 'lucide-react';
import { call } from '@/api/passport';
import { base44 } from '@/api/base44Client';
import { Badge, Button, Card, CardHeader, Field, Modal, PageHeader, Switch, cx } from '@/components/ui';
import { useToast } from '@/components/toast';
import { downloadJson } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { invoke, isDesktop } from '@/lib/desktop';
import { usePassport } from './AppShell';
import { importPassportFile, importSummary } from './Onboarding';

function Row({ title, description, children }) {
  return (
    <div className="flex items-center justify-between gap-6 border-t border-zinc-100 px-5 py-4">
      <div className="min-w-0">
        <p className="text-[13.5px] font-medium text-zinc-900">{title}</p>
        {description && <p className="mt-0.5 text-[12.5px] text-zinc-500">{description}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function UpgradeModal({ open, onClose }) {
  const toast = useToast();
  const [plan, setPlan] = useState('pro_yearly');
  const [note, setNote] = useState('');
  const [done, setDone] = useState(false);
  const [busy, run] = useAction(toast);
  useEffect(() => { if (open) { setDone(false); setNote(''); } }, [open]);
  const submit = () => run('up', async () => {
    await call('upgrade.intent', { plan, note: note.trim() || undefined });
    setDone(true);
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={done ? 'You’re on the list' : 'Reserve Passport Pro early access'}
      footer={done ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={submit} loading={busy === 'up'}>Reserve early access</Button></>}
    >
      {done ? (
        <div className="flex items-start gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-50 text-emerald-600"><Check className="h-4 w-4" /></span>
          <p className="text-[13.5px] text-zinc-600">Thanks — we recorded your interest in {plan === 'pro_yearly' ? 'Pro yearly ($79/yr)' : 'Pro monthly ($9.99/mo)'}. No payment was taken. We’ll email you before anything changes.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-[13px] text-indigo-900">
            No payment is taken today — we’re validating demand. Reserving just records your interest.
          </div>
          <div className="grid grid-cols-2 gap-2">
            {[
              { id: 'pro_monthly', t: 'Monthly', p: '$9.99', s: '/month' },
              { id: 'pro_yearly', t: 'Yearly', p: '$79', s: '/year · save 34%' },
            ].map((o) => (
              <button key={o.id} onClick={() => setPlan(o.id)} className={cx('rounded-lg border p-3 text-left', plan === o.id ? 'border-indigo-500 ring-1 ring-indigo-500' : 'border-zinc-200 hover:border-zinc-300')}>
                <p className="text-[12.5px] text-zinc-500">{o.t}</p>
                <p className="mt-0.5"><span className="text-[20px] font-semibold">{o.p}</span> <span className="text-[12px] text-zinc-500">{o.s}</span></p>
              </button>
            ))}
          </div>
          <ul className="space-y-1 text-[13px] text-zinc-700">
            {['More connected apps', 'Expanded memory storage', 'Temporary permissions', 'Task continuity across apps'].map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 h-3.5 w-3.5 text-indigo-600" />{f}</li>)}
            {['Advanced approval rules', 'Extended activity history', 'Upcoming integrations'].map((f) => <li key={f} className="flex items-center gap-2 text-zinc-500"><Check className="h-3.5 w-3.5 text-zinc-300" />{f}<Badge tone="outline">Coming soon</Badge></li>)}
          </ul>
          <Field label="Anything you’d want from Pro? (optional)"><textarea className="input min-h-[64px]" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <p className="text-[12px] text-zinc-500">Security controls are always free. Pricing is an early hypothesis.</p>
        </div>
      )}
    </Modal>
  );
}

function DesktopSettings() {
  const toast = useToast();
  const [autostart, setAutostart] = useState(null);
  useEffect(() => {
    invoke('get_autostart').then((v) => setAutostart(!!(typeof v === 'object' && v ? v.enabled : v))).catch((e) => { setAutostart(false); toast.error(e?.message || String(e)); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const change = async (enabled) => {
    try {
      await invoke('set_autostart', { enabled });
      setAutostart(enabled);
      toast.success(enabled ? 'Memory Passport will launch at login' : 'Launch at login turned off');
    } catch (e) { toast.error(e?.message || String(e)); }
  };
  return (
    <Card className="mt-6">
      <CardHeader title="This Mac" description="Desktop app settings." />
      <Row title="Launch at login" description="Start Memory Passport in the menu bar when you log in, so approval notifications keep arriving.">
        <Switch checked={!!autostart} onChange={change} disabled={autostart === null} label="Launch at login" />
      </Row>
      <p className="flex items-start gap-2 border-t border-zinc-100 px-5 py-3 text-[12.5px] text-zinc-500">
        <Power className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Quitting the app stops notifications on this Mac; it does not revoke any app's access. Use Pause to block all agents.
      </p>
    </Card>
  );
}

export default function Settings() {
  const toast = useToast();
  const { user, settings, updateSettings, refresh, boot } = usePassport();
  const [name, setName] = useState(settings?.display_name || '');
  const [recipient, setRecipient] = useState('');
  const [upgrade, setUpgrade] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [busy, run] = useAction(toast);
  const fileRef = useRef(null);
  const recipients = settings?.email_recipients || [];
  const plan = settings?.plan || 'free';
  const counts = boot?.counts || {};

  const saveName = () => run('name', () => updateSettings({ display_name: name.trim() }), 'Display name saved');
  const addRecipient = () => {
    const e = recipient.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { toast.error('Enter a valid email address'); return; }
    if (recipients.includes(e)) { setRecipient(''); return; }
    run('rcpt', async () => { await updateSettings({ email_recipients: [...recipients, e] }); setRecipient(''); }, `${e} can now receive emails sent by apps (with your approval)`);
  };
  const removeRecipient = (e) => run(`rm-${e}`, () => updateSettings({ email_recipients: recipients.filter((x) => x !== e) }), `${e} removed`);
  const exportData = () => run('export', async () => {
    const d = await call('memories.export');
    downloadJson(`memory-passport-${new Date().toISOString().slice(0, 10)}.json`, d);
  }, 'Export downloaded');
  const onFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    await run('import', async () => { const r = await importPassportFile(f); await refresh(); return r; }, (r) => `${f.name}: ${importSummary(r)}`);
  };
  const deleteAll = () => run('del', async () => {
    await call('account.delete_data', { confirm: 'DELETE' });
    setConfirmText('');
    await refresh();
  }, 'All your Memory Passport data was deleted');
  const togglePause = (v) => run('pause', () => updateSettings({ global_pause: v }), v ? 'All app access paused' : 'App access resumed');

  return (
    <div className="max-w-3xl">
      <PageHeader title="Settings" />

      <Card>
        <CardHeader title="Account" />
        <Row title="Email" description="Signed in with Base44."><span className="text-[13px] text-zinc-700">{user?.email}</span></Row>
        <Row title="Display name" description="How connected apps refer to you.">
          <div className="flex gap-2">
            <input className="input w-56" value={name} onChange={(e) => setName(e.target.value)} placeholder={user?.full_name || 'Your name'} />
            <Button onClick={saveName} loading={busy === 'name'} disabled={name.trim() === (settings?.display_name || '')}>Save</Button>
          </div>
        </Row>
        <Row title="Sign out"><Button variant="ghost" onClick={() => base44.auth.logout('/')}>Sign out</Button></Row>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Plan" />
        <div className="flex items-center justify-between gap-6 border-t border-zinc-100 px-5 py-4">
          <div>
            <p className="flex items-center gap-2 text-[14px] font-semibold">{plan === 'pro' ? 'Passport Pro' : 'Free'} <Badge tone={plan === 'pro' ? 'indigo' : 'zinc'}>Current</Badge></p>
            <p className="mt-0.5 text-[12.5px] text-zinc-500">
              {plan === 'pro' ? 'Thanks for supporting Memory Passport.' : `2 connected apps · 250 memories · all security controls. You have ${counts.agents ?? 0} apps and ${counts.memories ?? 0} memories.`}
            </p>
          </div>
          {plan !== 'pro' && <Button variant="primary" icon={Sparkles} onClick={() => setUpgrade(true)}>Upgrade to Pro</Button>}
        </div>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Email recipients" description="Apps may only request “Send email” to these addresses — and still need your approval unless you set the policy to Allow." />
        <div className="border-t border-zinc-100 px-5 py-4">
          <div className="flex gap-2">
            <input className="input" type="email" placeholder="name@example.com" value={recipient} onChange={(e) => setRecipient(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addRecipient()} />
            <Button icon={Plus} onClick={addRecipient} loading={busy === 'rcpt'} disabled={!recipient.trim()}>Add</Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {recipients.length === 0 && <p className="text-[12.5px] text-zinc-400">No recipients yet — email requests will be rejected.</p>}
            {recipients.map((e) => (
              <span key={e} className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 py-1 pl-2.5 pr-1 text-[12.5px]">
                <Mail className="h-3.5 w-3.5 text-zinc-400" />{e}
                <button className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700" onClick={() => removeRecipient(e)} aria-label={`Remove ${e}`}><X className="h-3 w-3" /></button>
              </span>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-zinc-500">Emails are delivered via Base44 and only to registered users of this app.</p>
        </div>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Your data" description="It’s yours. Take it with you or bring it back." />
        <Row title="Export" description="Download all memories and instructions as a Memory Passport file (.json).">
          <Button icon={Download} onClick={exportData} loading={busy === 'export'}>Export JSON</Button>
        </Row>
        <Row title="Import" description="Restore a Memory Passport file.">
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onFile} />
          <Button icon={FileJson} onClick={() => fileRef.current?.click()} loading={busy === 'import'}>Import file</Button>
        </Row>
        <Row title="Pause all apps" description="Immediately block every connected app from memory and actions.">
          <div className="flex items-center gap-2">
            {settings?.global_pause && <OctagonPause className="h-4 w-4 text-rose-600" />}
            <Switch checked={!!settings?.global_pause} onChange={togglePause} disabled={busy === 'pause'} tone="red" label="Pause all apps" />
          </div>
        </Row>
      </Card>

      {isDesktop && <DesktopSettings />}

      <Card className="mt-6 border-rose-200">
        <CardHeader title={<span className="text-rose-700">Danger zone</span>} description="Deletes all memories (including from Backboard), instructions, connected apps, permissions, approvals, tasks and activity. This can’t be undone. Data AI apps already copied into their own history is outside our control." />
        <div className="flex items-center gap-2 border-t border-rose-100 px-5 py-4">
          <input className="input w-56 font-mono" placeholder="Type DELETE" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
          <Button variant="danger" onClick={deleteAll} loading={busy === 'del'} disabled={confirmText !== 'DELETE'}>Delete all my data</Button>
        </div>
      </Card>

      <UpgradeModal open={upgrade} onClose={() => setUpgrade(false)} />
    </div>
  );
}
