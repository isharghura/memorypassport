import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

const ToastCtx = createContext(null);
let seq = 0;

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((message, type = 'success', ms = 3500) => {
    const id = ++seq;
    setToasts((t) => [...t.slice(-3), { id, message, type }]);
    setTimeout(() => dismiss(id), type === 'error' ? 6000 : ms);
  }, [dismiss]);
  const api = useMemo(() => ({
    success: (m) => push(m, 'success'),
    error: (e) => push(typeof e === 'string' ? e : e?.message || 'Something went wrong', 'error'),
    info: (m) => push(m, 'info'),
  }), [push]);
  const icon = { success: CheckCircle2, error: AlertCircle, info: Info };
  const color = { success: 'text-emerald-500', error: 'text-rose-500', info: 'text-indigo-500' };
  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[360px] flex-col gap-2" aria-live="polite">
        {toasts.map((t) => {
          const I = icon[t.type];
          return (
            <div key={t.id} className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-[13px] text-zinc-800 shadow-pop animate-toast-in">
              <I className={`mt-0.5 h-4 w-4 shrink-0 ${color[t.type]}`} />
              <span className="flex-1 break-words">{t.message}</span>
              <button onClick={() => dismiss(t.id)} className="text-zinc-400 hover:text-zinc-700" aria-label="Dismiss"><X className="h-3.5 w-3.5" /></button>
            </div>
          );
        })}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);
