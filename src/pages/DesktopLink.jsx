import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Laptop, Loader2 } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import Logo from '@/components/Logo';
import { Button } from '@/components/ui';

// Browser half of desktop sign-in: the Mac app opens this page with a one-time `state`; after the user confirms,
// we hand the session to the app via its `memorypassport://` URL scheme. The app accepts it only if `state` matches.
export default function DesktopLink() {
  const [params] = useSearchParams();
  const state = params.get('state') || '';
  const validState = /^[a-f0-9]{32,128}$/.test(state);
  const [user, setUser] = useState(undefined);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!validState) return;
    base44.auth.me()
      .then(setUser)
      .catch(() => window.location.assign(`/login?from_url=${encodeURIComponent(`/desktop-link?state=${state}`)}`));
  }, [state, validState]);

  const open = () => {
    const token = localStorage.getItem('base44_access_token');
    if (!token) return;
    window.location.href = `memorypassport://auth?token=${encodeURIComponent(token)}&state=${state}`;
    setSent(true);
  };

  return (
    <div className="flex min-h-screen flex-col bg-zinc-50">
      <div className="mx-auto flex w-full max-w-6xl items-center px-6 py-5"><Logo /></div>
      <div className="flex flex-1 items-start justify-center px-6 pt-[8vh]">
        <div className="w-full max-w-[400px] rounded-xl border border-zinc-200 bg-white p-7 shadow-card">
          <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Laptop className="h-5 w-5" /></div>
          {!validState && (
            <div className="flex gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-800">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />This sign-in link is invalid. Start again from the Memory Passport app.
            </div>
          )}
          {validState && user === undefined && <Loader2 className="h-5 w-5 animate-spin text-zinc-400" />}
          {validState && user && (
            <>
              <h1 className="text-[18px] font-semibold tracking-tight text-zinc-900">Sign in to Memory Passport for Mac</h1>
              <p className="mt-1 text-[13px] text-zinc-500">
                The desktop app on this Mac asked to sign in as <span className="font-medium text-zinc-800">{user.email}</span>.
                Only continue if you just started this from the app.
              </p>
              <Button variant="primary" className="mt-5 w-full" onClick={open}>Open Memory Passport</Button>
              {sent && <p className="mt-3 text-[12.5px] text-zinc-500">Switch back to the app — you're signed in. You can close this tab.</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
