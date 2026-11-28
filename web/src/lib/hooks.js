import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from '@/api/passport';

/**
 * Load an op; optionally poll, or reload whenever `watch` changes (e.g. a server revision from `pulse`).
 * Returns { data, error, loading, reload, setData }. Polling pauses while the tab is hidden and never overlaps requests.
 */
export function useOp(op, args, { poll, watch, enabled = true } = {}) {
  const [data, setData] = useState(undefined);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(enabled);
  const key = JSON.stringify(args || {});
  const inflight = useRef(false);
  const mounted = useRef(true);

  const reload = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    try {
      const d = await call(op, JSON.parse(key));
      if (mounted.current) { setData(d); setError(null); }
    } catch (e) {
      if (mounted.current) setError(e);
    } finally {
      inflight.current = false;
      if (mounted.current) setLoading(false);
    }
  }, [op, key]);

  useEffect(() => {
    mounted.current = true;
    if (!enabled) return undefined;
    setLoading(true);
    reload();
    let t;
    if (poll) {
      t = setInterval(() => { if (!document.hidden) reload(); }, poll);
    }
    return () => { mounted.current = false; clearInterval(t); };
  }, [reload, poll, enabled]);

  const lastWatch = useRef(watch);
  useEffect(() => {
    if (lastWatch.current === watch) return;
    lastWatch.current = watch;
    if (enabled) reload();
  }, [watch, enabled, reload]);

  return { data, error, loading, reload, setData };
}

/** Re-render every `ms` (for countdowns / relative times). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Wrap an async mutation with a busy flag + toast on error. */
export function useAction(toast) {
  const [busy, setBusy] = useState(null);
  const run = useCallback(async (key, fn, successMsg) => {
    setBusy(key);
    try {
      const r = await fn();
      if (successMsg) toast.success(typeof successMsg === 'function' ? successMsg(r) : successMsg);
      return r;
    } catch (e) {
      toast.error(e);
      return undefined;
    } finally {
      setBusy(null);
    }
  }, [toast]);
  return [busy, run];
}
