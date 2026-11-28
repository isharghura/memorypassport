import { forwardRef, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Copy, Loader2, X } from 'lucide-react';
import { CATEGORY } from '@/lib/constants';

export const cx = (...c) => c.filter(Boolean).join(' ');

const BTN = {
  primary: 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-card border border-indigo-700/20',
  dark: 'bg-zinc-900 text-white hover:bg-zinc-800 shadow-card border border-zinc-900',
  secondary: 'bg-white text-zinc-800 border border-zinc-200 hover:bg-zinc-50 hover:border-zinc-300 shadow-card',
  ghost: 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900',
  danger: 'bg-rose-600 text-white hover:bg-rose-700 shadow-card border border-rose-700/20',
  'danger-ghost': 'text-rose-600 hover:bg-rose-50',
  success: 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-card border border-emerald-700/20',
};
const SIZE = { xs: 'h-7 px-2 text-[12px] gap-1', sm: 'h-8 px-3 text-[13px] gap-1.5', md: 'h-9 px-3.5 text-[13px] gap-2', lg: 'h-11 px-5 text-[14px] gap-2' };

export const Button = forwardRef(function Button(
  { variant = 'secondary', size = 'md', loading, icon: Icon, className, children, disabled, ...props }, ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center rounded-md font-medium whitespace-nowrap transition-colors disabled:opacity-50 disabled:pointer-events-none select-none',
        BTN[variant], SIZE[size], className,
      )}
      {...props}
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : Icon ? <Icon className="h-3.5 w-3.5" /> : null}
      {children}
    </button>
  );
});

export function Badge({ tone = 'zinc', className, children, dot }) {
  const tones = {
    zinc: 'bg-zinc-100 text-zinc-700 ring-zinc-200',
    indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
    green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    amber: 'bg-amber-50 text-amber-800 ring-amber-200',
    red: 'bg-rose-50 text-rose-700 ring-rose-200',
    sky: 'bg-sky-50 text-sky-700 ring-sky-200',
    outline: 'bg-white text-zinc-600 ring-zinc-200',
  };
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset whitespace-nowrap', tones[tone], className)}>
      {dot && <span className={cx('h-1.5 w-1.5 rounded-full', dot)} />}
      {children}
    </span>
  );
}

export function CategoryBadge({ category, className }) {
  const c = CATEGORY[category];
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset', c?.tint || 'bg-zinc-50 text-zinc-700 ring-zinc-200', className)}>
      <span className={cx('h-1.5 w-1.5 rounded-full', c?.dot || 'bg-zinc-400')} />
      {c?.label || category}
    </span>
  );
}

export function Card({ className, children, ...p }) {
  return <div className={cx('rounded-xl border border-zinc-200 bg-white shadow-card', className)} {...p}>{children}</div>;
}

export function CardHeader({ title, description, action, className }) {
  return (
    <div className={cx('flex items-start justify-between gap-4 px-5 pt-4 pb-3', className)}>
      <div className="min-w-0">
        <h3 className="text-[14px] font-semibold text-zinc-900">{title}</h3>
        {description && <p className="mt-0.5 text-[13px] text-zinc-500">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function PageHeader({ title, description, actions }) {
  return (
    <div className="mb-6 flex items-end justify-between gap-6">
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold tracking-tight text-zinc-900">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-[13.5px] text-zinc-500">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Skeleton({ className }) {
  return <div className={cx('animate-pulse rounded-md bg-zinc-100', className)} />;
}

export function SkeletonRows({ rows = 4, className }) {
  return (
    <div className={cx('space-y-2', className)}>
      {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, description, action, className }) {
  return (
    <div className={cx('flex flex-col items-center justify-center px-6 py-10 text-center', className)}>
      {Icon && (
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-500">
          <Icon className="h-5 w-5" />
        </div>
      )}
      <p className="text-[14px] font-medium text-zinc-900">{title}</p>
      {description && <p className="mt-1 max-w-sm text-[13px] text-zinc-500">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className, title = 'The backend returned an error' }) {
  if (!error) return null;
  return (
    <div className={cx('flex items-start gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] text-rose-800', className)}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 break-words text-rose-700">
          {error.message}
          {error.code && <span className="ml-1 font-mono text-[11px] text-rose-500">({error.code})</span>}
        </p>
      </div>
      {onRetry && <Button size="xs" variant="secondary" onClick={onRetry}>Retry</Button>}
    </div>
  );
}

export function Modal({ open, onClose, title, description, children, footer, width = 'max-w-lg' }) {
  useEffect(() => {
    if (!open) return;
    const h = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-zinc-900/30 px-4 py-[8vh] animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div role="dialog" aria-modal="true" className={cx('w-full rounded-xl border border-zinc-200 bg-white shadow-pop', width)}>
        <div className="flex items-start justify-between gap-4 border-b border-zinc-100 px-5 py-4">
          <div>
            <h2 className="text-[15px] font-semibold text-zinc-900">{title}</h2>
            {description && <p className="mt-0.5 text-[13px] text-zinc-500">{description}</p>}
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-zinc-100 bg-zinc-50/60 px-5 py-3 rounded-b-xl">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({ open, onClose, title, children, footer }) {
  useEffect(() => {
    if (!open) return;
    const h = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-40 flex justify-end bg-zinc-900/20 animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <aside className="flex h-full w-full max-w-[460px] flex-col border-l border-zinc-200 bg-white shadow-pop animate-drawer-in">
        <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-3.5">
          <h2 className="text-[14px] font-semibold">{title}</h2>
          <button onClick={onClose} className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 scrollbar-thin">{children}</div>
        {footer && <div className="flex items-center gap-2 border-t border-zinc-100 px-5 py-3">{footer}</div>}
      </aside>
    </div>,
    document.body,
  );
}

export function Switch({ checked, onChange, disabled, label, tone = 'indigo' }) {
  const on = { indigo: 'bg-indigo-600', red: 'bg-rose-600' }[tone];
  return (
    <button
      type="button"
      role="switch"
      aria-checked={!!checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50', checked ? on : 'bg-zinc-300')}
    >
      <span className={cx('inline-block h-4 w-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-[18px]' : 'translate-x-0.5')} />
    </button>
  );
}

export function Segmented({ value, options, onChange, size = 'sm', disabled }) {
  return (
    <div className={cx('inline-flex rounded-md border border-zinc-200 bg-zinc-50 p-0.5', disabled && 'opacity-50 pointer-events-none')}>
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => !active && onChange(o.value)}
            className={cx(
              'rounded-[5px] font-medium transition-colors',
              size === 'xs' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-[12px]',
              active ? o.activeClass || 'bg-white text-zinc-900 shadow-card' : 'text-zinc-500 hover:text-zinc-800',
            )}
            aria-pressed={active}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy', size = 'xs', variant = 'secondary', className }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <Button size={size} variant={variant} icon={done ? Check : Copy} onClick={copy} className={className}>
      {done ? 'Copied' : label}
    </Button>
  );
}

export function CodeBlock({ code, title, className }) {
  return (
    <div className={cx('overflow-hidden rounded-lg border border-zinc-200 bg-zinc-950', className)}>
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5">
        <span className="font-mono text-[11px] text-zinc-400">{title}</span>
        <CopyButton text={code} variant="ghost" className="!text-zinc-300 hover:!bg-white/10 hover:!text-white" />
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-relaxed text-zinc-100 scrollbar-thin"><code>{code}</code></pre>
    </div>
  );
}

export function Tabs({ value, onChange, tabs }) {
  return (
    <div className="flex gap-1 border-b border-zinc-200">
      {tabs.map((t) => (
        <button
          key={t.value}
          onClick={() => onChange(t.value)}
          className={cx(
            '-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-[13px] font-medium transition-colors',
            value === t.value ? 'border-indigo-600 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-800',
          )}
        >
          {t.label}
          {t.count != null && <span className={cx('rounded-full px-1.5 text-[11px]', value === t.value ? 'bg-indigo-50 text-indigo-700' : 'bg-zinc-100 text-zinc-500')}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children }) {
  return (
    <label className="block">
      {label && <span className="label">{label}</span>}
      {children}
      {hint && <span className="mt-1 block text-[12px] text-zinc-500">{hint}</span>}
    </label>
  );
}

export function AppAvatar({ clientType, name, size = 'md', className }) {
  const map = {
    'claude-code': ['bg-orange-100 text-orange-800', 'CC'],
    'claude-desktop': ['bg-orange-50 text-orange-700', 'CD'],
    cursor: ['bg-zinc-900 text-white', 'Cu'],
    codex: ['bg-emerald-100 text-emerald-800', 'Cx'],
    omp: ['bg-indigo-100 text-indigo-800', 'π'],
    'test-client': ['bg-zinc-100 text-zinc-600', 'T'],
  };
  const [cls, txt] = map[clientType] || ['bg-zinc-100 text-zinc-600', (name || '?').slice(0, 2)];
  const sz = { sm: 'h-6 w-6 text-[10px] rounded-md', md: 'h-8 w-8 text-[11px] rounded-lg', lg: 'h-10 w-10 text-[13px] rounded-lg' }[size];
  return <span className={cx('inline-flex shrink-0 items-center justify-center font-semibold', sz, cls, className)}>{txt}</span>;
}
