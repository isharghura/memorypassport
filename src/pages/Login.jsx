import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Globe } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import Logo from '@/components/Logo';
import { Button, Field } from '@/components/ui';
import { invoke, isDesktop } from '@/lib/desktop';

function safeNext(raw) {
  try {
    const u = new URL(raw || '/app', window.location.origin);
    if (u.origin !== window.location.origin) return '/app';
    return u.pathname.startsWith('/login') ? '/app' : `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return '/app';
  }
}

const errText = (e) => e?.response?.data?.message || e?.response?.data?.detail || e?.response?.data?.error?.message || e?.message || 'Something went wrong';

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z" />
    </svg>
  );
}

export default function Login() {
  const [params] = useSearchParams();
  const next = useMemo(() => safeNext(params.get('from_url')), [params]);
  const [mode, setMode] = useState('signin'); // signin | signup | verify | reset
  const [form, setForm] = useState({ email: '', password: '', full_name: '', otp: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const done = () => window.location.assign(next);
  const run = async (fn) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try { await fn(); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };

  const signin = (e) => {
    e.preventDefault();
    run(async () => {
      await base44.auth.loginViaEmailPassword(form.email.trim(), form.password);
      done();
    });
  };
  const signup = (e) => {
    e.preventDefault();
    run(async () => {
      await base44.auth.register({ email: form.email.trim(), password: form.password, full_name: form.full_name.trim() || undefined });
      setMode('verify');
      setInfo(`We sent a verification code to ${form.email.trim()}.`);
    });
  };
  const verify = (e) => {
    e.preventDefault();
    run(async () => {
      const r = await base44.auth.verifyOtp({ email: form.email.trim(), otpCode: form.otp.trim() });
      if (r?.access_token) base44.auth.setToken(r.access_token);
      else await base44.auth.loginViaEmailPassword(form.email.trim(), form.password);
      done();
    });
  };
  const reset = (e) => {
    e.preventDefault();
    run(async () => {
      await base44.auth.resetPasswordRequest(form.email.trim());
      setInfo('If an account exists for that email, a reset link is on its way.');
    });
  };

  const title = { signin: 'Sign in to Memory Passport', signup: 'Create your Memory Passport', verify: 'Check your email', reset: 'Reset your password' }[mode];

  return (
    <div className="flex min-h-screen flex-col bg-zinc-50">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-5">
        {isDesktop ? <Logo /> : <Link to="/"><Logo /></Link>}
        {!isDesktop && <Link to="/" className="flex items-center gap-1 text-[13px] text-zinc-500 hover:text-zinc-800"><ArrowLeft className="h-3.5 w-3.5" />Back to site</Link>}
      </div>
      <div className="flex flex-1 items-start justify-center px-6 pt-[8vh]">
        <div className="w-full max-w-[380px] rounded-xl border border-zinc-200 bg-white p-7 shadow-card">
          <h1 className="text-[18px] font-semibold tracking-tight text-zinc-900">{title}</h1>
          <p className="mt-1 text-[13px] text-zinc-500">
            {mode === 'verify' ? 'Enter the code to finish creating your account.' : 'Your memories, rules and approvals — in one place you own.'}
          </p>

          {(mode === 'signin' || mode === 'signup') && isDesktop && (
            <>
              <Button variant="primary" className="mt-5 w-full" onClick={() => run(async () => {
                await invoke('begin_browser_login');
                setInfo('Finish signing in in your browser. This window updates automatically.');
              })}>
                <Globe className="h-4 w-4" /> Sign in with your browser
              </Button>
              <p className="mt-2 text-[12px] text-zinc-500">Uses your browser's Google sign-in and passkeys, then hands the session back to this app.</p>
              <div className="my-4 flex items-center gap-3 text-[11.5px] text-zinc-400"><span className="h-px flex-1 bg-zinc-200" />or use email<span className="h-px flex-1 bg-zinc-200" /></div>
            </>
          )}
          {(mode === 'signin' || mode === 'signup') && !isDesktop && (
            <>
              <Button className="mt-5 w-full" onClick={() => base44.auth.loginWithProvider('google', next)}>
                <GoogleIcon /> Continue with Google
              </Button>
              <div className="my-4 flex items-center gap-3 text-[11.5px] text-zinc-400"><span className="h-px flex-1 bg-zinc-200" />or<span className="h-px flex-1 bg-zinc-200" /></div>
            </>
          )}

          {error && <div className="mb-4 flex gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</div>}
          {info && <div className="mb-4 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-[12.5px] text-indigo-800">{info}</div>}

          {mode === 'signin' && (
            <form onSubmit={signin} className="space-y-3">
              <Field label="Email"><input className="input" type="email" autoComplete="email" required value={form.email} onChange={set('email')} /></Field>
              <Field label="Password"><input className="input" type="password" autoComplete="current-password" required value={form.password} onChange={set('password')} /></Field>
              <Button type="submit" variant="primary" className="w-full" loading={busy}>Sign in</Button>
              <div className="flex justify-between pt-1 text-[12.5px]">
                <button type="button" className="text-zinc-500 hover:text-zinc-800" onClick={() => setMode('reset')}>Forgot password?</button>
                <button type="button" className="font-medium text-indigo-600 hover:text-indigo-700" onClick={() => { setMode('signup'); setError(null); }}>Create account</button>
              </div>
            </form>
          )}

          {mode === 'signup' && (
            <form onSubmit={signup} className="space-y-3">
              <Field label="Name"><input className="input" autoComplete="name" value={form.full_name} onChange={set('full_name')} /></Field>
              <Field label="Email"><input className="input" type="email" autoComplete="email" required value={form.email} onChange={set('email')} /></Field>
              <Field label="Password"><input className="input" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={set('password')} /></Field>
              <Button type="submit" variant="primary" className="w-full" loading={busy}>Create account</Button>
              <p className="pt-1 text-center text-[12.5px] text-zinc-500">Already have one? <button type="button" className="font-medium text-indigo-600" onClick={() => { setMode('signin'); setError(null); }}>Sign in</button></p>
            </form>
          )}

          {mode === 'verify' && (
            <form onSubmit={verify} className="space-y-3">
              <Field label="Verification code"><input className="input font-mono tracking-widest" inputMode="numeric" autoComplete="one-time-code" required value={form.otp} onChange={set('otp')} /></Field>
              <Button type="submit" variant="primary" className="w-full" loading={busy}>Verify and continue</Button>
              <button type="button" className="w-full text-center text-[12.5px] text-zinc-500 hover:text-zinc-800" onClick={() => run(async () => { await base44.auth.resendOtp(form.email.trim()); setInfo('A new code was sent.'); })}>Resend code</button>
            </form>
          )}

          {mode === 'reset' && (
            <form onSubmit={reset} className="space-y-3">
              <Field label="Email"><input className="input" type="email" required value={form.email} onChange={set('email')} /></Field>
              <Button type="submit" variant="primary" className="w-full" loading={busy}>Send reset link</Button>
              <button type="button" className="w-full text-center text-[12.5px] text-zinc-500 hover:text-zinc-800" onClick={() => { setMode('signin'); setInfo(null); }}>Back to sign in</button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
