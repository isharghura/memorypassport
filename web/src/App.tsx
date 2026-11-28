import { useCallback, useEffect, useMemo, useState } from "react";
import { adminKey, call, setAdminKey, type Activity, type Agent, type AppData, type AppId, type Apps, type Level, type OutboxItem, type State, type Suggestion } from "./api";

// ---------------------------------------------------------------- helpers
const APPS: { id: AppId; name: string; icon: string; blurb: string; levels: Level[] }[] = [
  { id: "email", name: "Email", icon: "✉️", blurb: "Your inbox and sent mail", levels: ["off", "view", "edit", "send"] },
  { id: "files", name: "Files", icon: "📁", blurb: "Documents, Projects and Downloads", levels: ["off", "view", "edit"] },
  { id: "calendar", name: "Calendar", icon: "📅", blurb: "Your events and appointments", levels: ["off", "view", "edit"] },
  { id: "notes", name: "Notes", icon: "📝", blurb: "Lists, ideas and reminders", levels: ["off", "view", "edit"] },
];
const LEVEL_LABEL: Record<Level, string> = { off: "Off", view: "Can look", edit: "Can change", send: "Can send" };
const LEVEL_HELP: Record<Level, string> = {
  off: "Claude can't see or touch this.",
  view: "Claude can look, but can't change anything.",
  edit: "Claude can make changes. You can undo every change.",
  send: "Claude can also send email. Each message waits in your outbox first.",
};
const FOLDERS = ["Documents", "Projects", "Downloads"];
const OFF: Apps = { files: { level: "off", scope: [] }, email: { level: "off", scope: [] }, calendar: { level: "off", scope: [] }, notes: { level: "off", scope: [] } };
const PRESETS: { name: string; icon: string; purpose: string; minutes: number | null; apps: Partial<Apps> }[] = [
  { name: "Catch up on email", icon: "✉️", purpose: "Read and summarise my email", minutes: 60, apps: { email: { level: "view", scope: [] } } },
  { name: "Tidy my files", icon: "🧹", purpose: "Organise my Downloads", minutes: 60, apps: { files: { level: "edit", scope: ["Downloads", "Projects"] } } },
  { name: "Plan my week", icon: "🗓️", purpose: "Plan my week", minutes: 120, apps: { calendar: { level: "edit", scope: [] }, email: { level: "view", scope: [] }, notes: { level: "view", scope: [] } } },
  { name: "Everyday helper", icon: "✨", purpose: "General help for the day", minutes: 240, apps: { email: { level: "view", scope: [] }, files: { level: "view", scope: [] }, calendar: { level: "edit", scope: [] }, notes: { level: "edit", scope: [] } } },
];
const DURATIONS: { label: string; minutes: number | null }[] = [
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "4 hours", minutes: 240 },
  { label: "1 day", minutes: 24 * 60 },
  { label: "Until I turn it off", minutes: null },
];
const appIcon = (app: string) => APPS.find((a) => a.id === app)?.icon ?? (app === "claude" ? "🤖" : "•");

const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} sec ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};
const left = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return "less than a minute";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
};
const fmtWhen = (s: string) => {
  const d = new Date(s);
  return isNaN(+d) ? s : d.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

const card = "rounded-2xl bg-white shadow-sm ring-1 ring-slate-200";
const btn = "rounded-xl px-3.5 py-2 text-sm font-semibold transition disabled:opacity-40";
const btnPrimary = `${btn} bg-indigo-600 text-white hover:bg-indigo-500`;
const btnSoft = `${btn} bg-slate-100 text-slate-800 hover:bg-slate-200`;
const btnGood = `${btn} bg-emerald-600 text-white hover:bg-emerald-500`;
const btnBad = `${btn} bg-white text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50`;

function Pill({ tone, children }: { tone: "green" | "amber" | "red" | "slate" | "indigo"; children: React.ReactNode }) {
  const t = {
    green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    amber: "bg-amber-50 text-amber-800 ring-amber-200",
    red: "bg-rose-50 text-rose-700 ring-rose-200",
    slate: "bg-slate-100 text-slate-600 ring-slate-200",
    indigo: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  }[tone];
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${t}`}>{children}</span>;
}

// ---------------------------------------------------------------- passport editor
function PassportCard({ agent, state, act }: { agent: Agent; state: State; act: (f: () => Promise<unknown>, ok?: string) => void }) {
  const saved = agent.passport;
  const live = saved.expires_at === null || saved.expires_at > state.now;
  const anyOn = Object.values(saved.apps).some((a) => a.level !== "off");
  const [apps, setApps] = useState<Apps>(saved.apps);
  const [purpose, setPurpose] = useState(saved.purpose);
  const [minutes, setMinutes] = useState<number | null>(60);
  const [task, setTask] = useState("");
  const [busy, setBusy] = useState(false);
  const [explain, setExplain] = useState<string | null>(null);
  const [newRecipient, setNewRecipient] = useState("");

  // Re-sync when the saved passport changes elsewhere (e.g. a request was allowed).
  useEffect(() => {
    setApps(saved.apps);
    setPurpose(saved.purpose);
  }, [saved.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = JSON.stringify(apps) !== JSON.stringify(saved.apps) || purpose !== saved.purpose;
  const setLevel = (id: AppId, level: Level) => setApps({ ...apps, [id]: { ...apps[id], level } });
  const setScope = (id: AppId, scope: string[]) => setApps({ ...apps, [id]: { ...apps[id], scope } });

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setApps({ ...OFF, ...p.apps });
    setPurpose(p.purpose);
    setMinutes(p.minutes);
    setExplain(null);
  };
  const suggest = async () => {
    setBusy(true);
    try {
      const s = await call<Suggestion>("POST", `/agents/${agent.id}/suggest`, { task });
      setApps(s.apps);
      setPurpose(s.purpose);
      setMinutes(s.valid_minutes);
      setExplain(s.explanation);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-4 text-white">
        <div className="grid h-11 w-11 place-items-center rounded-xl bg-white/15 text-2xl">🛂</div>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold leading-tight">{agent.name}'s passport</h2>
          <p className="text-sm text-indigo-100">
            {!anyOn ? "Everything is off. Claude can't use any of your apps." : !live ? "Expired. Claude can't use anything until you renew it." : saved.expires_at ? `Active for ${left(saved.expires_at - state.now)} more.` : "Active until you turn it off."}
          </p>
        </div>
        {anyOn && live && (
          <button className="rounded-xl bg-white/15 px-3 py-2 text-sm font-semibold hover:bg-white/25" onClick={() => act(() => call("POST", `/agents/${agent.id}/turn-off`), "Everything is off.")}>
            Turn everything off
          </button>
        )}
      </div>

      <div className="space-y-5 p-5">
        <div>
          <p className="mb-2 text-sm font-semibold text-slate-700">Quick start</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {PRESETS.map((p) => (
              <button key={p.name} onClick={() => applyPreset(p)} className="rounded-xl bg-slate-50 px-3 py-2.5 text-left text-sm ring-1 ring-slate-200 hover:bg-indigo-50 hover:ring-indigo-200">
                <div className="text-lg">{p.icon}</div>
                <div className="font-medium text-slate-800">{p.name}</div>
              </button>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <input
              value={task}
              onChange={(e) => setTask(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && task.trim() && suggest()}
              placeholder="Or describe the task, e.g. “Reply to Priya”"
              className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
            />
            <button className={btnSoft} disabled={!task.trim() || busy} onClick={suggest}>
              {busy ? "Thinking…" : "Suggest"}
            </button>
          </div>
          {explain && <p className="mt-2 rounded-xl bg-indigo-50 px-3 py-2 text-sm text-indigo-900">💡 {explain}</p>}
        </div>

        <div className="space-y-3">
          {APPS.map((a) => {
            const acc = apps[a.id];
            return (
              <div key={a.id} className={`rounded-xl p-3.5 ring-1 ${acc.level === "off" ? "bg-slate-50 ring-slate-200" : "bg-white ring-indigo-200"}`}>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-2xl">{a.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{a.name}</div>
                    <div className="text-xs text-slate-500">{a.blurb}</div>
                  </div>
                  <div className="flex w-full rounded-xl bg-slate-100 p-1 sm:w-auto" role="radiogroup" aria-label={`${a.name} access`}>
                    {a.levels.map((l) => (
                      <button
                        key={l}
                        role="radio"
                        aria-checked={acc.level === l}
                        onClick={() => setLevel(a.id, l)}
                        className={`flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-semibold transition sm:flex-none sm:px-2.5 sm:text-sm ${acc.level === l ? (l === "off" ? "bg-white text-slate-800 shadow" : "bg-indigo-600 text-white shadow") : "text-slate-600 hover:text-slate-900"}`}
                      >
                        {LEVEL_LABEL[l]}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="mt-2 text-xs text-slate-500">{LEVEL_HELP[acc.level]}</p>

                {a.id === "files" && acc.level !== "off" && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-xs text-slate-500">Folders:</span>
                    {FOLDERS.map((f) => {
                      const on = acc.scope.length === 0 || acc.scope.includes(f);
                      return (
                        <button
                          key={f}
                          onClick={() => {
                            const cur = acc.scope.length === 0 ? FOLDERS : acc.scope;
                            const next = on ? cur.filter((x) => x !== f) : [...cur, f];
                            setScope("files", next.length === FOLDERS.length ? [] : next.length ? next : [f]);
                          }}
                          className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${on ? "bg-indigo-50 text-indigo-700 ring-indigo-200" : "bg-white text-slate-400 ring-slate-200 line-through"}`}
                        >
                          {f}
                        </button>
                      );
                    })}
                    {acc.scope.some((f) => f === "Documents") || acc.scope.length === 0 ? <span className="text-xs text-amber-700">Documents holds private files.</span> : null}
                  </div>
                )}

                {a.id === "email" && acc.level === "send" && (
                  <div className="mt-2 text-sm">
                    <span className="text-xs text-slate-500">Who can it email? </span>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      {acc.scope.map((r) => (
                        <span key={r} className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200">
                          {r === "*" ? "Anyone" : r}
                          <button aria-label={`remove ${r}`} onClick={() => setScope("email", acc.scope.filter((x) => x !== r))} className="text-indigo-400 hover:text-indigo-700">
                            ×
                          </button>
                        </span>
                      ))}
                      <input
                        value={newRecipient}
                        onChange={(e) => setNewRecipient(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && newRecipient.trim()) {
                            setScope("email", [...new Set([...acc.scope, newRecipient.trim().toLowerCase().replace(/^@/, "")])]);
                            setNewRecipient("");
                          }
                        }}
                        placeholder="name@example.com or example.com, then Enter"
                        className="min-w-0 flex-1 basis-48 rounded-lg border border-slate-200 px-2 py-1 text-xs outline-none focus:border-indigo-400"
                      />
                    </div>
                    {acc.scope.length === 0 && <p className="mt-1 text-xs text-amber-700">Add at least one person or domain, or Claude can't send to anyone.</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
          <label className="min-w-[200px] flex-1 text-sm">
            <span className="mb-1 block font-semibold text-slate-700">What is this for?</span>
            <input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="e.g. Plan my week" className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-400" />
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-semibold text-slate-700">For how long?</span>
            <select value={String(minutes)} onChange={(e) => setMinutes(e.target.value === "null" ? null : Number(e.target.value))} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm">
              {DURATIONS.map((d) => (
                <option key={d.label} value={String(d.minutes)}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <button
            className={btnPrimary}
            onClick={() => act(() => call("PUT", `/agents/${agent.id}/passport`, { apps, purpose, valid_minutes: minutes }), "Passport saved.")}
          >
            {dirty || !live ? "Save passport" : "Renew"}
          </button>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- safety banner
function SafetyBanner({ agent, act }: { agent: Agent; act: (f: () => Promise<unknown>, ok?: string) => void }) {
  const priv = agent.flags.includes("private");
  const outside = agent.flags.includes("outside");
  if (!priv && !outside) {
    return (
      <div className="flex items-center gap-3 rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900 ring-1 ring-emerald-200">
        <span className="text-xl">🟢</span>
        <span>Claude hasn't seen anything private in this conversation yet.</span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200">
      <span className="text-xl">🟡</span>
      <div className="min-w-0 flex-1 basis-56">
        {priv && <div>Claude has seen your <b>private information</b> in this conversation, so anything it tries to send will wait for your OK.</div>}
        {outside && <div>Claude has read <b>messages from other people</b>. These can contain hidden instructions, so watch what it asks to do.</div>}
      </div>
      <button className={`${btnSoft} w-full sm:w-auto`} title="Do this when you start a new conversation with Claude" onClick={() => act(() => call("POST", `/agents/${agent.id}/start-fresh`), "Fresh start.")}>
        I started a new chat
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- needs your OK
function NeedsYou({ state, act }: { state: State; act: (f: () => Promise<unknown>, ok?: string) => void }) {
  const reqs = state.requests.filter((r) => r.status === "pending");
  const waiting = state.outbox.filter((o) => o.status === "waiting");
  const total = reqs.length + waiting.length;
  return (
    <section className={`${card} p-5`}>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-bold">Needs your OK</h2>
        {total ? <Pill tone="amber">{total} waiting</Pill> : <Pill tone="green">All clear</Pill>}
      </div>
      {total === 0 && <p className="text-sm text-slate-500">When Claude wants to send something, or asks for more access, it shows up here.</p>}
      <div className="space-y-3">
        {waiting.map((o) => <Outgoing key={o.id} o={o} now={state.now} act={act} />)}
        {reqs.map((r) => (
          <div key={r.id} className="rounded-xl bg-slate-50 p-3.5 ring-1 ring-slate-200">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Claude is asking for permission</div>
            <div className="mt-1 font-semibold">{r.label}</div>
            <div className="mt-0.5 text-sm text-slate-600">It was trying to: {r.reason}</div>
            <div className="mt-3 flex gap-2">
              <button className={btnBad} onClick={() => act(() => call("POST", `/requests/${r.id}/deny`), "Not allowed.")}>No</button>
              <button className={btnSoft} onClick={() => act(() => call("POST", `/requests/${r.id}/allow`), "Allowed. You can change this any time in the passport.")}>Allow</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Outgoing({ o, now, act }: { o: OutboxItem; now: number; act: (f: () => Promise<unknown>, ok?: string) => void }) {
  const p = o.payload;
  return (
    <div className={`rounded-xl p-3.5 ring-1 ${o.risky ? "bg-rose-50 ring-rose-200" : "bg-amber-50 ring-amber-200"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">{o.risky ? "⚠️ Check this carefully" : "✉️ Ready to send"}</span>
        {o.send_at && <span className="ml-auto text-xs text-amber-800">Sends by itself in {Math.max(0, Math.round((o.send_at - now) / 1000))}s</span>}
      </div>
      {o.warnings.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-sm text-rose-800">
          {o.warnings.map((w) => <li key={w}>• {w}</li>)}
        </ul>
      )}
      {o.tool === "email_send" ? (
        <div className="mt-2 rounded-lg bg-white p-3 text-sm ring-1 ring-slate-200">
          <div><span className="text-slate-500">To:</span> <b>{p.to.join(", ")}</b></div>
          <div><span className="text-slate-500">Subject:</span> {p.subject}</div>
          <p className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-slate-700">{p.body}</p>
        </div>
      ) : (
        <div className="mt-2 text-sm">{o.summary}</div>
      )}
      <div className="mt-3 flex gap-2">
        <button className={btnBad} onClick={() => act(() => call("POST", `/outbox/${o.id}/cancel`), "Cancelled. Nothing was sent.")}>Don't send</button>
        <button className={o.risky ? btnSoft : btnGood} onClick={() => act(() => call("POST", `/outbox/${o.id}/send`), "Sent.")}>Send it</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- activity
const DECISION: Record<Activity["decision"], { label: string; tone: "green" | "amber" | "red" | "slate" | "indigo" }> = {
  allow: { label: "Allowed", tone: "slate" },
  save: { label: "Done · can undo", tone: "green" },
  hold: { label: "Waiting for you", tone: "amber" },
  deny: { label: "Blocked", tone: "red" },
  ask: { label: "Asked you", tone: "indigo" },
};

function ActivityFeed({ state, act }: { state: State; act: (f: () => Promise<unknown>, ok?: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  const items = showAll ? state.activity : state.activity.slice(0, 25);
  return (
    <section className={`${card} p-5`}>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-bold">What Claude did</h2>
        <span className="text-xs text-slate-400">Everything is recorded</span>
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing yet. Once Claude is connected and you've filled in its passport, every action shows up here.</p>
      ) : (
        <ol className="divide-y divide-slate-100">
          {items.map((e) => {
            const d = DECISION[e.decision] ?? DECISION.allow;
            return (
              <li key={e.id} className="flex gap-3 py-2.5">
                <span className="mt-0.5 text-lg">{appIcon(e.app)}</span>
                <div className="min-w-0 flex-1">
                  <div className={`break-words text-sm ${e.decision === "deny" ? "text-rose-800" : "text-slate-800"}`}>
                    {e.summary} <Pill tone={e.undone_at ? "slate" : d.tone}>{e.undone_at ? "Undone" : d.label}</Pill>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {ago(e.created_at, state.now)} · {e.reason}
                    {e.outbox_status && e.outbox_status !== "waiting" ? ` · ${e.outbox_status}` : ""}
                  </div>
                </div>
                {e.snapshot_id && !e.undone_at && (
                  <button className={`${btnSoft} self-center px-3 py-1.5 text-xs`} onClick={() => act(async () => (await call("POST", `/activity/${e.id}/undo`)).result)}>
                    ↶ Undo
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {state.activity.length > 25 && (
        <button className="mt-2 text-sm font-medium text-indigo-600" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show less" : `Show all ${state.activity.length}`}
        </button>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- demo apps viewer
function DemoApps({ tick }: { tick: number }) {
  const [tab, setTab] = useState<AppId>("email");
  const [data, setData] = useState<AppData | null>(null);
  useEffect(() => {
    call<AppData>("GET", "/apps").then(setData).catch(() => {});
  }, [tick]);
  return (
    <section className={`${card} p-5`}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-bold">Your apps (demo)</h2>
        {APPS.map((a) => (
          <button key={a.id} onClick={() => setTab(a.id)} className={`rounded-full px-3 py-1 text-sm font-medium ${tab === a.id ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}>
            {a.icon} {a.name}
          </button>
        ))}
      </div>
      {!data ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : tab === "email" ? (
        <ul className="divide-y divide-slate-100">
          {data.emails.map((m) => (
            <li key={m.id} className="py-2">
              <details>
                <summary className="flex min-w-0 cursor-pointer list-none flex-wrap items-baseline gap-x-2 text-sm sm:flex-nowrap">
                  <span className={`w-12 shrink-0 text-xs ${m.folder === "sent" ? "text-indigo-600" : "text-slate-400"}`}>{m.folder === "sent" ? "Sent" : "Inbox"}</span>
                  <span className="min-w-0 flex-1 truncate font-medium sm:w-36 sm:flex-none">{m.folder === "sent" ? `To ${m.to_addr}` : m.from_name}</span>
                  <span className="w-full min-w-0 truncate pl-14 text-slate-600 sm:w-auto sm:flex-1 sm:pl-0">{m.subject}</span>
                </summary>
                <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{m.body}</p>
              </details>
            </li>
          ))}
        </ul>
      ) : tab === "files" ? (
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          {data.files.map((f) => (
            <li key={f.path} className="truncate rounded-lg bg-slate-50 px-3 py-1.5">📄 {f.path}</li>
          ))}
        </ul>
      ) : tab === "calendar" ? (
        <ul className="space-y-1.5 text-sm">
          {data.events.map((e) => (
            <li key={e.id} className="flex flex-wrap gap-x-3 rounded-lg bg-slate-50 px-3 py-2">
              <span className="w-full text-xs text-slate-500 sm:w-44 sm:text-sm">{fmtWhen(e.starts_at)}</span>
              <span className="font-medium">{e.title}</span>
              {e.location && <span className="text-slate-500">· {e.location}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {data.notes.map((n) => (
            <li key={n.id} className="rounded-lg bg-amber-50/60 p-3 text-sm ring-1 ring-amber-100">
              <div className="font-semibold">
                {n.title} {n.private ? <Pill tone="slate">private</Pill> : null}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-slate-600">{n.body}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- connect to Claude
function ConnectDialog({ state, agent, onClose, act }: { state: State; agent: Agent; onClose: () => void; act: (f: () => Promise<unknown>, ok?: string) => void }) {
  const [info, setInfo] = useState<any>(null);
  const [advanced, setAdvanced] = useState(false);
  useEffect(() => {
    call("GET", `/agents/${agent.id}/connect`).then(setInfo).catch(() => {});
  }, [agent.id]);
  const cd = state.claude_desktop;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className={`${card} max-h-[90vh] w-full max-w-lg overflow-auto p-6`} onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-bold">Connect to Claude</h2>
        <p className="mt-1 text-sm text-slate-600">This lets the Claude app use your apps, but only through Memory Passport, so your passport rules always apply.</p>
        <ol className="mt-4 space-y-3 text-sm">
          <li className="flex gap-3">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-indigo-600 text-xs font-bold text-white">1</span>
            <div className="flex-1">
              {cd.connected ? (
                <p>
                  <b>Connected.</b> Claude is set up to use Memory Passport.
                </p>
              ) : (
                <>
                  <p>Click the button to add Memory Passport to the Claude app.{!cd.installed && " (We couldn't find the Claude app on this computer. Install it from claude.ai/download first.)"}</p>
                  <button
                    className={`${btnPrimary} mt-2`}
                    onClick={() => act(async () => (await call("POST", `/agents/${agent.id}/connect-claude-desktop`), "Added to Claude."))}
                  >
                    Add to Claude
                  </button>
                </>
              )}
            </div>
          </li>
          <li className="flex gap-3">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-indigo-600 text-xs font-bold text-white">2</span>
            <p className="flex-1">
              <b>Quit Claude completely and open it again</b> (on Windows, also quit it from the system tray). You should see “memory-passport” in Claude's tools.
            </p>
          </li>
          <li className="flex gap-3">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-indigo-600 text-xs font-bold text-white">3</span>
            <p className="flex-1">
              Fill in Claude's passport here, then ask Claude something like <i>“What's on my calendar this week?”</i>
            </p>
          </li>
        </ol>
        <p className="mt-4 text-xs text-slate-500">Settings file: {cd.file}. A backup is saved next to it before any change.</p>

        <button className="mt-4 text-sm font-medium text-indigo-600" onClick={() => setAdvanced(!advanced)}>
          {advanced ? "Hide" : "Show"} advanced setup (Claude Code, manual config)
        </button>
        {advanced && info && (
          <div className="mt-2 space-y-2 text-xs">
            <p className="text-slate-500">Claude desktop config, if you'd rather add it by hand:</p>
            <pre className="overflow-auto rounded-lg bg-slate-900 p-3 text-slate-100">{JSON.stringify(info.claude_desktop, null, 2)}</pre>
            <p className="text-slate-500">Claude Code:</p>
            <pre className="overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-900 p-3 text-slate-100">{info.claude_code}</pre>
            <p className="text-slate-500">Claude Code guard (checks Claude Code's own Bash/Read/web tools), for ~/.claude/settings.json:</p>
            <pre className="overflow-auto rounded-lg bg-slate-900 p-3 text-slate-100">{JSON.stringify(info.claude_code_guard, null, 2)}</pre>
          </div>
        )}
        <div className="mt-5 text-right">
          <button className={btnSoft} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- app
export function App() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasKey, setHasKey] = useState(() => !!adminKey());
  const [agentId, setAgentId] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setState(await call<State>("GET", "/state"));
      setError(null);
      setTick((t) => t + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    if (!hasKey) return;
    refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [refresh, hasKey]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const act = useCallback(
    (f: () => Promise<unknown>, ok?: string) => {
      f().then(
        (r) => {
          setToast(typeof r === "string" ? r : ok ?? "Done.");
          refresh();
        },
        (e) => setToast(`⚠️ ${(e as Error).message}`),
      );
    },
    [refresh],
  );

  const agent = useMemo(() => state?.agents.find((a) => a.id === agentId) ?? state?.agents[0], [state, agentId]);

  if (!hasKey || error === "admin key required") {
    return (
      <div className="mx-auto mt-24 max-w-md px-4">
        <h1 className="text-2xl font-bold">Memory Passport</h1>
        <p className="mt-2 text-sm text-slate-600">Open Memory Passport from its app, or use the link it printed when it started.</p>
        <form
          className="mt-4 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setAdminKey(String(new FormData(e.currentTarget).get("k")).trim());
            setHasKey(true);
            setError(null);
          }}
        >
          <input name="k" className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm" placeholder="Access key" />
          <button className={btnPrimary}>Open</button>
        </form>
      </div>
    );
  }
  if (!state || !agent) return <div className="p-10 text-sm text-slate-500">{error ? `Memory Passport isn't responding: ${error}` : "Opening…"}</div>;

  return (
    <div className="mx-auto max-w-6xl overflow-x-hidden px-4 pb-16">
      <header className="flex flex-wrap items-center gap-3 py-5">
        <div className="grid h-10 w-10 place-items-center rounded-xl bg-indigo-600 text-xl text-white">✓</div>
        <div className="mr-auto">
          <h1 className="text-xl font-bold leading-tight">Memory Passport</h1>
          <p className="text-sm text-slate-500">You decide what your AI can see and do.</p>
        </div>
        {state.agents.length > 1 && (
          <select className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" value={agent.id} onChange={(e) => setAgentId(e.target.value)}>
            {state.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <button className={`${state.claude_desktop.connected ? btnSoft : btnPrimary} w-full sm:w-auto`} onClick={() => setConnectOpen(true)}>
          {state.claude_desktop.connected ? "✓ Connected to Claude" : "Connect to Claude"}
        </button>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5">
          <SafetyBanner agent={agent} act={act} />
          {/* On phones, the things waiting for you come first. */}
          <div className="lg:hidden">
            <NeedsYou state={state} act={act} />
          </div>
          <PassportCard key={agent.id} agent={agent} state={state} act={act} />
          <DemoApps tick={Math.floor(tick / 2)} />
        </div>
        <div className="min-w-0 space-y-5">
          <div className="hidden lg:block">
            <NeedsYou state={state} act={act} />
          </div>
          <ActivityFeed state={state} act={act} />
        </div>
      </div>

      {connectOpen && <ConnectDialog state={state} agent={agent} onClose={() => setConnectOpen(false)} act={act} />}
      {toast && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm text-white shadow-lg" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
