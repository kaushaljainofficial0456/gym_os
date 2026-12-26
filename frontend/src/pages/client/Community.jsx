/**
 * COMMUNITY -- the people you train with.
 *
 * One page for every community. A gym's and a group of friends' differ on
 * the server (components/community/room.js is the only place that knows) and
 * look and work the same here: a row of the ones you are in, then four parts.
 *
 *   Today   who has trained, sessions to join, duels, the week against last
 *   Feed    what people chose to share
 *   Ranks   one measure at a time, and what passes the next person
 *   People  everyone, and one person against you
 *
 * What is never here: health data, who has not trained, and anything a member
 * did not agree to show (every number comes from people who share theirs).
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { useFetch } from '../../utils.js';
import Art from '../../components/Art.jsx';
import Icon from '../../components/Icon.jsx';
import { ErrorState, PageHeader, PageSkeleton, Seg, Toast, useConfirm } from '../../components/UI.jsx';
import Strip from '../../components/community/Strip.jsx';
import Trained from '../../components/community/Trained.jsx';
import Plans from '../../components/community/Plans.jsx';
import Duels from '../../components/community/Duels.jsx';
import Week from '../../components/community/Week.jsx';
import Challenges from '../../components/community/Challenges.jsx';
import Feed from '../../components/community/Feed.jsx';
import Ranks from '../../components/community/Ranks.jsx';
import People from '../../components/community/People.jsx';
import TournamentPulse from '../../components/TournamentPulse.jsx';
import { IdentityMark } from '../../components/community/identity.jsx';
import { Go, useBack } from '../../components/community/bits.jsx';
import { RoomContext, roomApi } from '../../components/community/room.js';
import { fmt, plural } from '../../components/community/format.js';
import './progress/progress.css';
import './community.css';

const loadSheets = () => import('../../components/community/Sheets.jsx');
const Sheets = lazy(loadSheets);
const GroupSheet = lazy(() => import('../../components/community/GroupSheet.jsx'));
const InviteSheet = lazy(() => import('../../components/community/InviteSheet.jsx'));
const RaiseConcernSheet = lazy(() => import('../../components/concerns/RaiseConcernSheet.jsx'));

const HOME = '/app/client/community';
const LAST = 'community:last';
const TABS = [['today', 'Today'], ['feed', 'Feed'], ['ranks', 'Ranks'], ['people', 'People']];
/** Links sent before the redesign still open the right part. */
const OLD = { overview: 'today', community: 'today', leaderboard: 'ranks', activity: 'feed', members: 'people' };
const tabOf = (v) => (TABS.some(([k]) => k === v) ? v : OLD[v] || 'today');
const last = {
  get: () => { try { return localStorage.getItem(LAST); } catch { return null; } },
  set: (v) => { try { if (v) localStorage.setItem(LAST, v); else localStorage.removeItem(LAST); } catch { /* it opens on the gym instead */ } },
};

/** Which community the plain address opens: the last one, else the gym. */
export function firstRoom(rooms, was) {
  return (rooms.find((r) => r.key === was) || rooms.find((r) => r.joined) || rooms[0])?.key || null;
}


function Invitation({ invite, busy, onAnswer, marked }) {
  const c = invite.community;
  return (
    <section className="card cm-pad cm-invite" data-marked={marked || undefined} aria-label={`Invitation to ${c.name}`}>
      <div><IdentityMark name={c.name} theme={c.theme} mark={c.mark} size={48} /><p><b>{c.name}</b><small>{invite.inviterName} invited you · {plural(c.memberCount, 'member')}</small></p></div>
      <p className="pg-hint">Members see your workouts, streak and records in numbers. Health data is never shared.</p>
      <div className="cm-two">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => onAnswer(invite, false)}>Decline</button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => onAnswer(invite, true)}>Join</button>
      </div>
    </section>
  );
}

/** A gym member who has not joined their gym's community yet. */
function Join({ gym, say, onJoined }) {
  const [busy, setBusy] = useState(false);
  const join = async () => {
    setBusy(true);
    try { await api('/community/membership', { method: 'PUT', body: JSON.stringify({ enabled: true }) }); onJoined(); } catch (e) { say(e.message || 'Could not join', 'error'); setBusy(false); }
  };
  return (
    <section className="card cm-hello">
      <Art name="people" size={148} eager />
      <h2>{gym.name}</h2>
      <p>{gym.memberCount > 1 ? `${fmt(gym.memberCount)} members are in. They` : 'Members'} see your name, workouts, streak and records in numbers. A workout is shown only if you share it, and health data never is.</p>
      <button type="button" className="btn-primary btn-lg" disabled={busy} data-loading={busy || undefined} onClick={join}>Join the community</button>
    </section>
  );
}

/** The shape of the page while it is on its way. */
const Waiting = () => (
  <div aria-busy="true" aria-label="Loading">
    <div className="skeleton cm-wait-tabs" />
    <div className="cm-cols"><div><div className="skeleton" style={{ height: 236 }} /><div className="skeleton" style={{ height: 210, marginTop: 34 }} /></div><div><div className="skeleton" style={{ height: 330 }} /></div></div>
  </div>
);

/** A group with only you in it. */
function Alone({ onInvite }) {
  return (
    <section className="card cm-hello">
      <Art name="people" size={132} eager />
      <h2>Only you so far</h2>
      <p>Once a friend joins you can cheer, duel and plan sessions together.</p>
      <button type="button" className="btn-primary btn-lg" onClick={onInvite}>Invite people</button>
    </section>
  );
}

const InviteIcon = () => (
  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM19 8v6M22 11h-6" /></svg>
);

function Room({ room, top, tab, setTab, me, say, ask, onRoom, reloadList, raise, startInvite, onStarted }) {
  const overview = useFetch(room.overview, [room], { keep: `cm:${room.key}:overview` });
  const together = useFetch(room.together, [room], { keep: `cm:${room.key}:together` });
  const [sheet, setSheet] = useState(null);
  const [isOpen, setIsOpen] = useState(false);
  const [inviting, setInviting] = useState(!!startInvite);
  const turn = useRef(0);
  // "Invite people" opens once, on the group that was just made, not again
  // when the page is refreshed.
  useEffect(() => { if (startInvite) onStarted(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const open = useCallback((kind, props = {}) => {
    if (kind === 'invite') { setInviting(true); return; }
    turn.current += 1;
    setSheet({ kind, props, id: turn.current });
    setIsOpen(true);
  }, []);
  const [need, setNeed] = useState(false);
  const wants = tab === 'people' || (isOpen && ['member', 'duel', 'settings'].includes(sheet?.kind));
  useEffect(() => { if (wants) setNeed(true); }, [wants]);
  const members = useFetch(() => (need ? room.members() : Promise.resolve(null)), [room, need]);

  const o = overview.data; const t = together.data;
  const reloadOverview = useCallback(() => overview.reload({ silent: true }), [overview.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const reloadTogether = useCallback(async () => {
    try { together.put(await room.together()); } catch { /* what is on screen stays */ }
  }, [room, together.put]); // eslint-disable-line react-hooks/exhaustive-deps
  useBack(() => { reloadTogether(); reloadOverview(); });

  // The sheets are one tap away on every part, so they are fetched once the
  // page has settled rather than on that tap.
  useEffect(() => {
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1200));
    const h = idle(() => { loadSheets().catch(() => {}); });
    return () => (window.cancelIdleCallback || clearTimeout)(h);
  }, []);

  const value = useMemo(() => ({
    room, o, t, me, members, say, ask, open, goTab: setTab, reloadList,
    putTogether: together.put, reloadTogether, reloadOverview,
    goRoom: onRoom, gone: () => { last.set(null); onRoom(null); },
  }), [room, o, t, me, members, say, ask, open, setTab, reloadList, together.put, reloadTogether, reloadOverview, onRoom]);

  const right = o && (
    <div className="cm-head-do">
      {o.can?.invite && <button type="button" className="cm-round" aria-label="Invite people" onClick={() => open('invite')}><InviteIcon /></button>}
      <button type="button" className="cm-round" aria-label="Community settings" onClick={() => open('settings')}><Icon name="settings" size={19} /></button>
    </div>
  );
  const err = (!o && overview.error) || (!t && together.error);
  if (err) {
    if (err.status === 404) {
      return (
        <>
          {top()}
          <section className="card cm-hello">
            <h2>This community is no longer available</h2>
            <p>It was deleted, or you are not in it any more.</p>
            <button type="button" className="btn-secondary" onClick={() => { last.set(null); onRoom(null); }}>Go to your communities</button>
          </section>
        </>
      );
    }
    return <>{top()}<ErrorState error={err} onRetry={() => { overview.reload(); together.reload(); }} /></>;
  }
  if (!o || !t) return <>{top()}<Waiting /></>;

  const alone = room.kind === 'friend' && o.memberCount < 2;
  return (
    <RoomContext.Provider value={value}>
      {top(right)}
      <div className="cm-tabs"><Seg label="Community" value={tab} onChange={setTab} options={TABS.map(([v, label]) => ({ value: v, label }))} /></div>
      <div className="cm-part" key={tab} role="tabpanel" aria-label={TABS.find(([k]) => k === tab)[1]}>
        {tab === 'today' && (
          <div className="cm-cols">
            <div>
              {alone && <Alone onInvite={() => open('invite')} />}
              {!alone && <><Trained /><Plans /><Duels /></>}
            </div>
            <div>
              <Week />
              <Challenges />
              <div className="card cm-links">
                <TournamentPulse />
                {raise && <Go icon="lock" title="Raise a concern" onClick={raise}>Private, and never posted here.</Go>}
              </div>
            </div>
          </div>
        )}
        {tab === 'feed' && <Feed />}
        {tab === 'ranks' && <Ranks />}
        {tab === 'people' && <>{o.description && <p className="cm-about">{o.description}</p>}<People /></>}
      </div>
      <Suspense fallback={null}>
        {sheet && <Sheets key={sheet.id} sheet={sheet} open={isOpen} onClose={() => setIsOpen(false)} />}
        {inviting !== false && room.kind === 'friend' && <InviteSheet key={room.key} open={inviting} onClose={() => setInviting(false)} />}
      </Suspense>
    </RoomContext.Provider>
  );
}

export default function Community() {
  const nav = useNavigate();
  const { id } = useParams();
  const { pathname, search, state } = useLocation();
  const [params, setParams] = useSearchParams();
  const { user, isClient, isIndependent } = useAuth();
  const [toast, setToast] = useState(null);
  const say = useCallback((message, tone) => setToast({ message, tone }), []);
  const [ask, dialog] = useConfirm();
  const [raising, setRaising] = useState(false);
  const [busy, setBusy] = useState(null);
  const [solo, setSoloState] = useState(null);
  const setSolo = useCallback((next) => setSoloState((was) => (typeof next === 'function' ? next(was) : { way: next, open: true, id: (was?.id || 0) + 1 })), []);
  const list = useFetch(() => api('/communities'), [], { keep: '/communities' });

  const tab = tabOf(params.get('tab'));
  const setTab = useCallback((next) => {
    setParams((was) => {
      const p = new URLSearchParams(was);
      if (next === 'today') p.delete('tab'); else p.set('tab', next);
      return p;
    }, { replace: true });
  }, [setParams]);

  const gym = list.data?.gym;
  const rooms = useMemo(() => [
    ...(gym?.available ? [{ key: 'gym', kind: 'gym', name: gym.name, theme: 'gym', joined: gym.joined }] : []),
    ...(list.data?.communities || []).map((c) => ({ key: c.id, kind: 'friend', name: c.name, theme: c.theme, mark: c.mark, joined: true })),
  ], [list.data, gym]);
  const at = id || (pathname.endsWith('/gym') ? 'gym' : firstRoom(rooms, last.get()));
  const here = rooms.find((r) => r.key === at);
  const room = useMemo(() => (at ? roomApi(at === 'gym' ? 'gym' : 'friend', at) : null), [at]);
  useEffect(() => { if (here) last.set(at); }, [here, at]);

  const onRoom = useCallback((key, extra) => nav(!key ? HOME : key === 'gym' ? `${HOME}/gym` : `${HOME}/c/${key}`, { replace: true, state: extra }), [nav]);
  const reloadList = useCallback(() => list.reload({ silent: true }), [list.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const newGroup = useMemo(() => ({ goRoom: (key, extra) => { reloadList(); onRoom(key, extra); }, say }), [reloadList, onRoom, say]);

  const answer = async (invite, yes) => {
    setBusy(invite.id);
    try {
      const r = await api(`/communities/invites/${invite.id}/${yes ? 'accept' : 'decline'}`, { method: 'POST' });
      if (yes && r.communityId) { say(`You joined ${invite.community.name}`); reloadList(); onRoom(r.communityId); } else { say('Invitation declined'); reloadList(); }
    } catch (e) { say(e.message || 'Could not answer that', 'error'); }
    setBusy(null);
  };

  if (list.loading && !list.data) return <PageSkeleton />;
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.reload} />;
  const invites = list.data?.invites || [];
  const marked = params.get('invite');
  const top = (right) => (
    <>
      <PageHeader title="Community" right={right} className="cm-head" />
      {rooms.length > 0 && <Strip rooms={rooms} at={at} onPick={onRoom} onNew={() => setSolo('create')} />}
      {tab === 'today' && invites.map((i) => <Invitation key={i.id} invite={i} busy={busy === i.id} marked={i.id === marked} onAnswer={answer} />)}
    </>
  );
  return (
    <div className="cm pg">
      {!at ? <>{top()}
        <section className="card cm-hello">
          <Art name="people" size={148} eager />
          <h2>Train with friends</h2>
          <p>Start a private group. Friends from any gym can join, and you can cheer, duel and plan sessions together.</p>
          <button type="button" className="btn-primary btn-lg" onClick={() => setSolo('create')}>Create a group</button>
          <button type="button" className="pg-link" onClick={() => setSolo('join')}>Join with a code</button>
        </section></>
        : here && !here.joined ? <>{top()}<Join gym={gym} say={say} onJoined={reloadList} /></>
          : <Room key={at} room={room} top={top} tab={tab} setTab={setTab} me={user?.name} say={say} ask={ask} onRoom={onRoom} reloadList={reloadList} startInvite={state?.invite} onStarted={() => nav(pathname + search, { replace: true, state: null })} raise={at === 'gym' && isClient && !isIndependent ? () => setRaising(true) : null} />}
      <Suspense fallback={null}>
        {solo && <RoomContext.Provider value={newGroup}><GroupSheet key={solo.id} start={solo.way} open={solo.open} onClose={() => setSolo((s) => ({ ...s, open: false }))} /></RoomContext.Provider>}
        {raising && <RaiseConcernSheet onClose={() => setRaising(false)} />}
      </Suspense>
      {dialog}
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
    </div>
  );
}
