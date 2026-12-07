/**
 * Asks a gym member for the health declaration and waiver in their own app,
 * when their gym has turned that on (portal Settings) and they have not
 * signed, or their form is over a year old. GET /api/me/health-declaration
 * answers all of that; this only decides WHEN to show it:
 *
 *  - once the layout says nothing else owns the screen (onboarding, the
 *    tour, a shared workout);
 *  - never over a workout in progress;
 *  - "Later" hides it for this visit. It is a request, not a lock: the
 *    member's app keeps working, and the gym sees on its side who has not
 *    signed.
 *
 * The form itself (HealthDeclarationForm.jsx) is downloaded only when there
 * is something to ask.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../api.js';
import { Modal } from './UI.jsx';

const Form = lazy(() => import('./HealthDeclarationForm.jsx'));
const LATER_KEY = 'sk-health-later';
const later = () => { try { return sessionStorage.getItem(LATER_KEY) === '1'; } catch { return false; } };

export default function HealthDeclarationGate({ ready, defaultName, onShowing }) {
  const loc = useLocation();
  const [ask, setAsk] = useState(null);   // the server's answer, when it wants a signature
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!ready || ask || done || later()) return undefined;
    let alive = true;
    api('/me/health-declaration')
      .then((r) => { if (alive && r.required && r.current?.status !== 'CURRENT') setAsk(r); })
      .catch(() => { /* quiet: the desk can still take it */ });
    return () => { alive = false; };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const onWorkout = loc.pathname.startsWith('/app/client/workout');
  useEffect(() => { setOpen(!!ask && ready && !onWorkout && !done && !later()); }, [ask, ready, onWorkout, done]);
  useEffect(() => { onShowing?.(open); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  const close = () => { try { sessionStorage.setItem(LATER_KEY, '1'); } catch { /* private mode */ } setOpen(false); };
  const expired = ask.current?.status === 'EXPIRED';
  return (
    <Modal open wide onClose={close} title={expired ? 'Time to update your health form' : 'Before you train'}
      sub="About two minutes">
      <p style={{ fontSize: '.9rem', color: 'var(--mute)', margin: '0 0 18px', lineHeight: 1.5 }}>
        {ask.gym || 'Your gym'} asks every member to answer a few health questions and sign the gym&apos;s waiver, so the staff know how to keep you safe.
      </p>
      <Suspense fallback={<div className="p-6 text-center" style={{ color: 'var(--mute)' }}>Loading…</div>}>
        <Form form={ask.form} defaultName={defaultName} cancelLabel="Later" onCancel={close}
          onSubmit={async (body) => {
            await api('/me/health-declaration', { method: 'POST', body: JSON.stringify(body) });
            setDone(true);
          }} />
      </Suspense>
    </Modal>
  );
}
