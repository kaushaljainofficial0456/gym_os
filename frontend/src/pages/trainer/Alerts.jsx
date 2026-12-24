/**
 * NEEDS ATTENTION -- who is slipping, one row per PERSON.
 *
 * The queue used to print one card per warning, so a member with five
 * warnings filled five cards and the page ran to 126 of them, each with
 * three buttons ("Mark read", "Follow up", "Dismiss"). What an owner needs
 * is the name, why, and two things to do about it: talk to them, or say it
 * is done.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { useFetch } from '../../utils.js';
import { Avatar, ErrorState, Empty, Modal, PageSkeleton, Toast } from '../../components/UI.jsx';
import Chips from '../../components/trainer/Chips.jsx';

const RANK = { high: 0, medium: 1, low: 2 };
const PAGE = 20;

/* The rule engine writes for a coach ("Protein adherence below 70%"). Here
   the same fact is said the way a person would. */
const PLAIN = {
  LOW_PROTEIN: () => 'Not eating enough protein',
  LOW_NUTRITION: () => 'Not following the diet plan',
  LOW_WORKOUT: () => 'Missing workouts',
  POOR_SLEEP: () => 'Not sleeping enough',
  MISSED_CHECKIN: () => 'Missed the weekly check-in',
  PLATEAU: (t) => t.replace(/^Weight plateau/i, 'Weight has not changed'),
  INACTIVE: (t) => t.replace(/^Client inactive/i, 'Has not used the app'),
};
const reason = (a) => (PLAIN[a.type] ? PLAIN[a.type](String(a.title || '')) : a.title);

/* Alerts store their sentence when raised, so ones from before dates were
   written for people still say "2026-08-23". Shown as "23 Aug 2026". */
const humanDates = (text) => String(text).replace(/\b(20\d\d)-(\d\d)-(\d\d)\b/g, (m) => {
  const d = new Date(`${m}T12:00:00`);
  return Number.isNaN(d.getTime()) ? m : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
});

/** Warnings grouped by member: worst first, then whoever has the most. */
export function byPerson(alerts) {
  const people = new Map();
  for (const a of alerts) {
    const p = people.get(a.client_id) || { id: a.client_id, name: a.client_name, trainerId: a.client_trainer_id, trainerName: a.client_trainer_name, alerts: [] };
    p.alerts.push(a);
    people.set(a.client_id, p);
  }
  for (const p of people.values()) {
    p.alerts.sort((a, b) => (RANK[a.severity] ?? 1) - (RANK[b.severity] ?? 1) || String(b.created_at).localeCompare(String(a.created_at)));
    // The same rule can fire again weeks later; one line per reason is enough.
    // And somebody who has stopped using the app is ONE problem: "no workout",
    // "low protein" and "missed check-in" all follow from it.
    const seen = new Set();
    const unique = p.alerts.filter((a) => !seen.has(a.type) && seen.add(a.type));
    const gone = unique.find((a) => a.type === 'INACTIVE');
    p.reasons = gone ? [gone] : unique;
    p.rank = RANK[p.alerts[0].severity] ?? 1;
  }
  return [...people.values()].sort((a, b) => a.rank - b.rank || b.reasons.length - a.reasons.length || String(a.name).localeCompare(String(b.name)));
}

const loadHandled = async () => {
  const [a, b, c] = await Promise.all(['followed_up', 'dismissed', 'read'].map((s) => api(`/alerts?status=${s}&limit=100`)));
  return { alerts: [...a.alerts, ...b.alerts, ...c.alerts] };
};

export default function Alerts() {
  const { user, isOwner } = useAuth();
  // Owners open anyone; a trainer opens their own clients.
  const canOpen = (p) => isOwner || p.trainerId === user?.id;
  const [view, setView] = useState('open');
  const [shown, setShown] = useState(PAGE);
  const [openId, setOpenId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const list = useFetch(() => (view === 'open' ? api('/alerts?status=open&limit=500') : loadHandled()), [view], { keep: `/alerts:${view}` });
  const people = useMemo(() => byPerson(list.data?.alerts || []), [list.data]);

  if (list.loading && !list.data) return <PageSkeleton variant="list" label="Loading who needs attention" />;
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;

  const person = people.find((p) => p.id === openId) || null;
  const finish = async (act) => {
    setBusy(true);
    try {
      await Promise.all(person.alerts.map((a) => api(`/alerts/${a.id}/action`, { method: 'POST', body: JSON.stringify({ action: act }) })));
      setOpenId(null);
      setToast(act === 'follow_up' ? `${person.name} is done` : `${person.name} removed from the list`);
    } catch (e) { setToast(e.message || 'That did not save. Try again.'); }
    // silent: this page shows a skeleton while loading, which would close the sheet.
    await list.reload({ silent: true });
    setBusy(false);
  };

  return (
    <div className="space-y-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <div>
        <h1 className="t-title">Needs attention</h1>
        <p className="t-sub mt-1.5">
          {view === 'open'
            ? (people.length ? `${people.length} ${people.length === 1 ? 'person is' : 'people are'} slipping. Tap a name to see why.` : 'People who are slipping appear here.')
            : 'People you have already dealt with.'}
        </p>
      </div>
      <Chips label="Show" value={view} onChange={(v) => { setView(v); setShown(PAGE); setOpenId(null); }} options={[['open', 'To do'], ['handled', 'Done']]} />

      {!people.length ? (
        <Empty art={view === 'open' ? 'shield' : 'bell'} title={view === 'open' ? 'All clear' : 'Nothing here yet'} hint={view === 'open' ? 'Everyone is on track right now.' : 'People you mark as done move here.'} />
      ) : (
        <>
          <div className="ws-group ws-people">
            {people.slice(0, shown).map((p) => (
              <button key={p.id} type="button" className="ws-row" onClick={() => setOpenId(p.id)}>
                <Avatar name={p.name} size={38} />
                <span className="ws-row-main">
                  <span className="ws-row-title truncate">{p.name}</span>
                  <span className="ws-row-sub">{reason(p.reasons[0])}{p.reasons.length > 1 ? ` and ${p.reasons.length - 1} more` : ''}</span>
                </span>
                <ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            ))}
          </div>
          {people.length > shown && <button type="button" className="btn-secondary w-full sm:w-auto" onClick={() => setShown((n) => n + PAGE)}>Show more</button>}
        </>
      )}

      <Modal open={!!person} onClose={() => setOpenId(null)} title={person?.name || ''}
        sub={person && !canOpen(person) ? (person.trainerName ? `${person.trainerName}'s client` : 'No trainer yet') : undefined}
        footer={person && view === 'open' ? (
          <div className="flex gap-2 justify-end flex-wrap">
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => finish('dismiss')}>Not a problem</button>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => finish('follow_up')}>{busy ? 'Saving…' : 'Mark as done'}</button>
          </div>
        ) : undefined}>
        {person && (
          <div className="grid gap-5">
            <ul className="grid gap-4">
              {person.reasons.map((a) => (
                <li key={a.id}>
                  <div className="font-semibold" style={{ fontSize: 16, color: 'var(--ink)' }}>{reason(a)}</div>
                  {/* "7-day protein adherence is 0%, under the 70% floor" is for the
                      rule that wrote it, not for the person reading. */}
                  {a.detail && !['LOW_PROTEIN', 'LOW_NUTRITION', 'LOW_WORKOUT', 'POOR_SLEEP', 'MISSED_CHECKIN'].includes(a.type) && <div className="t-sub mt-0.5" style={{ fontSize: 14 }}>{humanDates(a.detail)}</div>}
                </li>
              ))}
            </ul>
            {/* Warnings are gym-wide, profiles are not: a trainer gets no
                button to a page that could only answer "not found". */}
            {canOpen(person) && (
              <div className="grid grid-cols-2 gap-2">
                <Link className="btn-secondary" to={`/app/trainer/messages?to=${person.id}`}>Send message</Link>
                <Link className="btn-secondary" to={`/app/trainer/clients/${person.id}`}>Open profile</Link>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
