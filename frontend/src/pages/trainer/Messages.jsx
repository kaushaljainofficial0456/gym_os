/**
 * MESSAGES -- an inbox: people on the left, the conversation on the right,
 * and on a phone one then the other. Whoever is waiting on a reply is at the
 * top. It used to open on an empty box with a drop-down of every member, and
 * four kinds of message to choose between before typing one.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { useFetch, localDateKey } from '../../utils.js';
import { Avatar, Card, ErrorState, Empty, PageSkeleton, Toast } from '../../components/UI.jsx';

/* One tap writes it, they can change it, Send sends it. The kind is what the
   member's app files it under. */
const QUICK = [
  ['message', 'How is your training going this week?'],
  ['checkin_reminder', 'Please send your weekly check-in when you can.'],
  ['message', 'We missed you at the gym. When are you coming next?'],
];

/* The reader's own calendar day: a message sent at 00:30 in India is still
   "yesterday" in UTC, so slicing the timestamp filed it a day early. */
const dayOf = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : localDateKey(d); };
const dayLabel = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  if (dayOf(iso) === localDateKey(today)) return 'Today';
  if (dayOf(iso) === localDateKey(new Date(today.getTime() - 86400000))) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
};
const clockOf = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
const whenShort = (iso) => (dayLabel(iso) === 'Today' ? clockOf(iso) : dayLabel(iso));

export default function Messages() {
  const { user, isOwner } = useAuth();
  // In the address, so Back on a phone returns to the list, and "Send
  // message" elsewhere can open one person's conversation.
  const [params, setParams] = useSearchParams();
  const clientId = params.get('to') || '';
  const clients = useFetch(() => api('/clients?sort=name'), [], { keep: '/clients?sort=name' });
  const threads = useFetch(() => api('/messages/threads'), [], { keep: '/messages/threads' });
  const unread = useFetch(() => api('/messages/unread'));
  const thread = useFetch(() => (clientId ? api(`/messages?client_id=${clientId}`) : Promise.resolve({ messages: [] })), [clientId]);
  const [q, setQ] = useState('');
  const [type, setType] = useState('message');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState('');
  const box = useRef(null);
  const input = useRef(null);

  // The newest message, by scrolling the conversation itself: scrollIntoView
  // also dragged the whole page down on a phone.
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [thread.data, clientId]);
  useEffect(() => { setBody(''); setType('message'); }, [clientId]);

  /* Opening a thread IS the read receipt -- no "mark as read" button to
     remember. Scoped server-side to messages addressed to you, so reading
     never clears the other side's badge on their behalf. Best-effort: a
     failed receipt must not stop you reading the conversation. */
  useEffect(() => {
    if (!clientId) return;
    api('/messages/read', { method: 'POST', body: JSON.stringify({ client_id: clientId }) })
      .then(() => {
        unread.reload({ silent: true });
        // The layout holds its own unread count for the nav badge.
        window.dispatchEvent(new Event('sk-os:messages-read'));
      })
      .catch(() => {});
  }, [clientId, thread.data]);   // eslint-disable-line react-hooks/exhaustive-deps

  const unreadBy = unread.data?.byClient || {};
  const people = useMemo(() => {
    const last = new Map((threads.data?.threads || []).map((t) => [t.clientId, t]));
    const needle = q.trim().toLowerCase();
    return (clients.data?.clients || [])
      .filter((c) => !needle || String(c.name || '').toLowerCase().includes(needle))
      .map((c) => ({ ...c, last: last.get(c.id), waiting: (unread.data?.byClient || {})[c.id] || 0 }))
      // Waiting on you first, then the latest conversations, then everybody else by name.
      .sort((a, b) => (b.waiting > 0) - (a.waiting > 0)
        || String(b.last?.at || '').localeCompare(String(a.last?.at || ''))
        || String(a.name || '').localeCompare(String(b.name || '')));
  }, [clients.data, threads.data, unread.data, q]);

  if (clients.loading) return <PageSkeleton variant="split" label="Loading messages" />;
  if (clients.error) return <ErrorState error={clients.error} onRetry={clients.reload} />;

  const all = clients.data?.clients || [];
  const name = all.find((c) => c.id === clientId)?.name || '';
  const msgs = thread.data?.messages || [];
  const waiting = Object.keys(unreadBy).length;
  const noun = isOwner ? 'member' : 'client';

  const send = async () => {
    if (!body.trim() || !clientId || sending) return;
    setSending(true);
    try {
      await api('/messages', { method: 'POST', body: JSON.stringify({ client_id: clientId, type, body }) });
      setBody(''); setType('message');
      thread.reload({ silent: true }); threads.reload({ silent: true }); unread.reload({ silent: true });
    } catch (e) {
      // The words stay in the box, and the reason is said: a refused message
      // must never look like a sent one.
      setToast(e.message || 'Could not send. The message was not delivered.');
    }
    setSending(false);
  };

  return (
    <div className="space-y-5">
      <Toast message={toast} onDone={() => setToast('')} tone="error" />
      <div className={clientId ? 'max-[859px]:hidden' : ''}>
        <h1 className="t-title">Messages</h1>
        <p className="t-sub mt-1.5">{waiting ? `${waiting} ${waiting === 1 ? 'person is' : 'people are'} waiting for a reply.` : `Pick a ${noun} to write to them.`}</p>
      </div>

      <div className="ws-chat" data-open={!!clientId}>
        <section className="ws-chat-people grid gap-3" aria-label="People">
          {all.length > 8 && <input className="input" type="search" placeholder="Search a name" aria-label={`Search ${noun}s`} value={q} onChange={(e) => setQ(e.target.value)} />}
          {/* Said, not swallowed: without it every row claimed "No messages yet". */}
          {threads.error && <ErrorState error={threads.error} onRetry={threads.reload} />}
          {!people.length ? (
            <Empty art={all.length ? 'search' : 'people'} title={all.length ? 'Nobody by that name' : `No ${noun}s yet`} hint={all.length ? 'Check the spelling.' : `Add a ${noun} first, then write to them here.`} />
          ) : (
            <div className="ws-group ws-people">
              {people.map((c) => (
                <button key={c.id} type="button" className={`ws-row${c.id === clientId ? ' is-active' : ''}`} aria-current={c.id === clientId ? 'true' : undefined}
                  onClick={() => setParams({ to: c.id }, { replace: !!clientId })}>
                  <Avatar name={c.name} size={38} />
                  <span className="ws-row-main">
                    <span className="flex items-baseline gap-2"><span className="ws-row-title truncate flex-1">{c.name}</span>{c.last && <span style={{ fontSize: 12.5, color: 'var(--faint)' }}>{whenShort(c.last.at)}</span>}</span>
                    <span className="ws-row-sub truncate">{c.last ? `${c.last.mine ? 'You: ' : ''}${c.last.preview}` : threads.data ? 'No messages yet' : ''}</span>
                  </span>
                  {c.waiting > 0 && <span className="ws-badge">{c.waiting}<span className="sr-only"> unread</span></span>}
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="ws-chat-thread" aria-label={name ? `Conversation with ${name}` : 'Conversation'}>
          <div className="min-[860px]:hidden"><button type="button" className="ws-back" onClick={() => setParams({}, { replace: true })}><ChevronLeft size={22} strokeWidth={2.2} aria-hidden="true" />Messages</button></div>
          <Card className="p-4 sm:p-5">
            {!clientId ? <div className="ws-chat-scroll grid place-content-center"><Empty art="chat" title={`Pick a ${noun}`} hint="Their conversation opens here." /></div> : (
              <>
                <div className="flex items-center gap-3 pb-3 mb-3" style={{ borderBottom: '1px solid var(--line)' }}>
                  <Avatar name={name} size={36} />
                  <h2 className="font-bold truncate" style={{ fontSize: 18, letterSpacing: '-.02em', color: 'var(--ink)' }}>{name || 'Conversation'}</h2>
                </div>
                <div className="ws-chat-scroll space-y-2 pr-1" ref={box} tabIndex={0} role="log" aria-label="Messages">
                  {msgs.map((m, i) => {
                    const mine = m.from_user === user?.id;
                    const newDay = i === 0 || dayOf(m.created_at) !== dayOf(msgs[i - 1].created_at);
                    return (
                      <div key={m.id}>
                        {/* The day, where it changes: "2:10 am" on last month's message misleads. */}
                        {newDay && <div className="text-center my-3" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--mute)' }}>{dayLabel(m.created_at)}</div>}
                        <div className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                          <div className={`ws-bubble${mine ? ' is-mine' : ''}`}>{m.body}</div>
                          <div className="ws-bubble-meta">{!mine && m.from_name !== name ? `${m.from_name} · ` : ''}{clockOf(m.created_at)}</div>
                        </div>
                      </div>
                    );
                  })}
                  {/* A thread that failed to load is not an empty one. */}
                  {thread.error && <ErrorState error={thread.error} onRetry={thread.reload} />}
                  {!thread.error && !thread.loading && !msgs.length && <Empty art="chat" title="No messages yet" hint={`Say hello to ${name}.`} />}
                </div>
                <div className="grid gap-3 pt-3 mt-3" style={{ borderTop: '1px solid var(--line)' }}>
                  {!body && (
                    <div className="ws-chips" role="group" aria-label="Ready-made messages">
                      {QUICK.map(([t, text]) => <button key={text} type="button" onClick={() => { setType(t); setBody(text); input.current?.focus(); }}>{text}</button>)}
                    </div>
                  )}
                  <div className="flex gap-2">
                    <input className="input flex-1 min-w-0" ref={input} aria-label={`Message ${name}`} placeholder="Write a message" maxLength={2000}
                      value={body} onChange={(e) => { setBody(e.target.value); if (!e.target.value) setType('message'); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) send(); }} />
                    <button type="button" className="btn-primary shrink-0" onClick={send} disabled={sending || !body.trim()}>{sending ? 'Sending…' : 'Send'}</button>
                  </div>
                </div>
              </>
            )}
          </Card>
        </section>
      </div>
    </div>
  );
}
