/**
 * "BEFORE YOU TRAIN" -- one sheet in the member's app for what their gym
 * asks before training (docs/GYM_OPERATIONS.md §14.5):
 *
 *   1. the health declaration, when the gym asks in the app and it is due;
 *   2. the gym's liability waiver linked to it, when not signed -- a gym
 *      document, signed through the same read-then-sign flow as the
 *      Documents screen (SignFlow), so its version and evidence are Person
 *      3's like every other signature.
 *
 * GET /api/me/gym-requirements decides whether there is anything to ask
 * (showSheet). Other documents the gym wants signed are never another
 * pop-up: the sheet ends with a link to Documents.
 *
 * WHEN it shows is unchanged from the original health gate:
 *  - once the layout says nothing else owns the screen (onboarding, the
 *    tour, a shared workout);
 *  - never over a workout in progress;
 *  - "Later" hides it for this visit. It is a request, not a lock: the
 *    member's app keeps working, booking and check-in follow the gym's own
 *    document rules, and the gym sees on its side who is due.
 *
 * The forms are downloaded only when there is something to ask.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../api.js';
import { Modal } from './UI.jsx';

const Form = lazy(() => import('./HealthDeclarationForm.jsx'));
const SignFlow = lazy(() => import('../pages/client/DocumentSign.jsx').then((m) => ({ default: m.SignFlow })));
const LATER_KEY = 'sk-health-later';
const later = () => { try { return sessionStorage.getItem(LATER_KEY) === '1'; } catch { return false; } };
const loading = <div className="p-6 text-center" style={{ color: 'var(--mute)' }}>Loading…</div>;

/** The steps still to do, from the server's answer. */
export function stepsFor(req) {
  if (!req?.showSheet) return [];
  const steps = [];
  if (req.health?.asked && req.health.status !== 'CURRENT') steps.push({ kind: 'health' });
  if (req.waiver && req.waiver.status !== 'SIGNED') steps.push({ kind: 'waiver', documentId: req.waiver.documentId, title: req.waiver.title });
  return steps;
}

export default function HealthDeclarationGate({ ready, defaultName, onShowing }) {
  const loc = useLocation();
  const [req, setReq] = useState(null);       // GET /me/gym-requirements, when there is something to ask
  const [steps, setSteps] = useState([]);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!ready || req || done || later()) return undefined;
    let alive = true;
    api('/me/gym-requirements')
      .then((r) => { const s = stepsFor(r); if (alive && s.length) { setReq(r); setSteps(s); } })
      .catch(() => { /* quiet: the desk can still take it */ });
    return () => { alive = false; };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const onWorkout = loc.pathname.startsWith('/app/client/workout');
  useEffect(() => { setOpen(!!req && ready && !onWorkout && !done && !later()); }, [req, ready, onWorkout, done]);
  useEffect(() => { onShowing?.(open); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  const close = () => { try { sessionStorage.setItem(LATER_KEY, '1'); } catch { /* private mode */ } setOpen(false); };
  const finished = () => setDone(true);
  const next = () => setAt((i) => i + 1);
  const step = steps[at];
  const title = !step ? 'All done' : step.kind === 'health' && req.health.status === 'DUE' ? 'Time to update your health form' : 'Before you train';
  const sub = step && steps.length > 1 ? `Step ${at + 1} of ${steps.length}` : step ? 'About two minutes' : undefined;

  return (
    <Modal open wide onClose={step ? close : finished} title={title} sub={sub}>
      {!step ? (
        <div className="grid gap-4">
          <p style={{ fontSize: '.92rem', margin: 0 }}>Thank you, you&apos;re all set.</p>
          {req.otherDocuments > 0 && (
            <p className="t-sub text-sm" style={{ margin: 0 }}>
              Your gym has {req.otherDocuments === 1 ? 'one more document' : `${req.otherDocuments} more documents`} for you to look at.{' '}
              <Link to="/app/client/documents" onClick={finished} style={{ color: 'var(--accent)' }}>Open Documents</Link>
            </p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn-primary" onClick={finished}>Done</button>
          </div>
        </div>
      ) : step.kind === 'health' ? (
        <HealthStep defaultName={defaultName} onDone={next} onLater={close} />
      ) : (
        <WaiverStep documentId={step.documentId} onDone={next} onLater={close} />
      )}
    </Modal>
  );
}

function HealthStep({ defaultName, onDone, onLater }) {
  const [ask, setAsk] = useState(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let alive = true;
    api('/me/health-declaration').then((r) => { if (alive) setAsk(r); }).catch(() => { if (alive) setProblem('Could not load the form. Try again later.'); });
    return () => { alive = false; };
  }, []);
  // Already done since the sheet opened (on another device, at the desk): skip ahead.
  const skip = !!ask && (!ask.required || ask.current?.status === 'CURRENT');
  useEffect(() => { if (skip) onDone(); }, [skip]); // eslint-disable-line react-hooks/exhaustive-deps
  if (problem) return <p role="alert" className="text-sm">{problem}</p>;
  if (!ask || skip) return loading;
  return (
    <>
      <p style={{ fontSize: '.9rem', color: 'var(--mute)', margin: '0 0 18px', lineHeight: 1.5 }}>
        {ask.gym || 'Your gym'} asks every member a few health questions, so the staff know how to keep you safe. Only staff your gym allows can see your answers.
      </p>
      <Suspense fallback={loading}>
        <Form form={ask.form} defaultName={defaultName} cancelLabel="Later" onCancel={onLater}
          onSubmit={async (body) => {
            await api('/me/health-declaration', { method: 'POST', body: JSON.stringify(body) });
            onDone();
          }} />
      </Suspense>
    </>
  );
}

function WaiverStep({ documentId, onDone, onLater }) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    api(`/documents/mine/${documentId}`).then((r) => { if (alive) setData(r); }).catch(() => { if (alive) setProblem('Could not load the waiver. You can sign it later under Documents.'); });
    return () => { alive = false; };
  }, [documentId, tick]);
  const skip = data?.status === 'SIGNED';
  useEffect(() => { if (skip) onDone(); }, [skip]); // eslint-disable-line react-hooks/exhaustive-deps
  if (problem) return <p role="alert" className="text-sm">{problem}</p>;
  if (!data || skip) return loading;
  return (
    <div className="grid gap-3">
      {data.document.description && <p className="t-sub text-sm" style={{ margin: 0 }}>{data.document.description}</p>}
      {notice && <p className="text-sm" role="alert" style={{ color: 'var(--warn)' }}>{notice}</p>}
      <Suspense fallback={loading}>
        <SignFlow key={data.version.id} data={data} documentId={documentId} onSigned={onDone}
          onVersionChanged={() => { setNotice('Your gym has just updated this document. Please read the new version before signing.'); setTick((t) => t + 1); }} />
      </Suspense>
      <div><button type="button" className="btn-ghost btn-sm" onClick={onLater}>Later</button></div>
    </div>
  );
}
