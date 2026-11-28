import { cx } from '@/components/ui';

const STATUS = {
  active: { stroke: '#4f46e5', gate: '#4f46e5', text: 'Connected' },
  waiting: { stroke: '#d97706', gate: '#f59e0b', text: 'Waiting' },
  revoked: { stroke: '#e11d48', gate: '#e11d48', text: 'Revoked' },
  idle: { stroke: '#a1a1aa', gate: '#6366f1', text: '' },
};

/**
 * Restrained hub diagram: AI app nodes → permission boundary → Passport.
 * nodes: [{ id, label, short, status }]
 */
export default function PassportHub({ nodes, className, caption, animate = true }) {
  const W = 680, H = 360, cx0 = W / 2, cy0 = H / 2, R = 86;
  const n = Math.max(nodes.length, 1);
  const rx = 248, ry = 132;
  const placed = nodes.map((node, i) => {
    const a = -Math.PI / 2 + Math.PI / n + (i / n) * Math.PI * 2;
    const x = cx0 + Math.cos(a) * rx;
    const y = cy0 + Math.sin(a) * ry;
    const ang = Math.atan2(y - cy0, x - cx0);
    return { ...node, x, y, gx: cx0 + Math.cos(ang) * R, gy: cy0 + Math.sin(ang) * R, ix: cx0 + Math.cos(ang) * 44, iy: cy0 + Math.sin(ang) * 44 };
  });

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={cx('w-full h-auto select-none', className)} role="img" aria-label="AI apps connect to your Memory Passport through a permission boundary">
      <defs>
        <radialGradient id="mp-core" cx="50%" cy="40%" r="70%">
          <stop offset="0%" stopColor="#eef2ff" />
          <stop offset="100%" stopColor="#ffffff" />
        </radialGradient>
        <pattern id="mp-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="0.8" fill="#e4e4e7" />
        </pattern>
      </defs>
      <rect x="0" y="0" width={W} height={H} fill="url(#mp-grid)" opacity="0.7" />

      {/* boundary */}
      <circle cx={cx0} cy={cy0} r={R + 18} fill="url(#mp-core)" opacity="0.9" />
      <circle cx={cx0} cy={cy0} r={R} fill="none" stroke="#6366f1" strokeWidth="1.25" strokeDasharray="3 5" />
      <g transform={`translate(${cx0}, ${cy0 - R - 10})`}>
        <rect x="-62" y="-10" width="124" height="18" rx="9" fill="#ffffff" stroke="#c7d2fe" />
        <text x="0" y="3" textAnchor="middle" fontSize="9.5" fontWeight="600" fill="#4338ca" letterSpacing="0.06em">PERMISSION BOUNDARY</text>
      </g>

      {/* links */}
      {placed.map((p) => {
        const s = STATUS[p.status] || STATUS.idle;
        const blocked = p.status === 'revoked';
        return (
          <g key={`l-${p.id}`}>
            <line x1={p.x} y1={p.y} x2={p.gx} y2={p.gy} stroke={s.stroke} strokeOpacity={blocked ? 0.5 : 0.35} strokeWidth="1.25" />
            {!blocked && (
              <line
                x1={p.gx} y1={p.gy} x2={p.ix} y2={p.iy} stroke="#4f46e5" strokeOpacity="0.55" strokeWidth="1.25" strokeDasharray="2 4"
                className={animate && p.status !== 'waiting' ? 'animate-dash' : ''}
              />
            )}
            <circle cx={p.gx} cy={p.gy} r="4.5" fill="#fff" stroke={s.gate} strokeWidth="1.5" />
            {blocked && (
              <path d={`M${p.gx - 2.2} ${p.gy - 2.2} L${p.gx + 2.2} ${p.gy + 2.2} M${p.gx + 2.2} ${p.gy - 2.2} L${p.gx - 2.2} ${p.gy + 2.2}`} stroke="#e11d48" strokeWidth="1.4" />
            )}
          </g>
        );
      })}

      {/* passport */}
      <g transform={`translate(${cx0 - 30}, ${cy0 - 38})`}>
        <rect width="60" height="76" rx="9" fill="#312e81" />
        <rect x="4" y="4" width="52" height="68" rx="6" fill="none" stroke="#a5b4fc" strokeOpacity="0.5" />
        <circle cx="30" cy="30" r="11" fill="none" stroke="#e0e7ff" strokeWidth="1.5" />
        <path d="M19 30 H41 M30 19 C25 24 25 36 30 41 C35 36 35 24 30 19" fill="none" stroke="#e0e7ff" strokeWidth="1.1" />
        <rect x="14" y="50" width="32" height="3" rx="1.5" fill="#a5b4fc" />
        <rect x="18" y="57" width="24" height="3" rx="1.5" fill="#6366f1" />
      </g>
      <text x={cx0} y={cy0 + 56} textAnchor="middle" fontSize="11" fontWeight="600" fill="#18181b">Your Passport</text>

      {/* nodes */}
      {placed.map((p) => {
        const s = STATUS[p.status] || STATUS.idle;
        const w = Math.max(104, p.label.length * 6.6 + 44);
        return (
          <g key={`n-${p.id}`} transform={`translate(${p.x - w / 2}, ${p.y - 17})`}>
            <rect width={w} height="34" rx="8" fill="#fff" stroke={p.status === 'revoked' ? '#fecdd3' : '#e4e4e7'} />
            <rect x="7" y="7" width="20" height="20" rx="5" fill={p.status === 'revoked' ? '#fff1f2' : '#f4f4f5'} />
            <text x="17" y="21" textAnchor="middle" fontSize="9" fontWeight="700" fill="#3f3f46">{p.short}</text>
            <text x="34" y={s.text ? 15 : 21} fontSize="11" fontWeight="600" fill={p.status === 'revoked' ? '#a1a1aa' : '#18181b'}>{p.label}</text>
            {s.text && (
              <g>
                <circle cx="37" cy="24.5" r="2.2" fill={s.gate} />
                <text x="43" y="27" fontSize="8.5" fill="#71717a">{s.text}</text>
              </g>
            )}
          </g>
        );
      })}

      {caption && <text x={cx0} y={H - 10} textAnchor="middle" fontSize="11" fill="#71717a">{caption}</text>}
    </svg>
  );
}
