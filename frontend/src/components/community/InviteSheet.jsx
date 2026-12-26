/** Bring people into a group: a code, a link, a QR, or somebody you already
 *  train with. Its own file because it carries the QR drawing. */
import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../api.js';
import Icon from '../Icon.jsx';
import { Avatar, Button, Sheet } from '../UI.jsx';
import { useRoom } from './room.js';
import { Choice, Search, Wrong } from './bits.jsx';
import { plural } from './format.js';

const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });
const until = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export default function InviteSheet({ open, onClose }) {
  const { room, o, say } = useRoom();
  const [had, setHad] = useState({ codes: [], direct: [] });
  const [fresh, setFresh] = useState(null);
  const [days, setDays] = useState(7);
  const [uses, setUses] = useState(25);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [wrong, setWrong] = useState('');

  const load = useCallback(() => api(`${room.base}/invites`).then((r) => setHad({ codes: r.codes || [], direct: r.direct || [] })).catch(() => { /* the rest still works */ }), [room]);
  useEffect(() => { load(); }, [load]);
  const run = async (fn) => {
    setBusy(true); setWrong('');
    try { await fn(); } catch (e) { setWrong(e.message || 'Could not do that. Try again.'); }
    setBusy(false);
  };

  const term = q.trim();
  useEffect(() => {
    if (term.length < 2) { setFound(null); return undefined; }
    let alive = true;
    const timer = setTimeout(() => {
      api(`${room.base}/candidates?q=${encodeURIComponent(term)}`).then((r) => { if (alive) setFound(r.people || []); }).catch(() => { if (alive) setFound([]); });
    }, 220);
    return () => { alive = false; clearTimeout(timer); };
  }, [term, room]);

  const link = fresh ? `${window.location.origin}/invite/${fresh.code}` : '';
  const copy = async (what, text) => {
    try { await navigator.clipboard.writeText(text); setCopied(what); setTimeout(() => setCopied(''), 1800); } catch { say('Copying is not available in this browser', 'error'); }
  };
  const send = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: `Join ${o.name}`, text: `Join ${o.name} on Barbell. Code: ${fresh.code}`, url: link }); } catch { /* closed without sending */ }
      return;
    }
    copy('link', link);
  };
  const off = (id) => run(async () => { await api(`${room.base}/invites/${id}`, { method: 'DELETE' }); load(); });

  return (
    <Sheet open={open} onClose={onClose} title="Invite people" sub={o.name}>
      <div className="cm-form">
        {fresh ? (
          <div className="cm-code">
            <QRCodeSVG value={link} size={148} bgColor="#ffffff" fgColor="#0b0b0d" marginSize={2} role="img" aria-label="QR code with the invitation link" />
            <p><b>{fresh.code}</b><small>Up to {plural(fresh.maxUses, 'person', 'people')}, until {until(fresh.expiresAt)}. The code is shown only now, so save it.</small></p>
            <div className="cm-two">
              <Button variant="secondary" className="btn-lg" onClick={() => copy('link', link)}>{copied === 'link' ? 'Copied' : 'Copy link'}</Button>
              <Button className="btn-lg" onClick={send}>Share</Button>
            </div>
          </div>
        ) : (
          <>
            <Choice label="Code works for" options={[1, 5, 25, 50].map((v) => ({ value: v, label: plural(v, 'person', 'people') }))} value={uses} onChange={setUses} />
            <Choice label="Until" options={[{ value: 1, label: 'Tomorrow' }, { value: 7, label: '1 week' }, { value: 30, label: '1 month' }]} value={days} onChange={setDays} />
            <Button className="btn-lg btn-block" loading={busy} onClick={() => run(async () => { setFresh(await post(`${room.base}/codes`, { expires_in_days: days, max_uses: uses })); load(); })}>Make an invitation</Button>
          </>
        )}
        <Wrong>{wrong}</Wrong>
        <div>
          <Search label="Find people you train with" value={q} onChange={setQ} />
          {found && (found.length === 0 ? <p className="pg-hint">Nobody you train with is called “{term}”. Send them a code instead.</p> : (
            <ul className="cm-list">
              {found.map((p) => (
                <li key={p.clientId}><Avatar name={p.name} size={36} /><span><b>{p.name}</b><small>{p.via}</small></span>
                  <button type="button" className="cm-in" disabled={busy || p.invited} aria-label={`${p.invited ? 'Invited' : 'Invite'} ${p.name}`} onClick={() => run(async () => { await post(`${room.base}/invites`, { client_id: p.clientId }); setFound((l) => l.map((x) => (x.clientId === p.clientId ? { ...x, invited: true } : x))); load(); })}>{p.invited ? 'Invited' : 'Invite'}</button></li>
              ))}
            </ul>
          ))}
        </div>
        {had.direct.length > 0 && (
          <div><span className="cm-label">Waiting for an answer</span>
            <ul className="cm-list">{had.direct.map((d) => <li key={d.id}><Avatar name={d.name} size={36} /><b>{d.name}</b><button type="button" className="cm-in" disabled={busy} aria-label={`Withdraw the invitation to ${d.name}`} onClick={() => off(d.id)}>Withdraw</button></li>)}</ul></div>
        )}
        {had.codes.length > 0 && (
          <div><span className="cm-label">Codes in use</span>
            <ul className="cm-list">{had.codes.map((c) => <li key={c.id}><span className="cl-chip"><Icon name="qr" size={17} /></span><span><b>{c.useCount} of {c.maxUses} used</b><small>{c.yours ? 'Yours' : `By ${c.createdBy || 'an admin'}`}, until {until(c.expiresAt)}</small></span><button type="button" className="cm-in" disabled={busy} onClick={() => off(c.id)}>Turn off</button></li>)}</ul></div>
        )}
      </div>
    </Sheet>
  );
}
