import { cx } from '@/components/ui';

export function LogoMark({ className }) {
  return (
    <svg viewBox="0 0 32 32" className={cx('h-7 w-7', className)} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#4338ca" />
      <rect x="9.5" y="7" width="13" height="18" rx="3" fill="none" stroke="#fff" strokeWidth="1.8" />
      <circle cx="16" cy="14" r="3" fill="none" stroke="#fff" strokeWidth="1.6" />
      <rect x="12.5" y="19.5" width="7" height="1.8" rx="0.9" fill="#c7d2fe" />
    </svg>
  );
}

export default function Logo({ className }) {
  return (
    <span className={cx('inline-flex items-center gap-2', className)}>
      <LogoMark />
      <span className="text-[15px] font-semibold tracking-tight text-zinc-900">Memory Passport</span>
    </span>
  );
}
