/**
 * CHECK-IN -- the desk's door screen. Type a few letters of a name or the
 * last digits of a phone number, press Enter, and the member is checked in
 * for today. The result says plainly if their membership has ended, is
 * frozen, or they owe money: the desk decides what to do, the screen just
 * makes sure nobody misses it. Today's list of who came in sits alongside.
 */
import Icon from '../../components/Icon.jsx';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, Avatar, Spinner, ErrorState, Empty } from '../../components/UI.jsx';
import { usePortal, MemberStatus, inr, fmtDate, errText, Notice, Forbidden, ContactButtons, messages } from './portal.jsx';

export default function CheckIn() {
  const portal = usePortal();
  const canCheck = portal.can('checkin.record');
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [active, setActive] = useState(0);
  const [result, setResult] = useState(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const input = useRef(null);
  const list = useFetch(() => api('/manager/checkins'), []);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setFound([]); return undefined; }
    let alive = true;
    const t = setTimeout(() => {
      api(`/manager/search?q=${encodeURIComponent(text)}`).then((r) => { if (alive) { setFound(r.members || []); setActive(0); } }).catch(() => {});
    }, 140);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);

  if (!portal.can('checkin.record', 'attendance.view')) return <Forbidden what="check-in" />;

  // Who is already in today: they get a tick, not a second Check in button.
  const inToday = new Set((list.data?.checkins || []).map((c) => c.memberId));
  const checkIn = async (m) => {
    if (!m || busy || inToday.has(m.id)) return;
    setBusy(m.id); setProblem('');
    try {
      const out = await api(`/manager/members/${m.id}/checkin`, { method: 'POST' });
      setResult({ ...out, phone: m.phone, outstanding: m.outstanding });
      setQ(''); setFound([]);
      list.reload({ silent: true });
      input.current?.focus();
    } catch (e) { setProblem(errText(e)); } finally { setBusy(''); }
  };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(found.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter' && found[active] && canCheck) { e.preventDefault(); checkIn(found[active]); }
  };
  const blocking = result?.warnings?.some((w) => ['expired', 'no_membership', 'pending_payment', 'frozen', 'upcoming'].includes(w.code));
  const gym = portal.gym?.name || 'the gym';

  return (
    <div className="grid gap-5">
      <PageHeader title="Check-in" sub={`${list.data?.count ?? '…'} checked in today`} />
      <div className="grid gap-5 lg:grid-cols-5">
        <div className="lg:col-span-3 grid gap-4 content-start">
          <Card>
            <label className="field">
              <span className="field-label">Find the member</span>
              <input ref={input} className="input" style={{ fontSize: 17, minHeight: 54 }} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
                placeholder="Name or last 4 phone digits" aria-label="Find a member to check in" autoComplete="off" />
            </label>
            {found.length > 0 && (
              <ul className="mp-list mt-3" role="listbox">
                {found.map((m, i) => (
                  <li key={m.id} role="option" aria-selected={i === active} className="mp-row" style={i === active ? { background: 'rgb(var(--tint-rgb) / .06)' } : undefined} onMouseEnter={() => setActive(i)}>
                    <Avatar name={m.name} size={38} />
                    <span className="mp-row-main">
                      <span className="mp-row-title block truncate">{m.name}</span>
                      <span className="mp-row-sub block truncate">{[m.phone, m.planName || 'No plan', m.endDate && `ends ${fmtDate(m.endDate)}`].filter(Boolean).join(' · ')}</span>
                    </span>
                    <MemberStatus status={m.status} />
                    {canCheck && (inToday.has(m.id)
                      ? <span className="mp-in-today" aria-label={`${m.name} is already checked in today`}><Icon name="check" size={14} strokeWidth={2.6} className="mr-1.5" />In today</span>
                      : <button className="btn-primary btn-sm" disabled={!!busy} onClick={() => checkIn(m)}>{busy === m.id ? 'Checking in…' : 'Check in'}</button>)}
                  </li>
                ))}
              </ul>
            )}
            {q.trim().length >= 2 && !found.length && <p className="t-sub text-sm mt-3">No member matches “{q.trim()}”.</p>}
            {!canCheck && <p className="t-sub text-sm mt-3">Your account can see check-ins but not record them.</p>}
          </Card>
          {!result && !q.trim() && (
            <div className="hidden lg:block"><Empty art="search" title="Ready for the next one" hint="Type a few letters or the last 4 digits, then press Enter." /></div>
          )}
          {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
          {result && (
            <div className={`mp-checkin-result ${blocking || result.warnings.length ? 'is-warn' : 'is-ok'}`} role="status" aria-live="polite">
              <div className="flex items-center gap-3">
                <Avatar name={result.member.name} size={48} />
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-lg truncate">{result.member.name}</div>
                  <div className="t-sub text-sm">{result.already ? 'Already checked in today' : 'Checked in'} · {result.member.planName || 'No plan'}{result.member.endDate ? ` · ends ${fmtDate(result.member.endDate)}` : ''}</div>
                </div>
                <MemberStatus status={result.member.status} />
              </div>
              {result.warnings.length > 0 && (
                <ul className="mt-3 grid gap-1 text-sm">{result.warnings.map((w) => <li key={w.code} className="flex items-start gap-2"><Icon name="alert" size={16} className="shrink-0 mt-0.5" />{w.text}</li>)}</ul>
              )}
              <div className="flex gap-2 flex-wrap mt-3">
                <Link className="btn-secondary btn-sm" to={`/manager/members/${result.member.id}`}>Open profile</Link>
                {result.warnings.some((w) => w.code === 'expired' || w.code === 'expiring') && <ContactButtons phone={result.phone} text={messages.renewal({ ...result.member, daysLeft: result.member.endDate && result.member.endDate >= portal.today ? 0 : -1 }, gym)} />}
                {result.outstanding > 0 && <span className="t-sub text-sm self-center">Owes {inr(result.outstanding)}</span>}
              </div>
            </div>
          )}
        </div>
        <Card className="lg:col-span-2">
          <div className="mp-card-head"><h2 className="mp-section-title">In today</h2><span className="mp-count">{list.data?.count ?? 0}</span></div>
          {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <Spinner /> : !list.data.checkins.length
            ? <Empty art="qr" title="Nobody yet" hint="Members you check in appear here." /> : (
              <div className="mp-list">
                {list.data.checkins.map((c) => (
                  <Link key={c.memberId} to={`/manager/members/${c.memberId}`} className="mp-row">
                    <Avatar name={c.name} src={c.photo || undefined} size={32} />
                    <span className="mp-row-main"><span className="mp-row-title block truncate">{c.name}</span><span className="mp-row-sub">{c.phone}</span></span>
                  </Link>
                ))}
              </div>
            )}
        </Card>
      </div>
    </div>
  );
}
