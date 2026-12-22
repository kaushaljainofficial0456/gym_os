/**
 * SEARCH -- Ctrl/Cmd+K from any screen. Type a name, email or the last
 * digits of a phone number; arrow keys and Enter open a member or an
 * enquiry, check a member in, or jump to a screen or an action.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { usePortal, MemberStatus, LeadStatus, inr, fmtDate, errText } from './portal.jsx';

export default function CommandPalette({ onClose, items }) {
  const portal = usePortal();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [res, setRes] = useState({ members: [], leads: [] });
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState('');
  const input = useRef(null);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setRes({ members: [], leads: [] }); return undefined; }
    let alive = true;
    const t = setTimeout(() => {
      api(`/manager/search?q=${encodeURIComponent(text)}`).then((r) => { if (alive) { setRes(r); setActive(0); } }).catch(() => {});
    }, 150);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);

  const actions = useMemo(() => {
    const list = [];
    if (portal.can('members.create')) list.push({ key: 'act-new', label: 'Register a new member', hint: 'Action', go: () => nav('/manager/members/new') });
    if (portal.can('leads.manage')) list.push({ key: 'act-lead', label: 'Add an enquiry', hint: 'Action', go: () => nav('/manager/leads?new=1') });
    for (const it of items) list.push({ key: it.to, label: it.label, hint: 'Go to', go: () => nav(it.to) });
    const text = q.trim().toLowerCase();
    return text ? list.filter((a) => a.label.toLowerCase().includes(text)) : list;
  }, [items, q, portal, nav]);

  const rows = [
    ...res.members.map((m) => ({ key: m.id, type: 'member', m, go: () => nav(`/manager/members/${m.id}`) })),
    ...res.leads.map((l) => ({ key: l.id, type: 'lead', l, go: () => nav(`/manager/leads?open=${l.id}`) })),
    ...actions.slice(0, q.trim() ? 6 : 10).map((a) => ({ ...a, type: 'action' })),
  ];
  const run = (row) => { onClose(); row.go(); };
  const checkIn = async (m, e) => {
    e?.stopPropagation();
    setStatus('');
    try {
      const out = await api(`/manager/members/${m.id}/checkin`, { method: 'POST' });
      const warn = out.warnings?.map((w) => w.text).join(' ');
      setStatus(`${out.already ? 'Already checked in today' : 'Checked in'}: ${m.name}.${warn ? ` ${warn}` : ''}`);
    } catch (err) { setStatus(errText(err)); }
  };

  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(rows.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter' && rows[active]) { e.preventDefault(); run(rows[active]); }
  };

  return createPortal((
    <div className="scrim z-[70] flex items-start justify-center p-4 pt-[12vh]" onClick={onClose} role="dialog" aria-modal="true" aria-label="Search">
      <div className="mp-palette" onClick={(e) => e.stopPropagation()}>
        <div className="mp-palette-input">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
            placeholder="Search members, enquiries, screens…" aria-label="Search" />
          <kbd>Esc</kbd>
        </div>
        {status && <div className="mp-palette-status" role="status">{status}</div>}
        <ul className="mp-palette-list" role="listbox">
          {rows.map((row, i) => (
            <li key={row.key} role="option" aria-selected={i === active} className={i === active ? 'is-active' : ''}
              onMouseEnter={() => setActive(i)} onClick={() => run(row)}>
              {row.type === 'member' && (
                <>
                  <span className="mp-pal-kind">Member</span>
                  <span className="flex-1 min-w-0 truncate"><b>{row.m.name}</b> <span className="t-sub">{[row.m.phone, row.m.planName || 'No plan', row.m.endDate && `ends ${fmtDate(row.m.endDate)}`].filter(Boolean).join(' · ')}</span></span>
                  {row.m.outstanding > 0 && <span className="t-sub" style={{ color: 'rgb(var(--warn-rgb))' }}>owes {inr(row.m.outstanding)}</span>}
                  <MemberStatus status={row.m.status} />
                  {portal.can('checkin.record') && <button className="btn-secondary btn-sm" onClick={(e) => checkIn(row.m, e)}>Check in</button>}
                </>
              )}
              {row.type === 'lead' && (
                <>
                  <span className="mp-pal-kind">Enquiry</span>
                  <span className="flex-1 min-w-0 truncate"><b>{row.l.name}</b> <span className="t-sub">{row.l.phone}</span></span>
                  <LeadStatus status={row.l.status} />
                </>
              )}
              {row.type === 'action' && (
                <>
                  <span className="mp-pal-kind">{row.hint}</span>
                  <span className="flex-1">{row.label}</span>
                </>
              )}
            </li>
          ))}
          {q.trim().length >= 2 && !res.members.length && !res.leads.length && <li className="t-sub" style={{ cursor: 'default' }}>No member or enquiry matches “{q.trim()}”.</li>}
        </ul>
      </div>
    </div>
  ), document.body);
}
