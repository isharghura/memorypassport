import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity as ActivityIcon, AppWindow, Brain, Home, Inbox, ListTodo, Loader2, LogOut, OctagonPause, ScrollText, Settings as SettingsIcon, ShieldCheck,
} from 'lucide-react';
import { base44 } from '@/api/base44Client';
import { call, list } from '@/api/passport';
import { LogoMark } from '@/components/Logo';
import { Button, ErrorState, Switch, cx } from '@/components/ui';
import { useToast } from '@/components/toast';
import { invoke, isDesktop, listen } from '@/lib/desktop';
import { agentState, kindLabel } from './common';

const NOTIFIED_KEY = 'mp.notified_approvals';

const PassportCtx = createContext(null);
export const usePassport = () => useContext(PassportCtx);

const NAV = [
  { to: '/app', label: 'Overview', icon: Home, end: true },
  { to: '/app/memory', label: 'Memory', icon: Brain },
  { to: '/app/instructions', label: 'Instructions', icon: ScrollText },
  { to: '/app/apps', label: 'Connected Apps', icon: AppWindow },
  { to: '/app/permissions', label: 'Permissions', icon: ShieldCheck },
  { to: '/app/approvals', label: 'Approvals', icon: Inbox, badge: 'pending' },
  { to: '/app/activity', label: 'Activity', icon: ActivityIcon },
  { to: '/app/tasks', label: 'Tasks', icon: ListTodo },
  { to: '/app/settings', label: 'Settings', icon: SettingsIcon },
];

export default function AppShell() {
  const toast = useToast();
  const [user, setUser] = useState(undefined);
  const [boot, setBoot] = useState(null);
  const [bootError, setBootError] = useState(null);
  const [settings, setSettings] = useState(null);
  const [agents, setAgents] = useState([]);
  const [pending, setPending] = useState(0);
  const [pendingItems, setPendingItems] = useState([]);
  const [revs, setRevs] = useState({});
  const [pausing, setPausing] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const main = useRef(null);

  useEffect(() => {
    base44.auth.me()
      .then((u) => setUser(u))
      .catch(() => base44.auth.redirectToLogin(window.location.href));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const d = await call('bootstrap');
      setBoot(d);
      setSettings(d?.settings || {});
      setAgents(list(d?.agents, 'agents'));
      setPending(d?.counts?.pending ?? 0);
      setBootError(null);
      return d;
    } catch (e) {
      setBootError(e);
      return null;
    }
  }, []);

  useEffect(() => { if (user) refresh(); }, [user, refresh]);

  const refreshAgents = useCallback(async () => {
    const d = await call('agents.list');
    const a = list(d, 'agents');
    setAgents(a);
    return a;
  }, []);

  const updateSettings = useCallback(async (patch) => {
    const d = await call('settings.update', patch);
    const fromServer = d?.settings || (d && typeof d === 'object' && 'global_pause' in d ? d : null);
    setSettings((prev) => fromServer || { ...prev, ...patch });
    return fromServer || patch;
  }, []);

  // ---- Desktop (Tauri) bridge: tray state + native approval notifications ----
  const trayRef = useRef({ paused: false, pending: 0, agents: [], recent: [] });
  trayRef.current.paused = !!settings?.global_pause;
  trayRef.current.pending = pending;
  trayRef.current.agents = agents;

  const pushTray = useCallback(() => {
    if (!isDesktop) return;
    const s = trayRef.current;
    invoke('update_tray_state', {
      state: {
        paused: s.paused,
        pending: s.pending,
        apps: s.agents.map((a) => ({ name: a.name, status: agentState(a), last_seen_at: a.last_seen_at || null })),
        recent: s.recent,
      },
    }).catch(() => {});
  }, []);

  useEffect(() => { if (boot) pushTray(); }, [boot, settings?.global_pause, pending, agents, pushTray]);

  // ---- Desktop: run approved device actions (e.g. LinkedIn messages) on this Mac ----
  // The server re-checks and hands each approved action to exactly one claimer; we never retry a claimed action.
  const localSeen = useRef(new Set());
  const runLocal = useCallback(async (item) => {
    if (localSeen.current.has(item.id)) return;
    localSeen.current.add(item.id);
    let claimed;
    try {
      claimed = await call('local_actions.claim', { id: item.id });
    } catch (e) {
      // Transient (rate limit / network): try again on the next pulse. Definitive refusals (already claimed, expired, blocked) are final.
      if (['rate_limited', 'network', 'internal'].includes(e?.code)) localSeen.current.delete(item.id);
      return;
    }
    let res;
    try {
      res = await invoke('run_local_action', { actionType: claimed.action_type, params: claimed.params });
    } catch (e) {
      res = { ok: false, detail: `Desktop app could not run it: ${String(e?.message || e).slice(0, 200)}` };
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await call('local_actions.complete', { id: item.id, ok: !!res?.ok, detail: res?.detail || '' });
        break;
      } catch (e) {
        if (e?.code !== 'rate_limited') break;
        await new Promise((r) => { setTimeout(r, 2000 * (attempt + 1)); });
      }
    }
    if (res?.ok) toast.success(`${item.agent_name || 'An app'}: ${res.detail || 'done'}`);
    else toast.error(new Error(`${item.agent_name || 'An app'}: ${res?.detail || 'action failed'}`));
  }, [toast]);

  // One cheap `pulse` poll drives the pending badge, pause state, page refreshes (via revs), tray and notifications.
  // Pages watch `revs` instead of polling on their own, which keeps us under Base44's per-user read rate limit.
  useEffect(() => {
    if (!user || !boot) return undefined;
    let n = 0;
    let busy = false;
    const tick = async () => {
      if (busy || (document.hidden && !isDesktop)) return;
      busy = true;
      n += 1;
      try {
        const p = await call('pulse');
        const items = p?.pending ?? [];
        setPending(items.length);
        setPendingItems(items);
        setRevs((prev) => (JSON.stringify(prev) === JSON.stringify(p?.revs) ? prev : (p?.revs ?? {})));
        setSettings((prev) => (prev && !!prev.global_pause !== !!p?.paused ? { ...prev, global_pause: !!p?.paused } : prev));
        if (!isDesktop) return;
        const seen = new Set(JSON.parse(localStorage.getItem(NOTIFIED_KEY) || '[]'));
        const fresh = items.filter((a) => !seen.has(a.id));
        for (const a of fresh) {
          seen.add(a.id);
          invoke('notify_approval', { id: a.id, appName: a.agent_name || 'An app', kindLabel: kindLabel(a) }).catch(() => {});
        }
        if (fresh.length) localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...seen].slice(-300)));
        for (const la of p?.local_ready ?? []) runLocal(la);
        if (n % 6 === 1) {
          const acts = list(await call('activity.list', { limit: 5 }), 'activity', 'items');
          trayRef.current.recent = acts.slice(0, 5).map((x) => `${x.actor || 'You'}: ${x.summary || x.type}`.slice(0, 80));
          setAgents(list(await call('agents.list'), 'agents'));
        }
        pushTray();
      } catch { /* badge/tray only */ } finally { busy = false; }
    };
    tick();
    const t = setInterval(tick, 5000);
    return () => clearInterval(t);
  }, [user, boot, pushTray, runLocal]);

  useEffect(() => {
    if (!isDesktop) return undefined;
    const offNav = listen('mp://navigate', (p) => {
      const path = typeof p === 'string' ? p : p?.path;
      if (!path) return;
      navigate(path.startsWith('/app/approvals') && !path.includes('?') ? '/app/approvals?focus=newest' : path);
    });
    const offPause = listen('mp://set-pause', async (p) => {
      const v = typeof p === 'boolean' ? p : !!(p?.global_pause ?? p?.paused);
      try {
        await updateSettings({ global_pause: v });
        toast[v ? 'info' : 'success'](v ? 'All app access paused' : 'App access resumed');
        refresh();
      } catch (e) { toast.error(e); }
    });
    return () => { offNav(); offPause(); };
  }, [navigate, updateSettings, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { main.current?.scrollTo(0, 0); }, [location.pathname]);

  const togglePause = async (v) => {
    setPausing(true);
    try {
      await updateSettings({ global_pause: v });
      toast[v ? 'info' : 'success'](v ? 'All app access paused' : 'App access resumed');
    } catch (e) { toast.error(e); } finally { setPausing(false); }
  };

  const ctx = useMemo(() => ({
    user, boot, settings, agents, pending, setPending, pendingItems, revs, refresh, refreshAgents, setAgents, updateSettings, setSettings,
  }), [user, boot, settings, agents, pending, pendingItems, revs, refresh, refreshAgents, updateSettings]);

  if (user === undefined || (!boot && !bootError)) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-50">
        <div className="flex items-center gap-3 text-[13px] text-zinc-500">
          <LogoMark className="h-6 w-6" />
          <Loader2 className="h-4 w-4 animate-spin" /> Opening your passport…
        </div>
      </div>
    );
  }

  if (!boot && bootError) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-50 px-6">
        <div className="w-full max-w-lg">
          <div className="mb-4 flex items-center gap-2"><LogoMark className="h-6 w-6" /><span className="font-semibold">Memory Passport</span></div>
          <ErrorState error={bootError} onRetry={refresh} />
          <p className="mt-3 text-[12.5px] text-zinc-500">Signed in as {user?.email}. <button className="underline" onClick={() => base44.auth.logout('/')}>Sign out</button></p>
        </div>
      </div>
    );
  }

  const paused = !!settings?.global_pause;

  return (
    <PassportCtx.Provider value={ctx}>
      <div className="flex h-screen overflow-hidden bg-zinc-50/70">
        <aside className="flex w-[232px] shrink-0 flex-col border-r border-zinc-200 bg-white">
          <NavLink to={isDesktop ? '/app' : '/'} className={cx('flex items-center gap-2 px-4', isDesktop ? 'h-12' : 'h-14')} data-tauri-drag-region={isDesktop ? '' : undefined}>
            <LogoMark className="h-6 w-6" />
            <span className="text-[14px] font-semibold tracking-tight">Memory Passport</span>
          </NavLink>
          <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) => cx(
                  'flex items-center gap-2.5 rounded-md px-2.5 py-[7px] text-[13px] font-medium transition-colors',
                  isActive ? 'bg-zinc-100 text-zinc-900' : 'text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900',
                )}
              >
                <n.icon className="h-4 w-4 text-zinc-500" />
                <span className="flex-1">{n.label}</span>
                {n.badge === 'pending' && pending > 0 && (
                  <span className="min-w-[18px] rounded-full bg-indigo-600 px-1.5 text-center text-[11px] font-semibold leading-[18px] text-white">{pending}</span>
                )}
              </NavLink>
            ))}
          </nav>
          <div className="border-t border-zinc-200 p-3">
            <div className={cx('flex items-center justify-between rounded-lg border px-3 py-2.5', paused ? 'border-rose-200 bg-rose-50' : 'border-zinc-200')}>
              <div className="flex items-center gap-2">
                <OctagonPause className={cx('h-4 w-4', paused ? 'text-rose-600' : 'text-zinc-400')} />
                <div>
                  <p className="text-[12.5px] font-medium text-zinc-900">Pause all apps</p>
                  <p className="text-[11px] text-zinc-500">{paused ? 'All access blocked' : 'Apps can connect'}</p>
                </div>
              </div>
              <Switch checked={paused} onChange={togglePause} disabled={pausing} tone="red" label="Pause all apps" />
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 px-1">
              <div className="min-w-0">
                <p className="truncate text-[12.5px] font-medium text-zinc-800">{settings?.display_name || user?.full_name || 'Your passport'}</p>
                <p className="truncate text-[11.5px] text-zinc-500">{user?.email}</p>
              </div>
              <button className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" title="Sign out" onClick={() => base44.auth.logout('/')}>
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {paused && (
            <div className="flex items-center justify-between gap-4 bg-rose-600 px-6 py-2 text-[13px] text-white">
              <span className="flex items-center gap-2 font-medium"><OctagonPause className="h-4 w-4" /> Global pause is on — every connected app is blocked from memory and actions.</span>
              <Button size="xs" variant="secondary" onClick={() => togglePause(false)} loading={pausing}>Resume access</Button>
            </div>
          )}
          {bootError && (
            <div className="px-8 pt-4"><ErrorState error={bootError} onRetry={refresh} /></div>
          )}
          <main ref={main} className="flex-1 overflow-y-auto scrollbar-thin">
            <div className="mx-auto max-w-[1120px] px-8 py-8">
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    </PassportCtx.Provider>
  );
}
