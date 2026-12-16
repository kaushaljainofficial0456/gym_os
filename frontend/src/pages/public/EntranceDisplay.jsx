/**
 * THE ENTRANCE SCREEN -- /entrance#key=SKD1.…  (docs/GYM_OPERATIONS.md §13.9)
 *
 * A screen at the gym's door that shows the entrance code members scan to
 * check themselves in. It needs NO staff login: staff set the screen up in
 * the Manager Portal (QR check-in → Entrance code → Set up a screen), which
 * gives a link holding a display key. That key can do one thing on the
 * server -- fetch the current entrance code for its branch -- so this page
 * shows no member names, no lists and no portal pages, and nothing on it
 * leads anywhere else.
 *
 * The key lives in the URL fragment (#…), which browsers never send to the
 * server, and it is sent only in the X-Display-Key header of the one request
 * below. Cookies are not sent (credentials: 'omit'), so a staff member who is
 * signed in on the same browser adds nothing to what the screen can do.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';

const keyFromHash = () => {
  const h = (typeof window !== 'undefined' ? window.location.hash : '').replace(/^#/, '');
  return new URLSearchParams(h).get('key') || '';
};

/** Messages for the screen, in words a member at the door can act on. */
const STOP = {
  display_invalid: 'This screen is not set up. Please check in at the desk.',
  display_revoked: 'This screen was switched off by the gym. Please check in at the desk.',
  self_checkin_disabled: 'Self check-in is turned off. Please check in at the desk.',
  branch_inactive: 'This branch is closed.',
};

export async function fetchDisplayCode(key) {
  const res = await fetch('/api/checkins/display/code', { headers: { 'X-Display-Key': key }, credentials: 'omit', cache: 'no-store' });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) {
    const err = new Error(body?.error || 'Could not get a code.');
    err.code = body?.code || (res.status === 429 ? 'rate_limited' : 'network');
    err.status = res.status;
    throw err;
  }
  return body;
}

export default function EntranceDisplay() {
  const [key] = useState(keyFromHash);
  const [code, setCode] = useState(null);
  const [stop, setStop] = useState(key ? '' : 'display_invalid');
  const [trouble, setTrouble] = useState('');
  const box = useRef(null);

  const load = useCallback(async () => {
    try {
      const c = await fetchDisplayCode(key);
      setCode(c); setStop(''); setTrouble('');
      return c.refreshInSec || 15;
    } catch (e) {
      if (STOP[e.code]) { setStop(e.code); setCode(null); return 30; }
      // A blip: keep trying. The old code is dropped once it has expired.
      setTrouble('Reconnecting…');
      setCode((c) => (c && Date.parse(c.expiresAt) > Date.now() ? c : null));
      return 10;
    }
  }, [key]);

  useEffect(() => {
    if (!key) return undefined;
    let timer = null;
    let alive = true;
    const tick = async () => {
      if (document.hidden) { timer = setTimeout(tick, 2000); return; }
      const wait = await load();
      if (alive) timer = setTimeout(tick, wait * 1000);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [key, load]);

  useEffect(() => { document.title = 'Check in'; }, []);

  const full = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else box.current?.requestFullscreen?.().catch(() => {});
  };

  const place = [code?.gym?.name, code?.branch?.name].filter(Boolean).join(' · ');
  return (
    <main ref={box} className="min-h-screen grid place-items-center p-6 text-center" style={{ background: 'var(--bg)' }}>
      <div className="grid place-items-center gap-5 w-full" style={{ maxWidth: 520 }}>
        <div>
          <h1 className="t-title" style={{ fontSize: '1.6rem' }}>Check in with the app</h1>
          <p className="t-sub mt-1">Open the app, tap <b>Check in</b>, then <b>Scan the gym&rsquo;s code</b></p>
          {place && <p className="t-sub mt-1" data-testid="entrance-place">{place}</p>}
        </div>
        {stop ? (
          <p role="alert" className="rounded-xl p-5 w-full" style={{ background: 'var(--card)', border: '1px solid var(--line)' }}>{STOP[stop]}</p>
        ) : code ? (
          <div className="rounded-xl p-4" style={{ background: '#FFFFFF' }} role="img" aria-label="Entrance check-in code">
            <QRCodeSVG value={code.token} size={300} level="M" bgColor="#FFFFFF" fgColor="#000000" aria-hidden="true" />
          </div>
        ) : (
          <p className="t-sub" aria-live="polite">{trouble || 'Getting a code…'}</p>
        )}
        {trouble && code && <p className="t-sub" aria-live="polite" style={{ fontSize: '.8rem' }}>{trouble}</p>}
        {!stop && <p className="t-sub" style={{ fontSize: '.8rem' }}>This code changes every 15 seconds and records your visit. It does not open the door.</p>}
        {!stop && <button type="button" className="btn-secondary btn-sm" onClick={full}>Full screen</button>}
      </div>
    </main>
  );
}
