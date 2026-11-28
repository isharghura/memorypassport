import { useCallback, useEffect, useMemo, useState } from "react";
import { adminKey, call, setAdminKey, type Agent, type Event, type Grants, type Lease, type OutboxItem, type State } from "./api";

const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};
const fmtLeft = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
};

function Badge({ tone, children }: { tone: "green" | "amber" | "red" | "blue" | "slate" | "violet"; children: React.ReactNode }) {
  const map = {
    green: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
    amber: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
    red: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
    blue: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
    violet: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
    slate: "bg-slate-500/15 text-slate-300 ring-slate-500/30",
  };
  return <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${map[tone]}`}>{children}</span>;
}

function Panel({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60">
      <header className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
        <h2 className="text-sm font-semibold tracking-wide text-slate-200">{title}</h2>
        {right}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

const btn = "rounded-md px-2.5 py-1 text-xs font-medium transition disabled:opacity-40";
const btnPrimary = `${btn} bg-emerald-500 text-slate-950 hover:bg-emerald-400`;
const btnGhost = `${btn} border border-slate-700 text-slate-200 hover:bg-slate-800`;
const btnDanger = `${btn} border border-rose-500/40 text-rose-300 hover:bg-rose-500/10`;

// ---------------- Lease editor ----------------
function GrantEditor({ grants, onChange, tables }: { grants: Grants; onChange: (g: Grants) => void; tables: string[] }) {
  const set = <K extends keyof Grants>(k: K, v: Grants[K]) => onChange({ ...grants, [k]: v });
  const list = (k: "db_tables" | "file_paths" | "email_domains", placeholder: string) => (
    <input
      className="mono mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs"
      value={grants[k].join(", ")}
      placeholder={placeholder}
      onChange={(e) => set(k, e.target.value.split(",").map((s) => s.trim()).filter(Boolean))}
    />
  );
  const box = (k: keyof Grants, label: string) => (
    <label className="flex items-center gap-1.5 text-xs">
      <input type="checkbox" checked={grants[k] as boolean} onChange={(e) => set(k, e.target.checked as any)} className="accent-emerald-500" />
      {label}
    </label>
  );
  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">Database</div>
        <div className="flex gap-4">{box("db_read", "read")}{box("db_write", "write")}</div>
        {list("db_tables", `tables: ${tables.join(", ")} or *`)}
      </div>
      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">Files</div>
        <div className="flex gap-4">{box("files_read", "read")}{box("files_write", "write")}</div>
        {list("file_paths", "path prefixes, e.g. src  (or *)")}
      </div>
      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">Email (always via outbox)</div>
        {box("email_send", "send")}
        {list("email_domains", "recipient domains, e.g. acme.io")}
      </div>
      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">Issue tracker (untrusted)</div>
        {box("issues_read", "read")}
      </div>
    </div>
  );
}

function GrantSummary({ g }: { g: Grants }) {
  const parts: string[] = [];
  if (g.db_read || g.db_write) parts.push(`db ${[g.db_read && "read", g.db_write && "write"].filter(Boolean).join("+")} → ${g.db_tables.join(", ") || "none"}`);
  if (g.files_read || g.files_write) parts.push(`files ${[g.files_read && "read", g.files_write && "write"].filter(Boolean).join("+")} → ${g.file_paths.join(", ") || "none"}`);
  if (g.email_send) parts.push(`email → ${g.email_domains.join(", ") || "none"}`);
  if (g.issues_read) parts.push("issues read");
  return (
    <ul className="mono space-y-0.5 text-xs text-slate-300">
      {parts.length ? parts.map((p) => <li key={p}>• {p}</li>) : <li className="text-slate-500">nothing granted</li>}
    </ul>
  );
}

function LeasePanel({ state, agent, tables, act }: { state: State; agent: Agent; tables: string[]; act: (f: () => Promise<unknown>) => void }) {
  const [task, setTask] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Lease | null>(null);
  const [minutes, setMinutes] = useState(60);
  const active = state.leases.find((l) => l.agent_id === agent.id && l.status === "active");
  const pending = state.access_requests.filter((r) => r.agent_id === agent.id && r.status === "pending");

  const propose = async () => {
    setBusy(true);
    try {
      const l = await call<Lease>("POST", "/leases/propose", { agent_id: agent.id, task });
      setDraft(l);
      setMinutes(l.duration_minutes);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Panel title="Active lease" right={active ? <Badge tone="green">live</Badge> : <Badge tone="slate">none</Badge>}>
        {active ? (
          <div className="space-y-2">
            <p className="text-sm text-slate-200">{active.task}</p>
            <GrantSummary g={active.grants} />
            <div className="flex items-center justify-between pt-1 text-xs text-slate-400">
              <span>expires in {fmtLeft((active.expires_at ?? 0) - state.now)}</span>
              <button className={btnDanger} onClick={() => act(() => call("POST", `/leases/${active.id}/revoke`))}>Revoke</button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-400">Agent <b>{agent.name}</b> has no access. Every tool call is denied until you approve a task below.</p>
        )}
      </Panel>

      {pending.length > 0 && (
        <Panel title="Access requests" right={<Badge tone="amber">{pending.length} pending</Badge>}>
          <ul className="space-y-3">
            {pending.map((r) => (
              <li key={r.id} className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-2.5">
                <div className="mono text-xs text-amber-200">{r.need}</div>
                <div className="mt-1 text-xs text-slate-400">{r.reason}</div>
                <div className="mt-2 flex gap-2">
                  <button className={btnGhost} onClick={() => act(() => call("POST", `/access/${r.id}/approve`))}>Grant</button>
                  <button className={btnDanger} onClick={() => act(() => call("POST", `/access/${r.id}/deny`))}>Deny</button>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="New task lease">
        {!draft ? (
          <div className="space-y-2">
            <textarea
              className="h-24 w-full resize-none rounded-md border border-slate-700 bg-slate-950 p-2 text-sm"
              placeholder="e.g. Clean up the QA test accounts in the customers table (issue #42)"
              value={task}
              onChange={(e) => setTask(e.target.value)}
            />
            <button className={btnPrimary} disabled={!task.trim() || busy} onClick={propose}>
              {busy ? "Proposing…" : "Propose least-privilege lease"}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-slate-200">{draft.task}</p>
            <p className="rounded-md bg-slate-950 p-2 text-xs text-slate-400">
              <Badge tone={draft.source === "claude" ? "violet" : "slate"}>{draft.source === "claude" ? "proposed by Claude" : "heuristic"}</Badge>{" "}
              {draft.rationale}
            </p>
            <GrantEditor grants={draft.grants} tables={tables} onChange={(g) => setDraft({ ...draft, grants: g })} />
            <label className="flex items-center gap-2 text-xs">
              Duration
              <input type="number" min={1} className="w-20 rounded-md border border-slate-700 bg-slate-950 px-2 py-1" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
              minutes
            </label>
            <div className="flex gap-2">
              <button
                className={btnPrimary}
                onClick={() =>
                  act(async () => {
                    await call("POST", `/leases/${draft.id}/approve`, { grants: draft.grants, duration_minutes: minutes });
                    setDraft(null);
                    setTask("");
                  })
                }
              >
                Approve once
              </button>
              <button className={btnGhost} onClick={() => setDraft(null)}>Discard</button>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ---------------- Timeline ----------------
const decisionTone = { allow: "blue", snapshot: "green", hold: "amber", deny: "red", ask: "amber" } as const;
const decisionLabel = { allow: "allowed", snapshot: "snapshotted", hold: "held", deny: "denied", ask: "asked you" } as const;

function describeArgs(e: Event) {
  try {
    const a = JSON.parse(e.args);
    if (a.sql) return a.sql;
    if (a.command) return a.command;
    if (a.url) return a.url;
    if (a.file_path) return a.file_path;
    if (a.to) return `to ${a.to.join(", ")} · “${a.subject}”`;
    if (a.path) return a.path;
    if (a.id !== undefined) return `#${a.id}`;
    if (a.need) return a.need;
    return "";
  } catch {
    return "";
  }
}

function Timeline({ events, now, act }: { events: Event[]; now: number; act: (f: () => Promise<unknown>) => void }) {
  return (
    <Panel title="Timeline" right={<span className="text-xs text-slate-500">every call, every decision</span>}>
      {events.length === 0 ? (
        <p className="text-sm text-slate-400">No agent activity yet. Connect an agent and approve a task.</p>
      ) : (
        <ol className="space-y-2">
          {events.map((e) => (
            <li key={e.id} className={`rounded-lg border p-2.5 ${e.decision === "deny" ? "border-rose-500/25 bg-rose-500/5" : "border-slate-800 bg-slate-950/50"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={decisionTone[e.decision as keyof typeof decisionTone] ?? "slate"}>{decisionLabel[e.decision as keyof typeof decisionLabel] ?? e.decision}</Badge>
                <span className="mono text-xs text-slate-200">{e.tool}</span>
                <span className="text-[11px] text-slate-500">{e.agent_name} · {ago(e.created_at, now)}</span>
                <span className="ml-auto flex items-center gap-2">
                  {e.snapshot_id && !e.undone_at && (
                    <button className={btnGhost} onClick={() => act(async () => alert((await call("POST", `/events/${e.id}/undo`)).result))}>↶ Undo</button>
                  )}
                  {e.undone_at && <Badge tone="violet">undone</Badge>}
                  {e.outbox_status && e.outbox_status !== "held" && <Badge tone="slate">{e.outbox_status}</Badge>}
                </span>
              </div>
              {describeArgs(e) && <div className="mono mt-1.5 truncate text-xs text-slate-300" title={describeArgs(e)}>{describeArgs(e)}</div>}
              <div className="mt-1 text-xs text-slate-400">
                {e.reason}
                {e.result ? <span className="text-slate-500"> → {e.result}</span> : null}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

// ---------------- Outbox ----------------
function OutboxPanel({ state, act }: { state: State; act: (f: () => Promise<unknown>) => void }) {
  const held = state.outbox.filter((o) => o.status === "held");
  const done = state.outbox.filter((o) => o.status !== "held").slice(0, 8);
  const Item = ({ o }: { o: OutboxItem }) => (
    <li className={`rounded-lg border p-3 ${o.risk === "high" ? "border-rose-500/40 bg-rose-500/5" : "border-slate-800 bg-slate-950/50"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={o.risk === "high" ? "red" : "amber"}>{o.risk === "high" ? "high risk" : "held"}</Badge>
        <span className="mono text-xs">{o.kind === "email" ? "send_email" : "db_query"}</span>
        <span className="text-[11px] text-slate-500">{o.agent_name} · #{o.id}</span>
        {o.release_at && <span className="ml-auto text-[11px] text-amber-300">auto-sends in {fmtLeft(o.release_at - state.now)}</span>}
      </div>
      {o.risk_reasons.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-rose-200">
          {o.risk_reasons.map((r) => <li key={r}>⚠ {r}</li>)}
        </ul>
      )}
      {o.kind === "email" ? (
        <div className="mt-2 rounded-md bg-slate-950 p-2 text-xs">
          <div><span className="text-slate-500">To:</span> <span className="mono">{o.payload.to.join(", ")}</span></div>
          <div><span className="text-slate-500">Subject:</span> {o.payload.subject}</div>
          <pre className="mono mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-slate-300">{o.payload.body}</pre>
        </div>
      ) : (
        <div className="mt-2 rounded-md bg-slate-950 p-2 text-xs">
          <pre className="mono whitespace-pre-wrap text-slate-200">{o.payload.sql}</pre>
          {o.payload.why && <div className="mt-1 text-slate-500">Not undoable: {o.payload.why}</div>}
        </div>
      )}
      <div className="mt-2 flex gap-2">
        <button className={btnDanger} onClick={() => act(() => call("POST", `/outbox/${o.id}/reject`))}>Reject</button>
        <button className={btnGhost} onClick={() => act(() => call("POST", `/outbox/${o.id}/release`))}>{o.kind === "email" ? "Send" : "Execute"}</button>
      </div>
    </li>
  );
  return (
    <div className="space-y-4">
      <Panel title="Outbox" right={held.length ? <Badge tone="amber">{held.length} waiting</Badge> : <Badge tone="slate">empty</Badge>}>
        {held.length === 0 ? (
          <p className="text-sm text-slate-400">Anything outbound or irreversible waits here. {state.auto_release_seconds === null ? "Auto-send is off: every message waits for you." : `Clean messages auto-send after ${state.auto_release_seconds}s;`} Anything sent after the agent read private or untrusted data waits for you.</p>
        ) : (
          <ul className="space-y-3">{held.map((o) => <Item key={o.id} o={o} />)}</ul>
        )}
        {done.length > 0 && (
          <ul className="mt-4 space-y-1 border-t border-slate-800 pt-3 text-xs text-slate-400">
            {done.map((o) => (
              <li key={o.id} className="flex gap-2">
                <Badge tone={o.status === "released" ? "green" : o.status === "rejected" ? "red" : "slate"}>{o.status}</Badge>
                <span className="truncate">#{o.id} {o.kind === "email" ? `→ ${o.payload.to.join(", ")}` : o.payload.sql}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Delivered mail" right={<span className="text-xs text-slate-500">demo mailbox</span>}>
        {state.mailbox.length === 0 ? (
          <p className="text-sm text-slate-400">Nothing has left the building.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {state.mailbox.map((m) => (
              <li key={m.id} className="rounded-md bg-slate-950 p-2">
                <div className="mono text-slate-300">{m.to}</div>
                <div className="text-slate-400">{m.subject}</div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

// ---------------- Data viewer ----------------
function DataPanel({ tick }: { tick: number }) {
  const [tables, setTables] = useState<string[]>([]);
  const [table, setTable] = useState("customers");
  const [data, setData] = useState<{ rows: any[]; fields: string[] } | null>(null);
  useEffect(() => {
    call("GET", "/data").then((d) => setTables(d.tables)).catch(() => {});
  }, [tick]);
  useEffect(() => {
    if (!tables.includes(table)) {
      setData(null);
      return;
    }
    call("GET", `/data/${table}`).then(setData).catch(() => setData(null));
  }, [table, tables, tick]);
  return (
    <Panel
      title="Live database"
      right={
        <select className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-xs" value={table} onChange={(e) => setTable(e.target.value)}>
          {[...new Set([table, ...tables])].map((t) => <option key={t}>{t}</option>)}
        </select>
      }
    >
      {!data ? (
        <p className="text-sm text-rose-300">Table “{table}” does not exist right now.</p>
      ) : (
        <>
          <div className="mb-2 text-xs text-slate-400">{data.rows.length} rows</div>
          <div className="max-h-80 overflow-auto rounded-md border border-slate-800">
            <table className="mono w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-slate-900 text-slate-400">
                <tr>{data.fields.map((f) => <th key={f} className="px-2 py-1 font-medium">{f}</th>)}</tr>
              </thead>
              <tbody>
                {data.rows.map((r, i) => (
                  <tr key={i} className="border-t border-slate-800/70">
                    {data.fields.map((f) => <td key={f} className="whitespace-nowrap px-2 py-1 text-slate-300">{String(r[f])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Panel>
  );
}

// ---------------- App ----------------
export function App() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [connect, setConnect] = useState<any>(null);
  const [tick, setTick] = useState(0);
  const [hasKey, setHasKey] = useState(() => !!adminKey());

  const refresh = useCallback(async () => {
    try {
      const s = await call<State>("GET", "/state");
      setState(s);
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

  const act = useCallback(
    (f: () => Promise<unknown>) => {
      f().then(refresh, (e) => alert((e as Error).message));
    },
    [refresh],
  );

  const agent = useMemo(() => state?.agents.find((a) => a.id === agentId) ?? state?.agents[0], [state, agentId]);
  const tables = useMemo(() => [...new Set(state?.leases.flatMap((l) => l.grants.db_tables) ?? [])].filter((t) => t !== "*"), [state]);

  if (!hasKey || error === "admin key required") {
    return (
      <div className="mx-auto mt-24 max-w-md px-4">
        <h1 className="text-xl font-semibold">Memory Passport</h1>
        <p className="mt-2 text-sm text-slate-400">Open the dashboard link printed by the gateway, or paste the admin key from <span className="mono">data/admin.key</span>.</p>
        <form
          className="mt-4 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = new FormData(e.currentTarget).get("k") as string;
            setAdminKey(v.trim());
            setHasKey(true);
            setError(null);
          }}
        >
          <input name="k" className="mono flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-sm" placeholder="admin key" />
          <button className={btnPrimary}>Open</button>
        </form>
      </div>
    );
  }

  if (!state || !agent) return <div className="p-8 text-sm text-slate-400">{error ? `Cannot reach gateway: ${error}` : "Connecting…"}</div>;

  return (
    <div className="mx-auto max-w-[1500px] px-4 pb-16">
      <header className="flex flex-wrap items-center gap-3 py-4">
        <div className="flex items-center gap-2">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-slate-800 text-emerald-400">⇌</div>
          <div>
            <h1 className="text-base font-semibold leading-tight">Memory Passport</h1>
            <p className="text-xs text-slate-400">Agents get real access. Nothing irreversible happens without you.</p>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <select className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-sm" value={agent.id} onChange={(e) => setAgentId(e.target.value)}>
            {state.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {agent.taint.length === 0 ? (
            <Badge tone="green">session clean</Badge>
          ) : (
            agent.taint.map((t) => <Badge key={t} tone={t === "private" ? "red" : "amber"}>{t === "private" ? "has read private data" : "has read untrusted content"}</Badge>)
          )}
          {agent.taint.length > 0 && (
            <button className={btnGhost} title="Only do this after starting a fresh agent conversation" onClick={() => act(() => call("POST", `/agents/${agent.id}/clear-taint`))}>
              Clear (new conversation)
            </button>
          )}
          <button className={btnGhost} onClick={async () => setConnect(await call("GET", `/agents/${agent.id}/connect`))}>Connect agent</button>
          <button
            className={btnGhost}
            onClick={() => {
              const name = prompt("Agent name (e.g. Cursor, Codex)");
              if (name) act(async () => setConnect((await call("POST", "/agents", { name })).connect));
            }}
          >
            + Agent
          </button>
        </div>
      </header>

      {connect && (
        <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-xs">
          <div className="flex items-center justify-between">
            <b className="text-emerald-300">Connect via MCP</b>
            <button className={btnGhost} onClick={() => setConnect(null)}>Close</button>
          </div>
          <p className="mt-2 text-slate-400">Claude Code:</p>
          <pre className="mono mt-1 overflow-auto rounded-md bg-slate-950 p-2 text-slate-200">{connect.claude_code}</pre>
          <p className="mt-2 text-slate-400">Other MCP clients (JSON):</p>
          <pre className="mono mt-1 overflow-auto rounded-md bg-slate-950 p-2 text-slate-200">{JSON.stringify(connect.json, null, 2)}</pre>
          <p className="mt-3 text-slate-400">
            Claude Code guard: merge into <span className="mono">~/.claude/settings.json</span> so Claude's own Bash, Read, WebFetch and other MCP tools are checked too:
          </p>
          <pre className="mono mt-1 overflow-auto rounded-md bg-slate-950 p-2 text-slate-200">{JSON.stringify(connect.guard_hook, null, 2)}</pre>
          <p className="mt-2 text-amber-200">{connect.note}</p>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)_380px]">
        <LeasePanel state={state} agent={agent} tables={tables.length ? tables : ["customers", "orders"]} act={act} />
        <div className="space-y-4">
          <Timeline events={state.events} now={state.now} act={act} />
          <DataPanel tick={Math.floor(tick / 2)} />
        </div>
        <div className="lg:col-span-2 xl:col-span-1">
          <OutboxPanel state={state} act={act} />
        </div>
      </div>
    </div>
  );
}
