/** A new group: start one, or join one with a code. */
import { useState } from 'react';
import { api } from '../../api.js';
import { Button, Seg, Sheet } from '../UI.jsx';
import { useRoom } from './room.js';
import { Field, Wrong } from './bits.jsx';
import { IdentityMark } from './identity.jsx';
import Look from './look.jsx';
import { plural } from './format.js';

const LENGTH = 8;
/** Accept what people paste: lowercase, spaces, dashes, the whole link. */
export const cleanCode = (raw) => String(raw || '').split('/').pop().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, LENGTH);
export const showCode = (c) => (c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c);
const SAID = {
  invalid: 'We could not find that code. Check it and try again.',
  expired: 'That code has expired. Ask for a new one.',
  revoked: 'That code was turned off. Ask for a new one.',
  used_up: 'That code has been used up. Ask for a new one.',
};
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

export const Shared = () => <p className="pg-hint">Members see your workouts, streak and records in numbers. Health data is never shared.</p>;

export default function GroupSheet({ open, onClose, start = 'create' }) {
  const { goRoom, say } = useRoom();
  const [way, setWay] = useState(start);
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [theme, setTheme] = useState('ember');
  const [mark, setMark] = useState(null);
  const [code, setCode] = useState('');
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState('');
  const run = async (fn) => {
    setBusy(true); setWrong('');
    try { await fn(); } catch (e) { setWrong(e.message || 'Could not do that. Try again.'); }
    setBusy(false);
  };
  const create = () => run(async () => {
    const r = await post('/communities', { name: name.trim(), description: about.trim() || null, theme, mark });
    onClose();
    goRoom(r.id, { invite: true });
  });
  const check = () => run(async () => {
    const r = await api(`/communities/join/${showCode(code)}`);
    if (r.state === 'valid') setFound(r); else setWrong(SAID[r.state] || SAID.invalid);
  });
  const join = () => run(async () => {
    const r = found.alreadyMember ? { communityId: found.communityId } : await post('/communities/join', { code: showCode(code) });
    say(found.alreadyMember ? `You are already in ${found.community.name}` : `You joined ${found.community.name}`);
    onClose();
    goRoom(r.communityId);
  });
  const ready = way === 'create' ? name.trim().length >= 2 : code.length === LENGTH;
  const act = way === 'create' ? create : found ? join : check;
  return (
    <Sheet open={open} onClose={onClose} title="New group"
      footer={<Button className="btn-block btn-lg" loading={busy} disabled={!ready} onClick={act}>{way === 'create' ? 'Create group' : !found ? 'Check code' : found.alreadyMember ? 'Open group' : 'Join group'}</Button>}>
      <form className="cm-form" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) act(); }}>
        <Seg label="Create or join" value={way} onChange={(v) => { setWay(v); setWrong(''); }} options={[{ value: 'create', label: 'Create' }, { value: 'join', label: 'Join with a code' }]} />
        {way === 'create' ? (
          <>
            <div className="cm-preview"><IdentityMark name={name.trim() || 'New group'} theme={theme} mark={mark} size={52} /><b>{name.trim() || 'New group'}</b></div>
            <Field label="Name" value={name} onChange={setName} max={40} placeholder="Saturday lifters" autoComplete="off" />
            <Field label="About" hint="Optional" value={about} onChange={setAbout} max={160} autoComplete="off" />
            <Look theme={theme} mark={mark} onTheme={setTheme} onMark={setMark} />
            <p className="pg-hint">Friends from any gym can join, by invitation only.</p>
          </>
        ) : (
          <>
            <Field label="Code" value={showCode(code)} onChange={(v) => { setCode(cleanCode(v)); setFound(null); setWrong(''); }} placeholder="ABCD-1234" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" />
            {found && <div className="cm-preview"><IdentityMark name={found.community.name} theme={found.community.theme} mark={found.community.mark} size={52} /><p><b>{found.community.name}</b><small>{plural(found.community.memberCount, 'member')}</small></p></div>}
            {found && !found.alreadyMember && <Shared />}
          </>
        )}
        <Wrong>{wrong}</Wrong>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
