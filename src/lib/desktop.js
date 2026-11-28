/**
 * Bridge to the Memory Passport macOS desktop shell (Tauri 2).
 * Every function is a safe no-op in a normal browser.
 */
export const isDesktop = typeof window !== 'undefined' && !!window.__TAURI__;

export async function invoke(name, args) {
  if (!isDesktop || !window.__TAURI__?.core?.invoke) return undefined;
  return window.__TAURI__.core.invoke(name, args);
}

/** Subscribe to a desktop event; returns an unsubscribe function. */
export function listen(evt, cb) {
  if (!isDesktop || !window.__TAURI__?.event?.listen) return () => {};
  let unlisten = null;
  let cancelled = false;
  window.__TAURI__.event.listen(evt, (e) => cb(e?.payload)).then((fn) => {
    if (cancelled) fn();
    else unlisten = fn;
  });
  return () => {
    cancelled = true;
    unlisten?.();
  };
}

export const PRODUCTION_URL = 'https://memory-passport-f1fb5efc.base44.app';
