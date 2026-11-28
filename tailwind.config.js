/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        '2xs': ['11px', '16px'],
      },
      boxShadow: {
        card: '0 1px 2px 0 rgb(24 24 27 / 0.04)',
        pop: '0 10px 30px -10px rgb(24 24 27 / 0.25), 0 1px 3px rgb(24 24 27 / 0.08)',
      },
      keyframes: {
        'toast-in': { from: { opacity: 0, transform: 'translateY(6px)' }, to: { opacity: 1, transform: 'none' } },
        'drawer-in': { from: { transform: 'translateX(16px)', opacity: 0 }, to: { transform: 'none', opacity: 1 } },
        'fade-in': { from: { opacity: 0 }, to: { opacity: 1 } },
        dash: { to: { strokeDashoffset: '-20' } },
      },
      animation: {
        'toast-in': 'toast-in 160ms ease-out',
        'drawer-in': 'drawer-in 180ms ease-out',
        'fade-in': 'fade-in 150ms ease-out',
        dash: 'dash 1.2s linear infinite',
      },
    },
  },
  plugins: [],
};
