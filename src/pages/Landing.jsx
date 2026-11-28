import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  ArrowRight, Bell, Brain, Check, ChevronDown, Download, Globe, Lock, MousePointerClick, OctagonPause, ScrollText, ShieldCheck, Terminal, X, Minus,
} from 'lucide-react';
import { base44 } from '@/api/base44Client';
import Logo from '@/components/Logo';
import PassportHub from '@/components/PassportHub';
import { Badge, Button, cx } from '@/components/ui';
import { isDesktop } from '@/lib/desktop';

const DMG_URL = '/downloads/MemoryPassport-macos-arm64.dmg';

const HERO_NODES = [
  { id: 'cc', label: 'Claude Code', short: 'CC', status: 'idle' },
  { id: 'cd', label: 'Claude Desktop', short: 'CD', status: 'idle' },
  { id: 'cx', label: 'Codex', short: 'Cx', status: 'idle' },
  { id: 'cu', label: 'Cursor', short: 'Cu', status: 'idle' },
  { id: 'omp', label: 'Oh My Pi', short: 'π', status: 'idle' },
];

function useAuthState() {
  const [user, setUser] = useState(undefined);
  useEffect(() => {
    let live = true;
    base44.auth.me().then((u) => live && setUser(u)).catch(() => live && setUser(null));
    return () => { live = false; };
  }, []);
  return user;
}

function Section({ id, eyebrow, title, intro, children, className }) {
  return (
    <section id={id} className={cx('mx-auto max-w-6xl px-6 py-20', className)}>
      {eyebrow && <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-indigo-600">{eyebrow}</p>}
      {title && <h2 className="mt-2 max-w-2xl text-[28px] font-semibold leading-tight tracking-tight text-zinc-900">{title}</h2>}
      {intro && <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-zinc-600">{intro}</p>}
      <div className="mt-10">{children}</div>
    </section>
  );
}

const USE_CASES = [
  { title: 'Switch AI providers without starting over', body: 'Move from one assistant to another and bring your preferences, projects and working style with you.', status: 'today' },
  { title: 'Keep personal info away from coding agents', body: 'Give Claude Code or Cursor your project context and coding preferences — and nothing about your health, finances or family.', status: 'today' },
  { title: 'Continue a project across apps', body: 'Start in Claude Code, pick it up in Codex. Shared tasks carry objective, decisions and next steps between agents.', status: 'today' },
  { title: 'Recruiter outreach needs your approval', body: 'An agent drafts the email; you see the exact recipient, subject and body and approve it once before it is sent.', status: 'today', note: 'Real email to an allow-listed inbox' },
  { title: 'Travel booking with approval', body: 'An agent proposes a stay with dates and total; nothing happens until you approve. Today this runs as a sandbox demo — no real booking.', status: 'sandbox' },
  { title: 'Purchases, calendar and deploys under the same rules', body: 'The same allow / ask / deny model applied to more consequential actions as integrations arrive.', status: 'vision' },
];

const STEPS = [
  { icon: Brain, title: 'Bring your context', body: 'Ask your current AI for a portable summary, paste it in, review every item, and choose its category. Or add memories by hand.' },
  { icon: Terminal, title: 'Connect your AI apps', body: 'Create a per-app token and add our small MCP connector to Claude Code, Cursor, Codex, Claude Desktop or Oh My Pi. One command or one config block.' },
  { icon: ShieldCheck, title: 'Decide what each app can do', body: 'Grant read or write per category, lock sensitive ones entirely, and require approval for actions. Revoke any app instantly.' },
];

const INTEGRATIONS = [
  { name: 'Claude Code', how: 'stdio MCP via connector', ok: true },
  { name: 'Claude Desktop', how: 'stdio MCP via connector', ok: true },
  { name: 'Cursor', how: 'stdio MCP via connector', ok: true },
  { name: 'Codex', how: 'stdio MCP via connector', ok: true },
  { name: 'Oh My Pi', how: 'stdio MCP via connector', ok: true },
  { name: 'ChatGPT (web)', how: 'Needs remote MCP — not built yet', ok: false },
  { name: 'Claude.ai (web)', how: 'Needs remote MCP — not built yet', ok: false },
  { name: 'Gemini (web)', how: 'Needs remote MCP — not built yet', ok: false },
];

const FREE = ['2 connected apps', '250 memories', 'Per-category permissions', 'Action approvals', 'Activity history', 'Import & export', 'Delete everything, anytime', 'Instant app revocation'];
const PRO = [
  { t: 'More connected apps' },
  { t: 'Expanded memory storage' },
  { t: 'Temporary permissions' },
  { t: 'Advanced approval rules', soon: true },
  { t: 'Extended activity history', soon: true },
  { t: 'Task continuity across apps' },
  { t: 'Upcoming integrations (purchases, calendar, deploy)', soon: true },
];

const FAQ = [
  { q: 'Does Memory Passport see everything my AI apps do?', a: 'No. It only sees requests a connected app makes through our connector — reading memory, saving memory, or requesting an action. It cannot observe or intercept the app’s own built-in tools, browsing or chats.' },
  { q: 'Where are my memories stored?', a: 'Memory content is stored with Backboard (our memory provider) in per-category spaces, with an index in our database so permissions can be checked before anything is returned. You can export or delete everything at any time.' },
  { q: 'Is it end-to-end encrypted?', a: 'No. We don’t claim end-to-end or zero-knowledge encryption. The server needs to read memories to search them and enforce permissions. Keep secrets and credentials out of your passport.' },
  { q: 'Which AI apps work today?', a: 'Any MCP client that can launch a local stdio server: Claude Code, Claude Desktop, Cursor, Codex and Oh My Pi have setup guides. Web apps like ChatGPT, Claude.ai and Gemini need remote MCP, which we haven’t built yet.' },
  { q: 'What happens when I revoke an app?', a: 'Its token stops working on the very next request. If you delete data, it’s removed from Memory Passport and our memory provider — but we can’t delete what an AI app already copied into its own history.' },
  { q: 'Are instructions enforced?', a: 'Instructions are guidance that connected AIs read; a model can still ignore them. What is enforced is in Permissions: category access and action policies are checked on our server for every request.' },
];

export default function Landing() {
  const user = useAuthState();
  const navigate = useNavigate();
  const [openFaq, setOpenFaq] = useState(0);

  const start = () => {
    if (user) navigate('/app');
    else base44.auth.redirectToLogin(`${window.location.origin}/app`);
  };
  const how = () => document.getElementById('how')?.scrollIntoView({ behavior: 'smooth' });

  if (isDesktop) return <Navigate to="/app" replace />;

  return (
    <div className="min-h-screen bg-white">
      <header className="sticky top-0 z-30 border-b border-zinc-100 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6">
          <Logo />
          <nav className="hidden items-center gap-6 text-[13px] text-zinc-600 md:flex">
            <a href="#how" className="hover:text-zinc-900">How it works</a>
            <a href="#integrations" className="hover:text-zinc-900">Integrations</a>
            <a href="#security" className="hover:text-zinc-900">Security</a>
            <a href="#pricing" className="hover:text-zinc-900">Pricing</a>
            <a href="#faq" className="hover:text-zinc-900">FAQ</a>
          </nav>
          <div className="flex items-center gap-2">
            {user === null && (
              <Button variant="ghost" size="sm" onClick={() => base44.auth.redirectToLogin(`${window.location.origin}/app`)}>Sign in</Button>
            )}
            <Button variant="dark" size="sm" onClick={start}>{user ? 'Open dashboard' : 'Get your Memory Passport'}</Button>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-10 px-6 pb-16 pt-16 lg:grid-cols-[1fr_1.05fr]">
        <div>
          <Badge tone="indigo" className="mb-5">A personal AI control center that runs on your computer</Badge>
          <h1 className="text-[44px] font-semibold leading-[1.05] tracking-[-0.025em] text-zinc-900 md:text-[52px]">
            Switch your AI.<br />Keep yourself.
          </h1>
          <p className="mt-5 max-w-lg text-[16px] leading-relaxed text-zinc-600">
            Your memories, preferences and permissions should travel with you, not belong to a single AI provider. Connect your favorite AI applications to one portable context and control layer that you own.
          </p>
          <div className="mt-8 flex flex-wrap items-start gap-3">
            <a href={DMG_URL} className="group inline-flex flex-col items-start rounded-md border border-zinc-900 bg-zinc-900 px-5 py-2 text-white shadow-card transition-colors hover:bg-zinc-800" download>
              <span className="flex items-center gap-2 text-[14px] font-medium"><Download className="h-4 w-4" /> Download for macOS</span>
              <span className="text-[11px] text-zinc-400">Apple silicon · unsigned preview build</span>
            </a>
            <Button variant="secondary" size="lg" className="h-[52px]" icon={Globe} onClick={start}>Use in browser</Button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-4 text-[13px]">
            <button onClick={start} className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-700">Get your Memory Passport <ArrowRight className="h-3.5 w-3.5" /></button>
            <button onClick={how} className="text-zinc-600 hover:text-zinc-900">See how it works</button>
          </div>
          <p className="mt-5 text-[12.5px] text-zinc-500">Free to start. Works with MCP-capable apps today: Claude Code, Claude Desktop, Cursor, Codex, Oh My Pi. The web dashboard handles your account, pricing and remote access.</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-white p-3 shadow-card">
          <PassportHub nodes={HERO_NODES} caption="Every request from a connected app is checked at the boundary." />
        </div>
      </section>

      {/* Demo video */}
      <section id="demo" className="mx-auto max-w-4xl px-6 pb-16">
        <div className="aspect-video overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-900 shadow-card">
          <iframe
            className="h-full w-full"
            src="https://www.youtube-nocookie.com/embed/OaqJcoI9QRk"
            title="Memory Passport demo"
            loading="lazy"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        </div>
        <div className="mt-6 aspect-video overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-900 shadow-card">
          <iframe
            className="h-full w-full"
            src="https://www.youtube-nocookie.com/embed/GHjAUWu77zY"
            title="Memory Passport demo 2"
            loading="lazy"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        </div>
      </section>

      {/* Benefits */}
      <section className="border-y border-zinc-100 bg-zinc-50/60">
        <div className="mx-auto grid max-w-6xl grid-cols-1 gap-px px-6 md:grid-cols-3">
          {[
            { icon: Brain, t: 'Bring your memory', b: 'One set of facts, preferences and project context that every connected AI can use — instead of re-explaining yourself in each app.' },
            { icon: ScrollText, t: 'Set your rules once', b: 'Write your instructions and permissions once. Each app reads the same guidance and is held to the same limits.' },
            { icon: Lock, t: 'Stay in control', b: 'Choose what each app can read or write, approve consequential actions, see every request, and revoke any app instantly.' },
          ].map(({ icon: I, t, b }) => (
            <div key={t} className="py-10 md:px-8 first:md:pl-0">
              <I className="h-5 w-5 text-indigo-600" />
              <h3 className="mt-4 text-[16px] font-semibold text-zinc-900">{t}</h3>
              <p className="mt-2 text-[14px] leading-relaxed text-zinc-600">{b}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Menu bar */}
      <Section eyebrow="Desktop app" title="Lives in your menu bar" intro="The macOS app keeps Memory Passport one click away while your AI apps work.">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {[
            { icon: Bell, t: 'Approval notifications', b: 'A native notification when an app asks to send an email, book a stay or access a category. Click it to review the exact request.' },
            { icon: OctagonPause, t: 'Pause everything', b: 'One menu-bar toggle blocks every connected app from memory and actions until you resume.' },
            { icon: MousePointerClick, t: 'Connect apps in one click', b: 'Detects supported MCP clients on your Mac and adds the connector to their config — with your consent, a backup, and the token kept in Keychain.' },
          ].map(({ icon: I, t, b }) => (
            <div key={t} className="rounded-xl border border-zinc-200 p-6">
              <I className="h-5 w-5 text-indigo-600" />
              <h3 className="mt-4 text-[15px] font-semibold text-zinc-900">{t}</h3>
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-zinc-600">{b}</p>
            </div>
          ))}
        </div>
        <p className="mt-4 text-[12.5px] text-zinc-500">Preview build for Apple silicon, not yet signed or notarized — macOS will ask you to confirm on first open. Quitting the app stops notifications; it doesn’t revoke any app’s access.</p>
      </Section>

      {/* Use cases */}
      <Section eyebrow="Use cases" title="What it’s for" intro="We label what works today and what is an example of where this is going. No hand-waving.">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {USE_CASES.map((u) => (
            <div key={u.title} className="flex flex-col rounded-xl border border-zinc-200 p-5">
              <div className="mb-3">
                {u.status === 'today' && <Badge tone="green" dot="bg-emerald-500">Works today</Badge>}
                {u.status === 'sandbox' && <Badge tone="amber" dot="bg-amber-500">Works today · sandbox demo</Badge>}
                {u.status === 'vision' && <Badge tone="outline">Example of the vision</Badge>}
              </div>
              <h3 className="text-[15px] font-semibold text-zinc-900">{u.title}</h3>
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-zinc-600">{u.body}</p>
              {u.note && <p className="mt-3 text-[12px] text-zinc-500">{u.note}</p>}
            </div>
          ))}
        </div>
      </Section>

      {/* How it works */}
      <Section id="how" eyebrow="How it works" title="Three steps, about five minutes" className="scroll-mt-14">
        <ol className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="rounded-xl border border-zinc-200 p-6">
              <div className="flex items-center gap-3">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-indigo-600 text-[12px] font-semibold text-white">{i + 1}</span>
                <s.icon className="h-4 w-4 text-zinc-400" />
              </div>
              <h3 className="mt-4 text-[15px] font-semibold text-zinc-900">{s.title}</h3>
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-zinc-600">{s.body}</p>
            </li>
          ))}
        </ol>
        <div className="mt-6 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-950">
          <div className="border-b border-white/10 px-4 py-2 font-mono text-[11px] text-zinc-400">Example — Claude Code</div>
          <pre className="overflow-x-auto px-4 py-3 font-mono text-[12.5px] leading-relaxed text-zinc-100">{`claude mcp add memory-passport --scope user \\
  -e MEMORY_PASSPORT_TOKEN=mp_… \\
  -e MEMORY_PASSPORT_URL=${typeof window !== 'undefined' ? window.location.origin : ''} \\
  -- node ~/.memory-passport/memory-passport-mcp.mjs`}</pre>
        </div>
      </Section>

      {/* Integrations */}
      <Section id="integrations" eyebrow="Integrations" title="Where it works today" intro="Memory Passport connects through the Model Context Protocol. Our connector runs locally as a stdio MCP server inside apps that support it." className="scroll-mt-14">
        <div className="overflow-hidden rounded-xl border border-zinc-200">
          {INTEGRATIONS.map((x, i) => (
            <div key={x.name} className={cx('flex items-center justify-between px-5 py-3', i && 'border-t border-zinc-100')}>
              <div>
                <p className="text-[14px] font-medium text-zinc-900">{x.name}</p>
                <p className="text-[12.5px] text-zinc-500">{x.how}</p>
              </div>
              {x.ok ? <Badge tone="green" dot="bg-emerald-500">Setup available</Badge> : <Badge tone="zinc">Not supported yet</Badge>}
            </div>
          ))}
        </div>
      </Section>

      {/* Security */}
      <Section id="security" eyebrow="Security boundaries" title="What we enforce — and what we can’t" intro="Control only means something if the limits are honest." className="scroll-mt-14">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-zinc-200 p-6">
            <h3 className="flex items-center gap-2 text-[15px] font-semibold"><ShieldCheck className="h-4 w-4 text-emerald-600" /> Enforced by Memory Passport</h3>
            <ul className="mt-4 space-y-2.5 text-[13.5px] text-zinc-700">
              {[
                'Every memory read and write from a connected app goes through our gateway and is checked against that app’s category permissions.',
                'Locked categories can’t be read or written by any app.',
                'Actions (email, sandbox bookings) run only on our server, after policy checks — and after your approval when the policy is Ask.',
                'Approvals are bound to the exact parameters you saw, expire after 15 minutes and can be used once.',
                'Per-app tokens: revoke one app without touching the others. A global pause stops all access.',
                'Activity log records every request — without copying memory content into the log.',
              ].map((t) => <li key={t} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{t}</li>)}
            </ul>
          </div>
          <div className="rounded-xl border border-zinc-200 p-6">
            <h3 className="flex items-center gap-2 text-[15px] font-semibold"><Minus className="h-4 w-4 text-zinc-500" /> Outside our control</h3>
            <ul className="mt-4 space-y-2.5 text-[13.5px] text-zinc-700">
              {[
                'We can’t see or block an AI app’s own native tools, file access, browsing or chat history.',
                'We can’t delete information an AI provider already stored on its side.',
                'Instructions are guidance; a model may ignore them. Only Permissions are enforced.',
                'We don’t offer end-to-end or zero-knowledge encryption — our server reads memories to search and enforce permissions.',
                'Only apps you connect with our connector are covered. Web apps aren’t supported yet.',
              ].map((t) => <li key={t} className="flex gap-2"><X className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" />{t}</li>)}
            </ul>
          </div>
        </div>
      </Section>

      {/* Pricing */}
      <Section id="pricing" eyebrow="Pricing" title="Free to start. Security controls are always free." className="scroll-mt-14">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-zinc-200 p-6">
            <p className="text-[14px] font-semibold text-zinc-900">Free</p>
            <p className="mt-2"><span className="text-[34px] font-semibold tracking-tight">$0</span></p>
            <p className="text-[13px] text-zinc-500">Everything you need to own your context.</p>
            <ul className="mt-5 space-y-2 text-[13.5px] text-zinc-700">
              {FREE.map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 text-zinc-400" />{f}</li>)}
            </ul>
            <Button className="mt-6 w-full" onClick={start}>Get started free</Button>
          </div>
          <div className="rounded-xl border-2 border-indigo-600 p-6">
            <div className="flex items-center justify-between">
              <p className="text-[14px] font-semibold text-zinc-900">Passport Pro</p>
              <Badge tone="indigo">Early access</Badge>
            </div>
            <p className="mt-2"><span className="text-[34px] font-semibold tracking-tight">$9.99</span><span className="text-[14px] text-zinc-500"> /month</span></p>
            <p className="text-[13px] text-zinc-500">or $79/year</p>
            <ul className="mt-5 space-y-2 text-[13.5px] text-zinc-700">
              {PRO.map((f) => (
                <li key={f.t} className="flex items-center gap-2">
                  <Check className="h-4 w-4 text-indigo-600" />
                  <span>{f.t}</span>
                  {f.soon && <Badge tone="outline">Coming soon</Badge>}
                </li>
              ))}
            </ul>
            <Button variant="primary" className="mt-6 w-full" onClick={start}>Reserve early access</Button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1 text-[12.5px] text-zinc-500">
          <span className="flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5" /> Security controls are always free.</span>
          <span>Pricing is an early hypothesis — no payment is taken today.</span>
        </div>

        <div className="mt-10 rounded-xl border border-zinc-200 bg-zinc-50/60 p-6">
          <h3 className="text-[16px] font-semibold text-zinc-900">Why pay if I already pay for ChatGPT or Claude?</h3>
          <p className="mt-2 text-[18px] font-medium tracking-tight text-indigo-700">You already pay for AI. Make every AI you pay for work together.</p>
          <p className="mt-2 max-w-3xl text-[13.5px] leading-relaxed text-zinc-600">
            Each subscription keeps its own memory, locked to that provider. Memory Passport is the layer between them: one context you own, the same rules for every app, approvals for what matters, and the freedom to switch without starting over. It doesn’t replace your AI — it makes the ones you already use cooperate.
          </p>
        </div>
      </Section>

      {/* FAQ */}
      <Section id="faq" eyebrow="FAQ" title="Questions" className="scroll-mt-14">
        <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
          {FAQ.map((f, i) => (
            <div key={f.q}>
              <button className="flex w-full items-center justify-between px-5 py-4 text-left" onClick={() => setOpenFaq(openFaq === i ? -1 : i)} aria-expanded={openFaq === i}>
                <span className="text-[14px] font-medium text-zinc-900">{f.q}</span>
                <ChevronDown className={cx('h-4 w-4 text-zinc-400 transition-transform', openFaq === i && 'rotate-180')} />
              </button>
              {openFaq === i && <p className="px-5 pb-4 text-[13.5px] leading-relaxed text-zinc-600">{f.a}</p>}
            </div>
          ))}
        </div>
      </Section>

      {/* Final CTA */}
      <section className="mx-auto max-w-6xl px-6 pb-20">
        <div className="flex flex-col items-start justify-between gap-6 rounded-2xl bg-zinc-900 px-8 py-10 md:flex-row md:items-center">
          <div>
            <h2 className="text-[24px] font-semibold tracking-tight text-white">Switch your AI. Keep yourself.</h2>
            <p className="mt-1 text-[14px] text-zinc-400">Set up your passport and connect your first app in a few minutes.</p>
          </div>
          <Button variant="primary" size="lg" onClick={start}>Get your Memory Passport <ArrowRight className="h-4 w-4" /></Button>
        </div>
      </section>

      <footer className="border-t border-zinc-100">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-6 text-[12.5px] text-zinc-500">
          <Logo className="scale-90 origin-left" />
          <span>Memory content stored with Backboard. Built on Base44. Hackathon build — features labeled as they are.</span>
        </div>
      </footer>
    </div>
  );
}
