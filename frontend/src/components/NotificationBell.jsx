/**
 * NOTIFICATION BELL — the single place anything wants your attention.
 *
 * WHY THIS MERGED. The header carried TWO bell-shaped buttons: this one,
 * and a "Coach" button opening the AI brief drawer. The old comment here
 * argued they were "genuinely different features" that the text label
 * kept distinguishable. They are different features, but that is an
 * argument about the code, not about the person reading the header: two
 * bells side by side means "which bell do I press?", every time. One bell
 * now owns everything that wants attention, and the DIFFERENCE between
 * kinds is expressed inside the panel, where there is room to say it.
 *
 * SEGREGATION, NOT SEPARATION. The coach brief sits pinned at the top
 * because it is advice addressed to you personally; everything else is a
 * stream of events grouped by recency. The filter chips only appear when
 * there is actually more than one kind present -- a chip row over three
 * notifications is chrome pretending to be a feature.
 *
 * REMINDERS. This is also what makes a member's reminders arrive: it asks
 * the server for anything now due when the app opens, when it returns to
 * the foreground and every few minutes, and keeps the badge current
 * (see reminders.js). It used to read the count once, at mount, so a
 * coach's message only showed up after a reload.
 */
import { useEffect, useRef, useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { GENERATE_EVERY_MS, UNREAD_POLL_MS, generateReminders, reminderLink } from '../reminders.js';

function timeAgo(iso) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const mins = Math.max(0, Math.round((Date.now() - then) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}

/** Recency buckets. People look for "what happened since I last looked",
 *  not for a notification's type taxonomy. */
function bucketOf(iso) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return 'Earlier';
  const days = (Date.now() - then) / 86400000;
  if (days < 1) return 'Today';
  if (days < 7) return 'This week';
  return 'Earlier';
}

/** The bell has its own marks, so an emoji at the front of a title is dropped. */
const plainTitle = (t) => String(t || '').replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '');

const BUCKETS = ['Today', 'This week', 'Earlier'];

export default function NotificationBell({
  hasBrief = false, briefPriority = false, onOpenCoach,
}) {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const ref = useRef(null);
  const navigate = useNavigate();

  const load = () => {
    setLoading(true);
    setErr('');
    api('/notifications?limit=30')
      .then((r) => { setNotifications(r.notifications || []); setUnreadCount(r.unread_count || 0); })
      .catch((e) => setErr(e.message || 'Could not load notifications'))
      .finally(() => setLoading(false));
  };

  const { isClient } = useAuth();
  useEffect(() => {
    let alive = true;
    const refreshCount = () => api('/notifications/unread-count')
      .then((r) => { if (alive) setUnreadCount(r.unreadCount || 0); })
      .catch(() => {});
    // Reminders are a member's; staff only need the badge kept current.
    const generate = () => (isClient ? generateReminders() : Promise.resolve()).finally(refreshCount);
    generate();
    // Generation keeps running in a background tab -- that is when a
    // system notification is the point -- while the cheap count poll only
    // runs while someone is looking.
    const gen = setInterval(generate, GENERATE_EVERY_MS);
    const poll = setInterval(() => { if (document.visibilityState === 'visible') refreshCount(); }, UNREAD_POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') generate(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(gen);
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isClient]);

  useEffect(() => {
    if (!open) return undefined;
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) load();
  };

  // Some notifications are about a specific place in the app (an invitation
  // to answer, a reaction on a post). Those carry a link, and tapping the row
  // should go there -- a notification that only marks itself read is a
  // dead end.
  const openNotification = (n) => {
    markRead(n);
    const link = reminderLink(n);
    if (!link) return;
    setOpen(false);
    navigate(link);
  };

  const markRead = async (n) => {
    if (n.read) return;
    setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, read: 1 } : x)));
    setUnreadCount((c) => Math.max(0, c - 1));
    try {
      await api(`/notifications/${n.id}/read`, { method: 'PATCH' });
    } catch {
      setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, read: 0 } : x)));
      setUnreadCount((c) => c + 1);
    }
  };

  const markAllRead = async () => {
    if (!notifications.some((n) => !n.read)) return;
    setNotifications((prev) => prev.map((x) => ({ ...x, read: 1 })));
    setUnreadCount(0);
    try {
      await api('/notifications/read-all', { method: 'POST' });
    } catch {
      load();
    }
  };

  const shown = useMemo(
    () => (onlyUnread ? notifications.filter((n) => !n.read) : notifications),
    [notifications, onlyUnread]);

  const grouped = useMemo(() => {
    const m = new Map(BUCKETS.map((b) => [b, []]));
    for (const n of shown) m.get(bucketOf(n.created_at))?.push(n);
    return BUCKETS.map((b) => [b, m.get(b)]).filter(([, list]) => list.length);
  }, [shown]);

  // One dot for anything wanting attention, from either source -- the
  // whole point of merging is that you check one thing.
  const attention = unreadCount > 0 || (hasBrief && briefPriority);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={toggle}
        /* .tap-target because the drawn button is 36x28 -- well under a
           thumb. It expands the HIT area by 12px in every direction
           without moving a pixel of chrome, and the nearest neighbour in
           this header is 130px away, so nothing overlaps. */
        className="chrome-btn tap-target relative !px-2.5 !py-2"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={unreadCount > 0 ? `Notifications — ${unreadCount} unread` : 'Notifications'}
      >
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
        {attention && (
          <span aria-hidden="true" className="absolute rounded-full tabular-nums"
            style={{
              top: unreadCount > 0 ? 0 : 6, right: unreadCount > 0 ? 0 : 8,
              minWidth: unreadCount > 0 ? 16 : 8, height: unreadCount > 0 ? 16 : 8,
              background: 'var(--accent)', color: 'var(--accent-contrast)',
              boxShadow: '0 0 0 2px rgb(var(--bg-rgb))',
              fontSize: 10, lineHeight: '16px', fontWeight: 700, textAlign: 'center',
              padding: unreadCount > 9 ? '0 3px' : 0,
            }}>
            {unreadCount > 0 ? (unreadCount > 9 ? '9+' : unreadCount) : ''}
          </span>
        )}
      </button>

      {open && (
        <div role="menu"
             className="absolute right-0 top-full mt-1.5 w-[19rem] max-h-[72vh] overflow-hidden flex flex-col anim-scaleIn z-50 card !p-0"
             style={{ borderRadius: 'var(--r-lg)', boxShadow: 'var(--e-3)' }}>

          <div className="flex items-center justify-between px-3.5 py-2.5 shrink-0" style={{ borderBottom: '1px solid var(--line)' }}>
            <span className="font-grotesk text-[12.5px] font-bold" style={{ color: 'var(--ink)' }}>Notifications</span>
            {unreadCount > 0 && (
              <button onClick={markAllRead}
                      className="text-[12px] font-semibold rounded-lg px-2"
                      style={{ minHeight: 28, color: 'var(--accent)' }}>
                Mark all read
              </button>
            )}
          </div>

          <div className="overflow-y-auto">
            {/* The coach brief, pinned. It is advice addressed to you, not
                an event in a stream, so it keeps its own place at the top
                rather than being sorted in among gym updates. */}
            {onOpenCoach && (
              <button
                role="menuitem"
                onClick={() => { setOpen(false); onOpenCoach(); }}
                className="w-full text-left px-3.5 py-3 flex items-center gap-2.5 transition-colors"
                style={{ borderBottom: '1px solid var(--line)', background: briefPriority ? 'var(--accent-soft)' : 'transparent' }}
              >
                <span aria-hidden="true" className="shrink-0 grid place-items-center rounded-lg"
                      style={{ width: 30, height: 30, background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2a7 7 0 0 0-4 12.7V17a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-2.3A7 7 0 0 0 12 2zM9 22h6" />
                  </svg>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] font-semibold" style={{ color: 'var(--ink)' }}>Coach brief</span>
                  <span className="block text-[12px] mt-0.5" style={{ color: 'var(--mute)' }}>
                    {hasBrief ? (briefPriority ? 'New guidance for you' : 'Your latest guidance') : 'Nothing new right now'}
                  </span>
                </span>
                {briefPriority && (
                  <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0" style={{ background: 'var(--accent)' }} />
                )}
              </button>
            )}

            {/* Unread filter only when it would actually do something. */}
            {notifications.length > 4 && unreadCount > 0 && (
              <div className="px-3.5 py-2" style={{ borderBottom: '1px solid var(--line)' }}>
                <button
                  onClick={() => setOnlyUnread((v) => !v)}
                  aria-pressed={onlyUnread}
                  className="rounded-lg px-2.5 text-[12px] font-semibold"
                  style={{
                    minHeight: 30,
                    background: onlyUnread ? 'var(--accent-soft)' : 'transparent',
                    border: `1px solid ${onlyUnread ? 'var(--accent)' : 'var(--line)'}`,
                    color: onlyUnread ? 'var(--accent)' : 'var(--mute)',
                  }}
                >
                  Unread only · {unreadCount}
                </button>
              </div>
            )}

            {loading && (
              <div className="px-3.5 py-6 text-center text-[12px]" style={{ color: 'var(--faint)' }}>Loading…</div>
            )}
            {!loading && err && (
              <div className="px-3.5 py-6 text-center text-[12px]" style={{ color: 'var(--bad)' }}>{err}</div>
            )}
            {!loading && !err && shown.length === 0 && (
              <div className="px-3.5 py-7 text-center">
                <div className="text-[12px] font-semibold" style={{ color: 'var(--ink)' }}>
                  {onlyUnread ? 'Nothing unread' : 'You’re all caught up'}
                </div>
                <div className="text-[12px] mt-1 leading-relaxed" style={{ color: 'var(--faint)' }}>
                  {onlyUnread ? 'Everything here has been read.' : 'Updates from your gym and your coach appear here.'}
                </div>
              </div>
            )}

            {!loading && !err && grouped.map(([bucket, list]) => (
              <div key={bucket}>
                <div className="px-3.5 pt-2.5 pb-1 text-[13px] font-semibold"
                     style={{ color: 'var(--faint)' }}>
                  {bucket}
                </div>
                {list.map((n) => (
                  <button
                    key={n.id}
                    role="menuitem"
                    onClick={() => openNotification(n)}
                    className="w-full text-left px-3.5 py-2.5 flex items-start gap-2.5 transition-colors"
                    style={{ borderBottom: '1px solid var(--line)', background: n.read ? 'transparent' : 'var(--accent-soft)' }}
                  >
                    <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5"
                      style={{ background: n.read ? 'transparent' : 'var(--accent)' }} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-semibold truncate" style={{ color: 'var(--ink)' }}>{plainTitle(n.title)}</div>
                      {n.body && <div className="text-[12px] mt-0.5 line-clamp-2" style={{ color: 'var(--mute)' }}>{n.body.replace(/\s*\n+\s*/g, ' · ')}</div>}
                      <div className="text-[12px] mt-1" style={{ color: 'var(--faint)' }}>{timeAgo(n.created_at)}</div>
                    </div>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
