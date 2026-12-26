/**
 * One community, whichever kind it is.
 *
 * A gym community and a friend community are different on the server (one is
 * an opt-in at a gym, the other an invite-only group that crosses gyms) and
 * the same to the person using them. `roomApi` is the only place that knows
 * the difference; every part of the page is written once, against this.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api.js';

export const RoomContext = createContext(null);
export const useRoom = () => useContext(RoomContext);

const send = (method) => (path, body) => api(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const post = send('POST'); const put = send('PUT'); const patch = send('PATCH'); const del = send('DELETE');

const PAGE = 15;

/* ── one shape for a feed item ── */
const fromEvent = (e) => ({
  key: e.id, id: e.id, target: e.id, at: e.createdAt, clientId: e.clientId, name: e.authorName, gym: e.gym,
  ...(e.type === 'workout' ? {
    kind: 'workout',
    workout: { name: e.payload.name, durationMin: e.payload.durationMin, volume: e.payload.volume, sets: e.payload.setCount, exercises: e.payload.exercises || [], records: e.payload.prCount || 0 },
  } : e.type === 'pr' ? { kind: 'pr', records: e.payload.records || [], workoutName: e.payload.workoutName }
    : { kind: e.type }),
});
const fromShare = (s) => ({
  key: `share:${s.id}`, id: s.id, target: { type: 'share', id: s.id }, kind: 'workout', at: s.createdAt, clientId: s.clientId, name: s.authorName,
  followersOnly: s.visibility === 'followers',
  workout: { name: s.workoutName, exercises: Array.isArray(s.payload) ? s.payload : [] },
});
const fromRecords = (p) => ({
  key: `pr:${p.id}`, id: p.id, target: { type: 'pr', id: p.id }, kind: 'pr', clientId: p.clientId, name: p.memberName, records: p.records || [],
  // created_at is when the row was written. For history typed in later that
  // is days after the session, so it counts only on the record's own day.
  at: p.createdAt && String(p.createdAt).slice(0, 10) === p.date ? p.createdAt : `${p.date}T12:00:00Z`,
});
const newest = (a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0) || String(b.id).localeCompare(String(a.id));

function gymApi() {
  const base = '/community';
  return {
    kind: 'gym',
    base,
    path: '/app/client/community/gym',
    overview: async () => {
      const d = await api(`${base}/overview?period=week`);
      return {
        ...d, name: d.gym?.name || 'Your gym', memberCount: d.pulse?.members || 0, shareStats: true, can: {},
        yourStreak: null, theme: 'gym', mark: null,
      };
    },
    boards: (period) => api(`${base}/leaderboards?period=${period}`),
    members: () => api(`${base}/members?limit=200`).then((d) => ({
      following: d.following || [],
      list: d.members.map((m) => ({
        clientId: m.clientId, name: m.name, avatar: m.avatar, isYou: m.clientId === d.you, role: 'member', sharesStats: true,
        stats: { workoutsThisMonth: m.workoutsThisMonth, prsThisMonth: m.prsThisMonth, lastActive: m.lastActive },
      })),
    })),
    follow: (id, on) => (on ? post : del)(`${base}/follows/${id}`),
    async feed({ cursor, scope }) {
      const offset = cursor || 0;
      const [shares, prs] = await Promise.all([
        api(`${base}/feed?limit=${PAGE}&offset=${offset}&scope=${scope}`),
        offset ? null : api(`${base}/prs?limit=30&scope=${scope}`),
      ]);
      const list = shares.shares || [];
      return {
        items: [...list.map(fromShare), ...(prs?.prs || []).map(fromRecords)],
        next: shares.hasMore ? offset + list.length : null,
      };
    },
    filterHere: true,
    social: (items) => post(`${base}/social`, { targets: items.slice(0, 100).map((i) => i.target) }).then((r) => r.social || {}),
    react: (item, emoji) => post(`${base}/reactions`, { target_type: item.target.type, target_id: item.id, emoji }),
    comments: (item) => api(`${base}/comments?target_type=${item.target.type}&target_id=${encodeURIComponent(item.id)}`),
    addComment: (item, body) => post(`${base}/comments`, { target_type: item.target.type, target_id: item.id, body }),
    removeComment: (id) => del(`${base}/comments/${id}`),
    remove: (item) => del(`${base}/shares/${item.id}`),
    // A record in a gym is not a post: it shows because it was set. The
    // member's say over that is in the community's settings.
    removable: (item) => item.kind === 'workout',
    copy: (item) => post(`${base}/shares/${item.id}/copy`, {
      name: item.workout.name, exercises: item.workout.exercises.map((e) => ({ ...e, exercise_id: e.exercise_id || null })),
    }),
    shareable: () => api(`${base}/shareable-workouts`),
    share: (workoutId, { audience }) => post(`${base}/shares`, { workout_id: workoutId, visibility: audience }),
    preferences: (body) => put(`${base}/preferences`, body),
    leave: () => put(`${base}/membership`, { enabled: false }),
  };
}

function groupApi(id) {
  const base = `/communities/${id}`;
  return {
    kind: 'friend',
    id,
    base,
    path: `/app/client/community/c/${id}`,
    overview: async () => {
      const d = await api(`${base}/overview?period=week`);
      const c = d.community;
      return {
        ...d, name: c.name, description: c.description, theme: c.theme, mark: c.mark, memberCount: c.memberCount, you: c.you.clientId,
        shareStats: c.you.shareStats, role: c.you.role, can: c.you.permissions || {}, community: c,
      };
    },
    boards: (period) => api(`${base}/leaderboards?period=${period}`),
    members: () => api(`${base}/members`).then((d) => ({ following: null, list: d.members })),
    member: (cid) => api(`${base}/members/${cid}`),
    async feed({ cursor, filter }) {
      const q = new URLSearchParams({ limit: String(PAGE), filter: { workout: 'workouts', pr: 'prs' }[filter] || 'all', ...(cursor ? { cursor } : {}) });
      const d = await api(`${base}/feed?${q}`);
      return { items: (d.events || []).map(fromEvent), next: d.nextCursor || null };
    },
    social: (items) => post(`${base}/social`, { event_ids: items.slice(0, 100).map((i) => i.id) }).then((r) => r.social || {}),
    react: (item, emoji) => post(`${base}/reactions`, { event_id: item.id, emoji }),
    comments: (item) => api(`${base}/comments?event_id=${encodeURIComponent(item.id)}`),
    addComment: (item, body) => post(`${base}/comments`, { event_id: item.id, body }),
    removeComment: (cid) => del(`${base}/comments/${cid}`),
    remove: (item) => del(`${base}/events/${item.id}`),
    removable: (item) => item.kind === 'workout' || item.kind === 'pr',
    copy: (item) => post(`${base}/events/${item.id}/copy`),
    shareable: () => api(`${base}/shareable-workouts`),
    share: (workoutId, { records }) => post(`${base}/shares`, { workout_id: workoutId, include_workout: true, include_prs: records }),
    challenge: (cid) => api(`${base}/challenges/${cid}`),
    addChallenge: (body) => post(`${base}/challenges`, body),
    removeChallenge: (cid) => del(`${base}/challenges/${cid}`),
    setRole: (cid, role) => patch(`${base}/members/${cid}`, { role }),
    removeMember: (cid) => del(`${base}/members/${cid}`),
    transfer: (cid) => post(`${base}/transfer`, { client_id: cid }),
    leave: () => post(`${base}/leave`),
  };
}

export function roomApi(kind, id) {
  const r = kind === 'gym' ? gymApi() : groupApi(id);
  const { base } = r;
  return {
    ...r,
    key: kind === 'gym' ? 'gym' : id,
    together: () => api(`${base}/together`),
    cheer: (ids, on = true) => post(`${base}/cheers`, { client_ids: ids, on }),
    plan: (body) => post(`${base}/plans`, body),
    cancelPlan: (pid) => del(`${base}/plans/${pid}`),
    going: (pid, on) => post(`${base}/plans/${pid}/going`, { on }),
    askDuel: (body) => post(`${base}/duels`, body),
    answerDuel: (did, accept) => post(`${base}/duels/${did}/answer`, { accept }),
    endDuel: (did) => del(`${base}/duels/${did}`),
  };
}

export const NO_SOCIAL = { counts: {}, mine: [], comments: 0 };

/** The feed, with the reactions on it. */
export function useFeed(room, { filter, scope, toast }) {
  const [state, setState] = useState({ items: null, next: null, error: null });
  const [social, setSocial] = useState({});
  const [more, setMore] = useState(false);
  const live = useRef(0);

  const load = useCallback(async () => {
    const turn = ++live.current;
    try {
      const d = await room.feed({ filter, scope });
      if (turn === live.current) setState({ items: d.items.sort(newest), next: d.next, error: null });
    } catch (error) {
      if (turn === live.current) setState((s) => ({ ...s, items: s.items || [], error }));
    }
  }, [room, filter, scope]);
  useEffect(() => { load(); return () => { live.current += 1; }; }, [load]);

  const items = useMemo(() => (!state.items || !room.filterHere || filter === 'all' ? state.items
    : state.items.filter((i) => i.kind === filter)), [state.items, room, filter]);

  // Counts for everything on screen in one request, not one per card.
  const wanted = (state.items || []).filter((i) => i.kind === 'workout' || i.kind === 'pr');
  const ids = wanted.map((i) => i.key).join();
  useEffect(() => {
    if (!ids) return undefined;
    let alive = true;
    room.social(wanted).then((s) => { if (alive) setSocial((was) => ({ ...was, ...s })); }).catch(() => { /* the feed reads without them */ });
    return () => { alive = false; };
  }, [room, ids]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = async () => {
    setMore(true);
    try {
      const d = await room.feed({ filter, scope, cursor: state.next });
      setState((s) => {
        const have = new Set(s.items.map((i) => i.key));
        return { items: [...s.items, ...d.items.filter((i) => !have.has(i.key))].sort(newest), next: d.next, error: null };
      });
    } catch (e) { toast(e.message || 'Could not load more'); }
    setMore(false);
  };

  const react = async (item, emoji) => {
    const was = social[item.key] || NO_SOCIAL;
    const had = was.mine.includes(emoji);
    setSocial((s) => ({
      ...s,
      [item.key]: {
        ...was,
        mine: had ? was.mine.filter((m) => m !== emoji) : [...was.mine, emoji],
        counts: { ...was.counts, [emoji]: Math.max(0, (was.counts[emoji] || 0) + (had ? -1 : 1)) },
      },
    }));
    try { await room.react(item, emoji); } catch (e) {
      setSocial((s) => ({ ...s, [item.key]: was }));
      toast(e.message || 'Could not save that');
    }
  };

  const remove = async (item) => {
    try {
      await room.remove(item);
      setState((s) => ({ ...s, items: s.items.filter((i) => i.key !== item.key) }));
      toast('Removed from the feed');
    } catch (e) { toast(e.message || 'Could not remove that'); }
  };

  const commented = (item, n) => setSocial((s) => ({ ...s, [item.key]: { ...(s[item.key] || NO_SOCIAL), comments: n } }));

  return { items, error: state.error, hasMore: state.next != null, more, loadMore, social, react, remove, commented, reload: load };
}
